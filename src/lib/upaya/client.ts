/**
 * Upaya Client API transport — server-side ONLY.
 *
 * NEVER import this from a client component: UPAYA_API_KEY must never reach the browser. The key is a
 * bearer credential for our whole courier account (it can create real pickups), so it is read from the
 * environment on every call and is never logged, never echoed in an error and never returned to a caller.
 *
 * What this module owns:
 *   - base URL per environment, and the X-API-Key header
 *   - unwrapping Upaya's { meta, data } / { meta, errors } envelopes into a value or an UpayaError
 *   - retries: safe on GET, never automatic on a write (see the duplicate warning below)
 *   - a per-instance throttle, so a burst of our own traffic does not earn a 429
 *
 * Duplicate orders: POST /add-order does NOT de-duplicate. The docs are explicit that a timed-out
 * create which is simply retried can produce two orders and two pickups, so this module will not retry
 * a write by itself. The recovery path (search /order-lists by our reference before resending) lives in
 * service.ts, which is the only thing that should ever resend a create.
 */
import { UPAYA_RATE_LIMIT_PER_MIN, type UpayaMeta } from './types'

/* ------------------------------------------------------------------ *
 * Configuration
 * ------------------------------------------------------------------ */

const BASE_URLS = {
  production: 'https://portal-api.upaya.com.np/api/v1/client',
  staging: 'https://staging-api.upaya.com.np/api/v1/client',
} as const

export type UpayaEnvironment = keyof typeof BASE_URLS

/**
 * Which Upaya account to talk to. Defaults to staging: going live is a deliberate act (see the
 * go-live checklist), never something a missing environment variable does for us.
 *
 * API keys are not shared between environments — each one's key comes from that portal's Profile page.
 */
export function upayaEnvironment(): UpayaEnvironment {
  return process.env.UPAYA_ENVIRONMENT === 'production' ? 'production' : 'staging'
}

/** The documented path every Upaya client endpoint hangs off. */
const API_PATH = '/api/v1/client'

/**
 * The base URL, with the commonest misconfiguration repaired.
 *
 * Setting UPAYA_BASE_URL to the bare host is an easy mistake — the portal, the docs and the API all
 * live on upaya.com.np — and it fails in the worst possible way: their web app answers with an HTML
 * 404 page, our rate call treats it as an unavailable rate, and every order quietly falls back to the
 * old distance formula. Nothing errors, and the only symptom is a margin that drifts.
 *
 * So an override with no API path gets one, loudly.
 */
export function upayaBaseUrl(): string {
  const override = (process.env.UPAYA_BASE_URL || '').trim().replace(/\/+$/, '')
  if (!override) return BASE_URLS[upayaEnvironment()]

  if (!override.includes('/api/')) {
    console.warn(
      `[Upaya] UPAYA_BASE_URL is "${override}", which has no API path — using "${override}${API_PATH}". ` +
        `Set it to the full base URL (e.g. ${BASE_URLS.production}) or leave it empty to use the built-in one.`,
    )
    return `${override}${API_PATH}`
  }
  return override
}

/** The service type to book with. Only the types in our contract are accepted, so this is configurable. */
export const upayaServiceTypeId = () => Number(process.env.UPAYA_SERVICE_TYPE_ID || 3)

/** Fallback product category when a listing's own category has no Upaya equivalent. 18 = Misc. */
export const upayaDefaultCategoryId = () => Number(process.env.UPAYA_DEFAULT_CATEGORY_ID || 18)

/** True when a key is configured. Every Upaya feature degrades quietly to "off" when it is not. */
export function isUpayaConfigured(): boolean {
  return (process.env.UPAYA_API_KEY || '').trim().length > 0
}

function apiKey(): string {
  const key = (process.env.UPAYA_API_KEY || '').trim()
  if (!key) throw new UpayaError('Upaya is not configured (UPAYA_API_KEY is unset)', { status: 0, code: 'not_configured' })
  // The docs state keys are 32 characters and that a wrong-length key is rejected with 401. Warn rather
  // than refuse: a future key length should not take our deliveries offline.
  if (key.length !== 32) console.warn(`[Upaya] API key is ${key.length} characters; the documented length is 32`)
  return key
}

