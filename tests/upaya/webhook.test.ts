/**
 * The webhook receiver, driven by the exact payloads Upaya documents.
 *
 * The test-event case is the one that matters most. Upaya says they withhold test events from
 * production URLs *because* a handler is likely to act on them ("for example, mark an order delivered
 * in your system"). Relying on them to withhold it is not a safeguard we control, so the handler
 * refuses test events itself — and this test is what keeps that true.
 */

const applyUpayaStatus = jest.fn()
const applyUpayaComment = jest.fn()

jest.mock('@/lib/upaya/apply', () => ({
  applyUpayaStatus: (...args: unknown[]) => applyUpayaStatus(...args),
  applyUpayaComment: (...args: unknown[]) => applyUpayaComment(...args),
}))

/* eslint-disable @typescript-eslint/no-explicit-any */
const logged: { table: string; row: any }[] = []
const marked: { table: string; patch: any }[] = []

jest.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      insert: (row: any) => {
        logged.push({ table, row })
        return { select: () => ({ maybeSingle: async () => ({ data: { id: 'evt-1' } }) }) }
      },
      update: (patch: any) => ({
        eq: () => {
          marked.push({ table, patch })
          return Promise.resolve({ data: null, error: null })
        },
      }),
    }),
  }),
}))

jest.mock('@/lib/security/rateLimit', () => ({
  rateLimit: async () => null,
  LIMITS: { upayaWebhook: { name: 'upaya-webhook', limit: 300, windowMs: 60_000 } },
}))

jest.mock('@/lib/security/log', () => ({ logSecurity: () => undefined }))

const TOKEN = 'a'.repeat(32)

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { POST } = require('@/app/api/delivery/upaya/webhook/[token]/route')

/** The documented order_status test event, verbatim from the portal's Webhook test section. */
const TEST_EVENT = {
  update_type: 'order_status',
  order_id: 857098,
  tracking_code: 'KTMURL8303-204512',
  order_reference_id: 'WC10234',
  webhook_url: null,
  client_id: 9724,
  status: 'delivered',
  service_type_id: 3,
  service_type_name: 'Door To Door Delivery',
  cod_amount: 2450,
  current_hub: 'Kathmandu',
  test: true,
}

function post(body: unknown, headers: Record<string, string> = {}) {
  const request = {
    headers: { get: (h: string) => headers[h.toLowerCase()] ?? null },
    json: async () => {
      if (body === undefined) throw new Error('invalid json')
      return body
    },
  }
  return POST(request as any, { params: Promise.resolve({ token: headers.__token ?? TOKEN }) })
}

