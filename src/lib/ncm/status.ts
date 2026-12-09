/**
 * NCM status -> StudySwaps order status. Pure functions only, so the webhook, the reconcile job and
 * the admin tools all decide identically and the whole mapping is unit-testable.
 *
 * NCM gives us the same thing two different ways, and they do not line up:
 *
 *   webhooks  carry an `event` ("sent_for_delivery") and a `status` label that the docs warn "can
 *             differ from the order's status in NCM"
 *   polling   (`/order/status`, `/orders/statuses`, `last_delivery_status`) returns only a label
 *             ("Sent for Delivery"), and some labels have no event at all
 *
 * So both are mapped, separately, onto one internal classification. The docs are explicit that
 * `event` is what to branch on, so a webhook always prefers it and only falls back to the label.
 */

/** StudySwaps order statuses this module can produce. */
export type OrderStatus =
  | 'PICKED_UP'
  | 'IN_TRANSIT'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'RETURN_APPROVED'
  | 'RETURNED'
  | 'DISPUTED'

export interface NcmStatusInfo {
  /** The event or normalised label this came from. */
  key: string
  known: boolean
  /** No further movement is expected after a final status. */
  final: boolean
  /** Higher is later. Only used to stop a late or duplicate update rewinding an order. */
  rank: number
  /** The order status to move to, or null to record a timeline entry and nothing more. */
  orderStatus: OrderStatus | null
  description: string
}

interface Entry {
  rank: number
  final?: boolean
  orderStatus: OrderStatus | null
  description: string
}

/**
 * Keyed by webhook event.
 *
 * NCM collects the parcel from us (or we drop it at a branch), so everything up to collection stays
 * at PICKED_UP — the item is in our hands, not the courier's.
 */
const BY_EVENT: Record<string, Entry> = {
  pickup_completed: { rank: 30, orderStatus: 'IN_TRANSIT', description: 'Collected by NCM and received at their branch' },
  dropoff_collected: { rank: 30, orderStatus: 'IN_TRANSIT', description: 'Received at the NCM branch' },
  order_dispatched: { rank: 50, orderStatus: 'IN_TRANSIT', description: 'Dispatched from the origin branch' },
  order_arrived: { rank: 70, orderStatus: 'IN_TRANSIT', description: 'Arrived at the destination branch' },
  sent_for_delivery: { rank: 90, orderStatus: 'OUT_FOR_DELIVERY', description: 'Out for delivery' },
  delivery_completed: { rank: 200, final: true, orderStatus: 'DELIVERED', description: 'Delivered to the receiver' },

  /**
   * Back in the warehouse. The docs note this can follow dispatch, delivery OR a return trip, so it
   * is deliberately inert: it says where the parcel is, not where the order is going.
   */
  returned_to_warehouse: { rank: 85, orderStatus: null, description: 'Taken back into the NCM warehouse' },

  // The return journey.
  order_marked_rtv: { rank: 110, orderStatus: 'RETURN_APPROVED', description: 'Marked for return to StudySwaps' },
  send_to_vendor: { rank: 150, orderStatus: 'RETURN_APPROVED', description: 'On the way back to StudySwaps' },
  rtv_delivery: { rank: 200, final: true, orderStatus: 'RETURNED', description: 'Returned to StudySwaps' },

  /**
   * Refunds and exchanges create NEW orders at NCM. The original is not itself moving, and the new
   * ids are not ours until someone records them, so these raise a flag for a human instead of
   * guessing. apply.ts alerts ops with the new order ids.
   */
  refund_initiated: { rank: 120, orderStatus: 'DISPUTED', description: 'A refund was created at NCM' },
  exchange_initiated: { rank: 120, orderStatus: 'DISPUTED', description: 'An exchange was created at NCM' },
}

