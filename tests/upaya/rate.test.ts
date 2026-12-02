/**
 * The delivery charge.
 *
 * The buyer pays exactly what Upaya quotes, so this module decides real money on every order. Two
 * rules matter most and are tested as rules:
 *
 *   A sale must never be blocked by Upaya being down — the old distance formula prices the order and
 *   the result is LABELLED 'fallback', because such an order may have been quoted below what Upaya
 *   later bills us and ops has to be able to find it.
 *
 *   The destination is never taken from the browser. A client sends an area id; the location that
 *   area prices against is read from our own cache, so nobody can nominate a cheaper destination than
 *   the one their parcel is actually going to.
 */
const getRate = jest.fn()

jest.mock('@/lib/upaya/service', () => ({ getRate: (...a: unknown[]) => getRate(...a) }))
jest.mock('@/lib/telegram/service', () => ({ TelegramService: { sendAdminNotification: async () => undefined } }))

import { deliveryFeeFor, weightBand, bandToKg } from '@/lib/upaya/rate'
import { deliveryFeeForKm } from '@/lib/pricing'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, unknown> | null

/** Minimal Supabase stand-in: one area row, one optional cached rate row, and a recorded upsert. */
function db(opts: { area?: Row; cached?: Row } = {}) {
  const upserts: any[] = []
  const client = {
    upserts,
    from(table: string) {
      if (table === 'upaya_areas') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.area ?? null }) }) }) }
      }
      if (table === 'upaya_rate_cache') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: opts.cached ?? null }),
        }
        return {
          ...chain,
          upsert: async (row: any) => {
            upserts.push(row)
            return { error: null }
          },
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
  }
  return client as any
}

const AREA = { location_id: 603 }

describe('weightBand', () => {
  it('rounds UP to the next half kilo, so a band never under-quotes the weight in it', () => {
    expect(weightBand(0.1)).toBe(1) // 0.5kg
    expect(weightBand(0.5)).toBe(1)
    expect(weightBand(0.6)).toBe(2) // 1.0kg
    expect(weightBand(1)).toBe(2)
    expect(weightBand(2.2)).toBe(5) // 2.5kg
    expect(bandToKg(weightBand(2.2))).toBe(2.5)
  })

  it('turns nonsense input into a usable weight, because Upaya requires one above zero', () => {
    // An unknown weight defaults to 1kg (band 2), matching estimateWeightKg's own default. Defaulting
    // to the smallest band instead would quietly under-quote every parcel with a missing weight.
    for (const bad of [0, -3, NaN, Infinity]) {
      expect(bandToKg(weightBand(bad))).toBe(1)
    }
  })
})

