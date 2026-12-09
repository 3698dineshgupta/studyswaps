import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { verifyPlace } from '@/lib/geo';
import { getOrigin, quoteWithUpaya } from '@/lib/geoQuote';
import { estimateWeightKg } from '@/lib/upaya/service';
import { centroidFor } from '@/lib/pricing';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';

/**
 * POST /api/delivery/quote — price the buyer's cart for a chosen Upaya area.
 *
 * The fee is Upaya's own `totalDeliveryCharge` for that area, passed through exactly (see
 * lib/upaya/rate.ts). The buyer's `area_id` is the only thing taken from the browser, and even that
 * is only used to look the destination up in our own cache — the amount itself is never client-side.
 *
 * `place` is now optional. It is a map pin for the rider and the source of the distance shown on
 * screen; it no longer addresses the parcel, and it is only used for pricing if Upaya cannot be
 * reached and the fallback formula has to run.
 */
const schema = z.object({
  areaId: z.number().int().positive(),
  place: z
    .object({ label: z.string(), lat: z.number(), lon: z.number(), sig: z.string(), city: z.string().optional() })
    .optional(),
});

export async function POST(request: NextRequest) {
  try {
    const supabase = await createServerClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    { const limited = await rateLimit(request, LIMITS.checkout, user.id); if (limited) return limited; }

    const parsed = schema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: 'Please choose your delivery area' }, { status: 400 });
    }
    const { areaId, place } = parsed.data;
    // A pin is optional, but a pin we did not sign is a tampered one — refuse rather than ignore.
    if (place && !verifyPlace(place)) {
      return NextResponse.json({ error: 'Please choose the map location from the search results' }, { status: 400 });
    }

    const { data: profile } = await supabase.from('profiles').select('id').eq('auth_user_id', user.id).single();
    if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });

    const { data: cart } = await supabase.from('carts').select('id').eq('profile_id', profile.id).maybeSingle();
    const { data: items } = cart
      ? await supabase.from('cart_items').select('quantity, products(id, price, location, status, weight_kg, delivery_paid_by, categories(slug))').eq('cart_id', cart.id)
      : { data: null };

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const lines = ((items ?? []) as any[]).filter((i) => i.products?.status === 'ACTIVE');
    if (!lines.length) return NextResponse.json({ error: 'Your cart is empty' }, { status: 400 });

    const subtotal = lines.reduce((s, l) => s + Number(l.products.price) * l.quantity, 0);
    const admin = createAdminClient();
    const origin = await getOrigin(admin, lines[0].products.id, lines[0].products.location);

    // Upaya prices by weight, and listings do not record one, so it is estimated from the category.
    const totalQty = lines.reduce((s, l) => s + Number(l.quantity ?? 1), 0) || 1;
    // `products` has category_id, not category — the slug comes through the categories relation.
    // The seller's declared weight wins; the category estimate is only for listings made before
    // sellers were asked for one.
    const declared = lines.reduce((sum: number, l: any) => sum + (Number(l.products?.weight_kg) || 0) * Number(l.quantity ?? 1), 0);
    const weightKg = declared > 0 ? declared : estimateWeightKg(lines[0].products?.categories?.slug, totalQty);
    // One order is one seller, so the first line decides who pays. A cart mixing both is priced as
    // buyer-paid unless every item is free-delivery, which is the conservative reading.
    const deliveryPaidBy = lines.every((l: any) => l.products?.delivery_paid_by === 'SELLER') ? 'SELLER' : 'BUYER';

    // Without a pin, measure from the buyer's city centre: only used for the distance on screen and
    // for the fallback price, never for the Upaya rate itself.
    const dest = place ?? centroidFor(lines[0].products.location);

    const result = await quoteWithUpaya(admin, { subtotal, origin, dest, areaId, weightKg, deliveryPaidBy });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 422 });

    return NextResponse.json({
      pricing: result.pricing,
      estimated: result.estimated,
      rateSource: result.rate?.source ?? 'fallback',
    });
  } catch (error) {
    console.error('[API] delivery quote error:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json({ error: 'Could not calculate delivery' }, { status: 500 });
  }
}
