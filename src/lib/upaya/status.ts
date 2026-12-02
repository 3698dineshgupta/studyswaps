/**
 * Upaya status -> StudySwaps order status.
 *
 * Pure functions only (no I/O), so the webhook, the reconcile job and the admin tools all decide the
 * same way and the whole mapping is unit-testable.
 *
 * Two rules from the Upaya docs drive the design:
 *
 *  1. "New statuses can be added. If you receive one you don't know, treat the order as in progress.
 *      Don't fail."  -> classifyUpayaStatus never throws and never returns undefined.
 *  2. "Order of events is not guaranteed. Two updates can arrive out of order."  -> every status has a
 *      rank, and shouldApplyOrderStatus refuses to move an order backwards.
 */
import { UPAYA_FINAL_STATUSES, type UpayaStatus } from './types'

/** StudySwaps order statuses this module can produce. */
export type OrderStatus =
  | 'PICKED_UP'
  | 'IN_TRANSIT'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'RETURN_APPROVED'
  | 'RETURNED'
  | 'CANCELLED'
  | 'DISPUTED'

export type UpayaStage = 'pickup' | 'hub' | 'transit' | 'delivery' | 'return' | 'exception' | 'final'

/**
 * Turn anything Upaya calls a status into the canonical hyphenated form.
 *
 * /track-order returns display text ("Dispatched With Rider"); webhooks and /order-lists return
 * "dispatched-with-rider". The docs say to lowercase and replace spaces with hyphens to compare, which
 * is exactly what this does. Also tolerates underscores and repeated whitespace.
 */
