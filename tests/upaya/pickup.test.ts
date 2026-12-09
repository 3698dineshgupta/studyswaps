/**
 * Per-order pickup from the seller's door.
 *
 * The failure this file exists to prevent: Upaya's API is Laravel, and a field name it does not know
 * has no validation rules, so it is dropped in silence. A wrong pickup field name therefore returns
 * 200 with a tracking code — and sends a rider to our warehouse while the seller waits at home.
 * Nothing errors, nobody finds out until a seller complains. So the rule under test is: never book a
 * seller pickup on an unverified field name.
 */
import {
  buildPickupProbes,
  configuredPickupFields,
  PICKUP_PREFIX_CANDIDATES,
  pickupFieldsFromPrefix,
  pickupMode,
  pickupNote,
  pickupPayload,
  readProbeResult,
  summariseProbe,
} from '@/lib/upaya/pickup'
import { buildOrderInput } from '@/lib/upaya/service'

const saved = { ...process.env }

afterEach(() => {
  process.env.UPAYA_PICKUP_MODE = saved.UPAYA_PICKUP_MODE
  process.env.UPAYA_PICKUP_FIELD_PREFIX = saved.UPAYA_PICKUP_FIELD_PREFIX
  process.env.UPAYA_PICKUP_FIELD_MAP = saved.UPAYA_PICKUP_FIELD_MAP
  jest.restoreAllMocks()
})

const quiet = () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
}

describe('pickupFieldsFromPrefix', () => {
  it('mirrors the layout of Upaya’s documented receiver_* fields', () => {
    expect(pickupFieldsFromPrefix('sender')).toEqual({
      name: 'sender_name',
      contact: 'sender_contact',
      address: 'sender_address',
      landmark: 'sender_landmark',
      areaId: 'sender_area_id',
    })
  })

  it('tolerates a trailing underscore or stray characters in the setting', () => {
    expect(pickupFieldsFromPrefix('pickup_').address).toBe('pickup_address')
    expect(pickupFieldsFromPrefix('pick-up!').address).toBe('pickup_address')
  })
})

describe('pickupMode', () => {
  it('defaults to collecting from our own address, which is what the docs guarantee', () => {
    delete process.env.UPAYA_PICKUP_MODE
    expect(pickupMode()).toBe('account')
  })

  it('only switches to seller pickup on an exact opt-in', () => {
    process.env.UPAYA_PICKUP_MODE = 'seller'
    expect(pickupMode()).toBe('seller')

    process.env.UPAYA_PICKUP_MODE = 'Seller'
    expect(pickupMode()).toBe('account')
  })
})

describe('configuredPickupFields', () => {
  it('is null until someone configures it, so nothing is ever guessed', () => {
    delete process.env.UPAYA_PICKUP_FIELD_PREFIX
    delete process.env.UPAYA_PICKUP_FIELD_MAP
    expect(configuredPickupFields()).toBeNull()
  })

  it('reads the prefix form', () => {
    delete process.env.UPAYA_PICKUP_FIELD_MAP
    process.env.UPAYA_PICKUP_FIELD_PREFIX = 'sender'
    expect(configuredPickupFields()?.areaId).toBe('sender_area_id')
  })

  it('lets a full map override the prefix, for an irregular naming', () => {
    process.env.UPAYA_PICKUP_FIELD_PREFIX = 'sender'
    process.env.UPAYA_PICKUP_FIELD_MAP = JSON.stringify({
      name: 'vendor_contact_person',
      contact: 'vendor_phone',
      address: 'vendor_full_address',
      areaId: 'vendor_area',
    })
    expect(configuredPickupFields()).toMatchObject({ name: 'vendor_contact_person', areaId: 'vendor_area' })
  })

  it('refuses an incomplete map rather than half-configuring a pickup', () => {
    quiet()
    process.env.UPAYA_PICKUP_FIELD_MAP = JSON.stringify({ name: 'sender_name' })
    expect(configuredPickupFields()).toBeNull()
  })

  it('refuses a malformed map', () => {
    quiet()
    process.env.UPAYA_PICKUP_FIELD_MAP = 'not json'
    delete process.env.UPAYA_PICKUP_FIELD_PREFIX
    expect(configuredPickupFields()).toBeNull()
  })
})

describe('pickupPayload', () => {
  const fields = pickupFieldsFromPrefix('sender')

  it('keys the pickup details by whatever Upaya calls those fields', () => {
    expect(
      pickupPayload(fields, {
        name: 'Ramesh Gurung',
        contact: '9856012345',
        address: 'Lakeside Road 6, Baidam',
        landmark: 'Near Hotel Barahi',
        areaId: 6822,
      }),
    ).toEqual({
      sender_name: 'Ramesh Gurung',
      sender_contact: '9856012345',
      sender_address: 'Lakeside Road 6, Baidam',
      sender_landmark: 'Near Hotel Barahi',
      sender_area_id: 6822,
    })
  })

  it('omits the landmark when there is none', () => {
    const body = pickupPayload(fields, { name: 'A', contact: '9800000000', address: 'B', areaId: 1 })
    expect(body).not.toHaveProperty('sender_landmark')
  })
})

