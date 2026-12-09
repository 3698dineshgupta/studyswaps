/**
 * The HTTP transport: envelope unwrapping, error shape, and the retry policy.
 *
 * The retry rules matter more than they look. /add-order does not de-duplicate, so a transport that
 * quietly retries a write produces two parcels and two pickups for one order — a real cost to the
 * business and a confusing experience for the buyer. These tests hold that line.
 */
import { UpayaError, upayaBaseUrl, upayaEnvironment, upayaFetch, isUpayaConfigured } from '@/lib/upaya/client'

const KEY = 'x'.repeat(32)

/* eslint-disable @typescript-eslint/no-explicit-any */
const ok = (body: unknown) =>
  ({ ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify(body) }) as any

const fail = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  ({
    ok: false,
    status,
    headers: { get: (h: string) => headers[h.toLowerCase()] ?? null },
    text: async () => JSON.stringify(body),
  }) as any

// `headers` is only read on the failure path, so give the success shape a get() too.
const okRes = (body: unknown) => ({ ...ok(body), headers: { get: () => null } }) as any

const envError = { meta: { api: { version: 1 } }, errors: [{ code: 401, title: 'Invalid API Key', detail: 'Invalid API Key' }] }

describe('configuration', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env.UPAYA_ENVIRONMENT = saved.UPAYA_ENVIRONMENT
    process.env.UPAYA_BASE_URL = saved.UPAYA_BASE_URL
    process.env.UPAYA_API_KEY = saved.UPAYA_API_KEY
  })

  it('defaults to staging, so going live is always deliberate', () => {
    delete process.env.UPAYA_ENVIRONMENT
    delete process.env.UPAYA_BASE_URL
    expect(upayaEnvironment()).toBe('staging')
    expect(upayaBaseUrl()).toBe('https://staging-api.upaya.com.np/api/v1/client')
  })

  it('uses the documented production base URL when asked', () => {
    process.env.UPAYA_ENVIRONMENT = 'production'
    delete process.env.UPAYA_BASE_URL
    expect(upayaBaseUrl()).toBe('https://portal-api.upaya.com.np/api/v1/client')
  })

  it('reports itself unconfigured when there is no key', () => {
    delete process.env.UPAYA_API_KEY
    expect(isUpayaConfigured()).toBe(false)
  })
})

