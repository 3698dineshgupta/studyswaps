/**
 * Preparing fields for /add-order.
 *
 * Every assertion here corresponds to a documented rule or limit. Getting these wrong produces a 422
 * at best and a parcel nobody can deliver at worst, so they are pinned down rather than trusted.
 */
import {
  buildOrderInput,
  clip,
  estimateWeightKg,
  toNepaliMobile,
  toUpayaReference,
  upayaCategoryFor,
} from '@/lib/upaya/service'

describe('toUpayaReference', () => {
  it('replaces characters Upaya does not accept', () => {
    // "Letters, numbers, underscore and space only" — our order numbers contain hyphens.
    expect(toUpayaReference('SM-2026-000123')).toBe('SM_2026_000123')
    expect(toUpayaReference('ORD/99#A')).toBe('ORD_99_A')
  })

  it('produces a value that survives the webhook round trip unchanged', () => {
    // Webhooks strip spaces and a `ref-` prefix from order_reference_id, so we send neither. The result
    // must therefore be byte-identical on the way back, which is what lets us match by exact compare.
    const ref = toUpayaReference('SM 2026 000123')
    expect(ref).not.toContain(' ')
    expect(ref.startsWith('ref-')).toBe(false)
    expect(toUpayaReference(ref)).toBe(ref)
  })

  it('stays inside the 250-character limit', () => {
    expect(toUpayaReference('A'.repeat(400))).toHaveLength(250)
  })

  it('does not leave stray separators', () => {
    expect(toUpayaReference('--SM--123--')).toBe('SM_123')
  })
})

describe('toNepaliMobile', () => {
  it('accepts a plain 10-digit mobile', () => {
    expect(toNepaliMobile('9812345678')).toBe('9812345678')
  })

  it('strips the formatting buyers actually type', () => {
    expect(toNepaliMobile('+977 98-1234-5678')).toBe('9812345678')
    expect(toNepaliMobile('977-9812345678')).toBe('9812345678')
    expect(toNepaliMobile('09812345678')).toBe('9812345678')
    expect(toNepaliMobile(' 981 234 5678 ')).toBe('9812345678')
  })

  it('rejects anything that is not a deliverable mobile number', () => {
    // A landline cannot receive a delivery call, and a wrong number is the commonest cause of a
    // failed delivery — far better refused before a parcel moves than after.
    expect(toNepaliMobile('014412345')).toBeNull()
    expect(toNepaliMobile('123')).toBeNull()
    expect(toNepaliMobile('98123456789')).toBeNull()
    expect(toNepaliMobile('')).toBeNull()
    expect(toNepaliMobile(null)).toBeNull()
  })
})

describe('clip', () => {
  it('leaves short text alone', () => {
    expect(clip('New Baneshwor', 100)).toBe('New Baneshwor')
  })

  it('cuts on a word boundary when it can', () => {
    const out = clip('House 12, Shankhamul Marg, New Baneshwor, Kathmandu Nepal', 30)
    expect(out.length).toBeLessThanOrEqual(30)
    expect(out.endsWith(' ')).toBe(false)
    expect(out).toBe('House 12, Shankhamul Marg,')
  })

  it('collapses whitespace', () => {
    expect(clip('  a   b  ', 50)).toBe('a b')
  })
})

describe('estimateWeightKg', () => {
  it('always returns a weight greater than zero', () => {
    // Upaya requires weight > 0 and listings do not record one.
    expect(estimateWeightKg('books')).toBeGreaterThan(0)
    expect(estimateWeightKg(null)).toBeGreaterThan(0)
    expect(estimateWeightKg('something-new')).toBeGreaterThan(0)
  })

  it('scales with quantity', () => {
    expect(estimateWeightKg('books', 2)).toBeGreaterThan(estimateWeightKg('books', 1))
  })

  it('treats a nonsense quantity as one item', () => {
    expect(estimateWeightKg('books', 0)).toBe(estimateWeightKg('books', 1))
    expect(estimateWeightKg('books', -5)).toBe(estimateWeightKg('books', 1))
  })
})

