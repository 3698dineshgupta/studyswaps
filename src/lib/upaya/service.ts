/**
 * Upaya delivery operations — server-side ONLY.
 *
 * Which leg Upaya carries: /add-order has no per-order pickup address, and the docs are explicit that
 * "pickups follow your account's schedule". So Upaya collects from StudySwaps' own registered address
 * and delivers to the buyer. That is exactly the mediator model the marketplace already runs on — we
 * collect from the seller ourselves, then book Upaya for the StudySwaps -> buyer leg. Booking therefore
 * happens once the parcel is in our hands (the PICKED_UP transition), not when the seller packs it.
 *
 * Money: the buyer has already paid through eSewa before anything ships, so every order is prepaid and
 * `cod_amount` is always 0. `product_price` carries the declared value, which is what a claim is
 * settled against. Nothing here ever asks a rider to collect cash.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { TelegramService } from '@/lib/telegram/service'
import {
  UpayaError,
  isUpayaConfigured,
  upayaDefaultCategoryId,
  upayaFetch,
  upayaServiceTypeId,
} from './client'
import { resolveArea, type AreaCandidate, type AreaScore } from './areas'
import {
  buildPickupProbes,
  configuredPickupFields,
  pickupMode,
  pickupNote,
  pickupPayload,
  readProbeResult,
  summariseProbe,
  type PickupDetails,
  type PickupFieldNames,
  type ProbeResult,
} from './pickup'
import { UPAYA_MAX_BATCH, UPAYA_MAX_COD } from './types'
import type {
  UpayaCreatedOrder,
  UpayaListFilter,
  UpayaOrderInput,
  UpayaOrderListRow,
  UpayaRate,
  UpayaRateRequest,
  UpayaTrackedOrder,
} from './types'

/* ------------------------------------------------------------------ *
 * Field preparation (pure — unit-tested in tests/upaya/service.test.ts)
 * ------------------------------------------------------------------ */

/**
 * Our order number as an Upaya `order_reference_id`.
 *
 * Upaya accepts letters, numbers, underscore and space only, and its webhooks strip spaces and a `ref-`
 * prefix before echoing the value back. Using underscores for everything else keeps what we send and
 * what comes back byte-identical, so a webhook can be matched to an order by exact comparison.
 */
export function toUpayaReference(orderNumber: string): string {
  return String(orderNumber ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 250)
}

/**
 * A Nepali mobile number as Upaya wants it: exactly 10 digits, no spaces or dashes.
 *
 * Accepts what buyers actually type — "+977 98-1234-5678", "0981234567" — and returns null when the
 * result still is not a valid mobile, because a bad number is the most common cause of a failed
 * delivery and is far better caught before a parcel moves than after.
 */
export function toNepaliMobile(raw: unknown): string | null {
  let digits = String(raw ?? '').replace(/\D/g, '')
  if (digits.startsWith('977')) digits = digits.slice(3)
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return /^9[678]\d{8}$/.test(digits) ? digits : null
}

/** Cut text to a length on a word boundary where possible. Used for Upaya's tight field limits. */
export function clip(value: unknown, max: number): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim()
}

/**
 * StudySwaps category slug -> Upaya `product_category_id`.
 *
 * The documented ids (1 Clothing and Apparels, 2 Bags and Accessories, 5 Electronic and Gadgets,
 * 15 Documents) are only a sample of an account-specific list, so the real mapping is configurable
 * through UPAYA_CATEGORY_MAP (JSON, e.g. {"books":15,"electronics":5}) and anything unmapped falls back
 * to UPAYA_DEFAULT_CATEGORY_ID. Fetch the live list with fetchUpayaCategories() to fill this in.
 */
const CATEGORY_DEFAULTS: Record<string, number> = {
  clothing: 1, // Clothing and Apparels
  electronics: 5, // Electronic and Gadgets
  'hostel-items': 6, // Kitchen and Household Items
  bicycles: 11, // Sports
  // Stationaries, not Documents: "Documents" is a courier class for envelopes and papers, and
  // declaring a 2kg textbook as one invites a mismatch when the hub weighs it.
  books: 12,
  furniture: 18, // Misc — Upaya has no furniture category
  'lab-equipment': 18,
  'agricultural-equipment': 18,
  other: 18,
}

