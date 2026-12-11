'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Loader2, MapPin, Search, X } from 'lucide-react';
import { useCity } from '@/components/city/CityProvider';
import { popover } from '@/lib/motion';
import { cn } from '@/lib/utils';
import type { AreaSelection } from '@/lib/delivery';

/**
 * Upaya names areas "City-Area-District", e.g. "Kathmandu-New Baneshwore Chowk-Kathmandu", and returns
 * the same string for both `name` and `searchTitle`. Printed raw that is a mouthful, and showing it
 * twice (once per line) is just noise.
 *
 * So the middle segment — the part that is actually the neighbourhood — becomes the headline, and the
 * full string stays underneath for disambiguation. Names without that shape ("Baneshwor shantinagar")
 * are shown as they are, with no second line.
 */
export function splitAreaLabel(searchTitle: string, areaName: string, hubName?: string): { primary: string; secondary: string | null } {
  const full = (searchTitle || areaName || '').trim()
  const parts = full.split('-').map((p) => p.trim()).filter(Boolean)

  const label = (primary: string, secondary: string | null) => ({
    primary,
    // Never repeat the headline underneath it.
    secondary: secondary && secondary.toLowerCase() !== primary.toLowerCase() ? secondary : null,
  })

  if (parts.length >= 3) {
    const middle = parts.slice(1, -1).join(' - ')
    if (middle) return label(middle, full)
  }
  if (parts.length === 2) return label(parts[1], full)

  // No structure to exploit. Several distinct areas share a bare name like "Milanchowk", so fall back
  // to the hub to tell them apart — otherwise the list shows the same word several times over.
  return label(full || areaName, hubName?.trim() || null)
}

/**
 * Answers already fetched, shared by every picker on the page and kept for the whole visit.
 *
 * Upaya's area list is refreshed once a day, so an answer stays good far longer than a checkout
 * lasts. Caching it means backspacing over a word costs nothing and a buyer who edits their address
 * twice does not wait twice. Keyed by city as well as text, because the same query returns a
 * different list in Kathmandu and in Butwal.
 */
const AREA_CACHE = new Map<string, AreaSelection[]>()

interface AreaPickerProps {
  value: AreaSelection | null;
  onChange: (area: AreaSelection | null) => void;
  label?: string;
  hint?: string;
  error?: boolean;
}

/**
 * Pick a delivery area from Upaya's own list.
 *
 * This replaces free-text address search as the thing that decides where a parcel goes. Upaya
 * addresses parcels by area id, so choosing from their list up front means there is nothing to guess
 * at dispatch: no "did they mean New or Old Baneshwor", no parcel in the wrong neighbourhood. Street
 * details and a landmark are collected separately — the rider reads those, but the area is what routes
 * the parcel.
 *
 * Results come from /api/delivery/areas, which serves our own cached copy of Upaya's list, so the
 * picker keeps working even when Upaya is down.
 */
