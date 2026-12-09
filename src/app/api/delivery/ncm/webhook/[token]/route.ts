import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { applyComment, applyMany } from '@/lib/ncm/apply';
import { webhookOrderIds } from '@/lib/ncm/types';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';
import { logSecurity } from '@/lib/security/log';

/**
 * POST /api/delivery/ncm/webhook/[token] — NCM pushes order status and comment events here.
 *
 * Register it with POST /api/v2/vendor/webhook, or in the vendor portal under
 * "Webhook/API Callback URLs". NCM has two URL slots — order status and order comments — and both
 * can point here: the handler routes on `event`, so one endpoint serves both.
 *
 * Authentication is the secret path segment. NCM sends no credentials of their own and their docs
 * only suggest "query parameters or headers", so the URL is the secret. Consequently this is treated
 * as a HINT and never as authority: apply.ts re-confirms with NCM before any of the seller's money
 * moves.
 *
 * NCM does NOT retry a failed webhook, so this answers 2xx for anything it has read, even when it
 * decides to ignore the content. A non-2xx would drop the event for good; the catch-up path is
 * POST /api/delivery/ncm/reconcile.
 */

// Most of the work is database writes; a delivery event adds one confirmation call. NCM expects a
// reply inside 10 seconds, and a bulk event can name many orders, so the budget is generous.
export const maxDuration = 60;

function tokenMatches(given: string): boolean {
  const expected = (process.env.NCM_WEBHOOK_TOKEN || '').trim();
  // A short or missing token is not a token: without one the endpoint does not exist.
  if (expected.length < 16) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  const limited = await rateLimit(request, LIMITS.upayaWebhook);
  if (limited) return limited;

  if (!tokenMatches(String(token ?? ''))) {
    logSecurity('webhook_token_rejected', request, { carrier: 'ncm' });
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  let event: Record<string, unknown> | null = null;
  try {
    event = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ status: 'received', ignored: 'unparseable' });
  }
  if (!event || typeof event !== 'object') return NextResponse.json({ status: 'received', ignored: 'empty' });

  const name = String(event.event ?? '');
  const ids = webhookOrderIds(event);
  const isTest = event.test === true;

  const admin = createAdminClient();

  // Logged first, whatever we then do with it. NCM never resends, so this is the only record of an
  // event for an order we do not recognise, and what a support ticket is built from.
  const { data: logged } = await admin
    .from('ncm_webhook_events')
    .insert({
      event: name || null,
      status: event.status ? String(event.status) : null,
      order_ids: ids.length ? ids : null,
      is_test: isTest,
      payload: event,
    })
    .select('id')
    .maybeSingle();

  try {
    // The portal's and the API's test buttons both send { test: true }. Never touch a real order.
    if (isTest) {
      await mark(admin, logged?.id, false, 'test_event');
      return NextResponse.json({ status: 'received', ignored: 'test_event' });
    }
    if (!ids.length) {
      await mark(admin, logged?.id, false, 'no_order_ids');
      return NextResponse.json({ status: 'received', ignored: 'no_order_ids' });
    }

    // Comment events carry `comment` and go to the comment URL; everything else is a status event.
    if (name === 'comment_added' || (typeof event.comment === 'string' && name !== 'exchange_initiated')) {
      const result = await applyComment(admin, {
        ncmOrderId: ids[0],
        comment: String(event.comment ?? ''),
        commentType: event.comment_type ? String(event.comment_type) : undefined,
      });
      await mark(admin, logged?.id, result.handled, result.reason);
      return NextResponse.json({ status: 'received', handled: result.handled });
    }

    /**
     * Refunds and exchanges create NEW orders at NCM, named in customer_order and
     * refund_order/exchange_order. Those ids are not ours until someone records them, so only the
     * ORIGINAL order is moved here (to DISPUTED) and the new ids go to ops in the alert.
     */
    const extra: { returnReason?: string; deliveryCharge?: Record<string, string> } = {};
    if (typeof event.returnReason === 'string') extra.returnReason = event.returnReason;
    // rtv_delivery carries each order's final charge; delivery_completed carries one for the order.
    if (Array.isArray(event.orders)) {
      extra.deliveryCharge = {};
      for (const row of event.orders as { order_id?: unknown; delivery_charge?: unknown }[]) {
        if (row?.order_id != null && row?.delivery_charge != null) {
          extra.deliveryCharge[String(row.order_id)] = String(row.delivery_charge);
        }
      }
    } else if (event.delivery_charge != null && ids.length === 1) {
      extra.deliveryCharge = { [ids[0]]: String(event.delivery_charge) };
    }

    const results = await applyMany(admin, {
      ncmOrderIds: ids,
      event: name,
      status: event.status,
      source: 'webhook',
      extra,
    });

    const applied = results.filter((r) => r.reason === 'applied').length;
    await mark(admin, logged?.id, applied > 0, `${applied}/${results.length} applied`);
    return NextResponse.json({ status: 'received', orders: results.length, applied });
  } catch (err) {
    // Still 2xx: NCM will not resend this event, so failing loudly only loses it. The logged row
    // keeps the payload and the reconcile job will catch the orders up from their status endpoint.
    console.error('[NCM] webhook handling failed:', err instanceof Error ? err.message : 'unknown');
    await mark(admin, logged?.id, false, 'error');
    return NextResponse.json({ status: 'received', handled: false });
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function mark(admin: any, id: string | undefined, applied: boolean, note?: string) {
  if (!id) return;
  await admin
    .from('ncm_webhook_events')
    .update({ applied, note: note ?? null, handled_at: new Date().toISOString() })
    .eq('id', id)
    .then(() => undefined, () => undefined);
}