export function upayaCategoryFor(slug?: string | null): number {
  let overrides: Record<string, number> = {}
  try {
    const raw = process.env.UPAYA_CATEGORY_MAP
    if (raw) overrides = JSON.parse(raw) as Record<string, number>
  } catch {
    console.warn('[Upaya] UPAYA_CATEGORY_MAP is not valid JSON — ignoring it')
  }
  const key = String(slug ?? '').toLowerCase()
  const mapped = overrides[key] ?? CATEGORY_DEFAULTS[key]
  return Number.isFinite(mapped) ? Number(mapped) : upayaDefaultCategoryId()
}

/**
 * Parcel weight in kg.
 *
 * Listings do not record a weight, and Upaya requires one greater than zero. These are deliberate
 * over-estimates by category: the rate is only an estimate anyway (the final charge uses the weight
 * measured at the hub), so guessing high costs nothing and guessing low has us quoting a fee we then
 * have to absorb. An admin can override it per booking.
 */
const WEIGHT_BY_CATEGORY: Record<string, number> = {
  books: 1.5,
  electronics: 2,
  furniture: 5,
  clothing: 0.8,
  bicycles: 15,
  'hostel-items': 2,
  'lab-equipment': 3,
  'agricultural-equipment': 5,
}

export function estimateWeightKg(categorySlug?: string | null, quantity = 1): number {
  const env = Number(process.env.UPAYA_DEFAULT_WEIGHT_KG)
  const base = WEIGHT_BY_CATEGORY[String(categorySlug ?? '').toLowerCase()] ?? (Number.isFinite(env) && env > 0 ? env : 1)
  const qty = Math.max(1, Math.floor(quantity) || 1)
  return Math.round(base * qty * 10) / 10
}

export interface BookableOrder {
  orderNumber: string
  subtotal: number
  receiverName: string
  receiverPhone: string
  addressLine: string
  placeLabel: string
  landmark: string
  areaId: number
  categorySlug?: string | null
  itemSummary: string
  weightKg?: number
  categoryId?: number
  /**
   * Collect from the seller instead of from us. Only set when the pickup field names are configured —
   * see lib/upaya/pickup.ts for why an unconfigured guess is refused rather than attempted.
   */
  pickup?: { fields: PickupFieldNames; details: PickupDetails }
  /**
   * The seller's address as a note, when Upaya collects from them but the API has no field for it.
   * Carries the address to the rider; it cannot route the parcel. See pickupNote in pickup.ts.
   */
  pickupNote?: string
}

/**
 * Build the /add-order body for one parcel.
 *
 * Field limits come straight from the endpoint reference and are enforced here rather than discovered
 * as a 422 in production: receiver_address is capped at 100 characters, receiver_landmark at 250,
 * product_description at 2500 and client_note at 250.
 */
export function buildOrderInput(order: BookableOrder): UpayaOrderInput {
  const declared = Math.max(1, Math.round(Number(order.subtotal) || 0))
  const collectFromSeller = order.pickup
    ? pickupPayload(order.pickup.fields, order.pickup.details)
    : undefined
  return {
    // Spread first, so a misconfigured pickup field name can never overwrite a documented one.
    ...collectFromSeller,
    receiver_name: clip(order.receiverName, 100),
    receiver_contact: order.receiverPhone,
    // The rider reads this, and it is capped at 100 characters: the street line first, then the area,
    // because the area is also carried structurally by area_id.
    receiver_address: clip([order.addressLine, order.placeLabel].filter(Boolean).join(', '), 100),
    receiver_landmark: clip(order.landmark, 250) || undefined,
    area_id: order.areaId,
    service_type_id: upayaServiceTypeId(),
    product_category_id: order.categoryId ?? upayaCategoryFor(order.categorySlug),
    product_description: clip(order.itemSummary, 2500) || undefined,
    product_price: declared,
    // Prepaid through eSewa before dispatch: the rider must never collect cash.
    cod_amount: 0,
    weight: order.weightKg ?? estimateWeightKg(order.categorySlug),
    order_type: 'delivery_order',
    order_reference_id: toUpayaReference(order.orderNumber),
    // Prepaid always leads: it is the one instruction that prevents a rider asking for money. The
    // pickup address follows when there is no structured field to carry it.
    client_note: clip(
      order.pickupNote
        ? `Prepaid — collect no cash. ${order.pickupNote}`
        : order.pickup
          ? 'Prepaid via StudySwaps — collect no cash. Collect from the pickup address, not our warehouse. Call before arriving.'
          : 'Prepaid via StudySwaps — collect no cash. Call before arriving.',
      250,
    ),
  }
}

