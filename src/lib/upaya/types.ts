/**
 * Upaya Client API — wire types and fixed value lists.
 *
 * Source: the Upaya portal's own "API & Webhooks" reference (v1).
 *   Base URL   https://portal-api.upaya.com.np/api/v1/client   (staging: https://staging-api.upaya.com.np/api/v1/client)
 *   Auth       X-API-Key: <32-char key>
 *   Requests   snake_case. Responses camelCase. Webhooks snake_case.
 *   Money      NPR, plain numbers. Times are Nepal time (UTC+05:45), "YYYY-MM-DD HH:mm:ss".
 *
 * v1 adds fields without notice, so every response type here is read as a partial: we pick out the
 * handful of fields the docs tell us to rely on and ignore the rest.
 */

/* ------------------------------------------------------------------ *
 * Fixed value lists
 * ------------------------------------------------------------------ */

/** Upaya order types. StudySwaps only ever sends `delivery_order` (see service.ts). */
export const UPAYA_ORDER_TYPES = ['delivery_order', 'return_order', 'exchange_order'] as const
export type UpayaOrderType = (typeof UPAYA_ORDER_TYPES)[number]

/**
 * Service types, from the reference-data table. Only the ones in your contract are accepted —
 * anything else comes back 422, so the chosen id lives in UPAYA_SERVICE_TYPE_ID (env), not in code.
 */
export const UPAYA_SERVICE_TYPES = {
  3: 'Door To Door Delivery',
  9: 'Door To Branch Delivery',
  5: 'Branch To Branch Delivery',
  6: 'Activation Delivery',
  7: 'Bulk Delivery',
} as const

/** Pickup windows Upaya runs. Informational: pickups follow the account schedule, not the order. */
export const UPAYA_PICKUP_SLOTS = ['07:00-09:00', '09:00-12:00', '12:00-17:00', '17:00-20:00'] as const

/** Hard limit from the COD table. */
export const UPAYA_MAX_COD = 500_000

/** /add-order accepts at most this many orders per request. */
export const UPAYA_MAX_BATCH = 100

/** Documented rate limit: 100 requests per minute, per account. */
export const UPAYA_RATE_LIMIT_PER_MIN = 100

/* ------------------------------------------------------------------ *
 * Order statuses
 * ------------------------------------------------------------------ */

/**
 * Every status in the reference table, in lifecycle order. Webhooks and /order-lists send these
 * exact values; /track-order sends the same thing in title case ("Picked Up By Rider").
 *
 * New statuses can be added at any time. Code must never fail on an unknown one — see
 * classifyUpayaStatus in status.ts, which treats anything unrecognised as "in progress".
 */
export const UPAYA_STATUSES = [
  'unassigned-pickup',
  'assigned-pickup',
  'picked-up-by-rider',
  'failed-pickup',
  'inbound-at-warehouse',
  'midmile-sortation',
  'prepared-for-transit',
  'in-transit-to-hub',
  'in-transit',
  'received-at-hub',
  'ready-for-dispatch',
  'dispatched-with-rider',
  'delivered',
  'on-field-failed-delivery',
  'hold',
  'redirected',
  'followup-for-return',
  'confirmed-for-return',
  'return-processed-from-hub',
  'return-received-at-central-facility',
  'out-for-return',
  'on-field-failed-return',
  'returned-to-vendor',
  'loss-and-damage',
  'dispose',
  'cancelled',
] as const
export type UpayaStatus = (typeof UPAYA_STATUSES)[number]

/** No further updates arrive after one of these. */
export const UPAYA_FINAL_STATUSES: readonly UpayaStatus[] = [
  'delivered',
  'returned-to-vendor',
  'cancelled',
  'loss-and-damage',
  'dispose',
] as const

/** The `status` filter accepted by /order-lists — a coarse grouping, not the status values above. */
export const UPAYA_LIST_FILTERS = [
  'unassigned',
  'ready-to-pick',
  'in-progress',
  'dispatched',
  'delivered',
  'failed-deliveries',
  'rto',
  'canceled',
] as const
export type UpayaListFilter = (typeof UPAYA_LIST_FILTERS)[number]

/* ------------------------------------------------------------------ *
 * Requests
 * ------------------------------------------------------------------ */

/** POST /order-rates */
export interface UpayaRateRequest {
  /** kg, > 0. Required unless dimensions are sent. */
  initial_weight?: number
  /** Destination *location* id — not an area id. */
  location_id: number
  service_type_id: number
  order_type: UpayaOrderType
  /** cm, min 0.1. Omit or null when unknown. */
  length?: number | null
  breadth?: number | null
  height?: number | null
}

