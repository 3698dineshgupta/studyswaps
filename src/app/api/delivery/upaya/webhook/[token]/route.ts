import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { applyUpayaComment, applyUpayaStatus } from '@/lib/upaya/apply';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';
import { logSecurity } from '@/lib/security/log';
import type { UpayaWebhook } from '@/lib/upaya/types';

/**
 * POST /api/delivery/upaya/webhook/[token] — Upaya pushes every status change and comment here.
 *
 * Register the URL once (Profile -> WebHook Setup in the portal, or PUT /update-webhook via
 * POST /api/admin/delivery/upaya with action "set-webhook"). One URL per account.
 *
 * Authentication is the secret path segment, because Upaya does not sign its webhooks and sends no
 * credentials of its own — the docs say so explicitly and recommend exactly this (a long random path).
 * UPAYA_WEBHOOK_TOKEN holds it. The consequence is that this endpoint is treated as a HINT and never as
 * authority: lib/upaya/apply.ts re-confirms with /track-order before any of the seller's money moves.
 *
 * Upaya does NOT retry a failed delivery, so this route answers 200 for anything it has read, even when
 * it decides to ignore the content. A non-2xx would silently drop the event for good. The catch-up path
 * for events we never saw is POST /api/delivery/upaya/reconcile.
 */

// The work is a handful of database writes plus (on "delivered" only) one /track-order confirmation.
// Upaya expects a reply inside 10 seconds; this leaves room for a slow confirmation without the
// fire-and-forget trick, which is not reliable on serverless once the response has been sent.
export const maxDuration = 30;

function tokenMatches(given: string): boolean {
  const expected = (process.env.UPAYA_WEBHOOK_TOKEN || '').trim();
  // A short or missing token is not a token: without one the endpoint does not exist.
  if (expected.length < 16) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  // Cap how often this URL can be hit at all, so a stranger who finds it cannot use it to hammer us.
  const limited = await rateLimit(request, LIMITS.upayaWebhook);
  if (limited) return limited;

  if (!tokenMatches(String(token ?? ''))) {
    logSecurity('webhook_token_rejected', request, { carrier: 'upaya' });
    // Same answer as a URL that does not exist: a scanner learns nothing from probing.
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  let event: UpayaWebhook | null = null;
  try {
    event = (await request.json()) as UpayaWebhook;
  } catch {
    return NextResponse.json({ ok: true, ignored: 'unparseable' });
  }
  if (!event || typeof event !== 'object') return NextResponse.json({ ok: true, ignored: 'empty' });

  const trackingCode = String(event.tracking_code ?? '').trim();
  const updateType = String(event.update_type ?? '');
  // Staging test events must never touch a real order. Both signals the docs mention are honoured.
  const isTest = event.test === true || request.headers.get('x-upaya-test') === 'true';

  const admin = createAdminClient();

  // Everything that arrives is logged first, whatever we then do with it. This is our side of Upaya's
  // delivery log and the only record of an event for a tracking code we do not recognise.
  const { data: logged } = await admin
    .from('upaya_webhook_events')
    .insert({
      tracking_code: trackingCode || null,
      update_type: updateType || null,
      status: updateType === 'order_status' ? String((event as { status?: unknown }).status ?? '') || null : null,
      is_test: isTest,
      payload: event as unknown as Record<string, unknown>,
    })
    .select('id')
    .maybeSingle();

  try {
    if (isTest) {
      return NextResponse.json({ ok: true, ignored: 'test_event' });
    }
    if (!trackingCode) {
      return NextResponse.json({ ok: true, ignored: 'no_tracking_code' });
    }

    if (updateType === 'comment') {
      const result = await applyUpayaComment(admin, {
        trackingCode,
        comment: String((event as { comment?: unknown }).comment ?? ''),
        commentedBy: (event as { commented_by?: string | null }).commented_by ?? null,
        commentedAt: (event as { commented_at?: string | null }).commented_at ?? null,
      });
      await mark(admin, logged?.id, result.handled, result.reason, result.orderId);
      return NextResponse.json({ ok: true, handled: result.handled });
    }

    if (updateType === 'order_status') {
      const result = await applyUpayaStatus(admin, {
        trackingCode,
        rawStatus: (event as { status?: unknown }).status,
        source: 'webhook',
        hub: (event as { current_hub?: string | null }).current_hub ?? null,
      });
      await mark(admin, logged?.id, result.handled, result.reason, result.orderId);
      return NextResponse.json({ ok: true, handled: result.handled, outcome: result.reason });
    }

    // An update_type we have never seen. Logged above, deliberately ignored, never an error.
    await mark(admin, logged?.id, false, 'unknown_update_type');
    return NextResponse.json({ ok: true, ignored: 'unknown_update_type' });
  } catch (err) {
    // Still answer 200: Upaya will not resend this event, so failing loudly only loses it. The row in
    // upaya_webhook_events keeps the payload, and the reconcile job will pick the order up from
    // /track-order regardless.
    console.error('[Upaya] webhook handling failed:', err instanceof Error ? err.message : 'unknown');
    await mark(admin, logged?.id, false, 'error');
    return NextResponse.json({ ok: true, handled: false });
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function mark(admin: any, id: string | undefined, applied: boolean, note?: string, orderId?: string) {
  if (!id) return;
  await admin
    .from('upaya_webhook_events')
    .update({ applied, note: note ?? null, order_id: orderId ?? null, handled_at: new Date().toISOString() })
    .eq('id', id)
    .then(() => undefined, () => undefined);
}
