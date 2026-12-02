import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getFastUser } from '@/lib/auth/session';
import { searchAreas } from '@/lib/upaya/areas';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';
import { cityBySlug, isCitySlug } from '@/lib/cities';

/**
 * GET /api/delivery/areas?q=baneshwor[&city=kathmandu]
 *
 * The list buyers and sellers choose their address from. Upaya delivers to an `area_id`, so having
 * people pick from Upaya's own list is what removes the guesswork entirely: there is nothing left to
 * match at dispatch time, and no chance of a parcel going to Old Baneshwor because the address said
 * "Baneshwor". Addresses are no longer free text matched after the fact — they are chosen up front.
 *
 * Served from our cached `upaya_areas` table, not from Upaya, so the picker keeps working during an
 * outage and costs nothing against the 100-requests-per-minute budget.
 *
 * Only `areaId` is trusted from whatever the browser sends back. Everything that affects money — the
 * destination `location_id` the rate is quoted for — is re-read server-side from this same table.
 */
export async function GET(request: NextRequest) {
  try {
    // Reference data about where we deliver, but there is no reason for anonymous traffic to crawl it.
    const user = await getFastUser(await createServerClient());
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const limited = await rateLimit(request, LIMITS.geocode, user.id);
    if (limited) return limited;

    const sp = new URL(request.url).searchParams;
    const q = (sp.get('q') ?? '').trim().slice(0, 80);
    if (q.length < 2) return NextResponse.json({ areas: [] });

    const admin = createAdminClient();
    const found = await searchAreas(admin, q, 40);

    // Narrow to the city the visitor is browsing, when they are in one of our launch cities. Upaya
    // serves the whole country; we only operate in Kathmandu and Butwal, so offering a Pokhara area
    // here would let someone order a delivery we have no way to collect for.
    const citySlug = sp.get('city');
    const city = isCitySlug(citySlug) ? cityBySlug(citySlug) : null;
    const inCity = city
      ? found.filter((a) => {
          const text = `${a.hubName} ${a.locationName} ${a.searchTitle}`.toLowerCase();
          return city.keywords.some((k) => text.includes(k));
        })
      : found;

    // Fall back to the unfiltered list rather than showing nothing: a buyer whose area sits just
    // outside our keyword list should still be able to find it.
    const areas = (inCity.length ? inCity : found).slice(0, 20).map((a) => ({
      areaId: a.areaId,
      areaName: a.areaName,
      // What the picker shows, e.g. "New Baneshwor, Kathmandu".
      searchTitle: a.searchTitle || `${a.areaName}, ${a.hubName}`,
      hubName: a.hubName,
    }));

    return NextResponse.json({ areas, filteredToCity: city ? inCity.length > 0 : false });
  } catch (err) {
    console.error('[API] delivery areas error:', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Could not load delivery areas' }, { status: 500 });
  }
}
