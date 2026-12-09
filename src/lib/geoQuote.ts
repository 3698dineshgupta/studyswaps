/**
 * Where an item ships from, and what an order costs to a given address. Server-side.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { centroidFor, haversineKm, priceOrder, DELIVERY, type DeliveryPaidBy, type OrderPricing } from '@/lib/pricing'
import { deliveryFeeFor, type DeliveryRate } from '@/lib/upaya/rate'

export interface Origin { lat: number; lon: number; estimated: boolean; address?: string | null }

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

export type QuoteResult =
  | { ok: true; pricing: OrderPricing; estimated: boolean; rate?: DeliveryRate }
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