/* ------------------------------------------------------------------ *
 * Errors
 * ------------------------------------------------------------------ */

export interface UpayaErrorInit {
  /** HTTP status, or 0 for a transport/timeout failure. */
  status: number
  /** errors[0].code when Upaya sends one. */
  code?: string | number
  /** errors[0].detail — the field-level message, e.g. "The orders.0.area_id field is required." */
  detail?: string
  /**
   * Every errors[].detail, not just the first. A 422 from /add-order names ONE entry per invalid
   * field, so the full list is the only way to see all of them — which is what the pickup-field probe
   * in pickup.ts reads.
   */
  details?: string[]
  retryable?: boolean
  /** Seconds from the Retry-After header on a 429. */
  retryAfter?: number
}

/**
 * A failed Upaya call. `detail` is the message the docs tell us to log; it names the offending field
 * (e.g. "orders.2.area_id") on a 422, which is the single most useful thing in an incident.
 */
export class UpayaError extends Error {
  readonly status: number
  readonly code?: string | number
  readonly detail?: string
  readonly details: string[]
  readonly retryable: boolean
  readonly retryAfter?: number

  constructor(message: string, init: UpayaErrorInit) {
    super(message)
    this.name = 'UpayaError'
    this.status = init.status
    this.code = init.code
    this.detail = init.detail
    this.details = init.details ?? (init.detail ? [init.detail] : [])
    this.retryable = init.retryable ?? false
    this.retryAfter = init.retryAfter
  }

  /** Safe to show an admin: status plus Upaya's own detail, with nothing of ours attached. */
  get summary(): string {
    return `${this.status || 'network'}: ${this.detail || this.message}`
  }
}

/** 429 and 5xx are the only statuses the docs call retryable; a transport failure (status 0) also is. */
const isRetryableStatus = (status: number) => status === 0 || status === 429 || status >= 500

/* ------------------------------------------------------------------ *
 * Throttle (per process)
 * ------------------------------------------------------------------ */

/**
 * Upaya allows 100 requests per minute. This keeps our own bursts under that by spacing calls out
 * rather than letting them fail, which matters most for the reconcile job (one /track-order per open
 * order). It is per-instance, so a horizontally scaled deployment can still hit the account limit —
 * that is why 429 is retried with Retry-After as well.
 */
const RESERVE = 10
const windowHits: number[] = []

