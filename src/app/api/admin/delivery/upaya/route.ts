import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin, audit, cleanSearch } from '@/lib/admin/guard';
import { bookDelivery, addOrderComment, getRate, probePickupFields, trackOrder, updateCodAmount, setWebhookUrl } from '@/lib/upaya/service';
import { fetchUpayaCategories, searchAreas, syncUpayaAreas } from '@/lib/upaya/areas';
import { isUpayaConfigured, upayaBaseUrl, upayaEnvironment, UpayaError } from '@/lib/upaya/client';
import { configuredPickupFields, pickupMode } from '@/lib/upaya/pickup';
import { applyUpayaStatus } from '@/lib/upaya/apply';
import { SITE_URL } from '@/lib/constants';
import { UPAYA_FINAL_STATUSES } from '@/lib/upaya/types';

/**
 * Admin tools for Upaya. Everything an operator needs that the API cannot do automatically:
 *
 *  - choose the delivery area when the address matcher was not confident (the common case)
 *  - book or re-book a parcel, and retry a failed booking safely
 *  - look up live tracking, send Upaya a comment, refresh the area cache, register the webhook URL
 *
 * Cancelling is deliberately absent: the Upaya API cannot cancel an order ("Not yet. Raise a ticket
 * with the tracking code."), so offering a cancel button here would be a lie. The same goes for
 * changing an address after creation.
 */

const ROLES = ['LOGISTICS_ADMIN', 'SUPPORT_AGENT'] as const;

export const maxDuration = 60;

