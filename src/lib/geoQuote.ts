/**
 * Where an item ships from, and what an order costs to a given address. Server-side.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { centroidFor, haversineKm, priceOrder, DELIVERY, type DeliveryPaidBy, type OrderPricing } from '@/lib/pricing'
import { deliveryFeeFor } from '@/lib/upaya/rate'
import { deliveryFeeFor as ncmDeliveryFeeFor } from '@/lib/ncm/rate'

export interface Origin { lat: number; lon: number; estimated: boolean; address?: string | null }

export interface Destination { lat: number; lon: number; estimated: boolean }

/**
 * Where the parcel is going, from the branch the buyer picked.
 *
 * This exists because both callers used to reach for `centroidFor(product.location)` when the buyer
 * had not dropped a map pin — the SELLER's town. Origin and destination were then the same place, so
 * a Butwal-to-Kathmandu order measured about two kilometres, the service-area cap compared a seller
 * against themselves, and the fallback price came out at the minimum fare for a 230 km journey.
 *
 * NCM gives every branch a geocode. Where we have it the destination is exact; where we do not —
 * migration 021 not yet run, or NCM gave none for that branch — the branch's district is still a far
 * better guess than the seller's own doorstep.
 */
/**
 * A branch's geocode, or nothing.
 *
 * Not `Number.isFinite(Number(v))`: `Number(null)` is 0 and 0 is finite, so a branch NCM gave no
 * geocode for — the column is nullable precisely because some have none — would be placed at 0°, 0°
 * in the Gulf of Guinea, about 5,000 km from Nepal. Every such order would then be quoted as if it
 * were crossing an ocean.
 */
function pointFrom(lat: unknown, lon: unknown): { lat: number; lon: number } | null {
  if (lat === null || lat === undefined || lon === null || lon === undefined) return null
  const a = Number(lat)
  const b = Number(lon)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  // Nepal's bounding box. A geocode outside it is a bad row, not a destination.
  if (a < 26 || a > 31 || b < 80 || b > 89) return null
  return { lat: a, lon: b }
}

export async function destinationFor(admin: SupabaseClient, branchName: string): Promise<Destination> {
  const name = String(branchName ?? '').trim()
  if (!name) return { ...centroidFor(null), estimated: true }

  // 42703 = the coordinate columns are not there yet. Ask again without them rather than losing the
  // district too, which is the whole point of the second-best answer.
  let district: string | null = null
  const located = await admin.from('ncm_branches').select('latitude, longitude, district').ilike('name', name).maybeSingle()
  if (located.error && (located.error as { code?: string }).code === '42703') {
    const plain = await admin.from('ncm_branches').select('district').ilike('name', name).maybeSingle()
    district = (plain.data as { district?: string | null } | null)?.district ?? null
  } else {
    const row = located.data as { latitude?: number | null; longitude?: number | null; district?: string | null } | null
    const point = pointFrom(row?.latitude, row?.longitude)
    if (point) return { ...point, estimated: false }
    district = row?.district ?? null
  }

  // Either half may name a place we know; the branch name usually is the town.
  const c = centroidFor(`${district ?? ''} ${name}`)
  return { lat: c.lat, lon: c.lon, estimated: true }
}

/**
 * Coordinates of the seller's item. Uses the exact point the seller saved when listing; if the
 * listing has none (older listings), falls back to the centre of its city and flags it as estimated.
 */
export async function getOrigin(admin: SupabaseClient, productId: string, locationText?: string | null): Promise<Origin> {
  // Private table (migration 006). If it isn't there yet, or the listing has no row, use the city estimate.
  const { data, error } = await admin.from('product_pickups').select('latitude, longitude, address').eq('product_id', productId).maybeSingle()
  if (!error && data) return { lat: Number(data.latitude), lon: Number(data.longitude), estimated: false, address: data.address }
  const c = centroidFor(locationText)
  return { lat: c.lat, lon: c.lon, estimated: true }
}

/**
 * What priced the delivery, in terms the order record uses.
 *
 * Deliberately courier-agnostic: `source` names which courier quoted it, or 'fallback' when none
 * could be reached and our own distance formula stood in. Keeping one shape here means the order
 * route and the checkout display did not have to change when the courier did.
 */
