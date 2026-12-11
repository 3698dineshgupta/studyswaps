'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { Package, Search, X } from 'lucide-react';
import EmptyState from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import ShipmentCard from '@/components/orders/ShipmentCard';
import { buildJourney, isHalted } from '@/lib/tracking/journey';
import { stagger, SPRING } from '@/lib/motion';
import { cn } from '@/lib/utils';

/* eslint-disable @typescript-eslint/no-explicit-any */

type Filter = 'all' | 'moving' | 'pending' | 'done';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'moving', label: 'In transit' },
  { id: 'pending', label: 'Pending' },
  { id: 'done', label: 'Delivered' },
];

/**
 * Which bucket an order belongs in.
 *
 * Bucketed here rather than by a server query, because the question a buyer is asking — "is it
 * moving?" — is answered by the journey, not by one column: a courier event can be ahead of the
 * order status. One fetch of everything, four tabs, no refetch when they switch.
 */
function bucketOf(order: any): Exclude<Filter, 'all'> {
  if (isHalted(order.status)) return 'done';
  const journey = buildJourney({
    status: order.status,
    events: order.delivery?.delivery_events ?? [],
  });
  if (journey.currentIndex >= 5) return 'done';
  // Not picked up yet — nothing to track, so it reads as waiting rather than travelling.
  return journey.currentIndex >= 2 ? 'moving' : 'pending';
}

export default function OrdersPage() {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['orders', 'all'],
    queryFn: async () => {
      const res = await fetch('/api/orders?status=all');
      if (!res.ok) throw new Error('Failed to fetch orders');
      return res.json();
    },
  });

  const orders: any[] = useMemo(() => data?.orders ?? [], [data]);

  const counts = useMemo(() => {
    const c = { all: orders.length, moving: 0, pending: 0, done: 0 };
    for (const o of orders) c[bucketOf(o)] += 1;
    return c;
  }, [orders]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return orders.filter((o) => {
      if (filter !== 'all' && bucketOf(o) !== filter) return false;
      if (!needle) return true;
      // Search what's printed on the parcel: the order number, the courier number, the item names.
      const haystack = [
        o.order_number,
        o.courier?.tracking_code,
        ...(o.order_items ?? []).map((i: any) => i.product?.title ?? i.title),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [orders, filter, q]);

  const moving = counts.moving;

  return (
    <div className="page-container max-w-3xl py-6 sm:py-10">
      {/* Header */}
      <div className="mb-5">
        <h1 className="font-display text-[26px] font-extrabold leading-tight tracking-tight text-ink sm:text-3xl">My purchases</h1>
        <p className="mt-1 text-sm text-ink-muted">
          {isLoading
            ? 'Loading your orders…'
            : moving > 0
              ? `${moving} parcel${moving === 1 ? '' : 's'} on the way.`
              : 'Everything you’ve bought, and where it is.'}
        </p>
      </div>

      {/* Search — full width on a phone, where it is the fastest way to find one order */}
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search order number or item"
          aria-label="Search your orders"
          className="h-12 w-full rounded-2xl border border-gray-200 bg-paper pl-11 pr-11 text-[15px] font-medium text-ink shadow-soft outline-none transition-colors placeholder:font-normal placeholder:text-ink-muted focus:border-violet focus:ring-2 focus:ring-violet-300"
        />
        {q && (
          <button
            type="button"
            onClick={() => setQ('')}
            aria-label="Clear search"
            className="absolute right-3 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-gray-100 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Filter chips — scroll sideways on a narrow screen rather than wrapping into two rows */}
      <div className="-mx-4 mb-5 flex gap-2 overflow-x-auto px-4 pb-1 no-scrollbar sm:mx-0 sm:px-0" role="tablist" aria-label="Filter orders">
        {FILTERS.map((f) => {
          const active = f.id === filter;
          return (
            <button
              key={f.id}
              role="tab"
              aria-selected={active}
              onClick={() => setFilter(f.id)}
              className={cn(
                'relative shrink-0 rounded-full px-4 py-2 text-[13px] font-bold transition-colors',
                active ? 'text-paper' : 'text-ink-soft hover:bg-gray-100'
              )}
            >
              {active && (
                <motion.span
                  layoutId="orders-filter-pill"
                  transition={SPRING.snappy}
                  className="absolute inset-0 rounded-full bg-violet-900 shadow-soft"
                  aria-hidden
                />
              )}
              <span className="relative flex items-center gap-1.5">
                {f.label}
                <span className={cn('text-[11px] font-extrabold tabular-nums', active ? 'text-sun' : 'text-ink-muted')}>
                  {counts[f.id]}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {isLoading ? (
        <div className="space-y-3" role="status" aria-label="Loading orders">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[148px] rounded-3xl" />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <EmptyState
          illustration="backpack"
          title="No orders yet"
          text="Everything you buy shows up here, with live tracking from pickup to your door."
          action={{ label: 'Explore the marketplace', href: '/browse' }}
        />
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center px-4 py-14 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-canvas text-ink-muted">
            <Package className="h-6 w-6" />
          </span>
          <p className="mt-4 font-display text-lg font-bold text-ink">Nothing here</p>
          <p className="mt-1 max-w-xs text-sm text-ink-muted">
            {q ? <>No order matches “{q}”.</> : 'No orders in this filter yet.'}
          </p>
          {(q || filter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setQ('');
                setFilter('all');
              }}
              className="mt-5 rounded-full bg-violet-900 px-5 py-2.5 text-sm font-bold text-paper shadow-soft transition-colors hover:bg-violet-800"
            >
              Show all orders
            </button>
          )}
        </div>
      ) : (
        <motion.ul
          key={`${filter}-${shown.length}`}
          variants={stagger(0.05)}
          initial="hidden"
          animate="show"
          className="space-y-3"
        >
          {shown.map((order) => (
            <ShipmentCard key={order.id} order={order} />
          ))}
        </motion.ul>
      )}
    </div>
  );
}
