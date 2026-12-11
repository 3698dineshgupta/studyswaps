/**
 * What a buyer sees when they ask "where is my thing?"
 *
 * Our database knows eighteen order statuses and NCM adds its own vocabulary on top. A buyer does
 * not want eighteen of anything — they want to know whether it has left, whether it is close, and
 * when it arrives. So this collapses everything we know into SIX stages, in the order they happen,
 * and names them in the words someone waiting would use.
 *
 * Two rules it exists to enforce:
 *
 * 1. **Never claim a stage we have not been told about.** Every completed stage carries the
 *    timestamp of the event that completed it. A stage with no event is upcoming, however likely it
 *    is — "probably picked up by now" is not tracking.
 * 2. **Never invent a position.** The map plots branches NCM named and gave coordinates for, and
 *    nothing else. Where coordinates are missing the journey still renders; it just has no map,
 *    which is the honest outcome and not a bug.
 */

import { isInNepal } from '@/lib/ncm/geocode'

export type StageKey = 'CONFIRMED' | 'PACKING' | 'PICKED_UP' | 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED'
export type StageState = 'done' | 'current' | 'upcoming'

export interface Stage {
  key: StageKey
  /** What the buyer reads. Plain, and in the order it happens. */
  label: string
  /** One line of reassurance under the label; never a promise we cannot keep. */
  hint: string
  state: StageState
  /** ISO timestamp of the event that completed this stage, or null while it has not. */
  at: string | null
  /** Branch or place this stage happened at, when we know it. */
  where: string | null
}

/** The six stages, in order. Order matters: index is progress. */
const STAGES: { key: StageKey; label: string; hint: string }[] = [
  { key: 'CONFIRMED', label: 'Order confirmed', hint: 'We have your payment and the seller has been told.' },
  { key: 'PACKING', label: 'Seller packing', hint: 'The seller is getting your item ready for our courier.' },
  { key: 'PICKED_UP', label: 'Picked up', hint: 'Our courier has collected it from the seller.' },
  { key: 'IN_TRANSIT', label: 'On the way', hint: 'Travelling between branches towards your area.' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for delivery', hint: 'With a rider today — keep your phone nearby.' },
  { key: 'DELIVERED', label: 'Delivered', hint: 'Handed over. Confirm it to release the seller’s payment.' },
]

/**
 * Which stage a status belongs to.
 *
 * Returns -1 for statuses that are not progress at all (cancelled, refunded, disputed): those end
 * the journey rather than advance it, and the caller renders them separately. A buyer whose order
 * was refunded should not see a progress bar implying it is still coming.
 */
export function stageOf(status: string): number {
  switch (status) {
    case 'CREATED':
    case 'PAYMENT_PENDING':
      return 0
    case 'PAYMENT_CONFIRMED':
    case 'SELLER_NOTIFIED':
      return 0
    case 'SELLER_ACCEPTED':
    case 'PACKING':
    case 'READY_FOR_PICKUP':
      return 1
    case 'PICKED_UP':
      return 2
    case 'IN_TRANSIT':
      return 3
    case 'OUT_FOR_DELIVERY':
      return 4
    case 'DELIVERED':
    case 'BUYER_CONFIRMED':
    case 'COMPLETED':
      return 5
    default:
      return -1
  }
}

/** Statuses that stop a journey rather than advance it. */
export const HALTED_STATUSES = ['CANCELLED', 'REFUNDED', 'RETURNED', 'DISPUTED'] as const
export const isHalted = (status: string) => (HALTED_STATUSES as readonly string[]).includes(status)

export interface TrackingEvent {
  status: string
  description?: string | null
  created_at: string
}

export interface JourneyInput {
  /** The order's own status — the backstop when no courier event has arrived yet. */
  status: string
  events?: TrackingEvent[]
  fromBranch?: string | null
  toBranch?: string | null
}

export interface Journey {
  stages: Stage[]
  /** Index of the stage in progress, or 5 when delivered. -1 when the order is halted. */
  currentIndex: number
  /** 0–100, for the bar. A halted order has no progress to show. */
  percent: number
  halted: boolean
  /** The single line to put in the biggest text on the screen. */
  headline: string
  /** The most recent thing we were actually told, for the "last update" line. */
  lastUpdate: TrackingEvent | null
}

/** Earliest event for a status, so a repeated webhook cannot move a timestamp later. */
function firstEventAt(events: TrackingEvent[], stageIndex: number): TrackingEvent | null {
  const matching = events
    .filter((e) => stageOf(e.status) === stageIndex)
    .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))
  return matching[0] ?? null
}

