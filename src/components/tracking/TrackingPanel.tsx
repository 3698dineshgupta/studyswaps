'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import toast from 'react-hot-toast';
import { ChevronDown, Copy, Headset, Loader2, MapPinOff, Package, Truck } from 'lucide-react';
import { routeProgress, type Journey, type RoutePoint } from '@/lib/tracking/journey';
import ParcelJourney from './ParcelJourney';
import { DURATION, EASE } from '@/lib/motion';
import { supportWhatsAppUrl } from '@/lib/constants';
import { cn } from '@/lib/utils';

// Leaflet touches `window`, so the map only loads in the browser.
const RouteMap = dynamic(() => import('./RouteMap'), {
  ssr: false,
  loading: () => <div className="h-56 w-full animate-pulse bg-gray-100 sm:h-72" />,
});

interface Tracking {
  orderNumber: string;
  status: string;
  courier: string | null;
  courierOrderId: string | null;
  fromBranch: string | null;
  toBranch: string | null;
  journey: Journey;
  route: { origin: RoutePoint; destination: RoutePoint } | null;
  history: { status: string; description: string | null; created_at: string }[];
}

/**
 * The tracking screen, in one card.
 *
 * Built phone-first: a single column, a headline large enough to read at arm's length, then the
 * map, then the stages. On a laptop it simply gets wider — there is no second layout to keep in
 * step, which is why nothing here is hidden behind a breakpoint.
 *
 * It polls while the parcel is moving and stops once it is delivered, because a buyer leaves this
 * screen open and a finished order has nothing left to say.
 */