async function throttle(): Promise<void> {
  for (;;) {
    const now = Date.now()
    while (windowHits.length && now - windowHits[0] >= 60_000) windowHits.shift()
    if (windowHits.length < UPAYA_RATE_LIMIT_PER_MIN - RESERVE) {
      windowHits.push(now)
      return
    }
    const wait = Math.max(50, 60_000 - (now - windowHits[0]))
    await sleep(Math.min(wait, 5_000))
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/* ------------------------------------------------------------------ *
 * Request
 * ------------------------------------------------------------------ */

export interface UpayaRequest {
  method?: 'GET' | 'POST' | 'PUT'
  /** Path relative to the base URL, e.g. "/locations" or `/track-order/${code}`. */
  path: string
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  /** Milliseconds. Upaya's own samples use 30s. */
  timeoutMs?: number
  /**
   * Attempts for a retryable failure. Defaults to 3 for GET and 1 for writes — a write is never retried
   * automatically, because /add-order can duplicate.
   */
  attempts?: number
}

export interface UpayaResponse<T> {
  data: T
  meta?: UpayaMeta
  status: number
}

interface Envelope {
  meta?: UpayaMeta
  data?: unknown
  errors?: { code?: string | number; title?: string; detail?: string }[]
  /** /orders/{code}/comments answers in this shape instead of the usual envelope. */
  success?: boolean
  message?: string
}

function buildUrl(path: string, query?: UpayaRequest['query']): string {
  const url = new URL(`${upayaBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`)
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
  }
  return url.toString()
}

/** Pull a usable message out of whatever came back, without ever surfacing our own request. */
function errorFrom(status: number, retryAfter: number | undefined, body: Envelope | null, text: string): UpayaError {
  const first = body?.errors?.[0]

  /**
   * An HTML answer means we did not reach the API at all.
   *
   * Upaya's web app serves a styled 404 for any path it does not recognise, so a wrong base URL comes
   * back as a page rather than an error. Dumping that page into a Telegram alert tells an operator
   * nothing; naming the actual cause tells them exactly what to change.
   */
  if (!body && /<\s*(!doctype|html)\b/i.test(text)) {
    return new UpayaError(
      `Upaya returned an HTML page, not JSON (HTTP ${status}). The base URL is almost certainly wrong — ` +
        `it should end in ${API_PATH}, and is currently "${upayaBaseUrl()}". Check UPAYA_BASE_URL.`,
      { status, code: 'not_an_api_response', retryable: false },
    )
  }

  const detail = first?.detail || first?.title || body?.message || (text ? text.slice(0, 300) : '')
  const message = detail || `Upaya request failed with HTTP ${status}`
  const details = (body?.errors ?? [])
    .map((e) => e?.detail || e?.title || '')
    .filter((d): d is string => !!d)
  return new UpayaError(message, {
    status,
    code: first?.code,
    detail: detail || undefined,
    details: details.length ? details : undefined,
    retryable: isRetryableStatus(status),
    retryAfter,
  })
}

/**
 * One Upaya API call.
 *
 * Throws UpayaError on any non-2xx answer or transport failure, so callers can branch on `.status`
 * (404 = not ours, 422 = validation, 429 = slow down) instead of inspecting response bodies.
 */
export async function upayaFetch<T = unknown>(req: UpayaRequest): Promise<UpayaResponse<T>> {
  const method = req.method ?? 'GET'
  const isWrite = method !== 'GET'
  const attempts = Math.max(1, req.attempts ?? (isWrite ? 1 : 3))
  const timeoutMs = req.timeoutMs ?? 30_000
  const url = buildUrl(req.path, req.query)
  const key = apiKey()

  let lastError: UpayaError | null = null

  for (let attempt = 1; attempt <= attempts; attempt++) {
    await throttle()

    let status = 0
    let retryAfter: number | undefined
    let text = ''
    let parsed: Envelope | null = null

    try {
      const res = await fetch(url, {
        method,
        headers: {
          'X-API-Key': key,
          Accept: 'application/json',
          ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      })

      status = res.status
      const header = res.headers.get('retry-after')
      retryAfter = header ? Number(header) || undefined : undefined
      text = await res.text()
      try {
        parsed = text ? (JSON.parse(text) as Envelope) : null
      } catch {
        parsed = null
      }

      if (res.ok) {
        // Most endpoints answer { meta, data }. The comment endpoint answers { success, message, data }.
        // A couple of 200s still carry an `errors` array, so treat that as a failure however it arrives.
        if (parsed?.errors?.length) throw errorFrom(status, retryAfter, parsed, text)
        return {
          data: (parsed && 'data' in parsed ? parsed.data : parsed) as T,
          meta: parsed?.meta,
          status,
        }
      }

      throw errorFrom(status, retryAfter, parsed, text)
    } catch (err) {
      const error =
        err instanceof UpayaError
          ? err
          : new UpayaError(
              err instanceof Error && err.name === 'TimeoutError'
                ? `Upaya did not respond within ${timeoutMs}ms`
                : 'Could not reach Upaya',
              { status: 0, code: 'network', retryable: true },
            )

      lastError = error
      const canRetry = attempt < attempts && error.retryable
      if (!canRetry) break

      // 429 tells us exactly how long to wait; otherwise 2s, 4s, 8s as the docs suggest.
      const backoff = error.retryAfter ? error.retryAfter * 1000 : 2 ** attempt * 1000
      await sleep(Math.min(backoff, 30_000))
    }
  }

  // The path is safe to log (no key, no customer data); the key itself is only ever in the header.
  console.error(`[Upaya] ${method} ${req.path} failed -> ${lastError?.summary ?? 'unknown error'}`)
  throw lastError ?? new UpayaError('Upaya request failed', { status: 0 })
}