/** Keyed by the normalised status label used by the polling endpoints. */
const BY_LABEL: Record<string, Entry> = {
  'pickup order created': { rank: 10, orderStatus: 'PICKED_UP', description: 'Booked with NCM — waiting for collection' },
  'drop off order created': { rank: 10, orderStatus: 'PICKED_UP', description: 'Booked with NCM — to be dropped at a branch' },
  'sent for pickup': { rank: 20, orderStatus: 'PICKED_UP', description: 'An NCM rider is on the way to collect' },
  'pickup complete': BY_EVENT.pickup_completed,
  'drop off order collected': BY_EVENT.dropoff_collected,
  dispatched: BY_EVENT.order_dispatched,
  arrived: BY_EVENT.order_arrived,
  'sent for delivery': BY_EVENT.sent_for_delivery,
  'returned to warehouse': BY_EVENT.returned_to_warehouse,
  delivered: BY_EVENT.delivery_completed,
  'order marked return': BY_EVENT.order_marked_rtv,
  // NCM uses both spellings: "Sent to Vendor" is the order's status, "Send to Vendor" the event label.
  'sent to vendor': BY_EVENT.send_to_vendor,
  'send to vendor': BY_EVENT.send_to_vendor,
  'rtv delivered': BY_EVENT.rtv_delivery,
  'refund initiated': BY_EVENT.refund_initiated,
  'exchange initiated': BY_EVENT.exchange_initiated,
}

export const normalizeLabel = (raw: unknown) =>
  String(raw ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')

/**
 * Classify an NCM update.
 *
 * `event` wins when present, because the docs say so and because labels are ambiguous. Anything
 * unrecognised is inert — logged on the timeline, never moving the order — which is what their
 * "return a 2xx for events you don't recognise" guidance implies for a receiver that must not break
 * when they add an event.
 */
export function classifyNcm(input: { event?: unknown; status?: unknown }): NcmStatusInfo {
  const event = String(input.event ?? '').trim().toLowerCase()
  const label = normalizeLabel(input.status)

  const entry = BY_EVENT[event] ?? BY_LABEL[label]
  const key = event || label

  if (!entry) {
    return {
      key,
      known: false,
      final: false,
      rank: 0,
      orderStatus: null,
      description: key ? `NCM update: ${key.replace(/[._]/g, ' ')}` : 'NCM update',
    }
  }

  return {
    key,
    known: true,
    final: entry.final ?? false,
    rank: entry.rank,
    orderStatus: entry.orderStatus,
    description: entry.description,
  }
}

/* ------------------------------------------------------------------ *
 * Guarding our own order status
 * ------------------------------------------------------------------ */

const ORDER_RANK: Record<string, number> = {
  CREATED: 0,
  PAYMENT_PENDING: 10,
  PAYMENT_CONFIRMED: 20,
  SELLER_NOTIFIED: 30,
  SELLER_ACCEPTED: 40,
  PACKING: 50,
  READY_FOR_PICKUP: 60,
  PICKED_UP: 70,
  IN_TRANSIT: 80,
  OUT_FOR_DELIVERY: 90,
  DELIVERED: 100,
  BUYER_CONFIRMED: 110,
  COMPLETED: 120,
}

/** Orders a courier update must never touch: money is settled or reversed, or a human owns the case. */
const LOCKED: readonly string[] = ['BUYER_CONFIRMED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'RETURNED', 'DISPUTED']

/** Escalations apply even though their rank is lower: something went wrong and ops must see it. */
const ESCALATIONS: readonly OrderStatus[] = ['RETURN_APPROVED', 'RETURNED', 'DISPUTED']

export type ApplyDecision = { apply: true } | { apply: false; reason: 'same' | 'locked' | 'backwards' | 'no_mapping' }

/**
 * Should a courier-derived status be written to the order?
 *
 * NCM sends bulk events covering many orders at once and does not retry failures, so the same update
 * legitimately arrives twice and a missed one is picked up later out of order. Both must be harmless.
 */
export function shouldApplyOrderStatus(current: string, next: OrderStatus | null): ApplyDecision {
  if (!next) return { apply: false, reason: 'no_mapping' }
  if (current === next) return { apply: false, reason: 'same' }
  if (LOCKED.includes(current)) return { apply: false, reason: 'locked' }
  if (ESCALATIONS.includes(next)) return { apply: true }

  const from = ORDER_RANK[current]
  const to = ORDER_RANK[next]
  // An order already off the happy path belongs to ops, not to a courier event.
  if (from === undefined || to === undefined) return { apply: false, reason: 'backwards' }
  return to > from ? { apply: true } : { apply: false, reason: 'backwards' }
}

/** The only trigger for releasing the seller's held earnings. */
export const isNcmDelivered = (input: { event?: unknown; status?: unknown }) =>
  classifyNcm(input).orderStatus === 'DELIVERED'
