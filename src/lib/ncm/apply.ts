/**
 * Applying an NCM update to a StudySwaps order.
 *
 * The webhook and the reconcile job both land here, so a status learnt by being pushed and the same
 * status learnt by polling are handled identically.
 *
 * The structural difference from a per-parcel courier: NCM sends BULK events. One
 * `order_dispatched` covers every order that left a branch, so a single request can move dozens of
 * our orders. `applyMany` is the entry point and `applyOne` is deliberately not exported — nothing
 * should be reasoning about a single id when the courier thinks in batches.
 *
 * Three properties NCM's docs require of a receiver:
 *   "Design your endpoint to handle duplicate webhooks safely"  -> the rank guard, plus
 *                                                                  shouldApplyOrderStatus
 *   "No retry mechanism"                                        -> the reconcile job is the only
 *                                                                  guarantee, so it must be scheduled
 *   "Return a 2xx for events you don't recognise"               -> an unknown event is inert
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { notify } from '@/lib/notify'
import { releaseOrderFunds } from '@/lib/wallet/release'
import { TelegramService } from '@/lib/telegram/service'
import { classifyNcm, shouldApplyOrderStatus, type OrderStatus } from './status'
import { getOrder } from './service'
import { isNcmConfigured } from './client'

export type ApplySource = 'webhook' | 'reconcile' | 'admin'

export interface ApplyOutcome {
  ncmOrderId: string
  handled: boolean
  reason: 'unknown_order' | 'duplicate' | 'stale' | 'no_change' | 'locked' | 'applied'
  orderId?: string
  orderNumber?: string
  to?: OrderStatus
  released?: number
}

const ANNOUNCE: readonly OrderStatus[] = ['OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNED', 'DISPUTED']

const BUYER_TEXT: Record<string, { title: string; body: string }> = {
  OUT_FOR_DELIVERY: {
    title: 'Your order is out for delivery',
    body: 'An NCM rider has your parcel and will deliver it today. Please keep your phone nearby.',
  },
  DELIVERED: {
    title: 'Your order has been delivered',
    body: 'NCM has delivered your parcel. If anything is wrong, tell us within 24 hours and we will sort it out.',
  },
  RETURNED: {
    title: 'Your order came back to us',
    body: 'The parcel could not be delivered and has come back to StudySwaps. Our team will contact you about a redelivery or a refund.',
  },
  DISPUTED: {
    title: 'There is a problem with your parcel',
    body: 'NCM has reported a problem with your parcel. Our team is already on it and will contact you.',
  },
}

/**
 * Apply one update to every order it names.
 *
 * `extra` carries the handful of per-event fields worth keeping: the return reason NCM enters, and
 * the final delivery charge they report on delivery and on a return.
 */
export async function applyMany(
  admin: SupabaseClient,
  input: {
    ncmOrderIds: string[]
    event?: unknown
    status?: unknown
    source: ApplySource
    extra?: { returnReason?: string; deliveryCharge?: Record<string, string> }
    /** Skip the confirmation call before releasing money (the caller just read it from NCM). */
    trusted?: boolean
  },
): Promise<ApplyOutcome[]> {
  const info = classifyNcm({ event: input.event, status: input.status })
  const out: ApplyOutcome[] = []
  for (const id of input.ncmOrderIds) {
    out.push(await applyOne(admin, String(id), info, input))
  }
  return out
}

