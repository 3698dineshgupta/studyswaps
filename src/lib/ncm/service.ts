/**
 * NCM delivery operations — server-side ONLY.
 *
 * Addressing is by branch. An order goes from `fbranch` to `branch`, both names from NCM's own list,
 * with the customer's street address as free text. The seller picks their origin branch when listing
 * and the buyer picks the destination branch at checkout, so nothing is matched or guessed after the
 * fact — the whole area-resolution problem the previous courier needed simply does not exist here.
 *
 * Money: the buyer pays through eSewa before anything ships, so `cod_charge` is always "0". NCM's
 * COD field means "including delivery", which makes a non-zero value doubly wrong for us.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { TelegramService } from '@/lib/telegram/service'
import { NcmError, ncmDefaultBranch, ncmDeliveryType, ncmFetch, ncmPickupMode } from './client'
import {
  NCM_RATE_TYPE,
  type NcmBranch,
  type NcmBulkStatuses,
  type NcmComment,
  type NcmCreateOrder,
  type NcmCreatedOrder,
  type NcmDeliveryType,
  type NcmOrderDetail,
  type NcmStatusRow,
} from './types'

/* ------------------------------------------------------------------ *
 * Field preparation (pure — unit-tested)
 * ------------------------------------------------------------------ */

/**
 * Our order number as NCM's `vref_id`.
 *
 * Unlike the previous courier there is no documented character restriction, but the value is used as
 * a search key when recovering from a timed-out create, so it is kept conservative and stable.
 */
export const toNcmReference = (orderNumber: string) =>
  String(orderNumber ?? '').trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').slice(0, 60)

/** A Nepali mobile as NCM wants it: ten digits. Returns null when it is not one. */
export function toNepaliMobile(raw: unknown): string | null {
  let digits = String(raw ?? '').replace(/\D/g, '')
  if (digits.startsWith('977')) digits = digits.slice(3)
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return /^9[678]\d{8}$/.test(digits) ? digits : null
}

export function clip(value: unknown, max: number): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim()
}

export interface BookableOrder {
  orderNumber: string
  receiverName: string
  receiverPhone: string
  /** Free-text address: street line plus whatever locality the buyer gave. */
  address: string
  fromBranch: string
  toBranch: string
  weightKg: number
  itemSummary: string
  instruction?: string
  deliveryType?: NcmDeliveryType
}

/** Build the create-order body. */
export function buildCreateOrder(order: BookableOrder): NcmCreateOrder {
  return {
    name: clip(order.receiverName, 100),
    phone: order.receiverPhone,
    // Prepaid through eSewa. NCM's cod_charge means "including delivery", so any non-zero value here
    // would have a rider asking a buyer for money they have already paid.
    cod_charge: '0',
    address: clip(order.address, 250),
    fbranch: order.fromBranch,
    branch: order.toBranch,
    package: clip(order.itemSummary, 100) || undefined,
    vref_id: toNcmReference(order.orderNumber),
    instruction: clip(
      order.instruction || 'Prepaid via StudySwaps — collect no cash. Call before arriving.',
      250,
    ),
    delivery_type: order.deliveryType ?? (ncmDeliveryType() as NcmDeliveryType),
    weight: String(order.weightKg > 0 ? order.weightKg : 1),
  }
}

/* ------------------------------------------------------------------ *
 * Endpoint wrappers
 * ------------------------------------------------------------------ */

/** Every branch NCM runs, with the districts and areas each covers. */
export async function fetchBranches(): Promise<NcmBranch[]> {
  const res = await ncmFetch<NcmBranch[] | { results?: NcmBranch[] }>({ path: '/api/v2/branches' })
  const data = res.data as NcmBranch[] | { results?: NcmBranch[] }
  return Array.isArray(data) ? data : (data?.results ?? [])
}

/** The branches this vendor may send FROM. A plain array of names. */
export async function fetchAssignedBranches(): Promise<string[]> {
  const res = await ncmFetch<string[]>({ path: '/api/v2/vendor/assigned-branches' })
  return Array.isArray(res.data) ? res.data.map(String) : []
}

/**
 * The delivery charge between two branches.
 *
 * The docs give the request precisely but not the response shape, so the charge is read defensively
 * from whichever of several plausible keys is present rather than assuming one.
 */
