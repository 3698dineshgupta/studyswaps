import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getFastUser } from '@/lib/auth/session';
import { searchAreasInCity } from '@/lib/upaya/areas';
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
// Belt and braces. The search is a single indexed query (~400ms), but a cold start still pays for
// the connection, and a timeout here makes the picker look dead rather than slow.
export const maxDuration = 20;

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

    // Narrow to the city the visitor is browsing, when they are in one of our launch cities. Upaya
    // serves the whole country; we only operate in Kathmandu and Butwal, so offering a Pokhara area
    // here would let someone order a delivery we have no way to collect for.
    //
    // The narrowing happens inside the search, before the result limit — filtering a top-20 after the
    // fact leaves a Butwal buyer with almost nothing whenever the nationwide leaders sit elsewhere.
    const citySlug = sp.get('city');
    const city = isCitySlug(citySlug) ? cityBySlug(citySlug) : null;
    const { areas: found, filtered } = await searchAreasInCity(admin, q, city?.keywords ?? null, 20);

    const areas = found.map((a) => ({
      areaId: a.areaId,
      areaName: a.areaName,
      // Upaya's own "City-Area-District" string; AreaPicker splits it for display.
      searchTitle: a.searchTitle || `${a.areaName}, ${a.hubName}`,
      hubName: a.hubName,
    }));

    // Upaya's area list is refreshed daily, so an answer is good for far longer than this. `private`
    // because the response is tied to a signed-in session; a shared cache must never hold it.
    return NextResponse.json(
      { areas, filteredToCity: filtered },
      { headers: { 'Cache-Control': 'private, max-age=600' } },
    );
  } catch (err) {
    console.error('[API] delivery areas error:', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Could not load delivery areas' }, { status: 500 });
  }
}