/**
 * Ask Upaya's own validator which pickup field names it knows.
 *
 * Every probe is rejected by design (the base order omits `receiver_name`), so this creates nothing and
 * costs nothing — see buildPickupProbes. Run it from
 * POST /api/admin/delivery/upaya {"action":"probe-pickup"}.
 */
export async function probePickupFields(): Promise<ReturnType<typeof summariseProbe>> {
  const results: ProbeResult[] = []

  for (const probe of buildPickupProbes()) {
    let details: string[] = []
    try {
      await upayaFetch({ method: 'POST', path: '/add-order', attempts: 1, body: probe.body })
      // A probe is built to fail. Succeeding means the base order was accepted after all, which would
      // mean a real parcel — so stop rather than keep going.
      throw new UpayaError(
        'A pickup probe was ACCEPTED by Upaya. It was built to be rejected, so a parcel may have been created. Check /order-lists for reference "" and raise a ticket.',
        { status: 0, code: 'probe_accepted' },
      )
    } catch (err) {
      if (err instanceof UpayaError && err.code === 'probe_accepted') throw err
      // The whole errors[] array, because the base order's own failure is only the first entry.
      if (err instanceof UpayaError) details = err.details.length ? err.details : [err.message]
      else details = [err instanceof Error ? err.message : 'unknown']
    }
    results.push(readProbeResult(probe.prefix, details))
  }

  return summariseProbe(results)
}

/* ------------------------------------------------------------------ *
 * Thin endpoint wrappers
 * ------------------------------------------------------------------ */

/**
 * POST /order-rates — an estimate, not the final charge.
 *
 * `location_id` is the destination *location*, not an area id. Reads of this endpoint are safe to
 * retry, so it uses the default GET-style retry budget.
 */
export async function getRate(input: Omit<UpayaRateRequest, 'order_type' | 'service_type_id'> & Partial<Pick<UpayaRateRequest, 'order_type' | 'service_type_id'>>): Promise<UpayaRate> {
  const res = await upayaFetch<UpayaRate>({
    method: 'POST',
    path: '/order-rates',
    attempts: 3,
    body: {
      order_type: 'delivery_order',
      service_type_id: upayaServiceTypeId(),
      /**
       * length / breadth / height must be PRESENT, as null, when the dimensions are unknown.
       *
       * The endpoint reference says "Omit or send null if unknown". Omitting them does not work:
       * production answers 401 `Undefined array key "length"` — the same PHP fault the docs describe
       * for exchange orders missing their return_product_* dimensions. Verified against production:
       *   omitted -> 401 Undefined array key "length"
       *   null    -> 200
       *   zeros   -> 422 "The length must be at least 0.1"
       *
       * This matters more than it looks. A 401 here is swallowed by the rate fallback, so getting it
       * wrong does not raise an error — it just silently prices every order with our own distance
       * formula instead of Upaya's, defeating the whole point of pass-through pricing.
       */
      length: null,
      breadth: null,
      height: null,
      ...input,
    },
  })
  return res.data ?? {}
}

/** GET /track-order/{code}. An unknown tracking code returns 422, surfaced as UpayaError. */
export async function trackOrder(trackingCode: string): Promise<UpayaTrackedOrder> {
  const res = await upayaFetch<UpayaTrackedOrder>({ path: `/track-order/${encodeURIComponent(trackingCode)}` })
  return res.data ?? {}
}

