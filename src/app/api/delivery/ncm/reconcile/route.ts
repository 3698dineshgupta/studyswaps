import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { applyMany } from '@/lib/ncm/apply';
import { getBulkStatuses } from '@/lib/ncm/service';
import { syncBranches } from '@/lib/ncm/branches';
import { isNcmConfigured, NcmError } from '@/lib/ncm/client';
import { logSecurity } from '@/lib/security/log';
import { TelegramService } from '@/lib/telegram/service';

/**
 * POST /api/delivery/ncm/reconcile — the scheduled catch-up job. Run it hourly.
 *
 * It exists because NCM does not retry: "No retry mechanism is currently implemented: a failed or
 * timed-out webhook is not sent again." A deploy, a cold start or a brief outage otherwise leaves a
 * parcel stuck at the wrong status forever and, worse, a seller's earnings held after a real delivery.
 *
 * NCM makes this far cheaper than a per-parcel courier: POST /api/v1/orders/statuses returns the
 * status of many orders in ONE request, so a whole backlog is a couple of calls rather than one per
 * parcel. Ids NCM cannot resolve come back in `errors` instead of failing the batch.
 *
 * Authenticated with INTERNAL_SECRET in the x-internal-secret header.
 */

export const maxDuration = 60;

const schema = z
  .object({
    staleHours: z.number().min(0).max(720).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    syncBranches: z.boolean().optional(),
  })
  .strict()
  .partial();

/** NCM suggests keeping batches reasonable; 100 ids per request matches their label-API guidance. */
const BATCH = 100;

export async function POST(request: NextRequest) {
  const secret = process.env.INTERNAL_SECRET;
  const given = request.headers.get('x-internal-secret') ?? '';
  const authorized =
    !!secret && secret.length >= 16 && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  if (!authorized) {
    logSecurity('internal_secret_rejected', request, { route: 'ncm_reconcile' });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!isNcmConfigured()) return NextResponse.json({ error: 'NCM is not configured' }, { status: 503 });

  const parsed = schema.safeParse((await request.json().catch(() => ({}))) ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const staleHours = parsed.data.staleHours ?? 2;
  const limit = parsed.data.limit ?? 200;

  const admin = createAdminClient();

  let branches: Awaited<ReturnType<typeof syncBranches>> | { error: string } | undefined;
  if (parsed.data.syncBranches) {
    branches = await syncBranches(admin).catch((e: unknown) => ({ error: e instanceof Error ? e.message : 'unknown' }));
  }

  // Open parcels: booked with NCM, not yet at a status nothing follows.
  const cutoff = new Date(Date.now() - staleHours * 3_600_000).toISOString();
  const { data: rows, error } = await admin
    .from('deliveries')
    .select('order_id, ncm_order_id, ncm_status, ncm_last_event_at')
    .not('ncm_order_id', 'is', null)
    .or('ncm_status.is.null,ncm_status.not.in.(delivery_completed,rtv_delivery,delivered,rtv delivered)')
    .or(`ncm_last_event_at.is.null,ncm_last_event_at.lt.${cutoff}`)
    .order('ncm_last_event_at', { ascending: true, nullsFirst: true })
    .limit(limit);

  if (error) {
    console.error('[NCM] reconcile could not list open parcels:', error.message);
    return NextResponse.json({ error: 'Could not list open parcels' }, { status: 500 });
  }

  const ids = (rows ?? []).map((r) => String(r.ncm_order_id));
  let changed = 0;
  let unknown = 0;
  let failed = 0;
  const outcomes: Record<string, string> = {};

  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    try {
      const { result, errors } = await getBulkStatuses(batch);
      unknown += errors?.length ?? 0;

      /**
       * One apply per distinct status, not per order.
       *
       * The bulk endpoint returns a label per order, and many orders share a label. Grouping means a
       * backlog of fifty parcels at "Sent for Delivery" is one classification and fifty cheap writes,
       * which is the same shape the webhook already delivers.
       */
      const byStatus = new Map<string, string[]>();
      for (const [orderId, status] of Object.entries(result ?? {})) {
        const key = String(status);
        byStatus.set(key, [...(byStatus.get(key) ?? []), orderId]);
      }

      for (const [status, group] of byStatus) {
        // `trusted`: the status came straight from NCM, which is the confirmation the money path
        // would otherwise make. Asking them the same question twice buys nothing.
        const applied = await applyMany(admin, { ncmOrderIds: group, status, source: 'reconcile', trusted: true });
        for (const a of applied) {
          outcomes[a.ncmOrderId] = a.reason;
          if (a.reason === 'applied') changed++;
        }
      }
    } catch (err) {
      failed += batch.length;
      console.error('[NCM] reconcile batch failed:', err instanceof NcmError ? err.summary : err);
    }
  }

  if (failed || unknown) {
    TelegramService.sendAdminNotification(
      `NCM: reconcile finished with problems\nChecked: ${ids.length}\nUpdated: ${changed}\nUnknown to NCM: ${unknown}\nFailed: ${failed}`,
    ).catch(() => {});
  }

  return NextResponse.json({ checked: ids.length, changed, unknown, failed, branches, outcomes });
}
