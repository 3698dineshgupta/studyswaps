/**
 * Applying a courier update to a StudySwaps order.
 *
 * The webhook route and the reconcile job both land here, so a status learnt by being pushed and the
 * same status learnt by polling are handled identically.
 *
 * Three properties the Upaya docs demand of any receiver, and where each one is enforced:
 *
 *   "Duplicates are possible"            -> the rank guard below, plus shouldApplyOrderStatus, make
 *                                           re-handling the same tracking_code + status a no-op.
 *   "Order of events is not guaranteed"  -> every update carries a rank; a lower rank is recorded on
 *                                           the timeline but never rewinds the order.
 *   "Treat the webhook as a hint. For
 *    money-related actions, confirm with
 *    /track-order first"                 -> releasing the seller's held earnings calls /track-order and
 *                                           only proceeds if Upaya itself says "delivered".
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { notify } from '@/lib/notify'
import { releaseOrderFunds } from '@/lib/wallet/release'
import { TelegramService } from '@/lib/telegram/service'
import { classifyUpayaStatus, shouldApplyOrderStatus, type OrderStatus } from './status'
import { trackOrder } from './service'
import { isUpayaConfigured } from './client'

export type ApplySource = 'webhook' | 'reconcile' | 'admin'

export interface ApplyOutcome {
  /** false only when we could not find the parcel at all. */
  handled: boolean
  reason?: 'unknown_tracking_code' | 'duplicate' | 'stale' | 'no_change' | 'locked' | 'applied'
  orderId?: string
  orderNumber?: string
  from?: string
  to?: OrderStatus
  released?: number
}

interface DeliveryJoin {
  id: string
  order_id: string
  current_status: string | null
  upaya_status: string | null
  upaya_status_rank: number | null
}

/** Statuses worth emailing someone about. The rest only land on the order timeline. */
const ANNOUNCE: readonly OrderStatus[] = ['OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNED', 'DISPUTED', 'CANCELLED']

const BUYER_TEXT: Record<string, { title: string; body: string }> = {
  OUT_FOR_DELIVERY: {
    title: 'Your order is out for delivery',
    body: 'An Upaya rider has your parcel and will deliver it today. Please keep your phone nearby.',
  },
  DELIVERED: {
    title: 'Your order has been delivered',
    body: 'Upaya has delivered your parcel. If anything is wrong, tell us within 24 hours and we will sort it out.',
  },
  RETURNED: {
    title: 'Your order came back to us',
    body: 'The parcel could not be delivered and has come back to StudySwaps. Our team will contact you about a redelivery or a refund.',
  },
  DISPUTED: {
    title: 'There is a problem with your parcel',
    body: 'Upaya has reported a problem with your parcel. Our team is already on it and will contact you.',
  },
  CANCELLED: {
    title: 'Your delivery was cancelled',
    body: 'The delivery was cancelled before pickup. Our team will contact you about what happens next.',
  },
}

/**
 * Record one courier status and move the order if it should move.
 *
 * `rawStatus` may be in either form Upaya uses — the hyphenated webhook value or the title-case text
 * from /track-order — because classifyUpayaStatus normalizes both.
 */
