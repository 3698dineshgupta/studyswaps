/**
 * NCM transport — server-side ONLY.
 *
 * NCM_TOKEN is a vendor credential that can create real pickups, so it is read from the environment
 * on every call and never logged, echoed or returned.
 *
 * Differences from the Upaya client that shaped this one:
 *   - the configured base is the HOST, because NCM mixes /api/v1 and /api/v2 paths
 *   - auth is `Authorization: Token <token>`, not a custom header
 *   - errors come back as { detail } or { message } or { Error: { field: reason } }, so three shapes
 *     are normalised into one message
 *
 * Order creation is never retried automatically. NCM's docs ask vendors to "avoid duplication of
 * order creation", and nothing in the API de-duplicates, so a blind resend of a timed-out create is
 * a second parcel. Recovery goes through findByReference() in service.ts.
 */

const DEFAULT_HOST = 'https://demo.nepalcanmove.com'

/**
 * The host to talk to.
 *
 * Every URL in NCM's documentation is the demo host. There is no published production host, so this
 * must be set explicitly before real parcels are created — and `isNcmProduction` exists so the rest
 * of the code can tell whether it is pointed at a sandbox.
 */
export function ncmHost(): string {
  return (process.env.NCM_HOST || DEFAULT_HOST).trim().replace(/\/+$/, '')
}

/**
 * False while pointed at the documented demo host, which is the default.
 *
 * Parses the hostname rather than matching the URL: `/(^|\.)demo\./` never matches
 * "https://demo.nepalcanmove.com", because there the "demo." is preceded by a slash. That bug made
 * the sandbox announce itself as production, which is the wrong way round for a mistake like this.
 */
export function isNcmProduction(): boolean {
  try {
    return !/^demo\./i.test(new URL(ncmHost()).hostname)
  } catch {
    return false
  }
}

export const isNcmConfigured = () => (process.env.NCM_TOKEN || '').trim().length > 0

/** The branch our parcels leave from, when a listing does not name one. */
export const ncmDefaultBranch = () => (process.env.NCM_DEFAULT_BRANCH || '').trim()

/** Door2Door by default: NCM collects and delivers, which is the whole point of using them. */
export const ncmDeliveryType = () => (process.env.NCM_DELIVERY_TYPE || 'Door2Door').trim()

/**
 * Where NCM collects from.
 *
 *   ticket  THE DEFAULT. A Pickup ticket is raised per order carrying the seller's address, so an
 *           NCM rider collects from their door. The order itself still only names a branch, because
 *           POST /order/create has no sender address field — the ticket is what carries the address.
 *   branch  the parcel leaves from our own registered address for that branch, and somebody at
 *           StudySwaps brings it in from the seller first.
 *
 * `ticket` is the default because it is the arrangement this marketplace runs on: every order is
 * collected from a different student. Defaulting to `branch` would mean a deploy that forgot the
 * variable quietly stopped requesting collections — parcels created, nobody sent, and no error.
 */
export const ncmPickupMode = () => (process.env.NCM_PICKUP_MODE === 'branch' ? 'branch' : 'ticket')

function token(): string {
  const t = (process.env.NCM_TOKEN || '').trim()
  if (!t) throw new NcmError('NCM is not configured (NCM_TOKEN is unset)', { status: 0, code: 'not_configured' })
  return t
}

export interface NcmErrorInit {
  status: number
  code?: string
  detail?: string
  /** Field-level reasons from a 400, e.g. { phone: "Invalid Phone Number" }. */
  fields?: Record<string, string>
  retryable?: boolean
}

export class NcmError extends Error {
  readonly status: number
  readonly code?: string
  readonly detail?: string
  readonly fields: Record<string, string>
  readonly retryable: boolean

  constructor(message: string, init: NcmErrorInit) {
    super(message)
    this.name = 'NcmError'
    this.status = init.status
    this.code = init.code
    this.detail = init.detail
    this.fields = init.fields ?? {}
    this.retryable = init.retryable ?? false
  }