export function normalizeUpayaStatus(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * How far along the parcel is. Higher is later. Used only to stop out-of-order webhooks from
 * rewinding an order — not shown to anyone.
 */
const RANK: Record<UpayaStatus, number> = {
  'unassigned-pickup': 10,
  'assigned-pickup': 20,
  'failed-pickup': 25,
  'picked-up-by-rider': 30,
  'inbound-at-warehouse': 40,
  'midmile-sortation': 50,
  'prepared-for-transit': 60,
  'in-transit-to-hub': 70,
  'in-transit': 70,
  'received-at-hub': 80,
  'ready-for-dispatch': 90,
  'dispatched-with-rider': 100,
  'on-field-failed-delivery': 95,
  hold: 95,
  redirected: 95,
  delivered: 200,
  'followup-for-return': 110,
  'confirmed-for-return': 120,
  'return-processed-from-hub': 130,
  'return-received-at-central-facility': 140,
  'out-for-return': 150,
  'on-field-failed-return': 145,
  'returned-to-vendor': 200,
  'loss-and-damage': 200,
  dispose: 200,
  cancelled: 200,
}

const STAGE: Record<UpayaStatus, UpayaStage> = {
  'unassigned-pickup': 'pickup',
  'assigned-pickup': 'pickup',
  'picked-up-by-rider': 'pickup',
  'failed-pickup': 'pickup',
  'inbound-at-warehouse': 'hub',
  'midmile-sortation': 'hub',
  'prepared-for-transit': 'hub',
  'in-transit-to-hub': 'transit',
  'in-transit': 'transit',
  'received-at-hub': 'hub',
  'ready-for-dispatch': 'hub',
  'dispatched-with-rider': 'delivery',
  delivered: 'final',
  'on-field-failed-delivery': 'delivery',
  hold: 'exception',
  redirected: 'exception',
  'followup-for-return': 'return',
  'confirmed-for-return': 'return',
  'return-processed-from-hub': 'return',
  'return-received-at-central-facility': 'return',
  'out-for-return': 'return',
  'on-field-failed-return': 'return',
  'returned-to-vendor': 'final',
  'loss-and-damage': 'final',
  dispose: 'final',
  cancelled: 'final',
}

/**
 * Upaya status -> the StudySwaps order status it implies.
 *
 * Upaya carries the StudySwaps -> buyer leg, so the parcel is already in our hands when the Upaya
 * order is created: everything up to the courier collecting it stays at PICKED_UP.
 *
 * `null` means "record the event, but leave the order status alone" — used for the exceptions (hold,
 * redirected, a failed attempt that will be retried), where the parcel has not actually moved on.
 */
const ORDER_STATUS: Record<UpayaStatus, OrderStatus | null> = {
  // Waiting for / with the pickup rider: the parcel is still with us.
  'unassigned-pickup': 'PICKED_UP',
  'assigned-pickup': 'PICKED_UP',
  'failed-pickup': null,

  // Moving through the network.
  'picked-up-by-rider': 'IN_TRANSIT',
  'inbound-at-warehouse': 'IN_TRANSIT',
  'midmile-sortation': 'IN_TRANSIT',
  'prepared-for-transit': 'IN_TRANSIT',
  'in-transit-to-hub': 'IN_TRANSIT',
  'in-transit': 'IN_TRANSIT',
  'received-at-hub': 'IN_TRANSIT',
  'ready-for-dispatch': 'IN_TRANSIT',

  // Last mile.
  'dispatched-with-rider': 'OUT_FOR_DELIVERY',
  delivered: 'DELIVERED',

  // Up to 3 attempts are made, so a single failure is not a return yet.
  'on-field-failed-delivery': null,
  hold: null,
  redirected: null,

  // On the way back to us.
  'followup-for-return': 'RETURN_APPROVED',
  'confirmed-for-return': 'RETURN_APPROVED',
  'return-processed-from-hub': 'RETURN_APPROVED',
  'return-received-at-central-facility': 'RETURN_APPROVED',
  'out-for-return': 'RETURN_APPROVED',
  'on-field-failed-return': 'RETURN_APPROVED',
  'returned-to-vendor': 'RETURNED',

  // Needs a human: a claim, or a disposal we approved.
  'loss-and-damage': 'DISPUTED',
  dispose: 'DISPUTED',

  cancelled: 'CANCELLED',
}

/** What the buyer and seller see on the order timeline. */
const DESCRIPTION: Record<UpayaStatus, string> = {
  'unassigned-pickup': 'Booked with Upaya — waiting for a pickup rider',
  'assigned-pickup': 'A pickup rider has been assigned',
  'picked-up-by-rider': 'Collected by the Upaya rider',
  'failed-pickup': 'The rider could not collect the parcel — it will be retried',
  'inbound-at-warehouse': 'Received at the Upaya hub',
  'midmile-sortation': 'Sorted for the destination city',
  'prepared-for-transit': 'Packed for the journey to the destination city',
  'in-transit-to-hub': 'On the way to the destination hub',
  'in-transit': 'In transit between hubs',
  'received-at-hub': 'Arrived at the destination hub',
  'ready-for-dispatch': 'Ready to go out for delivery',
  'dispatched-with-rider': 'Out for delivery with a rider today',
  delivered: 'Delivered to the receiver',
  'on-field-failed-delivery': 'Delivery attempt failed — the rider will try again',
  hold: 'Delivery paused',
  redirected: 'Delivery address changed after dispatch',
  'followup-for-return': 'Marked for return after failed delivery attempts',
  'confirmed-for-return': 'Return to StudySwaps confirmed',
  'return-processed-from-hub': 'Return sent out from the hub',
  'return-received-at-central-facility': 'Return arrived at the central facility',
  'out-for-return': 'On the way back to StudySwaps',
  'on-field-failed-return': 'Return attempt failed — it will be retried',
  'returned-to-vendor': 'Returned to StudySwaps',
  'loss-and-damage': 'Parcel reported lost or damaged — a claim has been opened',
  dispose: 'Parcel disposed',
  cancelled: 'Cancelled before pickup',
}

export interface UpayaStatusInfo {
  /** The normalized value, whether or not we recognise it. */
  status: string
  /** false when Upaya has added a status since this was written. */
  known: boolean
  stage: UpayaStage
  /** No further updates arrive after a final status. */
  final: boolean
  rank: number
  /** The StudySwaps order status to move to, or null to only record a timeline event. */
  orderStatus: OrderStatus | null
  description: string
}

/**
 * Describe any Upaya status, known or not.
 *
 * An unknown status is deliberately inert: stage "transit", not final, rank 0 and orderStatus null, so
 * it is logged on the timeline and nothing else happens. That is what the docs ask for ("treat the
 * order as in progress, don't fail") and it means a new Upaya status can never cancel, deliver or
 * release money on an order by accident.
 */
export function classifyUpayaStatus(raw: unknown): UpayaStatusInfo {
  const status = normalizeUpayaStatus(raw)
  const known = Object.prototype.hasOwnProperty.call(RANK, status)
  if (!known) {
    return {
      status,
      known: false,
      stage: 'transit',
      final: false,
      rank: 0,
      orderStatus: null,
      description: status ? `Upaya update: ${status.replace(/-/g, ' ')}` : 'Upaya update',
    }
  }
  const s = status as UpayaStatus
  return {
    status: s,
    known: true,
    stage: STAGE[s],
    final: UPAYA_FINAL_STATUSES.includes(s),
    rank: RANK[s],
    orderStatus: ORDER_STATUS[s],
    description: DESCRIPTION[s],
  }
}

/* ------------------------------------------------------------------ *
 * Guarding our own order status
 * ------------------------------------------------------------------ */

/** Forward progress along the happy path. Anything missing here is off-path and handled separately. */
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

/**
 * Orders a courier update must never touch. Money has either been settled or reversed, or a human owns
 * the case — a late or duplicate webhook cannot reopen any of them.
 */
const LOCKED: readonly string[] = [
  'BUYER_CONFIRMED',
  'COMPLETED',
  'CANCELLED',
  'REFUNDED',
  'RETURNED',
  'DISPUTED',
]

/**
 * Escalations rather than progress: they can be applied even though their rank is lower, because
 * something went wrong and ops needs to see it.
 */
const ESCALATIONS: readonly OrderStatus[] = ['RETURN_APPROVED', 'RETURNED', 'DISPUTED', 'CANCELLED']

export type ApplyDecision =
  | { apply: true }
  | { apply: false; reason: 'same' | 'locked' | 'backwards' | 'no_mapping' }

/**
 * Should a courier-derived status actually be written to the order?
 *
 * Call this before every update driven by a webhook or by the reconcile job. It makes duplicate
 * deliveries of the same event harmless and out-of-order deliveries safe, which the Upaya docs say to
 * expect from both.
 */
export function shouldApplyOrderStatus(current: string, next: OrderStatus | null): ApplyDecision {
  if (!next) return { apply: false, reason: 'no_mapping' }
  if (current === next) return { apply: false, reason: 'same' }
  if (LOCKED.includes(current)) return { apply: false, reason: 'locked' }
  if (ESCALATIONS.includes(next)) return { apply: true }

  const from = ORDER_RANK[current]
  const to = ORDER_RANK[next]
  // An order sitting in a state we don't rank (RETURN_REQUESTED, RETURN_APPROVED) is already off the
  // happy path: leave it to ops rather than pushing it forward from a courier event.
  if (from === undefined || to === undefined) return { apply: false, reason: 'backwards' }
  return to > from ? { apply: true } : { apply: false, reason: 'backwards' }
}

/** True when a status means the parcel reached the buyer — the only trigger for releasing the seller's money. */
export const isUpayaDelivered = (raw: unknown) => normalizeUpayaStatus(raw) === 'delivered'