/** GET /order-lists — keyword searches tracking code, our reference, receiver name and receiver contact. */
export async function listOrders(params: { keyword?: string; status?: UpayaListFilter; page?: number } = {}): Promise<{
  rows: UpayaOrderListRow[]
  totalPages: number
}> {
  const res = await upayaFetch<UpayaOrderListRow[]>({
    path: '/order-lists',
    query: { keyword: params.keyword, status: params.status, page: params.page },
  })
  return {
    rows: Array.isArray(res.data) ? res.data : [],
    totalPages: Number(res.meta?.pagination?.totalPages ?? 1),
  }
}

/** POST /orders/{code}/comments — a message to Upaya operations. Replies come back as comment webhooks. */
export async function addOrderComment(trackingCode: string, comment: string): Promise<void> {
  await upayaFetch({
    method: 'POST',
    path: `/orders/${encodeURIComponent(trackingCode)}/comments`,
    body: { comment: clip(comment, 1000) },
  })
}

/**
 * PUT /update-order/{code} — change the COD amount.
 *
 * Only possible while the order is still `unassigned-pickup`; afterwards Upaya answers 400 "This order
 * cannot be updated." StudySwaps is prepaid so this is not used in the normal flow, but it is here for
 * ops and it enforces the documented 0–500,000 range before spending a call.
 */
export async function updateCodAmount(trackingCode: string, codAmount: number): Promise<void> {
  if (!Number.isFinite(codAmount) || codAmount < 0 || codAmount > UPAYA_MAX_COD) {
    throw new UpayaError(`cod_amount must be between 0 and ${UPAYA_MAX_COD}`, { status: 0, code: 'invalid_cod' })
  }
  await upayaFetch({
    method: 'PUT',
    path: `/update-order/${encodeURIComponent(trackingCode)}`,
    body: { cod_amount: codAmount },
  })
}

/** PUT /update-webhook — one URL per account; this replaces the previous one. */
export async function setWebhookUrl(url: string): Promise<void> {
  if (!/^https:\/\//i.test(url)) {
    throw new UpayaError('The webhook URL must be https', { status: 0, code: 'invalid_webhook_url' })
  }
  await upayaFetch({ method: 'PUT', path: '/update-webhook', body: { webhook_url: url } })
}

/**
 * POST /add-order for a prepared batch. At most 100 per request, and the whole request is rejected if
 * any single order is invalid — so nothing is partially created.
 *
 * Deliberately has NO retry: this endpoint does not de-duplicate, and a blind resend of a timed-out
 * create produces a second parcel and a second pickup. Recovery goes through findByReference() instead.
 */
export async function addOrders(orders: UpayaOrderInput[]): Promise<UpayaCreatedOrder[]> {
  if (!orders.length) return []
  if (orders.length > UPAYA_MAX_BATCH) {
    throw new UpayaError(`Upaya accepts at most ${UPAYA_MAX_BATCH} orders per request`, { status: 0, code: 'batch_too_large' })
  }
  const res = await upayaFetch<{ message?: string; data?: UpayaCreatedOrder[] }>({
    method: 'POST',
    path: '/add-order',
    attempts: 1,
    body: { orders },
  })
  return Array.isArray(res.data?.data) ? res.data!.data! : []
}

/**
 * Has an order with this reference already been created?
 *
 * This is the documented duplicate guard: before resending a create that timed out, search for the
 * reference and adopt the existing parcel instead of making a second one. Reads are always safe.
 *
 * Two calls are needed because the two endpoints carry different fields. /order-lists matches the
 * keyword against tracking code, reference, receiver name AND receiver contact, but its rows do not
 * include the reference — so a hit could be somebody else's parcel for a buyer with the same phone
 * number. /track-order does return `refId`, so each candidate is confirmed against it before being
 * adopted. Guessing wrong here would mean attaching a stranger's parcel to this order.
 */
export async function findByReference(reference: string): Promise<{ trackingCode: string } | null> {
  if (!reference) return null
  const { rows } = await listOrders({ keyword: reference })
  const candidates = rows.map((r) => String(r.trackingCode ?? '')).filter(Boolean).slice(0, 5)

  for (const trackingCode of candidates) {
    const tracked = await trackOrder(trackingCode).catch(() => null)
    if (tracked && toUpayaReference(String(tracked.refId ?? '')) === reference) return { trackingCode }
  }
  return null
}

