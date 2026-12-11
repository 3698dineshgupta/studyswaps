import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getFastUser } from '@/lib/auth/session';
import { searchBranches } from '@/lib/ncm/branches';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';

/**
 * GET /api/delivery/branches?q=pokhara[&assigned=1]
 *
 * The list buyers and sellers choose from. NCM routes by branch name, so both ends are picked from
 * their own list and nothing is matched after the fact — this is what replaced the whole
 * area-resolution problem the previous courier needed.
 *
 *   assigned=1  only branches WE may send from (GET /api/v2/vendor/assigned-branches).
 *               The seller's origin picker uses it; the buyer's destination picker does not,
 *               because a parcel can be delivered to any branch.
 *
 * Served from our cached `ncm_branches` table, not from NCM, so the picker keeps working during an
 * outage and costs nothing against their daily read limit.
 */

// A single indexed query, but a cold start still pays for the connection.
export const maxDuration = 20;

export async function GET(request: NextRequest) {
  try {
    const user = await getFastUser(await createServerClient());
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const limited = await rateLimit(request, LIMITS.geocode, user.id);
    if (limited) return limited;

    const sp = new URL(request.url).searchParams;
    const q = (sp.get('q') ?? '').trim().slice(0, 60);
    if (q.length < 2) return NextResponse.json({ branches: [] });

    const admin = createAdminClient();
    const branches = await searchBranches(admin, q, {
      assignedOnly: sp.get('assigned') === '1',
      limit: 20,
    });

    /**
     * Tell an empty cache apart from a genuine no-match.
     *
     * Without this the picker says "no branch covers that" when the branch list has simply never
     * been synced — which tells a buyer their town is not served and sends them away, when the real
     * problem is ours and invisible to them. Only checked when a search found nothing, so the normal
     * path still costs one query.
     */
    if (!branches.length) {
      const { count } = await admin.from('ncm_branches').select('name', { count: 'exact', head: true });
      if (!count) return NextResponse.json({ branches: [], unavailable: true });
    }

    // NCM refreshes branches rarely, so an answer is good for far longer than this. `private`
    // because the response is tied to a signed-in session.
    return NextResponse.json(
      {
        branches: branches.map((b) => ({
          name: b.name,
          district: b.district,
          coveredAreas: b.coveredAreas.slice(0, 160),
          isAssigned: b.isAssigned,
        })),
      },
      { headers: { 'Cache-Control': 'private, max-age=600' } },
    );
  } catch (err) {
    console.error('[API] delivery branches error:', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Could not load delivery branches' }, { status: 500 });
  }
}
