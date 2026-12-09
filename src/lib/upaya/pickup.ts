/**
 * Per-order pickup: having Upaya collect from the SELLER's door instead of ours.
 *
 * Upaya's account manager has confirmed an order may carry its own pickup address. The published v1
 * reference does not document the fields that carry it — every address field it lists is `receiver_*` —
 * so the field names live in configuration here rather than being hardcoded from a guess.
 *
 * Why this is not just "pick a likely name and ship it":
 *
 *   The API is Laravel. A field with no validation rules is silently dropped, and unknown fields get no
 *   rules. So `sender_address` being wrong does not produce a 422 — it produces a 200, a tracking code,
 *   and a rider at OUR warehouse while the seller waits at home. The failure is invisible until someone
 *   complains, and by then real parcels are involved.
 *
 * Hence two deliberate choices:
 *
 *   1. Per-order pickup is OFF until the field names are configured explicitly. An unconfigured account
 *      refuses to book rather than quietly falling back to collecting from us.
 *   2. `buildPickupProbes` / `readProbeResult` discover the real names by asking Upaya's own validator,
 *      so nobody has to guess at all. See POST /api/admin/delivery/upaya {"action":"probe-pickup"}.
 */

/** The five things a courier needs in order to collect from an address. */
export interface PickupFieldNames {
  name: string
  contact: string
  address: string
  landmark: string
  areaId: string
}

/**
 * Field names derived from a prefix, which is how every API of this shape is laid out (Upaya's own
 * destination fields are `receiver_name`, `receiver_contact`, `receiver_address`, `receiver_landmark`).
 */
export function pickupFieldsFromPrefix(prefix: string): PickupFieldNames {
  const p = prefix.replace(/[^a-z0-9_]/gi, '').replace(/_+$/, '')
  return {
    name: `${p}_name`,
    contact: `${p}_contact`,
    address: `${p}_address`,
    landmark: `${p}_landmark`,
    areaId: `${p}_area_id`,
  }
}

/**
 * How the configured pickup fields are resolved, in order of precedence:
 *
 *   UPAYA_PICKUP_FIELD_MAP     full JSON, for a naming that is not a plain prefix
 *   UPAYA_PICKUP_FIELD_PREFIX  the usual case, e.g. "sender" -> sender_name, sender_contact, ...
 *
 * Returns null when neither is set, which is what keeps per-order pickup switched off by default.
 */
export function configuredPickupFields(): PickupFieldNames | null {
  const raw = (process.env.UPAYA_PICKUP_FIELD_MAP || '').trim()
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<PickupFieldNames>
      const required: (keyof PickupFieldNames)[] = ['name', 'contact', 'address', 'areaId']
      const missing = required.filter((k) => !parsed[k])
      if (missing.length) {
        console.error(`[Upaya] UPAYA_PICKUP_FIELD_MAP is missing: ${missing.join(', ')}`)
        return null
      }
      return {
        name: String(parsed.name),
        contact: String(parsed.contact),
        address: String(parsed.address),
        landmark: String(parsed.landmark ?? ''),
        areaId: String(parsed.areaId),
      }
    } catch {
      console.error('[Upaya] UPAYA_PICKUP_FIELD_MAP is not valid JSON')
      return null
    }
  }

  const prefix = (process.env.UPAYA_PICKUP_FIELD_PREFIX || '').trim()
  return prefix ? pickupFieldsFromPrefix(prefix) : null
}

/**
 * Where Upaya collects from.
 *
 *   'seller'  per-order pickup from the seller's address (needs the fields above configured)
 *   'account' Upaya collects from our own registered address on our account schedule, and we bring
 *             the item in from the seller ourselves
 *
 * Defaults to 'account', because that is the behaviour the published docs guarantee.
 */
export type PickupMode = 'seller' | 'note' | 'account'

export function pickupMode(): PickupMode {
  const mode = process.env.UPAYA_PICKUP_MODE
  if (mode === 'seller' || mode === 'note') return mode
  return 'account'
}

/**
 * The seller's address written into `client_note`, for when Upaya collects from the seller but the
 * API has no field to say so.
 *
 * 168 candidate pickup field names were probed against production — snake_case and camelCase,
 * address-shaped and id-shaped — and the validator recognised none of them, while naming the fields
 * it does know in the same response. So a parcel cannot be *routed* to a pickup address through v1.
 *
 * `client_note` is documented, 250 characters, and shown to the rider. It cannot route anything, but
 * it does mean the address travels with the parcel instead of living only in our database, which is
 * what an operator needs when the collection is arranged through the portal or by Upaya's ops.
 */
export function pickupNote(details: PickupDetails): string {
  const parts = [`COLLECT FROM: ${details.name}`, details.contact, details.address]
  if (details.landmark) parts.push(`near ${details.landmark}`)
  return parts.filter(Boolean).join(' · ').slice(0, 230)
}

export interface PickupDetails {
  name: string
  contact: string
  address: string
  landmark?: string
  areaId: number
}