export default function AreaPicker({ value, onChange, label = 'Delivery area', hint, error }: AreaPickerProps) {
  const { city } = useCity();
  const id = useId();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AreaSelection[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  // Debounced search. Stale responses are dropped, so fast typing cannot show the wrong list.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setFailed(null);
      return;
    }

    // Already answered this exact query: show it immediately and spend no request. Typing forwards
    // and backspacing over the same word is the normal way people use a picker like this, so most
    // keystrokes after the first few are repeats.
    const key = `${city ?? '*'}|${q.toLowerCase()}`;
    const hit = AREA_CACHE.get(key);
    if (hit) {
      seq.current++;
      setResults(hit);
      setFailed(null);
      setLoading(false);
      setActive(-1);
      setOpen(true);
      return;
    }

    const mine = ++seq.current;
    const t = setTimeout(async () => {
      setLoading(true);
      setFailed(null);
      try {
        const res = await fetch(`/api/delivery/areas?q=${encodeURIComponent(q)}${city ? `&city=${city}` : ''}`);
        const json = await res.json().catch(() => ({}));
        if (mine !== seq.current) return;
        if (!res.ok) {
          // Carry the status: "401" means the session lapsed, "500" is ours. Without it a failure is
          // indistinguishable from an area that genuinely does not exist.
          throw new Error(json.error || `Could not load areas (${res.status})`);
        }
        const areas: AreaSelection[] = json.areas ?? [];
        AREA_CACHE.set(key, areas);
        // Bounded: a long checkout session must not grow this without limit.
        if (AREA_CACHE.size > 200) AREA_CACHE.delete(AREA_CACHE.keys().next().value as string);
        setResults(areas);
        setActive(-1);
      } catch (e) {
        if (mine !== seq.current) return;
        setResults([]);
        setFailed(e instanceof Error ? e.message : 'Could not load areas');
      } finally {
        if (mine === seq.current) {
          setLoading(false);
          // Open on BOTH paths. This used to live in the success branch only, so a failed request set
          // the error and left the dropdown shut — the field looked completely dead while typing,
          // with no way to tell a broken request from "no such area".
          setOpen(true);
        }
      }
    }, 250);
    return () => clearTimeout(t);
  }, [query, city]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const pick = (a: AreaSelection) => {
    onChange(a);
    setQuery('');
    setOpen(false);
    setResults([]);
  };

  const clear = () => {
    onChange(null);
    setQuery('');
    setResults([]);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open || !results.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      pick(results[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div ref={box} className="relative">
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink-soft">
        {label}
      </label>

      {/* Once an area is chosen it is shown as a confirmed choice rather than editable text, so it
          cannot be half-edited into something that no longer matches what was selected. */}
      {value ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-forest-300/50 bg-lime/10 px-4 py-3">
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink">
            <Check className="h-4 w-4 shrink-0 text-forest-600" />
            <span className="truncate">{value.searchTitle}</span>
          </span>
          <button
            type="button"
            onClick={clear}
            className="shrink-0 rounded-lg p-1 text-ink-muted transition-colors hover:bg-paper hover:text-ink"
            aria-label="Change delivery area"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            autoComplete="off"
            className={cn(
              'w-full rounded-xl border bg-paper py-3 pl-10 pr-10 text-sm outline-none transition-shadow placeholder:text-gray-400 focus:ring-4 focus:ring-forest-600/10',
              error ? 'border-red-300 focus:border-red-400' : 'border-gray-200 focus:border-forest-600',
            )}
            placeholder="Start typing your area, e.g. Baneshwor"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => results.length && setOpen(true)}
            onKeyDown={onKeyDown}
          />
          {loading && <Loader2 className="absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-gray-400" />}
        </div>
      )}

      <AnimatePresence>
        {open && !value && (results.length > 0 || failed || (!loading && query.trim().length >= 2)) && (
          <motion.ul
            id={`${id}-list`}
            // `popover` is a variants object, so it must be passed as `variants`. Spreading it put a
            // truthy `hidden` prop on the element — a real HTML attribute — and the browser applied
            // display:none. The list rendered correctly every time and was never visible.
            variants={popover}
            initial="hidden"
            animate="show"
            exit="hidden"
            role="listbox"
            className="absolute z-30 mt-1.5 max-h-72 w-full overflow-auto rounded-xl border border-gray-200 bg-paper py-1 shadow-lg"
          >
            {failed ? (
              <li className="px-4 py-3 text-sm text-red-600">{failed}</li>
            ) : results.length === 0 ? (
              <li className="px-4 py-3 text-sm text-ink-muted">
                No delivery area matches that. Try the nearest well-known place name instead.
              </li>
            ) : (
              results.map((a, i) => {
                const { primary, secondary } = splitAreaLabel(a.searchTitle, a.areaName, a.hubName)
                return (
                  <li key={a.areaId} role="option" aria-selected={i === active}>
                    <button
                      type="button"
                      onMouseEnter={() => setActive(i)}
                      onClick={() => pick(a)}
                      className={cn(
                        'flex w-full items-start gap-2.5 px-4 py-2.5 text-left text-sm transition-colors',
                        i === active ? 'bg-lime/10 text-ink' : 'text-ink-soft hover:bg-gray-50',
                      )}
                    >
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-forest-600" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">{primary}</span>
                        {secondary && <span className="block truncate text-xs text-ink-muted">{secondary}</span>}
                      </span>
                    </button>
                  </li>
                )
              })
            )}
          </motion.ul>
        )}
      </AnimatePresence>

      <p className="mt-1.5 text-xs text-ink-muted">
        {hint ?? 'These are the areas our courier delivers to. Pick the one your address is in.'}
      </p>
    </div>
  );
}