/** One order inside POST /add-order. */
export interface UpayaOrderInput {
  receiver_name: string
  /** 10-digit Nepal mobile, digits only. */
  receiver_contact: string
  receiver_alternate_number?: string
  /** Max 100 chars — the rider reads this. */
  receiver_address: string
  /** Max 250. Strongly improves first-attempt delivery. */
  receiver_landmark?: string
  /** areas[].id from /locations. */
  area_id: number
  service_type_id: number
  product_category_id: number
  /** Max 2500. */
  product_description?: string
  /** Declared value in NPR, min 1. Used for claims. */
  product_price: number
  /** Cash the rider collects, 0-500000. 0 when already paid. */
  cod_amount: number
  /** kg, > 0. */
  weight: number
  length?: number
  breadth?: number
  height?: number
  order_type: UpayaOrderType
  /** Our own id. Letters, numbers, underscore and space only, max 250. NOT checked for uniqueness by Upaya. */
  order_reference_id?: string
  /** Max 250, shown to the rider. */
  client_note?: string

  /* exchange_order only */
  return_product_name?: string
  return_product_weight?: number
  return_product_category_id?: number
  return_item_value?: number
  return_product_description?: string
  /** These three keys must be PRESENT for an exchange order (null is fine) or the API returns an "Undefined array key" error. */
  return_product_length?: number | null
  return_product_breadth?: number | null
  return_product_height?: number | null
}

/* ------------------------------------------------------------------ *
 * Responses
 * ------------------------------------------------------------------ */

export interface UpayaMeta {
  api?: { version?: number }
  pagination?: {
    total?: number
    count?: number
    perPage?: number
    currentPage?: number
    totalPages?: number
  }
}

/** An area inside a location. `searchTitle` is the human "Area, City" string we match addresses against. */
export interface UpayaArea {
  id: number
  name: string
  searchTitle?: string
}

/**
 * A delivery location. Without `pagination` the hub field is `hubName`; with `pagination=true` it is
 * `hub` — so both are optional here and areas.ts reads whichever is present.
 */
export interface UpayaLocation {
  id: number
  name: string
  hubName?: string
  hub?: string
  areas?: UpayaArea[]
}

export interface UpayaRate {
  fromLocationId?: number
  toLocationId?: number
  /** Estimate only: the final charge uses the weight measured at the hub. */
  totalDeliveryCharge?: number
  totalReturnCharge?: number
  targetWeight?: number
}

/** One row of the data.data array returned by /add-order. Match these to your input by orderReferenceId. */
export interface UpayaCreatedOrder {
  trackingCode: string
  orderReferenceId?: string | null
}

export interface UpayaTrackingEvent {
  createdAt?: string
  /** Title case, e.g. "Dispatched With Rider". */
  status?: string
  activityType?: string
  activityBy?: string
  hubName?: string
  actionRemarks?: string
}

export interface UpayaProofBlock {
  signature?: string
  images?: string[]
}

/**
 * GET /track-order/{tracking_code}.
 *
 * Note the display-string fields: `status` is title case, and `itemValue` / `chargeableWeight` arrive
 * as "Rs. 2450" / "1 kg". Never parse those for accounting — use our own stored amounts.
 * Missing values come back as "N/A" or "" rather than null.
 */
export interface UpayaTrackedOrder {
  createdDate?: string
  deliveryOrReturnDate?: string
  latestUpdateDate?: string
  /** The tracking code, despite the name. */
  orderId?: string
  refId?: string
  status?: string
  receiverName?: string
  receiverContact?: string
  receiverAddress?: string
  receiverLandmark?: string
  areaName?: string
  receiverHub?: string
  productCategory?: string
  itemValue?: string
  chargeableWeight?: string
  codAmount?: number | string
  codSettlementStatus?: string
  serviceCharge?: number | string
  serviceChargeStatus?: string
  trackingHistory?: UpayaTrackingEvent[]
  comments?: { userName?: string; comment?: string; isClient?: boolean }[]
  proof?: {
    proofOfPickup?: UpayaProofBlock
    proofOfDelivery?: UpayaProofBlock
    proofOfReturn?: UpayaProofBlock
  }
}

/** One row of GET /order-lists. `codAmount` is a STRING here — convert before doing arithmetic. */
export interface UpayaOrderListRow {
  id?: number
  trackingCode: string
  receiverName?: string
  receiverAddress?: string
  receiverContact?: string
  currentStatus?: string
  currentStatusDisplay?: string
  codAmount?: string | number
  deliveryDate?: string
  service?: { id?: number; title?: string; slug?: string }
  orderType?: string
}

/* ------------------------------------------------------------------ *
 * Webhooks (snake_case, unsigned)
 * ------------------------------------------------------------------ */

export interface UpayaWebhookBase {
  update_type?: 'order_status' | 'comment' | string
  order_id?: number
  tracking_code?: string
  /** Our reference, as sent — Upaya strips spaces and a `ref-` prefix. */
  order_reference_id?: string | null
  webhook_url?: string | null
  client_id?: number
  /** Present (true) on events fired by the staging "Send test event" button. */
  test?: boolean
}

export interface UpayaStatusWebhook extends UpayaWebhookBase {
  update_type: 'order_status'
  status?: string
  service_type_id?: number | null
  service_type_name?: string | null
  cod_amount?: number | null
  current_hub?: string | null
}

export interface UpayaCommentWebhook extends UpayaWebhookBase {
  update_type: 'comment'
  comment?: string
  commented_at?: string
  commented_by?: string
}

export type UpayaWebhook = UpayaStatusWebhook | UpayaCommentWebhook
