import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { applyUpayaStatus } from '@/lib/upaya/apply';
import { classifyUpayaStatus } from '@/lib/upaya/status';
import { trackOrder } from '@/lib/upaya/service';
import { isUpayaConfigured, UpayaError } from '@/lib/upaya/client';
import { syncUpayaAreas } from '@/lib/upaya/areas';
import { logSecurity } from '@/lib/security/log';
import { TelegramService } from '@/lib/telegram/service';
import { UPAYA_FINAL_STATUSES } from '@/lib/upaya/types';

/**
 * POST /api/delivery/upaya/reconcile — the scheduled catch-up job. Run it hourly.
 *
 * It exists because Upaya webhooks are never retried: "If your server is down or returns an error, that
 * event is not resent. Run a scheduled job that checks /track-order for open orders, so you can catch
 * up." A deploy, a cold start or a five-minute outage is otherwise enough to leave a parcel stuck at
 * the wrong status forever — and, worse, to leave a seller's earnings held after a real delivery.
 *
 * It also refreshes the cached area list, which the docs ask to be done daily.
 *
 * Authenticated with INTERNAL_SECRET in the x-internal-secret header, the same as /api/wallet/release.
 * Point a cron job (Vercel Cron, GitHub Actions, cron-job.org) at it.
 */

export const maxDuration = 60;

const schema = z
  .object({
    /** Only look at parcels with no update for this many hours. 0 checks every open parcel. */
    staleHours: z.number().min(0).max(720).optional(),
    /** Safety cap per run, so one invocation cannot exhaust the 100-requests-per-minute budget. */
    limit: z.number().int().min(1).max(200).optional(),
    /** Refresh the cached locations and areas as well. */
    syncAreas: z.boolean().optional(),
  })
  .strict()
  .partial();

export async function POST(request: NextRequest) {
  const secret = process.env.INTERNAL_SECRET;
  const given = request.headers.get('x-internal-secret') ?? '';
  const authorized =
    !!secret &&
    secret.length >= 16 &&
    given.length === secret.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  if (!authorized) {
    logSecurity('internal_secret_rejected', request, { route: 'upaya_reconcile' });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!isUpayaConfigured()) {
    return NextResponse.json({ error: 'Upaya is not configured' }, { status: 503 });
  }

  const parsed = schema.safeParse((await request.json().catch(() => ({}))) ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const staleHours = parsed.data.staleHours ?? 2;
  const limit = parsed.data.limit ?? 50;

  const admin = createAdminClient();

  let areas: Awaited<ReturnType<typeof syncUpayaAreas>> | { error: string } | undefined;
  if (parsed.data.syncAreas) {
    areas = await syncUpayaAreas(admin).catch((e: unknown) => ({
      error: e instanceof Error ? e.message : 'unknown',
    }));
  }

  // Open parcels: booked with Upaya, not yet at a status Upaya will send nothing more after.
  const cutoff = new Date(Date.now() - staleHours * 3_600_000).toISOString();
  const { data: rows, error } = await admin
    .from('deliveries')
    .select('order_id, upaya_tracking_code, upaya_status, upaya_last_event_at, upaya_booked_at')
    .not('upaya_tracking_code', 'is', null)
    .or(`upaya_status.is.null,upaya_status.not.in.(${UPAYA_FINAL_STATUSES.join(',')})`)
    .or(`upaya_last_event_at.is.null,upaya_last_event_at.lt.${cutoff}`)
    .order('upaya_last_event_at', { ascending: true, nullsFirst: true })
    .limit(limit);

  if (error) {
    console.error('[Upaya] reconcile could not list open parcels:', error.message);
    return NextResponse.json({ error: 'Could not list open parcels' }, { status: 500 });
  }

  const results: { trackingCode: string; status?: string; outcome?: string; error?: string }[] = [];
  let changed = 0;
  let failed = 0;

  for (const row of rows ?? []) {
    const trackingCode = String(row.upaya_tracking_code);
    try {
      const tracked = await trackOrder(trackingCode);
      const info = classifyUpayaStatus(tracked.status);

      // `trusted: true` — the status came straight from /track-order, which is the very confirmation
      // the money path would otherwise make. Asking Upaya the same question twice buys nothing.
      const outcome = await applyUpayaStatus(admin, {
        trackingCode,
        rawStatus: tracked.status,
        source: 'reconcile',
        hub: tracked.receiverHub ?? null,
        trusted: true,
      });

      if (outcome.reason === 'applied') changed++;
      results.push({ trackingCode, status: info.status, outcome: outcome.reason });
    } catch (err) {
      failed++;
      const message = err instanceof UpayaError ? err.summary : err instanceof Error ? err.message : 'unknown';
      results.push({ trackingCode, error: message });
      // A tracking code Upaya does not know (422) is a real problem: we think we have a parcel and they
      // do not. Flag it rather than retrying it forever on every run.
      if (err instanceof UpayaError && err.status === 422) {
        await admin
          .from('deliveries')
          .update({ upaya_last_error: `Upaya does not recognise this tracking code: ${err.summary}`.slice(0, 500) })
          .eq('order_id', row.order_id);
      }
    }
  }

  if (failed) {
    TelegramService.sendAdminNotification(
      `UPAYA: reconcile finished with ${failed} failure${failed === 1 ? '' : 's'}\nChecked: ${rows?.length ?? 0}\nUpdated: ${changed}\nSee the server log for details.`,
    ).catch(() => {});
  }

  return NextResponse.json({ checked: rows?.length ?? 0, changed, failed, areas, results });
}
