/**
 * Nepal Can Move (NCM) — wire types and fixed value lists.
 *
 *   Host     https://demo.nepalcanmove.com   (the only host in the docs; production differs)
 *   Auth     Authorization: Token <vendor token>
 *   Paths    a mix of /api/v1 and /api/v2, so the configured base is the HOST only
 *   Limits   1,000 order creations per day, 20,000 reads
 *
 * Addressing is by BRANCH, not by area id. An order travels from `fbranch` to `branch`, both named
 * strings, with the customer's street address as free text. That removes the area-matching problem
 * the Upaya integration needed entirely — the destination is chosen from a list and nothing is guessed.
 */

/** How the parcel is handed over at each end. Decides the charge and the label's delivery_type. */
export const NCM_DELIVERY_TYPES = ['Door2Door', 'Branch2Door', 'Door2Branch', 'Branch2Branch'] as const
export type NcmDeliveryType = (typeof NCM_DELIVERY_TYPES)[number]

/**
 * The same four, spelled the way the shipping-rate endpoint wants them. The create endpoint and the
 * rate endpoint disagree on these names, which is exactly the sort of thing to encode once.
 */
export const NCM_RATE_TYPE: Record<NcmDeliveryType, string> = {
  Door2Door: 'Pickup/Collect',
  Branch2Door: 'Send',
  Door2Branch: 'D2B',
  Branch2Branch: 'B2B',
}

/** Vendor ticket types. `Pickup` is the documented way to request a collection at an address. */
export const NCM_TICKET_TYPES = ['General', 'Order Processing', 'Return', 'Pickup'] as const
export type NcmTicketType = (typeof NCM_TICKET_TYPES)[number]

/* ------------------------------------------------------------------ *
 * Statuses
 * ------------------------------------------------------------------ */

/**
 * Webhook event identifiers. The docs are explicit that `event` is what to branch on and `status` is
 * a display label that "can differ from the order's status in NCM" — so nothing keys off `status`.
 */
export const NCM_EVENTS = [
  'pickup_completed',
  'dropoff_collected',
  'order_dispatched',
  'order_arrived',
  'sent_for_delivery',
  'returned_to_warehouse',
  'delivery_completed',
  'order_marked_rtv',
  'send_to_vendor',
  'rtv_delivery',
  'refund_initiated',
  'exchange_initiated',
  'comment_added',
] as const
export type NcmEvent = (typeof NCM_EVENTS)[number]

/**
 * Status labels as the polling endpoints return them (`/order/status`, `/orders/statuses`,
 * `last_delivery_status`). These are NOT the event names, and the two sets do not line up one to one.
 */
export const NCM_STATUS_LABELS = [
  'Pickup Order Created',
  'Drop off Order Created',
  'Sent for Pickup',
  'Pickup Complete',
  'Drop off Order Collected',
  'Dispatched',
  'Arrived',
  'Sent for Delivery',
  'Returned to Warehouse',
  'Delivered',
  'Order Marked Return',
  'Sent to Vendor',
  'Send to Vendor',
  'RTV Delivered',
  'Refund Initiated',
  'Exchange Initiated',
] as const

/* ------------------------------------------------------------------ *
 * Requests
 * ------------------------------------------------------------------ */

/** POST /api/v1/order/create */
export interface NcmCreateOrder {
  /** Customer name. */
  name: string
  /** Customer phone. */
  phone: string
  phone2?: string
  /**
   * COD amount INCLUDING delivery. Zero for a prepaid order — StudySwaps collects through eSewa
   * before anything ships, so a rider must never ask for money.
   */
  cod_charge: string
  /** Free-text customer address. There is no area id to resolve. */
  address: string
  /** Origin branch name, from the vendor's assigned branches. */
  fbranch: string
  /** Destination branch name. */
  branch: string
  package?: string
  /** Our own order reference. */
  vref_id?: string
  instruction?: string
  delivery_type?: NcmDeliveryType
  /** Kilograms, as a string. Defaults to 1 at their end when omitted. */
  weight?: string
}

/* ------------------------------------------------------------------ *
 * Responses
 * ------------------------------------------------------------------ */

export interface NcmCreatedOrder {
  Message?: string
  orderid: number
}

export interface NcmBranch {
  name?: string
  /** The docs show branch objects with phone, covered areas, district and region; shapes vary. */
  district?: string
  region?: string
  phone?: string
  covered_areas?: string | string[]
  [key: string]: unknown
}

export interface NcmRate {
  /** The docs do not pin the response shape; charge is read defensively in service.ts. */
  [key: string]: unknown
}

export interface NcmOrderDetail {
  orderid?: number
  cod_charge?: string
  delivery_charge?: string
  last_delivery_status?: string
  payment_status?: string
}

export interface NcmStatusRow {
  orderid?: number
  status?: string
  added_time?: string
}

export interface NcmComment {
  orderid?: number
  comments?: string
  addedBy?: string
  added_time?: string
}

/** POST /api/v1/orders/statuses — the bulk read the reconcile job is built on. */
export interface NcmBulkStatuses {
  result?: Record<string, string>
  /** Ids NCM could not resolve. */
  errors?: number[]
}

/* ------------------------------------------------------------------ *
 * Webhooks
 * ------------------------------------------------------------------ */

/**
 * NCM sends three payload shapes to one URL, and a fourth to the comment URL. The only field present
 * in all of them is `event`, which is why everything branches on it.
 *
 * Note `order_id` (single) versus `order_ids` (bulk): the docs say to read both, because which one
 * arrives depends on the event.
 */
export interface NcmWebhookBase {
  event?: string
  status?: string
  timestamp?: string
  /** Present on the portal's and the API's test payloads. */
  test?: boolean
}

export interface NcmSingleWebhook extends NcmWebhookBase {
  order_id: string
  cod_charge?: string | null
  delivery_charge?: string
}

export interface NcmBulkWebhook extends NcmWebhookBase {
  order_ids: string[]
  /** order_marked_rtv and returned_to_warehouse only, and only when a reason was entered. */
  returnReason?: string
  /** rtv_delivery only: the final charge for each returned order. */
  orders?: { order_id: string; delivery_charge?: string }[]
}

export interface NcmRefundWebhook extends NcmWebhookBase {
  order_id: string
  customer_order?: { order_id: string; cod_charge?: string | null; delivery_charge?: string }
  refund_order?: { order_id: string; cod_charge?: string | null; delivery_charge?: string }
  exchange_order?: { order_id: string; cod_charge?: string | null; delivery_charge?: string }
}

export interface NcmCommentWebhook extends NcmWebhookBase {
  order_id: string
  comment?: string
  comment_id?: string
  /** 'Action' when it needs something from us, otherwise 'Info'. */
  comment_type?: string
  display?: string
}

export type NcmWebhook = NcmSingleWebhook | NcmBulkWebhook | NcmRefundWebhook | NcmCommentWebhook

/** Every order id a payload refers to, whichever shape it is. */
export function webhookOrderIds(payload: unknown): string[] {
  const p = (payload ?? {}) as Record<string, unknown>
  const ids: string[] = []
  if (typeof p.order_id === 'string' || typeof p.order_id === 'number') ids.push(String(p.order_id))
  if (Array.isArray(p.order_ids)) for (const id of p.order_ids) ids.push(String(id))
  return [...new Set(ids.filter(Boolean))]
}
