'use client';

import { motion } from 'motion/react';
import { Check, CircleDashed, MapPin } from 'lucide-react';
import type { Journey } from '@/lib/tracking/journey';
import { DURATION, EASE, SPRING } from '@/lib/motion';
import { cn } from '@/lib/utils';

/** "Today, 2:40 PM" / "Thu 11 Dec, 6:00 AM" — short enough for a phone, precise enough to trust. */
function stamp(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `Today, ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

/**
 * The parcel's journey, as six stages.
 *
 * Vertical at every width. A horizontal stepper is the usual choice on desktop, but six labels with
 * timestamps never fit one without truncating, and this is the screen someone opens on a phone when
 * they are anxious — one column, newest context at the top, no horizontal scrolling.
 *
 * A stage that has been passed but carries no timestamp renders without one rather than borrowing a
 * neighbour's. That gap is the honest signal that the courier told us nothing at that point.
 */
export default function ParcelJourney({ journey }: { journey: Journey }) {
  return (
    <ol className="relative" aria-label="Delivery progress">
      {journey.stages.map((s, i) => {
        const last = i === journey.stages.length - 1;
        const done = s.state === 'done';
        const current = s.state === 'current';

        return (
          <li key={s.key} className="relative flex gap-4 pb-1">
            {/* Rail */}
            <div className="relative flex w-9 shrink-0 flex-col items-center">
              <motion.span
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ ...SPRING.bouncy, delay: i * 0.05 }}
                className={cn(
                  'relative z-10 flex h-9 w-9 items-center justify-center rounded-full border-2 transition-colors',
                  done && 'border-violet-900 bg-violet-900 text-paper',
                  current && 'border-sun bg-sun text-violet-800',
                  s.state === 'upcoming' && 'border-gray-200 bg-paper text-gray-300',
                )}
              >
                {current && (
                  <span className="absolute inset-0 animate-pulse-ring rounded-full bg-sun/50" aria-hidden />
                )}
                {done ? (
                  <Check className="h-[18px] w-[18px]" strokeWidth={3} />
                ) : current ? (
                  <MapPin className="h-[18px] w-[18px]" strokeWidth={2.5} />
                ) : (
                  <CircleDashed className="h-4 w-4" strokeWidth={2} />
                )}
              </motion.span>

              {!last && (
                <span className="relative mt-1 w-0.5 flex-1 overflow-hidden rounded-full bg-gray-200">
                  <motion.span
                    initial={{ height: 0 }}
                    animate={{ height: done ? '100%' : '0%' }}
                    transition={{ duration: DURATION.slow, ease: EASE, delay: i * 0.08 }}
                    className="absolute inset-x-0 top-0 block bg-violet-900"
                  />
                </span>
              )}
            </div>

            {/* Copy */}
            <div className={cn('min-w-0 flex-1 pb-6', last && 'pb-1')}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <p className={cn('font-display text-[15px] font-bold leading-tight', current ? 'text-violet-900' : done ? 'text-ink' : 'text-gray-400')}>
                  {s.label}
                </p>
                {current && (
                  <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-violet-800">
                    Now
                  </span>
                )}
              </div>

              {s.at ? (
                <p className="mt-0.5 text-xs font-semibold tabular-nums text-ink-soft">{stamp(s.at)}</p>
              ) : done ? (
                // Passed, but nothing told us when. Saying so beats inventing a time.
                <p className="mt-0.5 text-xs text-ink-muted">Time not recorded</p>
              ) : null}

              {(current || done) && s.where && (
                <p className="mt-0.5 truncate text-xs text-ink-muted">{s.where}</p>
              )}

              {current && <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">{s.hint}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