export async function applyUpayaStatus(
  admin: SupabaseClient,
  input: {
    trackingCode: string
    rawStatus: unknown
    source: ApplySource
    hub?: string | null
    /** Skip the /track-order confirmation before releasing money (only when the caller just did it). */
    trusted?: boolean
  },
): Promise<ApplyOutcome> {
  const trackingCode = String(input.trackingCode ?? '').trim()
  if (!trackingCode) return { handled: false, reason: 'unknown_tracking_code' }

  const { data: row } = await admin
    .from('deliveries')
    .select('id, order_id, current_status, upaya_status, upaya_status_rank')
    .eq('upaya_tracking_code', trackingCode)
    .maybeSingle()
  const delivery = row as DeliveryJoin | null
  if (!delivery) return { handled: false, reason: 'unknown_tracking_code' }

  const info = classifyUpayaStatus(input.rawStatus)

  const { data: order } = await admin
    .from('orders')
    .select('id, order_number, status, buyer_id, seller_id, total')
    .eq('id', delivery.order_id)
    .maybeSingle()
  if (!order) return { handled: false, reason: 'unknown_tracking_code' }

  const base: ApplyOutcome = { handled: true, orderId: order.id, orderNumber: order.order_number, from: order.status }

  // Same status as last time: nothing to do. This is the duplicate case the docs warn about.
  if (info.status && info.status === delivery.upaya_status) {
    return { ...base, reason: 'duplicate' }
  }

  // An older event arriving late must not overwrite a newer one. A rank of 0 (a status Upaya has added
  // since this code was written) is always recorded, because we cannot tell where it belongs.
  const knownRank = Number(delivery.upaya_status_rank ?? 0)
  const stale = info.known && info.rank > 0 && knownRank > 0 && info.rank < knownRank

  if (!stale) {
    await admin
      .from('deliveries')
      .update({
        upaya_status: info.status,
        upaya_status_rank: info.rank,
        upaya_last_event_at: new Date().toISOString(),
        ...(input.hub ? { upaya_hub: String(input.hub).slice(0, 100) } : {}),
      })
      .eq('id', delivery.id)
  }

  // The timeline gets every event, in or out of order — it is a log, not a state machine.
  await admin.from('delivery_events').insert({
    delivery_id: delivery.id,
    status: info.orderStatus ?? order.status,
    description: `${info.description}${input.hub ? ` (${input.hub})` : ''}`,
    actor_type: 'system',
  })

  if (stale) return { ...base, reason: 'stale' }

  const decision = shouldApplyOrderStatus(order.status, info.orderStatus)
  if (!decision.apply) {
    return { ...base, reason: decision.reason === 'locked' ? 'locked' : 'no_change' }
  }
  const next = info.orderStatus as OrderStatus

  // Compare-and-set: a webhook and the reconcile job can race on the same order.
  const { data: moved } = await admin
    .from('orders')
    .update({
      status: next,
      ...(next === 'CANCELLED' ? { cancelled_at: new Date().toISOString() } : {}),
    })
    .eq('id', order.id)
    .eq('status', order.status)
    .select('id')
  if (!moved?.length) return { ...base, reason: 'duplicate' }

  await admin
    .from('deliveries')
    .update({
      current_status: next,
      ...(next === 'DELIVERED' ? { actual_delivery: new Date().toISOString() } : {}),
    })
    .eq('id', delivery.id)

  /**
   * Money. Upaya does not sign its webhooks, so a "delivered" push is only a hint: anyone who learns
   * the URL could send one. Before any of the seller's held earnings become withdrawable we ask Upaya
   * directly whether the parcel really was delivered, exactly as the docs instruct. If the check cannot
   * be completed the money simply stays held and ops is told — never released on an unverified claim.
   */
  let released: number | undefined
  if (next === 'DELIVERED') {
    const confirmed = input.trusted || (await confirmDelivered(trackingCode))
    if (confirmed) {
      const r = await releaseOrderFunds(admin, order.id)
      if (r.released) released = r.amount
    } else {
      await admin.from('audit_logs').insert({
        action: 'UPAYA_DELIVERED_UNCONFIRMED',
        entity_type: 'order',
        entity_id: order.id,
        new_data: { trackingCode, source: input.source },
      })
      TelegramService.sendAdminNotification(
        `UPAYA: unverified delivery\nOrder: ${order.order_number}\nTracking: ${trackingCode}\nA "delivered" update arrived but /track-order did not confirm it. The seller's earnings are still held — check the parcel before releasing them.`,
      ).catch(() => {})
    }
  }

  if (ANNOUNCE.includes(next)) {
    const text = BUYER_TEXT[next]
    await Promise.all([
      notify(order.buyer_id, {
        type: next === 'DELIVERED' || next === 'OUT_FOR_DELIVERY' ? 'DELIVERY_UPDATE' : 'ORDER_UPDATE',
        title: `Order ${order.order_number}: ${text.title.toLowerCase()}`,
        body: `${text.body} Tracking: ${trackingCode}.`,
        actionUrl: `/orders/${order.id}`,
        email: { subject: text.title, cta: 'View my order' },
      }),
      notify(order.seller_id, {
        type: 'ORDER_UPDATE',
        title: `Order ${order.order_number}: ${info.description.toLowerCase()}`,
        body:
          next === 'DELIVERED'
            ? 'The buyer has received the item. Your earnings are being released to your available balance.'
            : `Upaya update: ${info.description}.`,
        actionUrl: '/dashboard/orders',
      }),
    ])
  }

  await admin.from('audit_logs').insert({
    action: 'UPAYA_STATUS_APPLIED',
    entity_type: 'order',
    entity_id: order.id,
    new_data: { from: order.status, to: next, upayaStatus: info.status, source: input.source, trackingCode },
  })

  if (next === 'RETURNED' || next === 'DISPUTED') {
    TelegramService.sendAdminNotification(
      `UPAYA: ${next}\nOrder: ${order.order_number}\nTracking: ${trackingCode}\n${info.description}\nAmount: Rs. ${order.total}\nThis needs a decision: redeliver, refund the buyer, or open a claim with Upaya.`,
    ).catch(() => {})
  }

  return { ...base, reason: 'applied', to: next, released }
}

/** Ask Upaya directly whether a parcel is delivered. Any uncertainty answers false. */
async function confirmDelivered(trackingCode: string): Promise<boolean> {
  if (!isUpayaConfigured()) return false
  try {
    const tracked = await trackOrder(trackingCode)
    return classifyUpayaStatus(tracked.status).status === 'delivered'
  } catch (err) {
    console.error('[Upaya] could not confirm delivery:', err instanceof Error ? err.message : 'unknown')
    return false
  }
}

/**
 * A comment from Upaya operations (a rider note, an answer to one of ours).
 *
 * These go on the order timeline and to ops, not to the buyer: they are internal logistics chatter and
 * often contain the receiver's phone number.
 */
export async function applyUpayaComment(
  admin: SupabaseClient,
  input: { trackingCode: string; comment: string; commentedBy?: string | null; commentedAt?: string | null },
): Promise<ApplyOutcome> {
  const trackingCode = String(input.trackingCode ?? '').trim()
  const comment = String(input.comment ?? '').trim()
  if (!trackingCode || !comment) return { handled: false, reason: 'unknown_tracking_code' }

  const { data: delivery } = await admin
    .from('deliveries')
    .select('id, order_id')
    .eq('upaya_tracking_code', trackingCode)
    .maybeSingle()
  if (!delivery) return { handled: false, reason: 'unknown_tracking_code' }

  const { data: order } = await admin
    .from('orders')
    .select('id, order_number')
    .eq('id', delivery.order_id)
    .maybeSingle()

  const who = String(input.commentedBy ?? 'Upaya').slice(0, 60)
  await admin.from('delivery_events').insert({
    delivery_id: delivery.id,
    status: 'IN_TRANSIT',
    description: `Note from ${who}: ${comment.slice(0, 400)}`,
    actor_type: 'system',
  })

  TelegramService.sendAdminNotification(
    `UPAYA comment\nOrder: ${order?.order_number ?? delivery.order_id}\nTracking: ${trackingCode}\n${who}: ${comment.slice(0, 400)}`,
  ).catch(() => {})

  return { handled: true, reason: 'applied', orderId: delivery.order_id, orderNumber: order?.order_number }
}