export async function getRate(params: {
  fromBranch: string
  toBranch: string
  deliveryType?: NcmDeliveryType
}): Promise<{ charge: number | null; raw: unknown }> {
  const type = NCM_RATE_TYPE[params.deliveryType ?? (ncmDeliveryType() as NcmDeliveryType)] ?? 'Pickup/Collect'
  const res = await ncmFetch<Record<string, unknown>>({
    path: '/api/v1/shipping-rate',
    query: { creation: params.fromBranch, destination: params.toBranch, type },
  })

  const body = res.data ?? {}
  const candidates = ['charge', 'delivery_charge', 'total', 'amount', 'rate', 'price']
  for (const key of candidates) {
    const value = Number((body as Record<string, unknown>)[key])
    if (Number.isFinite(value) && value > 0) return { charge: value, raw: body }
  }
  // A bare number is also plausible for an endpoint this terse.
  const bare = Number(body as unknown)
  return { charge: Number.isFinite(bare) && bare > 0 ? bare : null, raw: body }
}

/**
 * Create one order. Deliberately NOT retried: NCM asks vendors to "avoid duplication of order
 * creation" and nothing here de-duplicates, so a resend of a timed-out create is a second parcel.
 */
export async function createOrder(body: NcmCreateOrder): Promise<NcmCreatedOrder> {
  const res = await ncmFetch<NcmCreatedOrder>({ method: 'POST', path: '/api/v1/order/create', attempts: 1, body })
  const id = Number(res.data?.orderid)
  if (!Number.isFinite(id)) throw new NcmError('NCM accepted the order but returned no order id', { status: 0, code: 'no_order_id' })
  return { ...res.data, orderid: id }
}

export async function getOrder(orderId: number | string): Promise<NcmOrderDetail> {
  const res = await ncmFetch<NcmOrderDetail>({ path: '/api/v1/order', query: { id: orderId } })
  return res.data ?? {}
}

export async function getOrderStatusHistory(orderId: number | string): Promise<NcmStatusRow[]> {
  const res = await ncmFetch<NcmStatusRow[]>({ path: '/api/v1/order/status', query: { id: orderId } })
  return Array.isArray(res.data) ? res.data : []
}

/**
 * Statuses for many orders in ONE request.
 *
 * This is the single biggest operational gain over the previous courier, where the catch-up job made
 * one call per open parcel. Ids NCM cannot resolve come back in `errors` rather than failing the call.
 */
export async function getBulkStatuses(orderIds: (number | string)[]): Promise<NcmBulkStatuses> {
  if (!orderIds.length) return { result: {}, errors: [] }
  const res = await ncmFetch<NcmBulkStatuses>({
    method: 'POST',
    path: '/api/v1/orders/statuses',
    attempts: 3,
    body: { orders: orderIds.map((id) => Number(id)).filter(Number.isFinite) },
  })
  return { result: res.data?.result ?? {}, errors: res.data?.errors ?? [] }
}

export async function getComments(orderId: number | string): Promise<NcmComment[]> {
  const res = await ncmFetch<NcmComment[]>({ path: '/api/v1/order/comment', query: { id: orderId } })
  return Array.isArray(res.data) ? res.data : []
}

export async function addComment(orderId: number | string, comments: string): Promise<void> {
  await ncmFetch({ method: 'POST', path: '/api/v1/comment', body: { orderid: String(orderId), comments: clip(comments, 500) } })
}

/** Mark an order for return. The previous courier needed a support ticket for this. */
export async function returnOrder(orderId: number | string, comment?: string): Promise<void> {
  await ncmFetch({
    method: 'POST',
    path: '/api/v2/vendor/order/return',
    body: { pk: Number(orderId), ...(comment ? { comment: clip(comment, 500) } : {}) },
  })
}

/**
 * Redirect an order to a different address or customer after it was created.
 *
 * Not possible at all with the previous courier. Note NCM adds a charge for it — RDRT-DiFF-BRNCH when
 * the destination branch changes, REDIRECT when it does not — so this is an ops action, not something
 * a buyer should be able to trigger.
 */