export default function TrackingPanel({ orderId }: { orderId: string }) {
  const [showHistory, setShowHistory] = useState(false);

  const { data, isLoading } = useQuery<Tracking>({
    queryKey: ['tracking', orderId],
    queryFn: async () => {
      const res = await fetch(`/api/orders/${orderId}/tracking`);
      if (!res.ok) throw new Error('Could not load tracking');
      return res.json();
    },
    // A parcel in motion is worth re-asking about; a delivered one never changes again.
    refetchInterval: (q) => {
      const j = q.state.data?.journey;
      return !j || j.halted || j.currentIndex >= 5 ? false : 60_000;
    },
    refetchOnWindowFocus: true,
  });

  if (isLoading) {
    return (
      <div className="overflow-hidden rounded-3xl border border-gray-200/70 bg-paper shadow-soft">
        <div className="h-56 animate-pulse bg-gray-100 sm:h-72" />
        <div className="space-y-3 p-5">
          {[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-xl bg-gray-100" />)}
        </div>
      </div>
    );
  }

  if (!data) return null;

  const { journey, route } = data;
  const delivered = journey.currentIndex >= 5;

  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(`${what} copied`); }
    catch { toast.error('Could not copy'); }
  };

  return (
    <div className="overflow-hidden rounded-3xl border border-gray-200/70 bg-paper shadow-soft">
      {/* Map, or an honest explanation of why there isn't one */}
      {route ? (
        <RouteMap
          origin={route.origin}
          destination={route.destination}
          progress={routeProgress(journey)}
          statusLabel={journey.headline}
        />
      ) : (
        <div className="flex items-start gap-3 border-b border-gray-200/70 bg-canvas px-5 py-4">
          <MapPinOff className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" />
          <p className="text-xs leading-relaxed text-ink-soft">
            {data.fromBranch && data.toBranch
              ? <>Our courier has not published map coordinates for {data.fromBranch} or {data.toBranch}, so there is no route to draw. The stages below are live.</>
              : <>The route appears here once your parcel is booked with our courier.</>}
          </p>
        </div>
      )}

      {/* Status headline */}
      <div className="border-b border-gray-200/70 px-5 py-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-ink-muted">
              {delivered ? 'Arrived' : journey.halted ? 'Stopped' : 'Status'}
            </p>
            <h2 className="mt-1 font-display text-2xl font-extrabold leading-tight tracking-tight text-violet-900 sm:text-3xl">
              {journey.headline}
            </h2>
            {journey.lastUpdate && (
              <p className="mt-1 text-xs text-ink-muted">
                Last update {new Date(journey.lastUpdate.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </p>
            )}
          </div>
          <span className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl', delivered ? 'bg-violet-900 text-sun' : 'bg-violet-100 text-violet-900')}>
            {delivered ? <Package className="h-5 w-5" /> : <Truck className="h-5 w-5" />}
          </span>
        </div>

        {/* Progress bar — the one thing readable at a glance */}
        {!journey.halted && (
          <div className="mt-4" role="progressbar" aria-valuenow={journey.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Delivery progress">
            <div className="h-2 overflow-hidden rounded-full bg-gray-200">
              <motion.div
                initial={{ width: 0 }}
                animate={{ width: `${Math.max(4, journey.percent)}%` }}
                transition={{ duration: DURATION.slow, ease: EASE }}
                className="h-full rounded-full bg-gradient-to-r from-violet-900 to-sun-600"
              />
            </div>
            <p className="mt-1.5 text-right text-[11px] font-bold tabular-nums text-ink-muted">{journey.percent}%</p>
          </div>
        )}

        {/* Route, in words. Works whether or not there is a map. */}
        {data.fromBranch && data.toBranch && (
          <div className="mt-4 flex items-center gap-2 rounded-2xl bg-canvas px-3.5 py-3 text-xs">
            <span className="min-w-0 flex-1 truncate font-bold text-ink">{data.fromBranch}</span>
            <span className="shrink-0 text-ink-muted" aria-hidden>→</span>
            <span className="min-w-0 flex-1 truncate text-right font-bold text-ink">{data.toBranch}</span>
          </div>
        )}
      </div>

      {/* Reference numbers — what support will ask for */}
      <div className="grid grid-cols-2 divide-x divide-gray-200/70 border-b border-gray-200/70">
        {[
          { label: 'Order', value: data.orderNumber },
          { label: data.courier ?? 'Courier', value: data.courierOrderId ?? 'Not booked yet' },
        ].map(({ label, value }) => (
          <div key={label} className="min-w-0 px-5 py-3.5">
            <p className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">{label}</p>
            <button
              type="button"
              disabled={!value || value === 'Not booked yet'}
              onClick={() => copy(value, label)}
              className="mt-0.5 flex w-full items-center gap-1.5 text-left text-sm font-bold text-ink disabled:text-ink-muted"
            >
              <span className="truncate tabular-nums">{value}</span>
              {value && value !== 'Not booked yet' && <Copy className="h-3 w-3 shrink-0 text-ink-muted" />}
            </button>
          </div>
        ))}
      </div>

      {/* Stages */}
      <div className="px-5 py-5">
        <ParcelJourney journey={journey} />
      </div>

      {/* Full courier history, folded away: useful to a few, noise to everyone else */}
      {data.history.length > 0 && (
        <div className="border-t border-gray-200/70">
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            aria-expanded={showHistory}
            className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left"
          >
            <span className="text-sm font-bold text-ink">Every courier update ({data.history.length})</span>
            <ChevronDown className={cn('h-4 w-4 shrink-0 text-ink-muted transition-transform', showHistory && 'rotate-180')} />
          </button>
          <AnimatePresence initial={false}>
            {showHistory && (
              <motion.ul
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: DURATION.normal, ease: EASE }}
                className="overflow-hidden"
              >
                {data.history.map((h, i) => (
                  <li key={`${h.created_at}-${i}`} className="border-t border-gray-100 px-5 py-3">
                    <p className="text-xs font-bold text-ink">{h.description || h.status.replace(/_/g, ' ').toLowerCase()}</p>
                    <p className="mt-0.5 text-[11px] tabular-nums text-ink-muted">
                      {new Date(h.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </li>
                ))}
              </motion.ul>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Help, where someone worried will look for it */}
      <a
        href={supportWhatsAppUrl(`Order ${data.orderNumber}`)}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center justify-center gap-2 border-t border-gray-200/70 bg-canvas px-5 py-4 text-sm font-bold text-violet-900 transition-colors hover:bg-violet-50"
      >
        <Headset className="h-4 w-4" /> Something wrong? Talk to us
      </a>
    </div>
  );
}
