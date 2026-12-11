/**
 * What a rider is told when collecting from a seller.
 *
 * A branch does not locate anyone — it is the depot. In ticket mode the only thing standing between
 * a rider and a seller's door is the text of the Pickup ticket, so what goes in it matters.
 *
 * The rule these tests exist for: product_pickups holds coordinates that are EITHER a pin the seller
 * dropped OR the centre of their city, and only has_exact_pin says which. A map link built from a
 * centroid is worse than no link, because a rider trusts it and drives to the middle of Butwal.
 */
import { clip, toNcmReference, toNepaliMobile, buildCreateOrder } from '@/lib/ncm/service'

/** Mirrors the message resolveSellerPickup composes, so the rule can be tested without a database. */
function pickupAddress(pin: {
  address?: string
  landmark?: string
  latitude?: number
  longitude?: number
  has_exact_pin?: boolean
}): string {
  const mapLink =
    pin.has_exact_pin && Number.isFinite(Number(pin.latitude)) && Number.isFinite(Number(pin.longitude))
      ? `https://maps.google.com/?q=${Number(pin.latitude).toFixed(6)},${Number(pin.longitude).toFixed(6)}`
      : ''
  return [pin.address ?? '', pin.landmark ? `near ${pin.landmark}` : '', mapLink].filter(Boolean).join(', ').trim()
}

describe('what the rider is given', () => {
  const dropped = { address: 'House 23, Ward 10', landmark: 'blue gate', latitude: 27.700769, longitude: 85.30014, has_exact_pin: true }

  it('includes a map link when the seller dropped a pin', () => {
    const text = pickupAddress(dropped)
    expect(text).toContain('House 23, Ward 10')
    expect(text).toContain('near blue gate')
    expect(text).toContain('https://maps.google.com/?q=27.700769,85.300140')
  })

  it('NEVER includes one when the coordinates are a city centroid', () => {
    // Same columns, same plausible numbers — only has_exact_pin differs. A rider following a link to
    // the middle of Butwal is worse off than one reading a street and a landmark.
    const centroid = { ...dropped, has_exact_pin: false }
    expect(pickupAddress(centroid)).not.toContain('maps.google.com')
    expect(pickupAddress(centroid)).toContain('House 23, Ward 10')
  })

  it('omits the link when a pin is claimed but the numbers are unusable', () => {
    expect(pickupAddress({ ...dropped, latitude: NaN })).not.toContain('maps.google.com')
    expect(pickupAddress({ ...dropped, longitude: undefined })).not.toContain('maps.google.com')
  })

  it('still gives something useful with no pin at all', () => {
    expect(pickupAddress({ address: 'House 23', landmark: 'blue gate' })).toBe('House 23, near blue gate')
  })

  it('fits inside NCM\'s 500-character ticket message', () => {
    const long = pickupAddress({ ...dropped, address: 'A'.repeat(400), landmark: 'L'.repeat(400) })
    // service.ts clips the address to 320, leaving room for the phone and packet count.
    expect(clip(long, 320).length).toBeLessThanOrEqual(320)
  })
})

describe('field preparation for NCM', () => {
  it('accepts the Nepali mobiles buyers actually type', () => {
    expect(toNepaliMobile('+977 98-1234-5678')).toBe('9812345678')
    expect(toNepaliMobile('09812345678')).toBe('9812345678')
    expect(toNepaliMobile('014412345')).toBeNull()
  })

  it('keeps our reference stable and searchable', () => {
    expect(toNcmReference('SM-2026-000123')).toBe('SM-2026-000123')
    expect(toNcmReference('SM 2026/000123')).toBe('SM-2026-000123')
  })
})

describe('buildCreateOrder', () => {
  const base = {
    orderNumber: 'SM-2026-000123',
    receiverName: 'Sita Shrestha',
    receiverPhone: '9812345678',
    address: 'House 12, Shankhamul Marg, near Everest Bank',
    fromBranch: 'BUTWAL',
    toBranch: 'TINKUNE',
    weightKg: 1.5,
    itemSummary: 'Engineering Mathematics Vol 2 x1',
  }

  it('never asks a rider to collect cash', () => {
    // The buyer pays by eSewa before dispatch, and NCM's cod_charge means "including delivery", so
    // any non-zero value would have a rider asking for money already paid.
    expect(buildCreateOrder(base).cod_charge).toBe('0')
  })

  it('sends both branches and the weight NCM prices by', () => {
    const o = buildCreateOrder(base)
    expect(o.fbranch).toBe('BUTWAL')
    expect(o.branch).toBe('TINKUNE')
    expect(o.weight).toBe('1.5')
  })

  it('falls back to 1kg rather than sending a weight NCM would reject', () => {
    expect(buildCreateOrder({ ...base, weightKg: 0 }).weight).toBe('1')
  })

  it('leads the instruction with the prepaid warning', () => {
    expect(buildCreateOrder(base).instruction).toMatch(/^Prepaid/)
  })

  it('carries our order number so NCM and our records can be matched', () => {
    expect(buildCreateOrder(base).vref_id).toBe('SM-2026-000123')
  })
})

describe('pickup mode default', () => {
  const saved = process.env.NCM_PICKUP_MODE
  afterEach(() => {
    if (saved === undefined) delete process.env.NCM_PICKUP_MODE
    else process.env.NCM_PICKUP_MODE = saved
  })

  it('collects from the seller unless told otherwise', async () => {
    // The marketplace runs on per-order collection from a different student each time. Defaulting
    // the other way would mean a deploy that forgot the variable quietly stopped requesting
    // collections: parcels created, nobody sent, no error.
    delete process.env.NCM_PICKUP_MODE
    const { ncmPickupMode } = await import('@/lib/ncm/client')
    expect(ncmPickupMode()).toBe('ticket')
  })

  it('falls back to our own address only on an explicit opt-out', async () => {
    process.env.NCM_PICKUP_MODE = 'branch'
    const { ncmPickupMode } = await import('@/lib/ncm/client')
    expect(ncmPickupMode()).toBe('branch')

    // Anything else is a typo, and a typo must not silently stop collections.
    process.env.NCM_PICKUP_MODE = 'Branch'
    expect(ncmPickupMode()).toBe('ticket')
  })
})
