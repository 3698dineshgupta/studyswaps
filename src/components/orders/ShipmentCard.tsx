'use client';

import Link from 'next/link';
import Image from 'next/image';
import { motion } from 'motion/react';
import { ChevronRight, Package } from 'lucide-react';
import { buildJourney } from '@/lib/tracking/journey';
import { DURATION, EASE, fadeUp } from '@/lib/motion';
import { cn, formatPrice, formatRelativeTime, getSupabaseImageUrl, isCloudinaryUrl } from '@/lib/utils';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Status colours, in the brand's own palette.
 *
 * The courier-app convention is orange for in transit; here in-transit is the deep forest green
 * with the lime accent, because that green is the one thing in this market nobody else is using.
 * Only the exceptions borrow another hue — amber for "waiting on you", red for "something broke" —
 * since those two need to not look like everything else on the screen.
 */
function statusChip(status: string, delivered: boolean, halted: boolean) {
  if (halted) return { className: 'bg-red-50 text-red-700 ring-red-200', dot: 'bg-red-500' };
  if (delivered) return { className: 'bg-violet-900 text-sun ring-violet-900', dot: 'bg-sun' };
  if (status === 'PAYMENT_PENDING' || status === 'CREATED') return { className: 'bg-amber-50 text-amber-800 ring-amber-200', dot: 'bg-amber-500' };
  return { className: 'bg-violet-100 text-violet-800 ring-violet-300', dot: 'bg-sun-600' };
}

/**
 * One shipment, as a card.
 *
 * Everything a buyer scanning the list needs, and nothing they don't: what it is, where it is,
 * how far along, and the money. The tap target is the whole card — on a phone, a small chevron is
 * a miss waiting to happen.
 */
export default function ShipmentCard({ order }: { order: any }) {
  const first = order.order_items?.[0];
  const more = (order.order_items?.length ?? 0) - 1;
  // The seller's chosen cover, not whichever row came back first.
  const photos: any[] = first?.product?.product_images ?? [];
  const img = photos.find((p) => p?.is_primary) ?? photos[0];
  const src = img ? getSupabaseImageUrl(img.storage_path, 240) : null;

  const journey = buildJourney({
    status: order.status,
    events: order.delivery?.delivery_events ?? [],
    fromBranch: order.delivery?.ncm_from_branch ?? null,
    toBranch: order.delivery?.ncm_to_branch ?? null,
  });
  const delivered = journey.currentIndex >= 5;
  const chip = statusChip(order.status, delivered, journey.halted);
  const from = order.delivery?.ncm_from_branch;
  const to = order.delivery?.ncm_to_branch;

  return (
    <motion.li variants={fadeUp}>
      <Link
        href={`/orders/${order.id}`}
        className="group block overflow-hidden rounded-3xl border border-gray-200/70 bg-paper shadow-soft transition-shadow hover:shadow-lg active:scale-[0.995]"
      >
        <div className="flex gap-4 p-4">
          <div className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-2xl bg-gray-100">
            {src ? (
              <Image src={src} alt={first?.product?.title ?? 'Item'} fill sizes="96px" unoptimized={isCloudinaryUrl(src)} className="object-cover transition-transform duration-500 group-hover:scale-105" />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-gray-300"><Package className="h-7 w-7" /></span>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-start justify-between gap-2">
              <p className="font-mono text-[11px] font-bold tabular-nums text-ink-muted">#{order.order_number}</p>
              <span className={cn('flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide ring-1', chip.className)}>
                <span className={cn('h-1.5 w-1.5 rounded-full', chip.dot)} aria-hidden />
                {journey.halted ? order.status.replace(/_/g, ' ').toLowerCase() : journey.headline}
              </span>
            </div>

            <h2 className="mt-1 line-clamp-1 font-display text-[15px] font-bold leading-snug text-ink">
              {first?.product?.title ?? 'Item'}
              {more > 0 && <span className="font-semibold text-ink-muted"> +{more} more</span>}
            </h2>

            {/* The route in words. Shown whenever the parcel is booked, map or no map. */}
            {from && to ? (
              <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] font-semibold text-ink-muted">
                <span className="truncate">{from}</span>
                <span aria-hidden>→</span>
                <span className="truncate">{to}</span>
              </p>
            ) : (
              <p className="mt-0.5 text-[11px] text-ink-muted">{formatRelativeTime(order.created_at)}</p>
            )}
          </div>
        </div>

        {/* Progress — the line that makes the list scannable */}
        {!journey.halted && !delivered && (
          <div className="px-4 pb-3">
            <div className="h-1.5 overflow-hidden rounded-full bg-gray-200/80" aria-hidden>
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${Math.max(5, journey.percent)}%` }}
                transition={{ duration: DURATION.slow, ease: EASE, delay: 0.15 }}
                className="h-full rounded-full bg-gradient-to-r from-violet-900 to-sun-600"
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-gray-200/70 bg-canvas/70 px-4 py-3">
          <span className="text-[11px] font-medium text-ink-muted">{formatRelativeTime(order.created_at)}</span>
          <span className="flex items-center gap-1 font-display text-[15px] font-extrabold text-ink">
            {formatPrice(order.total_amount)}
            <ChevronRight className="h-4 w-4 text-gray-300 transition-transform group-hover:translate-x-0.5 group-hover:text-violet-900" />
          </span>
        </div>
      </Link>
    </motion.li>
  );
}