/* ------------------------------------------------------------------ *
 * Booking a StudySwaps order
 * ------------------------------------------------------------------ */

export type BookFailure =
  | 'not_configured'
  | 'order_not_found'
  | 'not_paid'
  | 'no_address'
  | 'bad_phone'
  | 'area_unresolved'
  | 'upaya_error'
  /** UPAYA_PICKUP_MODE=seller but the pickup field names are not configured. */
  | 'pickup_not_configured'
  /** The seller has no usable pickup address, phone, or no area could be matched for it. */
  | 'pickup_unresolved'

export type BookResult =
  | { ok: true; trackingCode: string; areaId: number; adopted: boolean; alreadyBooked: boolean }
  | {
      ok: false
      reason: BookFailure
      message: string
      /** Areas an admin can choose from when the address could not be resolved automatically. */
      alternatives?: AreaScore[]
      /** True when a create may have reached Upaya: never resend blindly, look the reference up first. */
      uncertain?: boolean
    }

interface DeliveryRow {
  id: string
  upaya_tracking_code: string | null
  upaya_reference: string | null
  upaya_area_id: number | null
  upaya_booking_attempts: number | null
}

/**
 * Create the Upaya parcel for one StudySwaps order.
 *
 * Idempotent: an order that already has a tracking code returns it instead of booking again. Safe to
 * call from the order-status transition, from the admin tools and from a retry after a timeout — the
 * duplicate guard runs whenever a previous attempt might have got through.
 */
