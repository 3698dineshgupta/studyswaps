/**
 * StudySwaps money rules — the single source of truth for fees, delivery pricing
 * and payouts. Used by the checkout UI (to display), the orders API (to charge) and the
 * wallet code (to credit / release). The server ALWAYS recomputes; the UI only displays.
 *
 *  BUYER pays      items + delivery fee + platform fee                (eSewa only)
 *  SELLER earns    items − 5% commission                              (held, then withdrawable)
 *  PLATFORM keeps  delivery fee + platform fee + 5% commission
 */

/** Flat fee charged to the buyer on every order. */
export const PLATFORM_FEE = 20

/** Share of the item price deducted from the seller once the item is sold. */
export const SELLER_COMMISSION_RATE = 0.05

export const DELIVERY = {
  /** Charged for any delivery up to `baseKm`. */
  baseFee: 150,
  baseKm: 10,
  /** Added for every started kilometre beyond `baseKm`. */
  perExtraKm: 25,
  /** We don't deliver further than this. */
  maxKm: 100,
} as const

export const WITHDRAWAL = {
  method: 'ESEWA',
  minAmount: 100,
  maxAmount: 100_000,
  /** Days after delivery before an unconfirmed order's earnings become withdrawable. */
  releaseDays: 3,
  /** How long payouts take once requested (shown to sellers; set to match your finance process). */
  processingText: 'within 2 working days',
} as const

const round2 = (n: number) => Math.round(n * 100) / 100

/** Great-circle distance in km (straight line), rounded to 0.1 km. */
export function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 10) / 10
}

/** Rs 150 up to 10 km, then + Rs 25 for each started km beyond that. */
export function deliveryFeeForKm(km: number): number {
  if (km <= DELIVERY.baseKm) return DELIVERY.baseFee
  return DELIVERY.baseFee + DELIVERY.perExtraKm * Math.ceil(km - DELIVERY.baseKm)
}

export const commissionFor = (subtotal: number) => round2(subtotal * SELLER_COMMISSION_RATE)

/** Who the courier's charge falls on. Set per listing by the seller. */
export type DeliveryPaidBy = 'BUYER' | 'SELLER'

export interface OrderPricing {
  distanceKm: number
  subtotal: number
  /** The courier's charge for this parcel, whoever ends up paying it. */
  deliveryFee: number
  /** Who pays it. */
  deliveryPaidBy: DeliveryPaidBy
  /** The part of the delivery fee charged to the buyer: 0 when the seller is absorbing it. */
  buyerDeliveryFee: number
  /** The part the seller absorbs. 0 on a normal order. */
  sellerDeliveryCost: number
  platformFee: number
  /** What the buyer pays in total */
  total: number
  /** Deducted from the seller (5% of the item price) */
  commission: number
  /** What the seller receives (held until released) */
  sellerNet: number
}

/**
 * `deliveryFeeOverride` is the charge Upaya quoted for this address, which is what the buyer pays —
 * exact pass-through, no markup (see lib/upaya/rate.ts). The distance formula below is only used when
 * Upaya could not be reached, so an outage reproduces the old pricing instead of blocking the sale.
 */
export function priceOrder(
  subtotal: number,
  distanceKm: number,
  deliveryFeeOverride?: number,
  deliveryPaidBy: DeliveryPaidBy = 'BUYER',
): OrderPricing {
  const deliveryFee =
    typeof deliveryFeeOverride === 'number' && Number.isFinite(deliveryFeeOverride) && deliveryFeeOverride >= 0
      ? deliveryFeeOverride
      : deliveryFeeForKm(distanceKm)
  const commission = commissionFor(subtotal)

  const sellerPays = deliveryPaidBy === 'SELLER'
  const buyerDeliveryFee = sellerPays ? 0 : deliveryFee

  /**
   * A seller offering free delivery cannot end up owing us money.
   *
   * The seller commits to this when listing, before anyone knows the buyer's area or what the hub
   * will weigh, so the real charge can land above what the sale leaves them. Capping their
   * contribution at their own earnings means the platform absorbs the rest — rare, because the
   * listing form only offers the choice when the price comfortably covers a typical delivery, and
   * far better than a payout that reads as a debt.
   */
  const sellerDeliveryCost = sellerPays ? Math.min(deliveryFee, round2(subtotal - commission)) : 0

  return {
    distanceKm,
    subtotal: round2(subtotal),
    deliveryFee,
    deliveryPaidBy,
    buyerDeliveryFee,
    sellerDeliveryCost: round2(sellerDeliveryCost),
    platformFee: PLATFORM_FEE,
    total: round2(subtotal + buyerDeliveryFee + PLATFORM_FEE),
    commission,
    sellerNet: Math.max(0, round2(subtotal - commission - sellerDeliveryCost)),
  }
}

/**
 * Can this seller afford to offer free delivery on this listing?
 *
 * The guard is what keeps the cap above from ever mattering: a Rs 200 item cannot absorb a Rs 180
 * courier charge and leave the seller anything worth having. Requiring the earnings to cover roughly
 * twice a typical delivery keeps the offer to items where it is a real discount rather than a
 * donation, and leaves headroom for a heavier-than-expected parcel.
 */
export const FREE_DELIVERY_MIN_MARGIN = 2

// `number`, not the inferred literal: DELIVERY is `as const`, so the default would otherwise narrow
// the parameter to 150 and reject every other fee a caller passes.
export function canOfferFreeDelivery(price: number, typicalDeliveryFee: number = DELIVERY.baseFee): boolean {
  const net = round2(price - commissionFor(price))
  return net >= typicalDeliveryFee * FREE_DELIVERY_MIN_MARGIN
}

/** Rough centres of the cities we launched in — used only when a listing has no exact coordinates. */
export const CITY_CENTROIDS: Record<string, { lat: number; lon: number }> = {
  kathmandu: { lat: 27.7172, lon: 85.324 },
  lalitpur: { lat: 27.6588, lon: 85.3247 },
  bhaktapur: { lat: 27.671, lon: 85.4298 },
  butwal: { lat: 27.7006, lon: 83.4483 },
}

export function centroidFor(locationText?: string | null): { lat: number; lon: number; estimated: true } {
  const text = (locationText ?? '').toLowerCase()
  const hit = Object.entries(CITY_CENTROIDS).find(([city]) => text.includes(city))
  return { ...(hit ? hit[1] : CITY_CENTROIDS.kathmandu), estimated: true }
}
