import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { rateLimit, LIMITS } from '@/lib/security/rateLimit'
import { isMissingColumn } from '@/lib/orders'
import { buildJourney, buildRoute } from '@/lib/tracking/journey'

/**
 * GET /api/orders/[id]/tracking — everything the tracking screen needs, and nothing else.
 *
 * Deliberately its own endpoint rather than more columns on the order select:
 *
 *  - the branch coordinates arrive with migration 021, and a pending migration must never be able
 *    to take the order page down. Here the worst case is a tracking screen with no map;
 *  - a buyer refreshing "where is it?" should not re-fetch the whole order, its items, its images
 *    and both profiles; and
 *  - it answers for the buyer AND the seller, who both want to watch the same parcel, without
 *    either of them seeing the other's address.
 */
export const maxDuration = 20

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const supabase = await createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const limited = await rateLimit(request, LIMITS.orderStatus, user.id)
    if (limited) return limited

    const admin = createAdminClient()

    // Same 404 for "not yours" as for "does not exist", so order ids cannot be probed.
    const { data: order } = await admin
      .from('orders')
      .select(`
        id, order_number, status, created_at,
        buyer:profiles!orders_buyer_id_fkey(auth_user_id),
        seller:profiles!orders_seller_id_fkey(auth_user_id)
      `)
      .eq('id', id)
      .maybeSingle()

    const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)
    const buyer = one(order?.buyer as { auth_user_id?: string } | { auth_user_id?: string }[])
    const seller = one(order?.seller as { auth_user_id?: string } | { auth_user_id?: string }[])
    const viewer = buyer?.auth_user_id === user.id ? 'buyer' : seller?.auth_user_id === user.id ? 'seller' : null
    if (!order || !viewer) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    /**
     * The courier row. `ncm_from_branch` / `ncm_to_branch` arrive with 019 and the whole table may
     * predate it, so a missing column falls back to the journey without branches: the timeline is
     * still right, there is just no map and no branch names on it.
     */
    let delivery:
      | { current_status?: string | null; ncm_order_id?: string | null; ncm_from_branch?: string | null; ncm_to_branch?: string | null; delivery_events?: { status: string; description: string | null; created_at: string }[] }
      | null = null
    const full = await admin
      .from('deliveries')
      .select('current_status, ncm_order_id, ncm_from_branch, ncm_to_branch, delivery_events(status, description, created_at)')
      .eq('order_id', id)
      .maybeSingle()
    if (isMissingColumn(full.error)) {
      const { data } = await admin
        .from('deliveries')
        .select('current_status, delivery_events(status, description, created_at)')
        .eq('order_id', id)
        .maybeSingle()
      delivery = data ?? null
    } else {
      delivery = full.data ?? null
    }

    const fromBranch = delivery?.ncm_from_branch ?? null
    const toBranch = delivery?.ncm_to_branch ?? null

    /**
     * Branch coordinates, for the route line. Added by migration 021; until it is applied the
     * select fails with 42703 and we simply have no map. That is the same outcome as a branch NCM
     * gave no geocode for, which is 338 of their 649 — so it is a path that must work, not a bug.
     */
    let located: { name: string; latitude: number | null; longitude: number | null }[] = []
    const names = [fromBranch, toBranch].filter((n): n is string => !!n)
    if (names.length) {
      const coords = await admin.from('ncm_branches').select('name, latitude, longitude').in('name', names)
      if (!coords.error && coords.data) located = coords.data as typeof located
    }
    const at = (name: string | null) => (name ? located.find((b) => b.name === name) ?? null : null)

    const journey = buildJourney({
      status: String(order.status),
      // The order's own creation is the one event we always have, so stage 0 is never blank.
      events: [
        { status: 'CREATED', created_at: String(order.created_at) },
        ...(delivery?.delivery_events ?? []),
      ],
      fromBranch,
      toBranch,
    })

    const route = buildRoute(
      fromBranch ? { name: fromBranch, latitude: at(fromBranch)?.latitude ?? null, longitude: at(fromBranch)?.longitude ?? null } : null,
      toBranch ? { name: toBranch, latitude: at(toBranch)?.latitude ?? null, longitude: at(toBranch)?.longitude ?? null } : null,
    )

    return NextResponse.json(
      {
        orderNumber: order.order_number,
        status: order.status,
        viewer,
        // NCM's own id, which is what their support desk asks for. Null until the parcel is booked.
        courierOrderId: delivery?.ncm_order_id ?? null,
        courier: delivery?.ncm_order_id ? 'Nepal Can Move' : null,
        fromBranch,
        toBranch,
        journey,
        route,
        /** Every event we hold, newest first, for the "full history" view. */
        history: [...(delivery?.delivery_events ?? [])].sort(
          (a, b) => +new Date(b.created_at) - +new Date(a.created_at),
        ),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    console.error('[API] order tracking error:', error)
    return NextResponse.json({ error: 'Could not load tracking' }, { status: 500 })
  }
}