export interface QuotedRate {
  fee: number
  source: 'ncm' | 'upaya' | 'fallback'
  /** The courier's figure before rounding. Absent on a fallback. */
  quoted?: number
  reason?: string
}

export type QuoteResult =
  | { ok: true; pricing: OrderPricing; estimated: boolean; rate?: QuotedRate }
  | { ok: false; error: string }

export function quoteFor(subtotal: number, origin: Origin, dest: { lat: number; lon: number }): QuoteResult {
  const km = haversineKm(origin, dest)
  if (km > DELIVERY.maxKm) {
    return { ok: false, error: `That address is ${km} km away. We currently deliver up to ${DELIVERY.maxKm} km.` }
  }
  return { ok: true, pricing: priceOrder(subtotal, km), estimated: origin.estimated }
}

/**
 * The same quote, priced by Upaya.
 *
 * The buyer pays Upaya's `totalDeliveryCharge` exactly. `dest` is still used, but only for the
 * distance shown on screen and as the input to the fallback formula if Upaya cannot be reached.
 *
 * The distance cap still applies: it is our own service-area promise, independent of whether Upaya
 * would carry the parcel further.
 */
export async function quoteWithUpaya(
  admin: SupabaseClient,
  input: {
    subtotal: number
    origin: Origin
    dest: { lat: number; lon: number }
    areaId: number
    weightKg: number
    /** Set from the listing. 'SELLER' means the buyer is charged nothing for delivery. */
    deliveryPaidBy?: DeliveryPaidBy
  },
): Promise<QuoteResult> {
  const km = haversineKm(input.origin, input.dest)
  if (km > DELIVERY.maxKm) {
    return { ok: false, error: `That address is ${km} km away. We currently deliver up to ${DELIVERY.maxKm} km.` }
  }

  const rate = await deliveryFeeFor(admin, { areaId: input.areaId, weightKg: input.weightKg, fallbackKm: km })
  return {
    ok: true,
    pricing: priceOrder(input.subtotal, km, rate.fee, input.deliveryPaidBy ?? 'BUYER'),
    estimated: input.origin.estimated,
    rate,
  }
}

/**
 * The same quote, priced by NCM.
 *
 * NCM charges branch to branch and never sees a coordinate, so `dest` is used only for the distance
 * shown on screen and as the input to the fallback formula when NCM cannot be reached. The distance
 * cap still applies: it is our own service-area promise, not the courier's reach.
 */
export async function quoteWithNcm(
  admin: SupabaseClient,
  input: {
    subtotal: number
    origin: Origin
    dest: Destination
    fromBranch: string
    toBranch: string
    deliveryPaidBy?: DeliveryPaidBy
  },
): Promise<QuoteResult> {
  const km = haversineKm(input.origin, input.dest)

  const rate = await ncmDeliveryFeeFor(admin, {
    fromBranch: input.fromBranch,
    toBranch: input.toBranch,
    fallbackKm: km,
  })

  /**
   * The distance cap guards the fallback, not NCM.
   *
   * NCM prices branch to branch across the country: if it quoted this route it carries it, and a
   * straight-line cap of ours has no business refusing a parcel the courier has already priced —
   * the two launch cities are about 230 km apart, so a 100 km cap would refuse every order between
   * them. Where NCM could not be reached we are pricing by distance alone, and beyond the cap that
   * number has nothing behind it, so refusing is the honest answer.
   */
  if (rate.source === 'fallback' && km > DELIVERY.maxKm) {
    return {
      ok: false,
      error: `We could not get a courier price for that route just now, and at about ${km} km it is beyond the ${DELIVERY.maxKm} km we can price ourselves. Please try again shortly.`,
    }
  }

  return {
    ok: true,
    pricing: priceOrder(input.subtotal, km, rate.fee, input.deliveryPaidBy ?? 'BUYER'),
    estimated: input.origin.estimated || input.dest.estimated,
    rate: { fee: rate.fee, source: rate.source, quoted: rate.quoted, reason: rate.reason },
  }
}