export async function bookDelivery(
  admin: SupabaseClient,
  orderId: string,
  opts: { areaId?: number; weightKg?: number; categoryId?: number; actorId?: string | null } = {},
): Promise<BookResult> {
  if (!isUpayaConfigured()) {
    return { ok: false, reason: 'not_configured', message: 'Upaya is not configured on this environment' }
  }

  const { data: order } = await admin
    .from('orders')
    .select('id, order_number, status, subtotal, buyer_id, seller_id, delivery_address')
    .eq('id', orderId)
    .maybeSingle()
  if (!order) return { ok: false, reason: 'order_not_found', message: 'Order not found' }

  const { data: deliveryRow } = await admin
    .from('deliveries')
    .select('id, upaya_tracking_code, upaya_reference, upaya_area_id, upaya_booking_attempts')
    .eq('order_id', orderId)
    .maybeSingle()
  const delivery = deliveryRow as DeliveryRow | null

  // No delivery row means nowhere to record the tracking code, and a parcel we cannot track is worse
  // than one we never booked: the buyer gets no updates and the seller's money never releases. Refuse.
  if (!delivery) {
    return {
      ok: false,
      reason: 'order_not_found',
      message: 'This order has no delivery record, so a parcel cannot be tracked against it',
    }
  }

  // Already has a parcel: hand back the same tracking code rather than creating a second one.
  if (delivery?.upaya_tracking_code) {
    return {
      ok: true,
      trackingCode: delivery.upaya_tracking_code,
      areaId: Number(delivery.upaya_area_id ?? 0),
      adopted: false,
      alreadyBooked: true,
    }
  }

  // Nothing ships before the money is in.
  const { data: paid } = await admin
    .from('payments')
    .select('id')
    .eq('order_id', orderId)
    .eq('status', 'CONFIRMED')
    .limit(1)
  if (!paid?.length) {
    return { ok: false, reason: 'not_paid', message: 'This order has not been paid, so it cannot be dispatched' }
  }

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const address = (order.delivery_address ?? null) as any
  const contact = address?.contact ?? {}
  const placeLabel = String(address?.place?.label ?? '')
  const addressLine = String(address?.address_line ?? '')
  const landmark = String(address?.landmark ?? '')
  if (!placeLabel && !addressLine) {
    return { ok: false, reason: 'no_address', message: 'This order has no delivery address on it' }
  }

  const phone = toNepaliMobile(contact?.phone)
  if (!phone) {
    return {
      ok: false,
      reason: 'bad_phone',
      message: `"${String(contact?.phone ?? '')}" is not a 10-digit Nepali mobile number. Upaya needs one to deliver.`,
    }
  }

  /**
   * Which Upaya area to deliver to, most authoritative first:
   *
   *   1. an admin's explicit choice
   *   2. one already saved on the delivery row
   *   3. the area the BUYER picked at checkout, stored on the order
   *   4. the text matcher
   *
   * (3) is why the matcher is now a legacy path: since buyers choose from Upaya's own list, the area
   * is known exactly and there is nothing to guess. Only orders placed before that existed reach (4).
   */
  let areaId = opts.areaId ?? delivery?.upaya_area_id ?? (Number(address?.area?.area_id) || null)
  let matchedArea: AreaCandidate | null = null
  if (!areaId) {
    const match = await resolveArea(admin, { label: placeLabel, addressLine, landmark })
    if (!match.ok) {
      await admin
        .from('deliveries')
        .update({ upaya_area_candidates: match.alternatives.map((a) => ({ areaId: a.candidate.areaId, searchTitle: a.candidate.searchTitle, score: Math.round(Math.min(1, a.score) * 100) / 100 })) })
        .eq('order_id', orderId)
      TelegramService.sendAdminNotification(
        `UPAYA: pick a delivery area\nOrder: ${order.order_number}\nAddress: ${[addressLine, placeLabel].filter(Boolean).join(', ')}\nReason: ${match.reason}\nOpen the order in admin and choose the area to dispatch it.`,
      ).catch(() => {})
      return {
        ok: false,
        reason: 'area_unresolved',
        message:
          match.reason === 'ambiguous'
            ? 'Several Upaya areas match this address — choose one.'
            : 'No Upaya area matches this address — choose one.',
        alternatives: match.alternatives,
      }
    }
    areaId = match.area.areaId
    matchedArea = match.area
  }

  // Items, for the declared value and the description the warehouse sees.
  const { data: items } = await admin
    .from('order_items')
    .select('title, quantity, products(weight_kg, categories(slug))')
    .eq('order_id', orderId)
  const lines = items ?? []
  const itemSummary = lines.map((l: any) => `${l.title} x${l.quantity ?? 1}`).join('; ')
  const categorySlug = (lines[0] as any)?.products?.categories?.slug ?? null
  const totalQty = lines.reduce((sum: number, l: any) => sum + Number(l.quantity ?? 1), 0) || 1
  // The seller declared this when listing, and they are the only one who can know it. The category
  // estimate is now just a fallback for listings created before sellers were asked.
  const declaredKg = lines.reduce(
    (sum: number, l: any) => sum + (Number(l.products?.weight_kg) || 0) * Number(l.quantity ?? 1),
    0,
  )

  /**
   * Where Upaya collects from.
   *
   * In 'seller' mode the rider goes to the seller's door, so the seller never travels. That needs the
   * pickup field names, and an unconfigured account refuses to book: booking anyway would send the
   * rider to OUR address while the seller waits at home, and Upaya would report it as a success.
   *
   * The seller's name, phone and address are disclosed to the carrier only. Buyer and seller still
   * never see each other's details — that is the whole point of StudySwaps being the mediator.
   */
  let pickup: { fields: PickupFieldNames; details: PickupDetails } | undefined
  let sellerNote: string | undefined
  if (pickupMode() === 'seller') {
    const fields = configuredPickupFields()
    if (!fields) {
      return {
        ok: false,
        reason: 'pickup_not_configured',
        message:
          'UPAYA_PICKUP_MODE=seller needs the pickup field names. Run the probe (POST /api/admin/delivery/upaya {"action":"probe-pickup"}) or ask Upaya, then set UPAYA_PICKUP_FIELD_PREFIX.',
      }
    }

    const resolved = await resolveSellerPickup(admin, orderId, order.seller_id, lines)
    if (!resolved.ok) return resolved.failure
    pickup = { fields, details: resolved.details }
  } else if (pickupMode() === 'note') {
    /**
     * Upaya collects from the seller, but v1 has no field to say where.
     *
     * Used when the collection is arranged outside the API — a pickup request in the portal, or
     * Upaya's own ops — and the parcel just needs to carry the address. Unlike 'seller' mode this
     * never refuses to book, because it is not claiming to route anything: it is putting the address
     * in front of whoever collects.
     */
    const resolved = await resolveSellerPickup(admin, orderId, order.seller_id, lines)
    if (!resolved.ok) return resolved.failure
    sellerNote = pickupNote(resolved.details)
  }

  // The reference is persisted BEFORE the create call, so a timeout is always recoverable: whatever
  // happens next, we know exactly which keyword to search /order-lists for.
  const reference = delivery?.upaya_reference || toUpayaReference(order.order_number)
  const attempts = Number(delivery?.upaya_booking_attempts ?? 0)
  await admin
    .from('deliveries')
    .update({ upaya_reference: reference, upaya_area_id: areaId, upaya_booking_attempts: attempts + 1 })
    .eq('order_id', orderId)

  // A previous attempt may have reached Upaya even though it did not reach us. Look before creating.
  if (attempts > 0) {
    const existing = await findByReference(reference).catch(() => null)
    if (existing) {
      await saveTrackingCode(admin, orderId, existing.trackingCode, areaId, 'adopted')
      return { ok: true, trackingCode: existing.trackingCode, areaId, adopted: true, alreadyBooked: false }
    }
  }

  const input = buildOrderInput({
    orderNumber: order.order_number,
    subtotal: Number(order.subtotal),
    receiverName: String(contact?.full_name ?? 'StudySwaps buyer'),
    receiverPhone: phone,
    addressLine,
    placeLabel,
    landmark,
    areaId,
    categorySlug,
    itemSummary,
    weightKg: opts.weightKg ?? (declaredKg > 0 ? declaredKg : estimateWeightKg(categorySlug, totalQty)),
    categoryId: opts.categoryId,
    pickup,
    pickupNote: sellerNote,
  })

  let created: UpayaCreatedOrder[]
  try {
    created = await addOrders([input])
  } catch (err) {
    const error = err instanceof UpayaError ? err : new UpayaError('Upaya booking failed', { status: 0 })
    // status 0 is a timeout or transport failure: Upaya may or may not have created the parcel. Check.
    if (error.status === 0) {
      const existing = await findByReference(reference).catch(() => null)
      if (existing) {
        await saveTrackingCode(admin, orderId, existing.trackingCode, areaId, 'adopted')
        return { ok: true, trackingCode: existing.trackingCode, areaId, adopted: true, alreadyBooked: false }
      }
    }
    await admin.from('deliveries').update({ upaya_last_error: error.summary.slice(0, 500) }).eq('order_id', orderId)
    TelegramService.sendAdminNotification(
      `UPAYA: booking failed\nOrder: ${order.order_number}\nArea: ${matchedArea?.searchTitle ?? areaId}\n${error.summary}`,
    ).catch(() => {})
    return {
      ok: false,
      reason: 'upaya_error',
      message: error.summary,
      uncertain: error.status === 0,
    }
  }

  // Upaya returns one row per order; match on our reference, as the docs instruct.
  const row = created.find((c) => toUpayaReference(String(c.orderReferenceId ?? '')) === reference) ?? created[0]
  if (!row?.trackingCode) {
    await admin
      .from('deliveries')
      .update({ upaya_last_error: 'Upaya accepted the request but returned no tracking code' })
      .eq('order_id', orderId)
    TelegramService.sendAdminNotification(
      `UPAYA: no tracking code returned\nOrder: ${order.order_number}\nReference: ${reference}\nRaise a ticket with Upaya quoting this reference and the time of the request.`,
    ).catch(() => {})
    return {
      ok: false,
      reason: 'upaya_error',
      message: 'Upaya accepted the order but returned no tracking code',
      uncertain: true,
    }
  }

  await saveTrackingCode(admin, orderId, row.trackingCode, areaId, 'booked')
  return { ok: true, trackingCode: row.trackingCode, areaId, adopted: false, alreadyBooked: false }
}

