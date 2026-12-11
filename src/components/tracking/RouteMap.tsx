'use client';

import { useEffect, useRef } from 'react';
import { Minus, Plus } from 'lucide-react';
import 'leaflet/dist/leaflet.css';
import type { Map as LeafletMap } from 'leaflet';
import type { RoutePoint } from '@/lib/tracking/journey';

interface RouteMapProps {
  origin: RoutePoint;
  destination: RoutePoint;
  /** 0–1 along the line. A progress indicator, not a surveyed position — see journey.ts. */
  progress: number;
  /** Shown on the parcel marker's tooltip, e.g. "On the way". */
  statusLabel: string;
}

const FOREST = '#160A3A';
const LIME = '#FFC857';

const dot = (fill: string, ring: string, size: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="${fill}" stroke="${ring}" stroke-width="3"/></svg>`;

const PARCEL = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" fill="${FOREST}" stroke="#fff" stroke-width="3"/><path d="M13 16.5 20 13l7 3.5v7L20 27l-7-3.5v-7Z" fill="${LIME}"/><path d="M13 16.5 20 20l7-3.5M20 20v7" stroke="${FOREST}" stroke-width="1.5" fill="none"/></svg>`;

/**
 * The route a parcel is taking, drawn from branches NCM named and gave coordinates for.
 *
 * Every point here is a fact. The two pins are real branches at their real coordinates; the line
 * between them is the journey; the parcel marker sits at a point along that line that reflects how
 * far through the stages the parcel is. It is NOT a GPS position, and the caption under the map
 * says so — NCM gives us branch-level events, and a map that implied street-level precision would
 * have buyers standing at their gate on the strength of a guess.
 *
 * Rendered only when the caller has a complete route; `buildRoute` returns null otherwise, and
 * 338 of NCM's 649 branches have no geocode at all, so that is the common path.
 */
export default function RouteMap({ origin, destination, progress, statusLabel }: RouteMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);

  useEffect(() => {
    if (!el.current || map.current) return;
    let cancelled = false;

    (async () => {
      const L = (await import('leaflet')).default;
      if (cancelled || !el.current) return;

      const from: [number, number] = [origin.latitude, origin.longitude];
      const to: [number, number] = [destination.latitude, destination.longitude];

      const m = L.map(el.current, {
        zoomControl: false,
        attributionControl: true,
        // The map tells a story rather than being explored; dragging is fine, surprise zoom is not.
        scrollWheelZoom: false,
        doubleClickZoom: true,
      });
      map.current = m;

      L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
        attribution: '&copy; OpenStreetMap &copy; CARTO',
        maxZoom: 19,
      }).addTo(m);

      // The travelled part solid, the rest dashed: the eye reads progress before any label does.
      const mid: [number, number] = [
        from[0] + (to[0] - from[0]) * progress,
        from[1] + (to[1] - from[1]) * progress,
      ];
      L.polyline([from, mid], { color: FOREST, weight: 4, opacity: 0.95, lineCap: 'round' }).addTo(m);
      L.polyline([mid, to], { color: FOREST, weight: 3, opacity: 0.3, dashArray: '2 8', lineCap: 'round' }).addTo(m);

      const pin = (coords: [number, number], html: string, size: number, label: string) =>
        L.marker(coords, {
          icon: L.divIcon({ html, className: 'bg-transparent border-0', iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
          keyboard: false,
        })
          .addTo(m)
          .bindTooltip(label, { direction: 'top', offset: [0, -size / 2] });

      pin(from, dot(FOREST, '#ffffff', 20), 20, `From ${origin.name}`);
      pin(to, dot('#ffffff', FOREST, 20), 20, `To ${destination.name}`);
      // Drawn last so it sits above the branch pins at either end of the journey.
      pin(mid, PARCEL, 40, statusLabel);

      m.fitBounds(L.latLngBounds([from, to]).pad(0.35), { animate: false });
    })();

    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
    };
  }, [origin, destination, progress, statusLabel]);

  const zoom = (by: number) => map.current?.setZoom(map.current.getZoom() + by);

  return (
    <div className="relative">
      <div ref={el} className="h-56 w-full sm:h-72" role="img" aria-label={`Route from ${origin.name} to ${destination.name}`} />

      <div className="absolute right-3 top-3 flex flex-col overflow-hidden rounded-xl border border-black/5 bg-white/95 shadow-soft backdrop-blur">
        <button type="button" onClick={() => zoom(1)} aria-label="Zoom in" className="flex h-9 w-9 items-center justify-center text-ink transition-colors hover:bg-gray-50">
          <Plus className="h-4 w-4" strokeWidth={2.5} />
        </button>
        <span className="h-px bg-gray-200" aria-hidden />
        <button type="button" onClick={() => zoom(-1)} aria-label="Zoom out" className="flex h-9 w-9 items-center justify-center text-ink transition-colors hover:bg-gray-50">
          <Minus className="h-4 w-4" strokeWidth={2.5} />
        </button>
      </div>
    </div>
  );
}