  /** Safe to log or show an operator: status plus NCM's own reason, nothing of ours. */
  get summary(): string {
    const fields = Object.entries(this.fields).map(([k, v]) => `${k}: ${v}`).join('; ')
    return `${this.status || 'network'}: ${this.detail || this.message}${fields ? ` (${fields})` : ''}`
  }
}

const isRetryableStatus = (s: number) => s === 0 || s === 429 || s >= 500
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface NcmRequest {
  method?: 'GET' | 'POST'
  /** Path including the api version, e.g. "/api/v1/order/create". */
  path: string
  query?: Record<string, string | number | undefined>
  body?: unknown
  timeoutMs?: number
  /** Defaults to 3 for GET and 1 for writes — a write is never retried automatically. */
  attempts?: number
}

function buildUrl(path: string, query?: NcmRequest['query']): string {
  const url = new URL(`${ncmHost()}${path.startsWith('/') ? path : `/${path}`}`)
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
  }
  return url.toString()
}

/** Turn any of NCM's three error shapes, or an HTML page, into one NcmError. */
function errorFrom(status: number, body: Record<string, unknown> | null, text: string): NcmError {
  // A web page means we never reached the API — almost always a wrong NCM_HOST.
  if (!body && /<\s*(!doctype|html)\b/i.test(text)) {
    return new NcmError(
      `NCM returned an HTML page, not JSON (HTTP ${status}). The host is probably wrong — currently "${ncmHost()}". Check NCM_HOST.`,
      { status, code: 'not_an_api_response' },
    )
  }

  // { "Error": { "phone": "Invalid Phone Number", ... } } from order/comment creation.
  const fieldBag = body?.Error ?? body?.error
  const fields: Record<string, string> = {}
  if (fieldBag && typeof fieldBag === 'object' && !Array.isArray(fieldBag)) {
    for (const [k, v] of Object.entries(fieldBag as Record<string, unknown>)) fields[k] = String(v)
  }

  const detail =
    (typeof body?.detail === 'string' ? body.detail : '') ||
    (typeof body?.message === 'string' ? body.message : '') ||
    Object.values(fields)[0] ||
    (text ? text.slice(0, 200) : '')

  return new NcmError(detail || `NCM request failed with HTTP ${status}`, {
    status,
    detail: detail || undefined,
    fields,
    retryable: isRetryableStatus(status),
  })
}

export interface NcmResponse<T> {
  data: T
  status: number
}

/** One NCM API call. Throws NcmError on any non-2xx or transport failure. */
export async function ncmFetch<T = unknown>(req: NcmRequest): Promise<NcmResponse<T>> {
  const method = req.method ?? 'GET'
  const attempts = Math.max(1, req.attempts ?? (method === 'GET' ? 3 : 1))
  const timeoutMs = req.timeoutMs ?? 30_000
  const url = buildUrl(req.path, req.query)
  const auth = token()

  let last: NcmError | null = null

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Token ${auth}`,
          Accept: 'application/json',
          ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      })

      const text = await res.text()
      let parsed: Record<string, unknown> | null = null
      try {
        parsed = text ? JSON.parse(text) : null
      } catch {
        parsed = null
      }

      if (res.ok) return { data: (parsed ?? null) as T, status: res.status }
      throw errorFrom(res.status, parsed, text)
    } catch (err) {
      const error =
        err instanceof NcmError
          ? err
          : new NcmError(
              err instanceof Error && err.name === 'TimeoutError'
                ? `NCM did not respond within ${timeoutMs}ms`
                : 'Could not reach NCM',
              { status: 0, code: 'network', retryable: true },
            )
      last = error
      if (attempt >= attempts || !error.retryable) break
      await sleep(Math.min(2 ** attempt * 1000, 15_000))
    }
  }

  // The path is safe to log; the token only ever lives in the header.
  console.error(`[NCM] ${method} ${req.path} failed -> ${last?.summary ?? 'unknown error'}`)
  throw last ?? new NcmError('NCM request failed', { status: 0 })
}