describe('upayaFetch', () => {
  const originalFetch = global.fetch
  let calls: { url: string; init: RequestInit }[]

  beforeEach(() => {
    process.env.UPAYA_API_KEY = KEY
    process.env.UPAYA_ENVIRONMENT = 'staging'
    delete process.env.UPAYA_BASE_URL
    calls = []
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  const stub = (responses: unknown[]) => {
    let i = 0
    global.fetch = jest.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init })
      const r = responses[Math.min(i, responses.length - 1)]
      i++
      if (r instanceof Error) throw r
      return r
    }) as any
  }

  it('sends the key in X-API-Key and never in the URL', async () => {
    stub([okRes({ meta: {}, data: [{ id: 603 }] })])
    await upayaFetch({ path: '/locations' })

    expect((calls[0].init.headers as any)['X-API-Key']).toBe(KEY)
    expect(calls[0].url).not.toContain(KEY)
    expect(calls[0].url).toBe('https://staging-api.upaya.com.np/api/v1/client/locations')
  })

  it('always sends length/breadth/height to /order-rates, even as null', async () => {
    // Verified against production: omitting these answers 401 `Undefined array key "length"`, the
    // same PHP fault the docs describe for exchange orders. The failure is invisible in normal
    // operation because the rate fallback swallows it and quietly prices with our own formula
    // instead of Upaya's — so this is pinned here rather than left to be rediscovered.
    const { getRate } = await import('@/lib/upaya/service')
    stub([okRes({ data: { totalDeliveryCharge: 180 } })])

    await getRate({ location_id: 792, initial_weight: 1 })

    const sent = JSON.parse(String(calls[0].init.body))
    expect(sent).toHaveProperty('length', null)
    expect(sent).toHaveProperty('breadth', null)
    expect(sent).toHaveProperty('height', null)
  })

  it('lets a caller override the dimensions when they are known', async () => {
    const { getRate } = await import('@/lib/upaya/service')
    stub([okRes({ data: { totalDeliveryCharge: 220 } })])

    await getRate({ location_id: 792, initial_weight: 1, length: 30, breadth: 20, height: 10 })

    const sent = JSON.parse(String(calls[0].init.body))
    expect(sent.length).toBe(30)
    expect(sent.height).toBe(10)
  })

  it('unwraps the { meta, data } envelope', async () => {
    stub([okRes({ meta: { api: { version: 1 } }, data: { totalDeliveryCharge: 150 } })])
    const res = await upayaFetch<{ totalDeliveryCharge: number }>({ path: '/order-rates', method: 'POST' })
    expect(res.data.totalDeliveryCharge).toBe(150)
    expect(res.meta?.api?.version).toBe(1)
  })

  it('appends query parameters and skips empty ones', async () => {
    stub([okRes({ data: [] })])
    await upayaFetch({ path: '/order-lists', query: { keyword: 'SM_123', status: undefined, page: 2 } })
    expect(calls[0].url).toContain('keyword=SM_123')
    expect(calls[0].url).toContain('page=2')
    expect(calls[0].url).not.toContain('status=')
  })

  it('turns an error envelope into an UpayaError carrying the detail', async () => {
    stub([fail(401, envError)])
    await expect(upayaFetch({ path: '/locations' })).rejects.toMatchObject({
      name: 'UpayaError',
      status: 401,
      detail: 'Invalid API Key',
      retryable: false,
    })
  })

  it('surfaces the field a 422 names, which is what makes an incident diagnosable', async () => {
    stub([
      fail(422, {
        errors: [{ title: 'The orders.0.area_id field is required.', detail: 'The orders.0.area_id field is required.' }],
      }),
    ])
    try {
      await upayaFetch({ path: '/add-order', method: 'POST', body: { orders: [] } })
      throw new Error('should have thrown')
    } catch (err) {
      expect(err).toBeInstanceOf(UpayaError)
      expect((err as UpayaError).detail).toContain('orders.0.area_id')
      expect((err as UpayaError).summary).toContain('422')
    }
  })

  it('treats an errors array on a 200 as a failure', async () => {
    stub([okRes(envError)])
    await expect(upayaFetch({ path: '/locations' })).rejects.toBeInstanceOf(UpayaError)
  })

  it('does not retry a 4xx', async () => {
    stub([fail(404, { errors: [{ detail: 'Order not found' }] })])
    await expect(upayaFetch({ path: '/track-order/NOPE' })).rejects.toMatchObject({ status: 404 })
    expect(calls).toHaveLength(1)
  })

  it('retries a GET on 500 and succeeds', async () => {
    stub([fail(500, { errors: [{ detail: 'Server error' }] }), okRes({ data: { ok: true } })])
    const res = await upayaFetch<{ ok: boolean }>({ path: '/locations', attempts: 2 })
    expect(res.data.ok).toBe(true)
    expect(calls).toHaveLength(2)
  })

  it('honours Retry-After on a 429', async () => {
    stub([fail(429, { errors: [{ detail: 'Too many requests' }] }, { 'retry-after': '1' }), okRes({ data: [] })])
    await upayaFetch({ path: '/locations', attempts: 2 })
    expect(calls).toHaveLength(2)
  })

  it('NEVER retries a write by default', async () => {
    // The create endpoint has no duplicate detection: a blind resend means a second parcel.
    stub([fail(500, { errors: [{ detail: 'Server error' }] })])
    await expect(upayaFetch({ path: '/add-order', method: 'POST', body: { orders: [] } })).rejects.toMatchObject({ status: 500 })
    expect(calls).toHaveLength(1)
  })

  it('reports a transport failure as status 0, so callers know the outcome is unknown', async () => {
    stub([new Error('socket hang up')])
    await expect(upayaFetch({ path: '/add-order', method: 'POST', body: {} })).rejects.toMatchObject({
      status: 0,
      retryable: true,
    })
  })

  it('refuses to call anything when no key is configured', async () => {
    delete process.env.UPAYA_API_KEY
    stub([okRes({ data: [] })])
    await expect(upayaFetch({ path: '/locations' })).rejects.toMatchObject({ code: 'not_configured' })
    expect(calls).toHaveLength(0)
  })

  it('does not put the key in the message of any error it throws', async () => {
    stub([fail(401, envError)])
    try {
      await upayaFetch({ path: '/locations' })
    } catch (err) {
      const e = err as UpayaError
      expect(`${e.message}${e.detail}${e.summary}`).not.toContain(KEY)
    }
  })
})

describe('base URL misconfiguration', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env.UPAYA_BASE_URL = saved.UPAYA_BASE_URL
    process.env.UPAYA_ENVIRONMENT = saved.UPAYA_ENVIRONMENT
    jest.restoreAllMocks()
  })

  it('repairs an override that is only the host', async () => {
    // The real misconfiguration: the portal, the docs and the API all live on upaya.com.np, so the
    // bare host is an easy paste. Their web app then answers every path with a styled HTML 404.
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    process.env.UPAYA_BASE_URL = 'https://portal-api.upaya.com.np'
    const { upayaBaseUrl } = await import('@/lib/upaya/client')
    expect(upayaBaseUrl()).toBe('https://portal-api.upaya.com.np/api/v1/client')
  })

  it('leaves a genuine custom API path alone', async () => {
    process.env.UPAYA_BASE_URL = 'https://sandbox.example.com/api/v2/client'
    const { upayaBaseUrl } = await import('@/lib/upaya/client')
    expect(upayaBaseUrl()).toBe('https://sandbox.example.com/api/v2/client')
  })

  it('names the cause when Upaya answers with a web page instead of JSON', async () => {
    process.env.UPAYA_API_KEY = 'k'.repeat(32)
    delete process.env.UPAYA_BASE_URL
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const { upayaFetch } = await import('@/lib/upaya/client')

    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 404,
      headers: { get: () => null },
      text: async () => '<!DOCTYPE html><html><head><title>Not found</title></head></html>',
    })) as any

    // The alert must say "your base URL is wrong", not paste the page into Telegram.
    await expect(upayaFetch({ path: '/order-rates', method: 'POST', body: {} })).rejects.toMatchObject({
      code: 'not_an_api_response',
    })
    await expect(upayaFetch({ path: '/order-rates', method: 'POST', body: {} })).rejects.toThrow(/base URL/i)
  })
})