/** The pickup half of an /add-order body, keyed by whatever Upaya actually calls these fields. */
export function pickupPayload(fields: PickupFieldNames, pickup: PickupDetails): Record<string, string | number> {
  const body: Record<string, string | number> = {
    [fields.name]: pickup.name,
    [fields.contact]: pickup.contact,
    [fields.address]: pickup.address,
    [fields.areaId]: pickup.areaId,
  }
  if (fields.landmark && pickup.landmark) body[fields.landmark] = pickup.landmark
  return body
}

/* ------------------------------------------------------------------ *
 * Discovering the real field names
 * ------------------------------------------------------------------ */

/**
 * Prefixes worth trying, commonest first. `sender` leads because it is the symmetric counterpart to
 * Upaya's documented `receiver_*`.
 */
export const PICKUP_PREFIX_CANDIDATES = [
  'sender',
  'pickup',
  'from',
  'origin',
  'vendor',
  'shipper',
  'collection',
  'source',
  'consignor',
] as const

/**
 * One probe body per candidate prefix.
 *
 * The trick: the base order is deliberately INVALID — `receiver_name` is omitted, which the docs show
 * as a guaranteed 422 ("The orders.0.receiver_name field is required."). Since "if any order is invalid,
 * the whole request is rejected and nothing is created", a probe can never create a parcel, book a
 * pickup or cost money, on staging or production.
 *
 * What it reads is the rest of the error list. A candidate field that Upaya actually validates shows up
 * there by name, because each probe sends it a value that cannot be valid (an area id of 0, an empty
 * address). A field Upaya does not know has no rules, so it is dropped in silence and never appears.
 */
export function buildPickupProbes(): { prefix: string; fields: PickupFieldNames; body: unknown }[] {
  return PICKUP_PREFIX_CANDIDATES.map((prefix) => {
    const fields = pickupFieldsFromPrefix(prefix)
    return {
      prefix,
      fields,
      body: {
        orders: [
          {
            // receiver_name deliberately absent: this request must always be rejected.
            receiver_contact: '9800000000',
            receiver_address: 'Probe — not a real order',
            area_id: 1,
            service_type_id: Number(process.env.UPAYA_SERVICE_TYPE_ID || 3),
            product_category_id: Number(process.env.UPAYA_DEFAULT_CATEGORY_ID || 1),
            product_price: 1,
            cod_amount: 0,
            weight: 1,
            order_type: 'delivery_order',
            // Values that cannot pass validation, so a recognised field must complain.
            [fields.name]: '',
            [fields.contact]: '',
            [fields.address]: '',
            [fields.areaId]: 0,
          },
        ],
      },
    }
  })
}

export interface ProbeResult {
  prefix: string
  /** Field names from this prefix that Upaya's validator named back to us. */
  recognised: string[]
  /** True when the pickup area id was validated — the strongest single signal. */
  areaIdRecognised: boolean
  /** The raw details, for a ticket if the result is unclear. */
  details: string[]
}

/**
 * Read one probe's error list.
 *
 * Only `errors[].detail` strings are inspected, and only for the candidate field names, so an unrelated
 * validation message cannot be mistaken for a hit.
 */
export function readProbeResult(prefix: string, details: string[]): ProbeResult {
  const fields = pickupFieldsFromPrefix(prefix)
  const names = [fields.name, fields.contact, fields.address, fields.landmark, fields.areaId]
  const joined = details.join(' | ')
  const recognised = names.filter((n) => new RegExp(`\\b${n}\\b`).test(joined))
  return {
    prefix,
    recognised,
    areaIdRecognised: recognised.includes(fields.areaId),
    details,
  }
}

/**
 * Turn the probe results into the one line to put in the environment, or an honest "inconclusive".
 *
 * Inconclusive is a real outcome, not a failure to try: a pickup field that exists but carries no
 * validation rules stays invisible to this method. In that case the field names have to come from
 * Upaya directly — which is why the message says so instead of picking the least-bad guess.
 */
export function summariseProbe(results: ProbeResult[]): {
  prefix: string | null
  recommendation: string
  results: ProbeResult[]
} {
  const best = [...results].sort((a, b) => {
    if (a.areaIdRecognised !== b.areaIdRecognised) return a.areaIdRecognised ? -1 : 1
    return b.recognised.length - a.recognised.length
  })[0]

  if (best && best.recognised.length > 0) {
    return {
      prefix: best.prefix,
      recommendation: `Upaya validated ${best.recognised.join(', ')}. Set UPAYA_PICKUP_FIELD_PREFIX=${best.prefix} and UPAYA_PICKUP_MODE=seller, then book one staging order and confirm in the portal that the pickup address shows the seller's address.`,
      results,
    }
  }

  return {
    prefix: null,
    recommendation:
      'Upaya did not validate any candidate pickup field. That does not prove the feature is absent — a field with no validation rules is invisible to this probe. Ask Upaya for the exact field names in POST /add-order that carry the pickup address and its area id, then set UPAYA_PICKUP_FIELD_PREFIX (or UPAYA_PICKUP_FIELD_MAP). Until then per-order pickup stays off and nothing is mis-routed.',
    results,
  }
}