/**
 * Where the rider collects from, when Upaya is picking up at the seller's door.
 *
 * The exact pickup point comes from `product_pickups` — the private point the seller dropped on the map
 * when listing the item, which is already what delivery is priced from (see lib/geoQuote.ts). The
 * seller's own `location` text is the fallback for older listings that have no pin.
 */
async function resolveSellerPickup(
  admin: SupabaseClient,
  orderId: string,
  sellerId: string,
  lines: { title?: string }[],
): Promise<
  | { ok: true; details: PickupDetails }
  | { ok: false; failure: Extract<BookResult, { ok: false }> }
> {
  void lines
  const { data: seller } = await admin
    .from('profiles')
    .select('full_name, phone, location')
    .eq('id', sellerId)
    .maybeSingle()

  const phone = toNepaliMobile(seller?.phone)
  if (!phone) {
    return {
      ok: false,
      failure: {
        ok: false,
        reason: 'pickup_unresolved',
        message: `The seller's phone ("${String(seller?.phone ?? '')}") is not a 10-digit Nepali mobile. The rider needs it to collect the parcel.`,
      },
    }
  }

  // The map pin the seller saved for the item being sold.
  const { data: firstItem } = await admin
    .from('order_items')
    .select('product_id')
    .eq('order_id', orderId)
    .limit(1)
    .maybeSingle()

  const { data: pin } = firstItem?.product_id
    ? await admin
        .from('product_pickups')
        .select('address, upaya_area_id')
        .eq('product_id', firstItem.product_id)
        .maybeSingle()
    : { data: null }

  const addressText = String(pin?.address ?? seller?.location ?? '').trim()

  // The seller chose their pickup area from Upaya's own list when listing the item, so there is
  // nothing to match. Only listings created before that existed fall through to the matcher below.
  const chosenAreaId = Number(pin?.upaya_area_id) || null
  if (chosenAreaId) {
    return {
      ok: true,
      details: {
        name: clip(seller?.full_name ?? 'StudySwaps seller', 100),
        contact: phone,
        address: clip(addressText || 'Pickup address on file', 100),
        areaId: chosenAreaId,
      },
    }
  }
  if (!addressText) {
    return {
      ok: false,
      failure: {
        ok: false,
        reason: 'pickup_unresolved',
        message: 'The seller has no pickup address saved, so Upaya cannot be told where to collect.',
      },
    }
  }

  const match = await resolveArea(admin, { label: addressText })
  if (!match.ok) {
    return {
      ok: false,
      failure: {
        ok: false,
        reason: 'pickup_unresolved',
        message:
          match.reason === 'ambiguous'
            ? `Several Upaya areas match the seller's address ("${addressText}") — choose the pickup area.`
            : `No Upaya area matches the seller's address ("${addressText}") — choose the pickup area.`,
        alternatives: match.alternatives,
      },
    }
  }

  return {
    ok: true,
    details: {
      name: clip(seller?.full_name ?? 'StudySwaps seller', 100),
      contact: phone,
      address: clip(addressText, 100),
      areaId: match.area.areaId,
    },
  }
}

/** Record the parcel on the delivery row and put it on the buyer's timeline. */
async function saveTrackingCode(
  admin: SupabaseClient,
  orderId: string,
  trackingCode: string,
  areaId: number,
  how: 'booked' | 'adopted',
): Promise<void> {
  const { data: delivery } = await admin
    .from('deliveries')
    .update({
      upaya_tracking_code: trackingCode,
      upaya_area_id: areaId,
      upaya_booked_at: new Date().toISOString(),
      upaya_status: 'unassigned-pickup',
      upaya_last_error: null,
    })
    .eq('order_id', orderId)
    .select('id')
    .maybeSingle()

  if (delivery) {
    await admin.from('delivery_events').insert({
      delivery_id: delivery.id,
      status: 'PICKED_UP',
      description:
        how === 'adopted'
          ? `Confirmed with Upaya — tracking ${trackingCode}`
          : `Handed to Upaya for delivery — tracking ${trackingCode}`,
      actor_type: 'system',
    })
  }

  await admin.from('audit_logs').insert({
    action: 'UPAYA_ORDER_CREATED',
    entity_type: 'order',
    entity_id: orderId,
    new_data: { trackingCode, areaId, how },
  })
}