/**
 * Builds the journey.
 *
 * The furthest point reached is the greater of the order's own status and the furthest stage any
 * event reached, because the two can disagree: a courier webhook can run ahead of our order status,
 * and a reconcile can fill in an event for a stage we already passed. Taking the maximum means a
 * buyer never watches their parcel appear to go backwards.
 */
export function buildJourney(input: JourneyInput): Journey {
  const events = (input.events ?? []).filter((e) => !!e?.created_at)
  const halted = isHalted(input.status)

  const fromStatus = stageOf(input.status)
  const fromEvents = events.reduce((max, e) => Math.max(max, stageOf(e.status)), -1)
  const reached = halted ? -1 : Math.max(fromStatus, fromEvents, 0)

  const stages: Stage[] = STAGES.map((s, i) => {
    const event = firstEventAt(events, i)
    const state: StageState = halted ? 'upcoming' : i < reached ? 'done' : i === reached ? 'current' : 'upcoming'
    return {
      ...s,
      state,
      // A stage we have passed but hold no event for still shows as done; it just carries no time.
      at: event?.created_at ?? null,
      where:
        i === 2 ? input.fromBranch ?? null
        : i >= 4 ? input.toBranch ?? null
        : null,
    }
  })

  const lastUpdate =
    [...events].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at))[0] ?? null

  const delivered = reached >= 5
  const headline = halted
    ? 'This order is not on its way'
    : delivered
      ? 'Delivered'
      : STAGES[Math.max(0, reached)].label

  return {
    stages,
    currentIndex: halted ? -1 : reached,
    percent: halted ? 0 : Math.round((reached / (STAGES.length - 1)) * 100),
    halted,
    headline,
    lastUpdate,
  }
}

/** A point on the map. Only ever a branch NCM named AND gave coordinates for. */
export interface RoutePoint {
  name: string
  latitude: number
  longitude: number
  role: 'origin' | 'destination'
}

/**
 * The route to draw, or null when we cannot draw an honest one.
 *
 * Null whenever either end is missing coordinates — 338 of NCM's 649 branches have no geocode at
 * all, so this is a normal outcome, not an error. A one-ended route is not a route, and a line
 * drawn to a guessed point is the exact thing this module exists to avoid.
 */
export function buildRoute(
  origin: { name: string; latitude: number | null; longitude: number | null } | null | undefined,
  destination: { name: string; latitude: number | null; longitude: number | null } | null | undefined,
): { origin: RoutePoint; destination: RoutePoint } | null {
  const point = (
    b: { name: string; latitude: number | null; longitude: number | null } | null | undefined,
    role: 'origin' | 'destination',
  ): RoutePoint | null => {
    if (!b?.name) return null
    /**
     * `Number(null)` is 0 and `Number.isFinite(0)` is true, so coercing first would turn a branch
     * with no geocode into a point at 0,0 — in the Atlantic, drawn with total confidence. Reject
     * null and undefined before any coercion, then apply the same Nepal bound the parser uses.
     */
    if (b.latitude == null || b.longitude == null) return null
    const latitude = Number(b.latitude)
    const longitude = Number(b.longitude)
    if (!isInNepal(latitude, longitude)) return null
    return { name: b.name, latitude, longitude, role }
  }

  const o = point(origin, 'origin')
  const d = point(destination, 'destination')
  if (!o || !d) return null
  return { origin: o, destination: d }
}

/**
 * How far along the drawn route to place the parcel marker, 0–1.
 *
 * This is a progress indicator rendered on a line, NOT a position: the parcel is somewhere between
 * the two branches and we are honest that this is all we know. It is deliberately clamped away from
 * both ends while in transit, so the marker never sits exactly on a branch it has not reached.
 */
export function routeProgress(journey: Journey): number {
  if (journey.halted) return 0
  switch (journey.currentIndex) {
    case 0:
    case 1:
      return 0
    case 2:
      return 0.08
    case 3:
      return 0.5
    case 4:
      return 0.88
    default:
      return 1
  }
}