describe('upayaCategoryFor', () => {
  const env = process.env.UPAYA_CATEGORY_MAP

  afterEach(() => {
    if (env === undefined) delete process.env.UPAYA_CATEGORY_MAP
    else process.env.UPAYA_CATEGORY_MAP = env
  })

  // Ids below are the account's real list, read from GET /productCategories in production.
  it('uses the built-in mapping for known slugs', () => {
    expect(upayaCategoryFor('electronics')).toBe(5) // Electronic and Gadgets
    expect(upayaCategoryFor('clothing')).toBe(1) // Clothing and Apparels
    expect(upayaCategoryFor('hostel-items')).toBe(6) // Kitchen and Household Items
  })

  it('files books under Stationaries, not Documents', () => {
    // "Documents" is a courier class for envelopes and papers. Declaring a 2kg textbook as one
    // invites a mismatch when the hub weighs the parcel.
    expect(upayaCategoryFor('books')).toBe(12)
  })

  it('lets the environment override it, because the real list is account-specific', () => {
    process.env.UPAYA_CATEGORY_MAP = '{"books":42}'
    expect(upayaCategoryFor('books')).toBe(42)
  })

  it('falls back instead of throwing on a malformed map', () => {
    process.env.UPAYA_CATEGORY_MAP = 'not json'
    expect(upayaCategoryFor('electronics')).toBe(5)
  })

  it('falls back to Misc for anything Upaya has no category for', () => {
    // 18 = Misc. Upaya has no furniture, lab-equipment or agri-equipment category.
    delete process.env.UPAYA_CATEGORY_MAP
    expect(upayaCategoryFor('lab-equipment')).toBe(18)
    expect(upayaCategoryFor('furniture')).toBe(18)
    expect(upayaCategoryFor(null)).toBe(18)
    expect(upayaCategoryFor('a-category-invented-next-year')).toBe(18)
  })
})

describe('buildOrderInput', () => {
  const base = {
    orderNumber: 'SM-2026-000123',
    subtotal: 2450,
    receiverName: 'Sita Shrestha',
    receiverPhone: '9812345678',
    addressLine: 'House 12, Shankhamul Marg',
    placeLabel: 'New Baneshwor, Kathmandu',
    landmark: 'Opposite Everest Bank',
    areaId: 9118,
    categorySlug: 'books',
    itemSummary: 'Engineering Mathematics Vol 2 x1',
  }

  it('never asks a rider to collect cash', () => {
    // The buyer pays by eSewa before dispatch. Every StudySwaps parcel is prepaid.
    expect(buildOrderInput(base).cod_amount).toBe(0)
  })

  it('declares the item value for claims', () => {
    expect(buildOrderInput(base).product_price).toBe(2450)
  })

  it('declares at least 1, because Upaya requires a minimum of 1', () => {
    expect(buildOrderInput({ ...base, subtotal: 0 }).product_price).toBe(1)
    expect(buildOrderInput({ ...base, subtotal: 0.4 }).product_price).toBe(1)
  })

  it('keeps receiver_address inside the 100-character limit', () => {
    const input = buildOrderInput({
      ...base,
      addressLine: 'Flat 4B, Sunrise Residency, behind the big water tank on the left after the second turning',
      placeLabel: 'New Baneshwor, Kathmandu Metropolitan City, Bagmati Province',
    })
    expect(input.receiver_address.length).toBeLessThanOrEqual(100)
    expect(input.receiver_address.length).toBeGreaterThan(0)
  })

  it('keeps every other capped field inside its limit', () => {
    const input = buildOrderInput({
      ...base,
      receiverName: 'N'.repeat(200),
      landmark: 'L'.repeat(400),
      itemSummary: 'I'.repeat(4000),
    })
    expect(input.receiver_name.length).toBeLessThanOrEqual(100)
    expect(input.receiver_landmark!.length).toBeLessThanOrEqual(250)
    expect(input.product_description!.length).toBeLessThanOrEqual(2500)
    expect(input.client_note!.length).toBeLessThanOrEqual(250)
  })

  it('sends a delivery order with the area, service type and a positive weight', () => {
    const input = buildOrderInput(base)
    expect(input.order_type).toBe('delivery_order')
    expect(input.area_id).toBe(9118)
    expect(input.service_type_id).toBeGreaterThan(0)
    expect(input.weight).toBeGreaterThan(0)
    expect(input.order_reference_id).toBe('SM_2026_000123')
  })

  it('omits an empty landmark rather than sending a blank string', () => {
    expect(buildOrderInput({ ...base, landmark: '' }).receiver_landmark).toBeUndefined()
  })

  it('lets an operator override the weight and category', () => {
    const input = buildOrderInput({ ...base, weightKg: 7.5, categoryId: 99 })
    expect(input.weight).toBe(7.5)
    expect(input.product_category_id).toBe(99)
  })

  it('sends no exchange-order fields on a plain delivery', () => {
    // Those keys are required-if-present only for exchange_order; sending them here would be noise.
    const input = buildOrderInput(base)
    expect(input.return_product_name).toBeUndefined()
    expect(input).not.toHaveProperty('return_item_value')
  })
})