export async function redirectOrder(input: {
  orderId: number | string
  name: string
  phone: string
  address: string
  reference?: string
  destinationBranchId?: number
  codCharge?: number
}): Promise<Record<string, unknown>> {
  const res = await ncmFetch<Record<string, unknown>>({
    method: 'POST',
    path: '/api/v2/vendor/order/redirect',
    body: {
      pk: Number(input.orderId),
      name: clip(input.name, 100),
      phone: input.phone,
      address: clip(input.address, 250),
      ...(input.reference ? { vendorOrderid: input.reference } : {}),
      ...(input.destinationBranchId ? { destination: input.destinationBranchId } : {}),
      ...(typeof input.codCharge === 'number' ? { cod_charge: input.codCharge } : {}),
    },
  })
  return res.data ?? {}
}

/** Register the webhook URL. An empty string removes it. */
export async function setWebhookUrl(url: string): Promise<void> {
  if (url && !/^https?:\/\//i.test(url)) {
    throw new NcmError('The webhook URL must start with http:// or https://', { status: 0, code: 'invalid_webhook_url' })
  }
  await ncmFetch({ method: 'POST', path: '/api/v2/vendor/webhook', body: { webhook_url: url } })
}

/**
 * Ask NCM to POST a test payload at a URL.
 *
 * Unlike the previous courier, this works against any URL including production, so the webhook can
 * actually be proven before a real parcel depends on it. The call returns 200 even when our endpoint
 * fails, with the outcome in the body — so the body is what gets inspected, not the HTTP status.
 */
export async function testWebhook(url: string): Promise<{ ok: boolean; statusCode?: number; error?: string; raw: unknown }> {
  const res = await ncmFetch<{ success?: boolean; status_code?: number; response?: string; error?: string }>({
    method: 'POST',
    path: '/api/v2/vendor/webhook/test',
    body: { webhook_url: url },
  })
  const body = res.data ?? {}
  const code = Number(body.status_code)
  return {
    ok: body.success === true && Number.isFinite(code) && code >= 200 && code < 300,
    statusCode: Number.isFinite(code) ? code : undefined,
    error: body.error,
    raw: body,
  }
}

/**
 * Request a pickup at an address.
 *
 * NCM's documented route for collecting from somewhere other than a branch: a Pickup ticket carrying
 * the address as text. `branch` is required and must be one of the vendor's assigned branches.
 */
