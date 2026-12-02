/**
 * The delivery charge, from Upaya.
 *
 * The buyer pays exactly what Upaya quotes — no markup. That makes two things load-bearing:
 *
 *   The quote must be cheap to obtain. /order-rates spends one of 100 requests per minute, and a buyer
 *   re-pricing a cart would otherwise burn one per keystroke. Quotes are cached in `upaya_rate_cache`
 *   by destination and weight band, shared across every server instance.
 *
 *   A failure must not stop a sale. If Upaya cannot be reached the old distance formula prices the
 *   order and the order records `delivery_rate_source = 'fallback'`, because such an order may have
 *   been quoted below what Upaya later bills us. That is a margin question for ops, not a silent
 *   difference — hence the column, the index on it, and the Telegram alert.
 *
 * Two things worth remembering about the number itself:
 *   - "The rate is an estimate. The final charge uses the weight measured at our hub", and
 *     "the charge uses the higher of actual and volumetric weight". A quote is not a guarantee.
 *   - /order-rates takes `location_id`, the destination LOCATION — not the area id. The area's
 *     location is read from our own `upaya_areas` cache, never accepted from a browser.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { deliveryFeeForKm } from '@/lib/pricing'
import { TelegramService } from '@/lib/telegram/service'
import { isUpayaConfigured, upayaServiceTypeId } from './client'
import { getRate } from './service'

/** How long a cached quote is trusted. Upaya rates change rarely; a day is well inside that. */
const CACHE_HOURS = 24

/**
 * Weight rounded UP to the next half kilo, expressed in half-kilos.
 *
 * Banding is what makes the cache useful: every parcel between 0.6kg and 1.0kg shares one quote.
 * Rounding up rather than to-nearest means a band never under-quotes the weight inside it.
 */
export function weightBand(weightKg: number): number {
  const kg = Number.isFinite(weightKg) && weightKg > 0 ? weightKg : 1
  return Math.max(1, Math.ceil(kg * 2))
}

export const bandToKg = (band: number) => band / 2

export interface DeliveryRate {
  /** What to charge the buyer, in NPR. */
  fee: number
  /** 'upaya' = quoted by /order-rates. 'fallback' = Upaya unreachable, priced by our own formula. */
  source: 'upaya' | 'fallback'
  /** Upaya's totalDeliveryCharge exactly as quoted, before rounding. Absent on a fallback. */
  quoted?: number
  /** What Upaya would charge to bring the parcel back, if the buyer refuses it. */
  returnCharge?: number
  /** The weight Upaya priced against. */
  targetWeight?: number
  locationId?: number
  /** Set when the fallback was used, so a caller can surface why. */
  reason?: string
}

/** Charges are whole rupees to the buyer; round up so we never under-collect by a paisa. */
const toRupees = (n: number) => Math.ceil(Number(n) * 100) / 100

/**
 * Price one delivery to a chosen Upaya area.
 *
 * `fallbackKm` is the straight-line distance from the seller, used only if Upaya cannot be reached —
 * so an outage reproduces today's pricing rather than inventing something.
 */
export async function deliveryFeeFor(
  admin: SupabaseClient,
  input: { areaId: number; weightKg: number; fallbackKm: number },
): Promise<DeliveryRate> {
  const fallback = (reason: string): DeliveryRate => ({
    fee: deliveryFeeForKm(input.fallbackKm),
    source: 'fallback',
    reason,
  })

  if (!isUpayaConfigured()) return fallback('Upaya is not configured')

  // The area decides the destination location. Read from our cache, so a browser cannot nominate a
  // cheaper location than the one it is actually sending a parcel to.
  const { data: area } = await admin
    .from('upaya_areas')
    .select('location_id')
    .eq('area_id', input.areaId)
    .maybeSingle()

  const locationId = Number(area?.location_id)
  if (!Number.isFinite(locationId)) {
    return fallback(`Area ${input.areaId} is not in our Upaya area cache`)
  }

  const band = weightBand(input.weightKg)
  const serviceTypeId = upayaServiceTypeId()

  // A quote someone else already paid for.
  const { data: hit } = await admin
    .from('upaya_rate_cache')
    .select('delivery_charge, return_charge, target_weight, fetched_at')
    .eq('location_id', locationId)
    .eq('weight_band', band)
    .eq('service_type_id', serviceTypeId)
    .eq('order_type', 'delivery_order')
    .maybeSingle()

  const fresh = hit?.fetched_at && Date.now() - new Date(hit.fetched_at).getTime() < CACHE_HOURS * 3_600_000
  if (fresh && hit) {
    return {
      fee: toRupees(hit.delivery_charge),
      source: 'upaya',
      quoted: Number(hit.delivery_charge),
      returnCharge: hit.return_charge == null ? undefined : Number(hit.return_charge),
      targetWeight: hit.target_weight == null ? undefined : Number(hit.target_weight),
      locationId,
    }
  }

  try {
    const rate = await getRate({ location_id: locationId, initial_weight: bandToKg(band) })
    const charge = Number(rate.totalDeliveryCharge)
    // A zero or missing charge is not a free delivery, it is an answer we do not understand.
    if (!Number.isFinite(charge) || charge <= 0) {
      return fallback(`Upaya returned no usable delivery charge for location ${locationId}`)
    }

    await admin.from('upaya_rate_cache').upsert(
      {
        location_id: locationId,
        weight_band: band,
        service_type_id: serviceTypeId,
        order_type: 'delivery_order',
        delivery_charge: charge,
        return_charge: Number.isFinite(Number(rate.totalReturnCharge)) ? Number(rate.totalReturnCharge) : null,
        target_weight: Number.isFinite(Number(rate.targetWeight)) ? Number(rate.targetWeight) : null,
        fetched_at: new Date().toISOString(),
      },
      { onConflict: 'location_id,weight_band,service_type_id,order_type' },
    )

    return {
      fee: toRupees(charge),
      source: 'upaya',
      quoted: charge,
      returnCharge: Number.isFinite(Number(rate.totalReturnCharge)) ? Number(rate.totalReturnCharge) : undefined,
      targetWeight: Number.isFinite(Number(rate.targetWeight)) ? Number(rate.targetWeight) : undefined,
      locationId,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown'

    // A stale quote beats our own formula: it is still Upaya's real price, just older.
    if (hit) {
      console.warn(`[Upaya] rate call failed, using a stale cached quote: ${message}`)
      return {
        fee: toRupees(hit.delivery_charge),
        source: 'upaya',
        quoted: Number(hit.delivery_charge),
        locationId,
        reason: 'stale cached quote (Upaya unreachable)',
      }
    }

    TelegramService.sendAdminNotification(
      `UPAYA: rate unavailable\nLocation: ${locationId}\nWeight band: ${bandToKg(band)}kg\n${message}\nThis order was priced by our own distance formula instead — check the margin on it.`,
    ).catch(() => {})

    return fallback(`Upaya rate unavailable: ${message}`)
  }
}