/**
 * GET — the dispatch queue plus whatever the operator is looking up.
 *
 *   ?areas=<text>    search the cached area list (for the area picker)
 *   ?categories=1    the live product-category list from Upaya
 *   ?track=<code>    live tracking for one parcel
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request, [...ROLES]);
    if (auth.error) return auth.error;
    const { admin } = auth.ctx;

    const sp = new URL(request.url).searchParams;

    if (sp.get('areas')) {
      const areas = await searchAreas(admin, cleanSearch(sp.get('areas'), 60));
      return NextResponse.json({ areas });
    }

    if (sp.get('categories')) {
      const categories = await fetchUpayaCategories();
      return NextResponse.json({ categories });
    }

    const trackingCode = cleanSearch(sp.get('track'), 60);
    if (trackingCode) {
      const tracked = await trackOrder(trackingCode);
      return NextResponse.json({ tracked });
    }

    // The queue: paid orders that Upaya has not been told about yet, and parcels that need attention.
    const [{ data: pending }, { data: problems }, { count: areaCount }] = await Promise.all([
      admin
        .from('deliveries')
        .select('order_id, upaya_area_id, upaya_area_candidates, upaya_booking_attempts, upaya_last_error, orders!inner(order_number, status, total, created_at, delivery_address)')
        .is('upaya_tracking_code', null)
        .in('orders.status', ['PICKED_UP', 'READY_FOR_PICKUP'])
        .order('order_id', { ascending: true })
        .limit(50),
      admin
        .from('deliveries')
        .select('order_id, upaya_tracking_code, upaya_status, upaya_last_event_at, upaya_last_error, orders!inner(order_number, status)')
        .not('upaya_tracking_code', 'is', null)
        .or(`upaya_status.is.null,upaya_status.not.in.(${UPAYA_FINAL_STATUSES.join(',')})`)
        .not('upaya_last_error', 'is', null)
        .limit(50),
      admin.from('upaya_areas').select('area_id', { count: 'exact', head: true }),
    ]);

    return NextResponse.json({
      configured: isUpayaConfigured(),
      environment: upayaEnvironment(),
      baseUrl: upayaBaseUrl(),
      webhookConfigured: (process.env.UPAYA_WEBHOOK_TOKEN || '').length >= 16,
      pickupMode: pickupMode(),
      pickupFields: configuredPickupFields(),
      cachedAreas: areaCount ?? 0,
      pending: pending ?? [],
      problems: problems ?? [],
    });
  } catch (err) {
    if (err instanceof UpayaError) {
      return NextResponse.json({ error: err.summary }, { status: err.status === 422 || err.status === 404 ? 404 : 502 });
    }
    console.error('[API] admin upaya GET', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('book'),
    orderId: z.string().uuid(),
    /** The area an operator picked, when the matcher could not decide. */
    areaId: z.number().int().positive().optional(),
    weightKg: z.number().positive().max(200).optional(),
    categoryId: z.number().int().positive().optional(),
  }),
  z.object({ action: z.literal('sync-areas') }),
  z.object({ action: z.literal('probe-pickup') }),
  z.object({ action: z.literal('set-webhook'), url: z.string().url().optional() }),
  z.object({ action: z.literal('refresh'), orderId: z.string().uuid() }),
  z.object({ action: z.literal('comment'), trackingCode: z.string().min(4).max(60), comment: z.string().trim().min(2).max(1000) }),
  z.object({ action: z.literal('rate'), locationId: z.number().int().positive(), weightKg: z.number().positive().max(200) }),
  z.object({ action: z.literal('update-cod'), trackingCode: z.string().min(4).max(60), codAmount: z.number().min(0).max(500_000) }),
]);

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request, [...ROLES]);
    if (auth.error) return auth.error;
    const { ctx } = auth;
    const { admin } = ctx;

    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid input', details: parsed.error.flatten() }, { status: 400 });
    const body = parsed.data;

    switch (body.action) {
      case 'book': {
        const result = await bookDelivery(admin, body.orderId, {
          areaId: body.areaId,
          weightKg: body.weightKg,
          categoryId: body.categoryId,
          actorId: ctx.profile.id,
        });
        await audit(ctx, request, 'UPAYA_BOOK', 'order', body.orderId, {
          ok: result.ok,
          ...(result.ok ? { trackingCode: result.trackingCode, areaId: result.areaId } : { reason: result.reason }),
        });
        if (!result.ok) {
          // 409 for "a human must choose something", 502 when Upaya itself refused.
          const status = result.reason === 'area_unresolved' || result.reason === 'bad_phone' ? 409 : result.reason === 'upaya_error' ? 502 : 400;
          return NextResponse.json({ error: result.message, reason: result.reason, alternatives: result.alternatives, uncertain: result.uncertain }, { status });
        }
        return NextResponse.json(result);
      }

      case 'probe-pickup': {
        /**
         * Discover which pickup field names Upaya's validator recognises.
         *
         * Every probe request is built to be rejected, so nothing is created and nothing is charged —
         * see buildPickupProbes in lib/upaya/pickup.ts. Safe on production, though staging is tidier.
         */
        const summary = await probePickupFields();
        await audit(ctx, request, 'UPAYA_PROBE_PICKUP', 'system', 'upaya', { prefix: summary.prefix });
        return NextResponse.json(summary);
      }

      case 'sync-areas': {
        const counts = await syncUpayaAreas(admin);
        await audit(ctx, request, 'UPAYA_SYNC_AREAS', 'system', 'upaya', counts);
        return NextResponse.json(counts);
      }

      case 'set-webhook': {
        const token = (process.env.UPAYA_WEBHOOK_TOKEN || '').trim();
        if (!body.url && token.length < 16) {
          return NextResponse.json({ error: 'Set UPAYA_WEBHOOK_TOKEN (16+ random characters) first, or pass an explicit url' }, { status: 400 });
        }
        const url = body.url ?? `${SITE_URL}/api/delivery/upaya/webhook/${token}`;
        await setWebhookUrl(url);
        // The URL contains the shared secret, so only the path shape is recorded in the audit trail.
        await audit(ctx, request, 'UPAYA_SET_WEBHOOK', 'system', 'upaya', { host: new URL(url).host, explicit: !!body.url });
        return NextResponse.json({ ok: true });
      }

      case 'refresh': {
        // Pull the live status for one order and apply it — the manual version of the reconcile job.
        const { data: delivery } = await admin
          .from('deliveries')
          .select('upaya_tracking_code')
          .eq('order_id', body.orderId)
          .maybeSingle();
        const code = delivery?.upaya_tracking_code;
        if (!code) return NextResponse.json({ error: 'This order has no Upaya parcel yet' }, { status: 404 });

        const tracked = await trackOrder(String(code));
        const outcome = await applyUpayaStatus(admin, {
          trackingCode: String(code),
          rawStatus: tracked.status,
          source: 'admin',
          hub: tracked.receiverHub ?? null,
          trusted: true,
        });
        return NextResponse.json({ outcome, tracked });
      }

      case 'comment': {
        await addOrderComment(body.trackingCode, body.comment);
        await audit(ctx, request, 'UPAYA_COMMENT', 'delivery', body.trackingCode, { comment: body.comment.slice(0, 200) });
        return NextResponse.json({ ok: true });
      }

      case 'rate': {
        const rate = await getRate({ location_id: body.locationId, initial_weight: body.weightKg });
        return NextResponse.json({ rate });
      }

      case 'update-cod': {
        // StudySwaps is prepaid, so this should only ever be used to correct a mistake.
        await updateCodAmount(body.trackingCode, body.codAmount);
        await audit(ctx, request, 'UPAYA_UPDATE_COD', 'delivery', body.trackingCode, { codAmount: body.codAmount });
        return NextResponse.json({ ok: true });
      }
    }
  } catch (err) {
    if (err instanceof UpayaError) {
      console.error('[API] admin upaya POST ->', err.summary);
      return NextResponse.json({ error: err.summary, status: err.status }, { status: err.status === 0 ? 504 : 502 });
    }
    console.error('[API] admin upaya POST', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