export async function requestPickup(input: { branch: string; phone: string; packets: number; address: string }): Promise<number | null> {
  const res = await ncmFetch<{ ticket?: number }>({
    method: 'POST',
    path: '/api/v2/vendor/ticket/create/new',
    body: {
      ticket_type: 'Pickup',
      branch: input.branch,
      message: clip(`${input.phone}, No. of Packets: ${input.packets}, Address: ${input.address}`, 500),
    },
  })
  return Number(res.data?.ticket) || null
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
  | 'no_branch'
  | 'ncm_error'

export type BookResult =
  | { ok: true; orderId: number; adopted: boolean; alreadyBooked: boolean; pickupTicket?: number | null }
  | { ok: false; reason: BookFailure; message: string; uncertain?: boolean }

/**
 * Has an order with this reference already been created?
 *
 * NCM has no search-by-reference endpoint, so a timed-out create cannot be confirmed from their side.
 * What we can do is refuse to create a second one blindly: the attempt counter on the delivery row
 * makes a retry require an explicit operator decision rather than happening automatically.
 */
export function createIsUncertain(error: NcmError): boolean {
  return error.status === 0
}

export async function bookDelivery(
  admin: SupabaseClient,
  orderId: string,
  opts: { fromBranch?: string; toBranch?: string; weightKg?: number; force?: boolean } = {},
): Promise<BookResult> {
  const { data: order } = await admin
    .from('orders')
    .select('id, order_number, status, subtotal, buyer_id, seller_id, delivery_address')
    .eq('id', orderId)
    .maybeSingle()
  if (!order) return { ok: false, reason: 'order_not_found', message: 'Order not found' }

  const { data: delivery } = await admin
    .from('deliveries')
    .select('id, ncm_order_id, ncm_reference, ncm_booking_attempts')
    .eq('order_id', orderId)
    .maybeSingle()

  if (!delivery) {
    return { ok: false, reason: 'order_not_found', message: 'This order has no delivery record, so a parcel cannot be tracked against it' }
  }
  if (delivery.ncm_order_id && !opts.force) {
    return { ok: true, orderId: Number(delivery.ncm_order_id), adopted: false, alreadyBooked: true }
  }

  const { data: paid } = await admin.from('payments').select('id').eq('order_id', orderId).eq('status', 'CONFIRMED').limit(1)
  if (!paid?.length) return { ok: false, reason: 'not_paid', message: 'This order has not been paid, so it cannot be dispatched' }

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const address = (order.delivery_address ?? null) as any
  const contact = address?.contact ?? {}
  const phone = toNepaliMobile(contact?.phone)
  if (!phone) {
    return { ok: false, reason: 'bad_phone', message: `"${String(contact?.phone ?? '')}" is not a 10-digit Nepali mobile number. NCM needs one to deliver.` }
  }

  const toBranch = opts.toBranch || address?.branch?.name || ''
  if (!toBranch) return { ok: false, reason: 'no_branch', message: 'This order has no destination branch on it' }

  const { data: items } = await admin
    .from('order_items')
    .select('title, quantity, products(weight_kg, ncm_branch)')
    .eq('order_id', orderId)
  const lines = items ?? []
  const itemSummary = lines.map((l: any) => `${l.title} x${l.quantity ?? 1}`).join('; ')
  const declaredKg = lines.reduce((s: number, l: any) => s + (Number(l.products?.weight_kg) || 0) * Number(l.quantity ?? 1), 0)
  const fromBranch = opts.fromBranch || (lines[0] as any)?.products?.ncm_branch || ncmDefaultBranch()
  if (!fromBranch) {
    return { ok: false, reason: 'no_branch', message: 'No origin branch for this order. Set NCM_DEFAULT_BRANCH, or give the listing a pickup branch.' }
  }

  const addressLine = [address?.address_line, address?.landmark ? `near ${address.landmark}` : '']
    .filter(Boolean)
    .join(', ')
  if (!addressLine) return { ok: false, reason: 'no_address', message: 'This order has no delivery address on it' }

  const reference = delivery.ncm_reference || toNcmReference(order.order_number)
  const attempts = Number(delivery.ncm_booking_attempts ?? 0)

  // Persisted before the call, so a timeout leaves a record that a create may already exist.
  await admin
    .from('deliveries')
    .update({ ncm_reference: reference, ncm_booking_attempts: attempts + 1 })
    .eq('order_id', orderId)

  let created: NcmCreatedOrder
  try {
    created = await createOrder(
      buildCreateOrder({
        orderNumber: order.order_number,
        receiverName: String(contact?.full_name ?? 'StudySwaps buyer'),
        receiverPhone: phone,
        address: addressLine,
        fromBranch,
        toBranch,
        weightKg: opts.weightKg ?? (declaredKg > 0 ? declaredKg : 1),
        itemSummary,
      }),
    )
  } catch (err) {
    const error = err instanceof NcmError ? err : new NcmError('NCM booking failed', { status: 0 })
    await admin.from('deliveries').update({ ncm_last_error: error.summary.slice(0, 500) }).eq('order_id', orderId)
    return { ok: false, reason: 'ncm_error', message: error.summary, uncertain: createIsUncertain(error) }
  }

  const { data: row } = await admin
    .from('deliveries')
    .update({
      ncm_order_id: created.orderid,
      ncm_booked_at: new Date().toISOString(),
      ncm_status: 'Pickup Order Created',
      ncm_from_branch: fromBranch,
      ncm_to_branch: toBranch,
      ncm_last_error: null,
    })
    .eq('order_id', orderId)
    .select('id')
    .maybeSingle()

  if (row) {
    await admin.from('delivery_events').insert({
      delivery_id: row.id,
      status: 'PICKED_UP',
      description: `Booked with NCM — order ${created.orderid}, ${fromBranch} to ${toBranch}`,
      actor_type: 'system',
    })
  }

  /**
   * Ask NCM to collect from the seller's door.
   *
   * The order itself cannot say this: create takes `fbranch`, a branch from our assigned list, and
   * its only address field is the receiver's. A Pickup ticket is NCM's documented route for a
   * collection somewhere other than a branch — it carries the address as text and must name an
   * assigned branch, which is why the ticket's branch is the order's origin branch.
   *
   * Opt-in via NCM_PICKUP_MODE=ticket, and deliberately never fatal: the parcel exists either way,
   * and a failed ticket is an ops problem, not a reason to lose a booked order. When it fails, the
   * seller's address is still on the order record and in the alert.
   */
  let pickupTicket: number | null = null
  if (ncmPickupMode() === 'ticket') {
    const seller = await resolveSellerPickup(admin, orderId, order.seller_id)

    /**
     * No usable seller address or phone.
     *
     * This used to skip the ticket in silence, which was survivable when collection from the seller
     * was optional. It is not survivable now: the parcel exists at NCM, nobody has been asked to
     * collect it, and the order sits looking perfectly healthy. Ops has to hear about it, and the
     * reason has to be on the delivery record where someone will find it.
     */
    if (!seller) {
      await admin
        .from('deliveries')
        .update({ ncm_last_error: 'No usable seller address or phone — no pickup was requested. Arrange the collection by hand.' })
        .eq('order_id', orderId)
      TelegramService.sendAdminNotification(
        `NCM: NO PICKUP REQUESTED\nOrder: ${order.order_number}\nNCM order: ${created.orderid}\nThe seller has no usable address or 10-digit mobile, so no collection was booked. The parcel exists at NCM — arrange the pickup by hand, then clear the error on the order.`,
      ).catch(() => {})
    }

    if (seller) {
      pickupTicket = await requestPickup({
        branch: fromBranch,
        phone: seller.phone,
        packets: Math.max(1, lines.length),
        address: seller.address,
      }).catch((e) => {
        console.error('[NCM] pickup ticket failed:', e instanceof Error ? e.message : 'unknown')
        return null
      })

      if (pickupTicket) {
        await admin.from('deliveries').update({ ncm_pickup_ticket: pickupTicket }).eq('order_id', orderId)
      } else {
        TelegramService.sendAdminNotification(
          `NCM: pickup ticket FAILED\nOrder: ${order.order_number}\nNCM order: ${created.orderid}\nCollect from: ${seller.name} · ${seller.phone} · ${seller.address}\nThe parcel exists; arrange the collection by hand.`,
        ).catch(() => {})
      }
    }
  }

  await admin.from('audit_logs').insert({
    action: 'NCM_ORDER_CREATED',
    entity_type: 'order',
    entity_id: orderId,
    new_data: { ncmOrderId: created.orderid, fromBranch, toBranch, pickupTicket },
  })

  return { ok: true, orderId: created.orderid, adopted: false, alreadyBooked: false, pickupTicket }
}

/**
 * Where the seller is, for a pickup ticket.
 *
 * The map pin the seller saved when listing is the best address we hold; their profile location is
 * the fallback for older listings. Returns null rather than throwing — a missing address should not
 * cost us an already-created parcel.
 */
async function resolveSellerPickup(
  admin: SupabaseClient,
  orderId: string,
  sellerId: string,
): Promise<{ name: string; phone: string; address: string } | null> {
  const { data: seller } = await admin
    .from('profiles')
    .select('full_name, phone, location')
    .eq('id', sellerId)
    .maybeSingle()
  const phone = toNepaliMobile(seller?.phone)
  if (!phone) return null

  const { data: firstItem } = await admin
    .from('order_items')
    .select('product_id')
    .eq('order_id', orderId)
    .limit(1)
    .maybeSingle()
  const { data: pin } = firstItem?.product_id
    ? await admin.from('product_pickups').select('address, landmark, latitude, longitude, has_exact_pin').eq('product_id', firstItem.product_id).maybeSingle()
    : { data: null }

  /**
   * A map link, but only from a pin the seller actually dropped.
   *
   * The same columns hold the centre of the listing's city when they gave none, and a rider sent to
   * the middle of Butwal by a link they trust is worse off than one with only a street and a
   * landmark. has_exact_pin is the difference; without it, no link.
   */
  const mapLink =
    pin?.has_exact_pin && Number.isFinite(Number(pin.latitude)) && Number.isFinite(Number(pin.longitude))
      ? `https://maps.google.com/?q=${Number(pin.latitude).toFixed(6)},${Number(pin.longitude).toFixed(6)}`
      : ''

  const address = [pin?.address ?? seller?.location ?? '', pin?.landmark ? `near ${pin.landmark}` : '', mapLink]
    .filter(Boolean)
    .join(', ')
    .trim()
  if (!address) return null

  // Room for the map link: NCM caps the whole ticket message at 500 characters.
  return { name: clip(seller?.full_name ?? 'StudySwaps seller', 60), phone, address: clip(address, 320) }
}