describe('deliveryFeeFor', () => {
  const saved = process.env.UPAYA_API_KEY

  beforeEach(() => {
    process.env.UPAYA_API_KEY = 'k'.repeat(32)
    getRate.mockReset()
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    if (saved === undefined) delete process.env.UPAYA_API_KEY
    else process.env.UPAYA_API_KEY = saved
    jest.restoreAllMocks()
  })

  it('charges exactly what Upaya quoted — no markup', async () => {
    getRate.mockResolvedValue({ totalDeliveryCharge: 150, totalReturnCharge: 75, targetWeight: 1 })

    const rate = await deliveryFeeFor(db({ area: AREA }), { areaId: 9118, weightKg: 0.8, fallbackKm: 6 })

    expect(rate.source).toBe('upaya')
    expect(rate.fee).toBe(150)
    expect(rate.quoted).toBe(150)
    expect(rate.returnCharge).toBe(75)
  })

  it('asks Upaya for the DESTINATION LOCATION, not the area id', async () => {
    getRate.mockResolvedValue({ totalDeliveryCharge: 150 })

    await deliveryFeeFor(db({ area: AREA }), { areaId: 9118, weightKg: 1, fallbackKm: 5 })

    // /order-rates documents location_id as the destination location — passing an area id there
    // would price the wrong place entirely.
    expect(getRate).toHaveBeenCalledWith({ location_id: 603, initial_weight: 1 })
  })

  it('caches the quote so a cart re-price does not spend a request per keystroke', async () => {
    getRate.mockResolvedValue({ totalDeliveryCharge: 150, targetWeight: 1 })
    const client = db({ area: AREA })

    await deliveryFeeFor(client, { areaId: 9118, weightKg: 0.8, fallbackKm: 6 })

    expect(client.upserts).toHaveLength(1)
    expect(client.upserts[0]).toMatchObject({ location_id: 603, weight_band: 2, delivery_charge: 150 })
  })

  it('reuses a fresh cached quote without calling Upaya at all', async () => {
    const client = db({
      area: AREA,
      cached: { delivery_charge: 140, return_charge: 70, target_weight: 1, fetched_at: new Date().toISOString() },
    })

    const rate = await deliveryFeeFor(client, { areaId: 9118, weightKg: 1, fallbackKm: 6 })

    expect(getRate).not.toHaveBeenCalled()
    expect(rate).toMatchObject({ source: 'upaya', fee: 140 })
  })

  it('refetches once a cached quote is older than a day', async () => {
    getRate.mockResolvedValue({ totalDeliveryCharge: 165 })
    const old = new Date(Date.now() - 25 * 3_600_000).toISOString()

    const rate = await deliveryFeeFor(db({ area: AREA, cached: { delivery_charge: 140, fetched_at: old } }), {
      areaId: 9118,
      weightKg: 1,
      fallbackKm: 6,
    })

    expect(getRate).toHaveBeenCalled()
    expect(rate.fee).toBe(165)
  })

  describe('when Upaya cannot be reached', () => {
    it('falls back to our own formula and SAYS SO', async () => {
      getRate.mockRejectedValue(new Error('socket hang up'))

      const rate = await deliveryFeeFor(db({ area: AREA }), { areaId: 9118, weightKg: 1, fallbackKm: 12 })

      // The sale completes; the order is labelled so ops can review the margin on it.
      expect(rate.source).toBe('fallback')
      expect(rate.fee).toBe(deliveryFeeForKm(12))
      expect(rate.reason).toContain('socket hang up')
      expect(rate.quoted).toBeUndefined()
    })

    it('prefers a stale Upaya quote over our own formula', async () => {
      getRate.mockRejectedValue(new Error('timeout'))
      const old = new Date(Date.now() - 48 * 3_600_000).toISOString()

      const rate = await deliveryFeeFor(db({ area: AREA, cached: { delivery_charge: 140, fetched_at: old } }), {
        areaId: 9118,
        weightKg: 1,
        fallbackKm: 12,
      })

      // An old real price is still Upaya's price; our formula is a guess at it.
      expect(rate.source).toBe('upaya')
      expect(rate.fee).toBe(140)
      expect(rate.reason).toContain('stale')
    })

    it('treats a zero or missing charge as an answer it does not understand', async () => {
      for (const bad of [{ totalDeliveryCharge: 0 }, { totalDeliveryCharge: null }, {}]) {
        getRate.mockResolvedValue(bad)
        const rate = await deliveryFeeFor(db({ area: AREA }), { areaId: 9118, weightKg: 1, fallbackKm: 8 })
        // Never a free delivery just because a field was blank.
        expect(rate.source).toBe('fallback')
        expect(rate.fee).toBe(deliveryFeeForKm(8))
      }
    })
  })

  it('falls back when the area is not one we have cached', async () => {
    const rate = await deliveryFeeFor(db({ area: null }), { areaId: 999999, weightKg: 1, fallbackKm: 9 })

    expect(getRate).not.toHaveBeenCalled()
    expect(rate.source).toBe('fallback')
    expect(rate.reason).toContain('999999')
  })

  it('falls back when Upaya is not configured, without calling anything', async () => {
    delete process.env.UPAYA_API_KEY

    const rate = await deliveryFeeFor(db({ area: AREA }), { areaId: 9118, weightKg: 1, fallbackKm: 4 })

    expect(getRate).not.toHaveBeenCalled()
    expect(rate).toMatchObject({ source: 'fallback', fee: deliveryFeeForKm(4) })
  })
})