async function applyOne(
  admin: SupabaseClient,
  ncmOrderId: string,
  info: ReturnType<typeof classifyNcm>,
  input: Parameters<typeof applyMany>[1],
): Promise<ApplyOutcome> {
  const { data: delivery } = await admin
    .from('deliveries')
    .select('id, order_id, ncm_status, ncm_status_rank')
    .eq('ncm_order_id', Number(ncmOrderId))
    .maybeSingle()
  if (!delivery) return { ncmOrderId, handled: false, reason: 'unknown_order' }

  const { data: order } = await admin
    .from('orders')
    .select('id, order_number, status, buyer_id, seller_id, total')
    .eq('id', delivery.order_id)
    .maybeSingle()
  if (!order) return { ncmOrderId, handled: false, reason: 'unknown_order' }

  const base = { ncmOrderId, handled: true, orderId: order.id, orderNumber: order.order_number as string }

  // Same update as last time. NCM bulk events repeat freely, so this is the common case, not an edge.
  if (info.key && info.key === delivery.ncm_status) return { ...base, reason: 'duplicate' }

  // An older update arriving late must not overwrite a newer one. Rank 0 means NCM added an event
  // since this was written, and we cannot place it, so it is recorded without reordering anything.
  const knownRank = Number(delivery.ncm_status_rank ?? 0)
  const stale = info.known && info.rank > 0 && knownRank > 0 && info.rank < knownRank

  const charge = input.extra?.deliveryCharge?.[ncmOrderId]
  if (!stale) {
    await admin
      .from('deliveries')
      .update({
        ncm_status: info.key,
        ncm_status_rank: info.rank,
        ncm_last_event_at: new Date().toISOString(),
        ...(charge ? { ncm_delivery_charge: Number(charge) } : {}),
      })
      .eq('id', delivery.id)
  }

  const reason = input.extra?.returnReason ? ` — ${input.extra.returnReason}` : ''
  await admin.from('delivery_events').insert({
    delivery_id: delivery.id,
    status: info.orderStatus ?? order.status,
    description: `${info.description}${reason}`,
    actor_type: 'system',
  })

  if (stale) return { ...base, reason: 'stale' }

  const decision = shouldApplyOrderStatus(order.status, info.orderStatus)
  if (!decision.apply) return { ...base, reason: decision.reason === 'locked' ? 'locked' : 'no_change' }
  const next = info.orderStatus as OrderStatus

  // Compare-and-set: a bulk webhook and the reconcile job can race on the same order.
  const { data: moved } = await admin
    .from('orders')
    .update({ status: next })
    .eq('id', order.id)
    .eq('status', order.status)
    .select('id')
  if (!moved?.length) return { ...base, reason: 'duplicate' }

  await admin
    .from('deliveries')
    .update({ current_status: next, ...(next === 'DELIVERED' ? { actual_delivery: new Date().toISOString() } : {}) })
    .eq('id', delivery.id)

  /**
   * Money.
   *
   * NCM's webhooks carry no signature and their own docs suggest "query parameters or headers" as the
   * only authentication, so a `delivery_completed` push is a hint. Before the seller's held earnings
   * become withdrawable we ask NCM directly. If that cannot be confirmed the money stays held and ops
   * is told — never released on an unverified claim.
   */
  let released: number | undefined
  if (next === 'DELIVERED') {
    const confirmed = input.trusted || (await confirmDelivered(ncmOrderId))
    if (confirmed) {
      const r = await releaseOrderFunds(admin, order.id)
      if (r.released) released = r.amount
    } else {
      await admin.from('audit_logs').insert({
        action: 'NCM_DELIVERED_UNCONFIRMED',
        entity_type: 'order',
        entity_id: order.id,
        new_data: { ncmOrderId, source: input.source },
      })
      TelegramService.sendAdminNotification(
        `NCM: unverified delivery\nOrder: ${order.order_number}\nNCM order: ${ncmOrderId}\nA "delivered" update arrived but the order lookup did not confirm it. The seller's earnings are still held.`,
      ).catch(() => {})
    }
  }

  if (ANNOUNCE.includes(next)) {
    const text = BUYER_TEXT[next]
    await Promise.all([
      notify(order.buyer_id, {
        type: next === 'DELIVERED' || next === 'OUT_FOR_DELIVERY' ? 'DELIVERY_UPDATE' : 'ORDER_UPDATE',
        title: `Order ${order.order_number}: ${text.title.toLowerCase()}`,
        body: `${text.body} Tracking: NCM ${ncmOrderId}.`,
        actionUrl: `/orders/${order.id}`,
        email: { subject: text.title, cta: 'View my order' },
      }),
      notify(order.seller_id, {
        type: 'ORDER_UPDATE',
        title: `Order ${order.order_number}: ${info.description.toLowerCase()}`,
        body:
          next === 'DELIVERED'
            ? 'The buyer has received the item. Your earnings are being released to your available balance.'
            : `NCM update: ${info.description}.`,
        actionUrl: '/dashboard/orders',
      }),
    ])
  }

  await admin.from('audit_logs').insert({
    action: 'NCM_STATUS_APPLIED',
    entity_type: 'order',
    entity_id: order.id,
    new_data: { from: order.status, to: next, ncmEvent: info.key, source: input.source, ncmOrderId },
  })

  if (next === 'RETURNED' || next === 'DISPUTED') {
    TelegramService.sendAdminNotification(
      `NCM: ${next}\nOrder: ${order.order_number}\nNCM order: ${ncmOrderId}\n${info.description}${reason}\nAmount: Rs. ${order.total}\nThis needs a decision: redeliver, refund the buyer, or open a claim.`,
    ).catch(() => {})
  }

  return { ...base, reason: 'applied', to: next, released }
}

/** Ask NCM directly whether a parcel is delivered. Any uncertainty answers false. */
async function confirmDelivered(ncmOrderId: string): Promise<boolean> {
  if (!isNcmConfigured()) return false
  try {
    const detail = await getOrder(ncmOrderId)
    return classifyNcm({ status: detail.last_delivery_status }).orderStatus === 'DELIVERED'
  } catch (err) {
    console.error('[NCM] could not confirm delivery:', err instanceof Error ? err.message : 'unknown')
    return false
  }
}

/**
 * A comment from NCM.
 *
 * These go to ops and onto the order timeline, not to the buyer: they are logistics chatter and often
 * contain the receiver's phone number. `comment_type: "Action"` means NCM needs something from us,
 * so it is escalated rather than just logged.
 */
export async function applyComment(
  admin: SupabaseClient,
  input: { ncmOrderId: string; comment: string; commentType?: string },
): Promise<ApplyOutcome> {
  const ncmOrderId = String(input.ncmOrderId)
  const comment = String(input.comment ?? '').trim()
  if (!comment) return { ncmOrderId, handled: false, reason: 'unknown_order' }

  const { data: delivery } = await admin
    .from('deliveries')
    .select('id, order_id')
    .eq('ncm_order_id', Number(ncmOrderId))
    .maybeSingle()
  if (!delivery) return { ncmOrderId, handled: false, reason: 'unknown_order' }

  const { data: order } = await admin.from('orders').select('id, order_number').eq('id', delivery.order_id).maybeSingle()
  const needsAction = String(input.commentType ?? '').toLowerCase() === 'action'

  await admin.from('delivery_events').insert({
    delivery_id: delivery.id,
    status: 'IN_TRANSIT',
    description: `Note from NCM${needsAction ? ' (needs action)' : ''}: ${comment.slice(0, 400)}`,
    actor_type: 'system',
  })

  TelegramService.sendAdminNotification(
    `NCM comment${needsAction ? ' — NEEDS ACTION' : ''}\nOrder: ${order?.order_number ?? delivery.order_id}\nNCM order: ${ncmOrderId}\n${comment.slice(0, 400)}`,
  ).catch(() => {})

  return { ncmOrderId, handled: true, reason: 'applied', orderId: delivery.order_id, orderNumber: order?.order_number }
}