describe('Upaya webhook', () => {
  beforeEach(() => {
    process.env.UPAYA_WEBHOOK_TOKEN = TOKEN
    applyUpayaStatus.mockReset()
    applyUpayaComment.mockReset()
    logged.length = 0
    marked.length = 0
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => jest.restoreAllMocks())

  describe('the documented test event', () => {
    it('answers 200 but changes nothing about the order', async () => {
      const res = await post(TEST_EVENT)

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ ok: true, ignored: 'test_event' })
      // The whole point: a "delivered" test event must not deliver an order or release a seller's money.
      expect(applyUpayaStatus).not.toHaveBeenCalled()
    })

    it('still records it, flagged as a test', async () => {
      await post(TEST_EVENT)

      expect(logged).toHaveLength(1)
      expect(logged[0].table).toBe('upaya_webhook_events')
      expect(logged[0].row).toMatchObject({
        tracking_code: 'KTMURL8303-204512',
        update_type: 'order_status',
        status: 'delivered',
        is_test: true,
      })
      // The payload is kept whole, so a support ticket can quote what we were actually sent.
      expect(logged[0].row.payload).toEqual(TEST_EVENT)
    })

    it('is refused on the X-Upaya-Test header alone, without the field', async () => {
      const { test: _drop, ...noFlag } = TEST_EVENT
      const res = await post(noFlag, { 'x-upaya-test': 'true' })

      await expect(res.json()).resolves.toEqual({ ok: true, ignored: 'test_event' })
      expect(applyUpayaStatus).not.toHaveBeenCalled()
    })
  })

  describe('the same event for real', () => {
    it('is applied once the test flag is gone', async () => {
      applyUpayaStatus.mockResolvedValue({ handled: true, reason: 'applied', orderId: 'order-1' })
      const { test: _drop, ...real } = TEST_EVENT

      const res = await post(real)

      expect(res.status).toBe(200)
      expect(applyUpayaStatus).toHaveBeenCalledTimes(1)
      expect(applyUpayaStatus.mock.calls[0][1]).toMatchObject({
        trackingCode: 'KTMURL8303-204512',
        rawStatus: 'delivered',
        source: 'webhook',
        // current_hub is translated to `hub`; the raw key is not forwarded.
        hub: 'Kathmandu',
      })
      // `trusted` is never set from a webhook: the money path re-confirms with /track-order.
      expect(applyUpayaStatus.mock.calls[0][1].trusted).toBeUndefined()
      expect(logged[0].row.is_test).toBe(false)
    })

    it('ignores the fields the docs say not to depend on', async () => {
      applyUpayaStatus.mockResolvedValue({ handled: true, reason: 'applied' })
      const { test: _drop, ...real } = TEST_EVENT

      await post(real)

      // order_id, client_id, webhook_url are internal to Upaya; cod_amount is informational and we are
      // prepaid, so none of them may influence anything.
      const passed = applyUpayaStatus.mock.calls[0][1]
      expect(passed).not.toHaveProperty('order_id')
      expect(passed).not.toHaveProperty('client_id')
      expect(passed).not.toHaveProperty('cod_amount')
    })
  })

  describe('the secret path', () => {
    it('answers 404 to a wrong token and does not even log the payload', async () => {
      const { test: _drop, ...real } = TEST_EVENT
      const res = await post(real, { __token: 'b'.repeat(32) })

      expect(res.status).toBe(404)
      expect(applyUpayaStatus).not.toHaveBeenCalled()
      expect(logged).toHaveLength(0)
    })

    it('does not exist at all when no token is configured', async () => {
      delete process.env.UPAYA_WEBHOOK_TOKEN
      const res = await post(TEST_EVENT)
      expect(res.status).toBe(404)
    })

    it('rejects a token too short to be a secret', async () => {
      process.env.UPAYA_WEBHOOK_TOKEN = 'short'
      const res = await post(TEST_EVENT, { __token: 'short' })
      expect(res.status).toBe(404)
    })
  })

  describe('comment events', () => {
    it('routes on update_type, as the docs instruct', async () => {
      applyUpayaComment.mockResolvedValue({ handled: true, reason: 'applied' })

      const res = await post({
        update_type: 'comment',
        order_id: 857098,
        tracking_code: 'KTMURL8303-204512',
        order_reference_id: 'WC10234',
        client_id: 101,
        comment: 'Customer not reachable on 9812345678, will retry tomorrow.',
        commented_at: '2026-10-08 10:30:00',
        commented_by: 'Rider',
      })

      expect(res.status).toBe(200)
      expect(applyUpayaComment).toHaveBeenCalledTimes(1)
      expect(applyUpayaComment.mock.calls[0][1]).toMatchObject({
        trackingCode: 'KTMURL8303-204512',
        commentedBy: 'Rider',
      })
      expect(applyUpayaStatus).not.toHaveBeenCalled()
    })
  })

  describe('never returns a non-2xx for anything it has read', () => {
    // Upaya does not retry: "that event is not resent". A 500 from us loses the event permanently, so
    // the handler swallows its own problems and lets the reconcile job catch up instead.
    it('absorbs an unparseable body', async () => {
      const res = await post(undefined)
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ ok: true, ignored: 'unparseable' })
    })

    it('absorbs an update_type it has never seen', async () => {
      const res = await post({ update_type: 'invoice_issued', tracking_code: 'KTMURL8303-204512' })
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ ok: true, ignored: 'unknown_update_type' })
    })

    it('absorbs an event with no tracking code', async () => {
      const res = await post({ update_type: 'order_status', status: 'delivered' })
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ ok: true, ignored: 'no_tracking_code' })
    })

    it('absorbs a handler that throws', async () => {
      applyUpayaStatus.mockRejectedValue(new Error('database is down'))
      const { test: _drop, ...real } = TEST_EVENT

      const res = await post(real)

      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toEqual({ ok: true, handled: false })
      // Marked unapplied, so the reconcile job's /track-order sweep is what fixes it.
      expect(marked.some((m) => m.patch.applied === false)).toBe(true)
    })
  })
})