describe('buildOrderInput with a pickup', () => {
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

  const pickup = {
    fields: pickupFieldsFromPrefix('sender'),
    details: { name: 'Ramesh Gurung', contact: '9856012345', address: 'Lakeside Road 6', areaId: 6822 },
  }

  it('sends no pickup fields at all when there is no pickup', () => {
    const input = buildOrderInput(base) as unknown as Record<string, unknown>
    for (const key of Object.keys(input)) expect(key.startsWith('sender_')).toBe(false)
  })

  it('adds the pickup fields alongside the receiver fields, not instead of them', () => {
    const input = buildOrderInput({ ...base, pickup }) as unknown as Record<string, unknown>
    expect(input.sender_address).toBe('Lakeside Road 6')
    expect(input.sender_area_id).toBe(6822)
    // The destination must be untouched.
    expect(input.area_id).toBe(9118)
    expect(input.receiver_contact).toBe('9812345678')
  })

  it('cannot let a misconfigured pickup field overwrite a documented one', () => {
    // Someone sets the prefix to "receiver" by mistake: the real receiver fields must survive.
    const input = buildOrderInput({
      ...base,
      pickup: { fields: pickupFieldsFromPrefix('receiver'), details: pickup.details },
    }) as unknown as Record<string, unknown>
    expect(input.receiver_contact).toBe('9812345678')
    expect(input.area_id).toBe(9118)
  })

  it('tells the rider in the note not to come to our warehouse', () => {
    expect(buildOrderInput({ ...base, pickup }).client_note).toContain('pickup address')
    expect(buildOrderInput(base).client_note).not.toContain('pickup address')
  })
})

describe('buildPickupProbes', () => {
  const probes = buildPickupProbes()

  it('covers every candidate prefix', () => {
    expect(probes.map((p) => p.prefix)).toEqual([...PICKUP_PREFIX_CANDIDATES])
  })

  it('builds every probe so Upaya MUST reject it, so no parcel can be created', () => {
    // receiver_name is required; omitting it guarantees a 422, and "if any order is invalid, the whole
    // request is rejected and nothing is created".
    for (const probe of probes) {
      const order = (probe.body as { orders: Record<string, unknown>[] }).orders[0]
      expect(order).not.toHaveProperty('receiver_name')
      expect(order[probe.fields.areaId]).toBe(0)
    }
  })

  it('never asks for cash on a probe', () => {
    for (const probe of probes) {
      expect((probe.body as { orders: Record<string, unknown>[] }).orders[0].cod_amount).toBe(0)
    }
  })
})

describe('readProbeResult', () => {
  it('spots a field Upaya validated', () => {
    const result = readProbeResult('sender', [
      'The orders.0.receiver_name field is required.',
      'The orders.0.sender_area_id must be at least 1.',
      'The orders.0.sender_address field is required.',
    ])
    expect(result.areaIdRecognised).toBe(true)
    expect(result.recognised).toContain('sender_address')
  })

  it('reports nothing when only our own deliberate error came back', () => {
    const result = readProbeResult('sender', ['The orders.0.receiver_name field is required.'])
    expect(result.recognised).toEqual([])
    expect(result.areaIdRecognised).toBe(false)
  })

  it('does not mistake a similarly named field for a hit', () => {
    const result = readProbeResult('from', ['The orders.0.from_area_id_legacy field is invalid.'])
    expect(result.recognised).toEqual([])
  })
})

describe('summariseProbe', () => {
  it('recommends the prefix whose area id was validated', () => {
    const summary = summariseProbe([
      readProbeResult('sender', ['The orders.0.receiver_name field is required.']),
      readProbeResult('pickup', [
        'The orders.0.receiver_name field is required.',
        'The orders.0.pickup_area_id must be at least 1.',
      ]),
    ])
    expect(summary.prefix).toBe('pickup')
    expect(summary.recommendation).toContain('UPAYA_PICKUP_FIELD_PREFIX=pickup')
  })

  it('admits when the probe proves nothing, instead of recommending a guess', () => {
    const summary = summariseProbe(
      PICKUP_PREFIX_CANDIDATES.map((p) => readProbeResult(p, ['The orders.0.receiver_name field is required.'])),
    )
    expect(summary.prefix).toBeNull()
    expect(summary.recommendation).toContain('does not prove the feature is absent')
    expect(summary.recommendation).toContain('Ask Upaya')
  })
})

describe('note mode — Upaya collects from the seller, but v1 has no field for it', () => {
  const details = { name: 'Ramesh Gurung', contact: '9856012345', address: 'Butwal-Golpark-Rupandehi', landmark: 'Near the blue gate', areaId: 8016 }

  it('is a mode of its own, distinct from seller and account', () => {
    process.env.UPAYA_PICKUP_MODE = 'note'
    expect(pickupMode()).toBe('note')
  })

  it('puts who and where into a note a rider can act on', () => {
    const note = pickupNote(details)
    expect(note).toContain('COLLECT FROM')
    expect(note).toContain('Ramesh Gurung')
    expect(note).toContain('9856012345')
    expect(note).toContain('Butwal-Golpark-Rupandehi')
    expect(note).toContain('Near the blue gate')
  })

  it('fits inside the 250-character client_note limit, with room for the prepaid warning', () => {
    const long = pickupNote({ ...details, name: 'N'.repeat(200), address: 'A'.repeat(200), landmark: 'L'.repeat(200) })
    expect(long.length).toBeLessThanOrEqual(230)
  })

  it('still leads with "prepaid" on the order, because cash is the costlier mistake', () => {
    const input = buildOrderInput({
      orderNumber: 'SM-1', subtotal: 2450, receiverName: 'Sita', receiverPhone: '9812345678',
      addressLine: 'House 12', placeLabel: 'New Baneshwor', landmark: 'Everest Bank',
      areaId: 9118, itemSummary: 'Book x1', pickupNote: pickupNote(details),
    })
    expect(input.client_note!.startsWith('Prepaid')).toBe(true)
    expect(input.client_note).toContain('COLLECT FROM')
    expect(input.client_note!.length).toBeLessThanOrEqual(250)
  })
})
