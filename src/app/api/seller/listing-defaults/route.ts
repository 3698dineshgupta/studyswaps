import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { rateLimit, LIMITS } from '@/lib/security/rateLimit'
import { signPlace } from '@/lib/geo'
import { cityFromText } from '@/lib/cities'
import { streetFromStoredAddress } from '@/lib/pickupAddress'

/**
 * GET /api/seller/listing-defaults — what this seller told us last time.
 *
 * A seller's second listing repeats almost everything about *them*: the same pickup branch, the
 * same street, the same landmark, the same map pin, usually the same category and the same answer
 * on who pays for delivery. None of that changes between a textbook and a desk lamp, so there is
 * no reason to make them type it again.
 *
 * What is NOT returned, on purpose: title, description, price. Those belong to the item, and
 * carrying them over would mean a seller publishing one listing's description on another.
 */
export const maxDuration = 15

export async function GET(request: NextRequest) {
  try {
    const supabase = await createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data: profile } = await supabase
      .from('profiles')
      .select('id')
      .eq('auth_user_id', user.id)
      .single()
    if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 })

    const limited = await rateLimit(request, LIMITS.read, user.id)
    if (limited) return limited

    const admin = createAdminClient()

    // The most recent listing of any status: a seller whose last item is still in review has told
    // us just as much about where they are as one whose item sold.
    const { data: last } = await admin
      .from('products')
      .select('id, title, created_at, brand, weight_kg, delivery_paid_by, ncm_branch, categories(slug)')
      .eq('seller_id', profile.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (!last) return NextResponse.json({ found: false, defaults: null }, { headers: { 'Cache-Control': 'private, no-store' } })

    /**
     * has_exact_pin arrives with migration 020. Until that has been applied the column does not
     * exist and PostgREST answers 42703 as an error VALUE, not an exception — so this asks for it,
     * and on that one code asks again without it and treats the pin as absent. Absent is the safe
     * side: a stored centroid handed back as a pin becomes a map link to the middle of town.
     */
    let pickup: { address: string | null; landmark: string | null; latitude: number | null; longitude: number | null; has_exact_pin: boolean } | null = null
    const withPin = await admin
      .from('product_pickups')
      .select('address, landmark, latitude, longitude, has_exact_pin')
      .eq('product_id', last.id)
      .maybeSingle()
    if (withPin.error?.code === '42703') {
      const { data } = await admin
        .from('product_pickups')
        .select('address, landmark, latitude, longitude')
        .eq('product_id', last.id)
        .maybeSingle()
      pickup = data ? { ...data, has_exact_pin: false } : null
    } else {
      pickup = withPin.data ?? null
    }

    // Only a branch we may still originate from is worth offering: NCM rejects the rest at booking.
    const { data: branch } = last.ncm_branch
      ? await admin
          .from('ncm_branches')
          .select('name, district, covered_areas, is_assigned')
          .eq('name', last.ncm_branch)
          .maybeSingle()
      : { data: null }

    const street = pickup?.address ? streetFromStoredAddress(pickup.address, last.ncm_branch) : ''

    /**
     * The map pin, re-signed.
     *
     * We signed these coordinates when the seller first dropped the pin; the signature covers the
     * label, which that one column did not keep. Signing again is us vouching for coordinates we
     * stored ourselves, which is exactly what the signature is for — the browser still cannot
     * invent or move a point, because it never holds the secret.
     */
    const lat = Number(pickup?.latitude)
    const lon = Number(pickup?.longitude)
    const place =
      pickup?.has_exact_pin && Number.isFinite(lat) && Number.isFinite(lon)
        ? signPlace({
            label: street || pickup.landmark || branch?.name || 'Your saved pickup point',
            lat,
            lon,
            city: cityFromText(`${branch?.name ?? ''} ${branch?.district ?? ''}`) ?? undefined,
          })
        : null

    const category = (last.categories as { slug?: string } | { slug?: string }[] | null)
    const categorySlug = Array.isArray(category) ? category[0]?.slug : category?.slug

    return NextResponse.json(
      {
        found: true,
        from: { title: last.title as string, at: last.created_at as string },
        defaults: {
          category: categorySlug ?? '',
          brand: (last.brand as string | null) ?? '',
          weight_kg: last.weight_kg != null ? String(last.weight_kg) : '',
          delivery_paid_by: last.delivery_paid_by === 'SELLER' ? 'SELLER' : 'BUYER',
          branch: branch?.is_assigned
            ? { name: branch.name as string, district: (branch.district as string | null) ?? undefined, coveredAreas: (branch.covered_areas as string | null) ?? undefined }
            : null,
          address_line: street,
          landmark: pickup?.landmark ?? '',
          place,
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    console.error('[API] listing-defaults error:', error)
    // A seller who gets nothing back simply fills the form in. Never block the flow over this.
    return NextResponse.json({ found: false, defaults: null }, { status: 200, headers: { 'Cache-Control': 'private, no-store' } })
  }
}
