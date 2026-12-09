import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { COMPLETED_STATUSES, ORDER_SELECT_MINE, isMissingColumn, shapeOrder, withoutCourierColumns } from '@/lib/orders';
import { getFastUser } from '@/lib/auth/session';
import { verifyPlace } from '@/lib/geo';
import { getOrigin, quoteWithUpaya } from '@/lib/geoQuote';
import { estimateWeightKg } from '@/lib/upaya/service';
import { centroidFor } from '@/lib/pricing';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';
import { TelegramService } from '@/lib/telegram/service';
import { startEsewaPaymentForOrder } from '@/lib/esewa/initiate';

const createOrderSchema = z.object({
  delivery: z.object({
    /**
     * The Upaya area the buyer picked. This is what the parcel is addressed to, so it is required —
     * and only the id is trusted: the destination it prices against is re-read server-side from our
     * own area cache.
     */
    area_id: z.number().int().positive(),
    /** Optional map pin: rider guidance, the distance we display, and the fallback price. */
    place: z.object({ label: z.string().max(300), lat: z.number(), lon: z.number(), sig: z.string(), city: z.string().optional() }).optional(),
    address_line: z.string().trim().min(5).max(200),
    landmark: z.string().trim().min(3).max(150),
  }),
  // eSewa is the only payment method
  payment_method: z.literal('esewa'),
  contact: z.object({
    full_name: z.string().trim().min(1).max(100),
    phone: z.string().trim().min(7).max(20),
  }),
  // Set only when buying at a negotiated price (an ACCEPTED offer) — bypasses the cart for that one item
  offer_id: z.string().uuid().optional(),
});

async function getBuyerProfile() {
  const supabase = await createServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { supabase, profile: null, userId: null as string | null };

  const { data: profile } = await supabase
    .from('profiles')
    .select('id, account_status')
    .eq('auth_user_id', user.id)
    .single();

  return { supabase, profile, userId: user.id as string | null };
}

// GET /api/orders?status=ongoing|completed — the signed-in buyer's purchases
export async function GET(request: NextRequest) {
  try {
    // Read path: the token is verified locally, then ONE query filtered by the buyer's auth id (was: auth server + profile + orders)
    const user = await getFastUser(await createServerClient());
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const tab = new URL(request.url).searchParams.get('status');
    const completedList = `(${COMPLETED_STATUSES.join(',')})`;

    // Read on the server (the database hides address columns from browsers); scoped to THIS buyer only
    const admin = createAdminClient();
    const run = (select: string) => {
      let query = admin
        .from('orders')
        .select(select)
        .eq('buyer.auth_user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(50);
      if (tab === 'completed') query = query.in('status', COMPLETED_STATUSES);
      else if (tab === 'ongoing') query = query.not('status', 'in', completedList);
      return query;
    };

    let { data, error } = await run(ORDER_SELECT_MINE);
    // The courier columns need supabase/run-016-upaya-delivery.sql. Until it is applied, fall back to
    // the select without them, so a pending migration cannot take the orders page down.
    if (isMissingColumn(error)) ({ data, error } = await run(withoutCourierColumns(ORDER_SELECT_MINE)));
    if (error) throw error;

    return NextResponse.json({ orders: (data ?? []).map((o) => shapeOrder(o, 'buyer')) });
  } catch (error) {
    console.error('[API] Orders GET error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST /api/orders — turn the buyer's cart into an order (to be paid with eSewa)
export async function POST(request: NextRequest) {
  try {
    const { supabase, profile, userId } = await getBuyerProfile();
    if (!profile) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const limited = await rateLimit(request, LIMITS.checkout, userId);
    if (limited) return limited;

    // Buyers don't need identity verification; they only need an active account
    if (profile.account_status !== 'ACTIVE') {
      return NextResponse.json({ error: 'Your account is not active' }, { status: 403 });
    }

    const parsed = createOrderSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: 'Please complete your delivery address and landmark', details: parsed.error.flatten() }, { status: 400 });
    }
    const input = parsed.data;

    // A map pin is optional now that the Upaya area addresses the parcel — but a pin we did not sign
    // is a tampered one, so it is refused rather than ignored.
    if (input.delivery.place && !verifyPlace(input.delivery.place)) {
      return NextResponse.json({ error: 'Please choose the map location from the search results' }, { status: 400 });
    }
    const place = input.delivery.place;

    // The area must be one Upaya actually serves. Checked here as well as at quote time, because this
    // is the request that creates a real parcel.
    const { data: chosenArea } = await createAdminClient()
      .from('upaya_areas')
      .select('area_id, area_name, search_title, location_id, hub_name')
      .eq('area_id', input.delivery.area_id)
      .maybeSingle();
    if (!chosenArea) {
      return NextResponse.json({ error: 'That delivery area is no longer available. Please choose it again.' }, { status: 422 });
    }

    /* eslint-disable @typescript-eslint/no-explicit-any */
    const admin = createAdminClient();
    let lines: any[];
    let offer: { id: string } | null = null;

    if (input.offer_id) {
      // Buying at a negotiated price: a single item, priced from the offer — never from the browser. The cart
      // is not touched (a cart item may or may not exist for it; it is cleared on payment, same as any other item).
      const { data: o } = await admin.from('offers').select('id, product_id, buyer_id, seller_id, amount, status, expires_at').eq('id', input.offer_id).maybeSingle();
      if (!o || o.buyer_id !== profile.id) return NextResponse.json({ error: 'Offer not found' }, { status: 404 });
      if (o.status !== 'ACCEPTED') return NextResponse.json({ error: 'This offer is not accepted' }, { status: 409 });
      if (!o.expires_at || new Date(o.expires_at).getTime() < Date.now()) return NextResponse.json({ error: 'This offer has expired' }, { status: 409 });

      const { data: product } = await admin.from('products').select('id, title, condition, price, status, seller_id, location, quantity, weight_kg, delivery_paid_by, categories(slug)').eq('id', o.product_id).maybeSingle();
      if (!product || product.status !== 'ACTIVE' || product.seller_id !== o.seller_id) {
        return NextResponse.json({ error: 'This item is no longer available' }, { status: 409 });
      }
      offer = { id: o.id };
      lines = [{ quantity: 1, product: { ...product, price: o.amount } }];
    } else {
      const { data: cart } = await supabase
        .from('carts')
        .select('id')
        .eq('profile_id', profile.id)
        .maybeSingle();

      const { data: cartItems } = cart
        ? await supabase
            .from('cart_items')
            .select('id, quantity, products(id, title, condition, price, status, seller_id, location, quantity, weight_kg, delivery_paid_by, categories(slug))')
            .eq('cart_id', cart.id)
        : { data: null };

      lines = (cartItems ?? []).map((ci: any) => ({ ...ci, product: ci.products }));
    }

    if (lines.length === 0) {
      return NextResponse.json({ error: 'Your cart is empty' }, { status: 400 });
    }
    if (lines.some((l: any) => !l.product || l.product.status !== 'ACTIVE')) {
      return NextResponse.json({ error: 'Some items in your cart are no longer available' }, { status: 409 });
    }
    // Quantity comes from the cart table, which a user could edit directly, so re-check it against real stock here
    if (lines.some((l: any) => !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > Number(l.product.quantity ?? 1))) {
      return NextResponse.json({ error: 'The quantity in your cart is not available. Please update your cart.' }, { status: 409 });
    }
    if (lines.some((l: any) => l.product.seller_id === profile.id)) {
      return NextResponse.json({ error: 'You cannot buy your own listing' }, { status: 409 });
    }

    // An order belongs to a single seller (one payment, one wallet credit)
    const sellerIds = new Set(lines.map((l: any) => l.product.seller_id));
    if (sellerIds.size > 1) {
      return NextResponse.json(
        { error: 'Your cart has items from different sellers. Check out one seller at a time — delivery is charged per seller, and any free-delivery offer only applies to that seller\'s items.' },
        { status: 400 }
      );
    }
    const sellerId = lines[0].product.seller_id as string;

    // Every amount is computed here, never taken from the browser
    const subtotal = lines.reduce((sum: number, l: any) => sum + Number(l.product.price) * l.quantity, 0);
    const origin = await getOrigin(admin, lines[0].product.id, lines[0].product.location);

    // Delivery is charged at Upaya's own rate for the chosen area, passed through exactly. Upaya
    // prices by weight and listings do not record one, so it is estimated from the category.
    const totalQty = lines.reduce((sum: number, l: any) => sum + Number(l.quantity ?? 1), 0) || 1;
    //  has category_id, not category — the slug comes through the categories relation.
    // The seller's declared weight wins; the category estimate only covers listings made before
    // sellers were asked for one.
    const declaredKg = lines.reduce((sum: number, l: any) => sum + (Number(l.product?.weight_kg) || 0) * Number(l.quantity ?? 1), 0);
    const weightKg = declaredKg > 0 ? declaredKg : estimateWeightKg(lines[0].product?.categories?.slug, totalQty);
    // Free delivery only when every line offers it — the conservative reading of a mixed cart.
    const deliveryPaidBy = lines.every((l: any) => l.product?.delivery_paid_by === 'SELLER') ? 'SELLER' : 'BUYER';
    // No pin: the distance shown (and the fallback price) is measured from the buyer's city centre.
    const dest = place ?? centroidFor(lines[0].product.location);

    const quote = await quoteWithUpaya(admin, {
      subtotal,
      origin,
      dest,
      areaId: chosenArea.area_id,
      weightKg,
      deliveryPaidBy,
    });
    if (!quote.ok) return NextResponse.json({ error: quote.error }, { status: 422 });
    const { pricing } = quote;
    const rate = quote.rate;

    const areaLabel = String(chosenArea.search_title || chosenArea.area_name);
    const deliveryLabel = `${input.delivery.address_line}, ${areaLabel} (near ${input.delivery.landmark})`;

    const { data: order, error: orderError } = await admin
      .from('orders')
      .insert({
        buyer_id: profile.id,
        seller_id: sellerId,
        status: 'CREATED',
        subtotal: pricing.subtotal,
        delivery_charge: pricing.deliveryFee,
        platform_fee: pricing.platformFee,
        total: pricing.total,
        delivery_method: 'LOCAL_DELIVERY',
        // Which source priced this order. 'fallback' means Upaya was unreachable and our own distance
        // formula quoted the buyer, so the fee may sit below what Upaya later bills us — ops can find
        // every such order by this column.
        delivery_rate_source: rate?.source ?? 'fallback',
        delivery_rate_quoted: rate?.quoted ?? null,
        /**
         * Who paid the courier, and what the seller actually earns.
         *
         * seller_net is settled here rather than recomputed later. The old rule — subtotal minus
         * commission — was simple enough to repeat in five places; once the seller can also absorb
         * the delivery charge, repeating it is five chances to disagree about a real payout.
         */
        delivery_paid_by: pricing.deliveryPaidBy,
        seller_delivery_cost: pricing.sellerDeliveryCost,
        seller_net: pricing.sellerNet,
        delivery_address: {
          type: 'home',
          contact: input.contact,
          address_line: input.delivery.address_line,
          landmark: input.delivery.landmark,
          // The Upaya area this parcel is addressed to. Stored so dispatch needs no address matching.
          area: {
            area_id: chosenArea.area_id,
            area_name: chosenArea.area_name,
            search_title: chosenArea.search_title,
            location_id: chosenArea.location_id,
            hub_name: chosenArea.hub_name,
          },
          place: place ? { label: place.label, lat: place.lat, lon: place.lon } : null,
          distance_km: pricing.distanceKm,
          distance_estimated: origin.estimated,
          delivery_rate: rate ? { source: rate.source, quoted: rate.quoted ?? null, weight_kg: weightKg, reason: rate.reason ?? null } : null,
          pricing: { commission: pricing.commission, seller_net: pricing.sellerNet },
        },
        meeting_location: deliveryLabel,
      })
      .select('id, order_number')
      .single();

    if (orderError || !order) throw orderError;

    const { error: itemsError } = await admin.from('order_items').insert(
      lines.map((l: any) => ({
        order_id: order.id,
        product_id: l.product.id,
        title: l.product.title,
        condition: l.product.condition,
        price: l.product.price,
        quantity: l.quantity,
        seller_id: sellerId,
      }))
    );
    if (itemsError) {
      await admin.from('orders').delete().eq('id', order.id);
      throw itemsError;
    }

    // The negotiated offer is spent: it can't be used to start a second order
    if (offer) await admin.from('offers').update({ status: 'FULFILLED', order_id: order.id }).eq('id', offer.id).eq('status', 'ACCEPTED');

    // Sign the eSewa form now, in this same request — the checkout page used to make a SECOND round trip
    // (POST /api/payments/esewa/initiate) just for this, which is most of why "Pay with eSewa" felt slow.
    // Everything it needs is already known (no extra read): the order id/number plus the pricing computed above.
    const payment = await startEsewaPaymentForOrder(admin, {
      id: order.id,
      order_number: order.order_number,
      subtotal: pricing.subtotal,
      delivery_charge: pricing.deliveryFee,
      platform_fee: pricing.platformFee,
      total: pricing.total,
    });

    // The cart is NOT emptied here. It is emptied only when the payment is confirmed, so if the buyer cancels on
    // eSewa (or closes the tab) their items are still in the cart. Older unpaid attempts are closed so they don't
    // pile up — this is awaited (not backgrounded): callers rely on it having happened by the time this responds.
    const { data: stale } = await admin.from('orders').update({ status: 'CANCELLED' }).eq('buyer_id', profile.id).in('status', ['CREATED', 'PAYMENT_PENDING']).neq('id', order.id).select('id');
    if (stale?.length) {
      await admin.from('payments').update({ status: 'FAILED' }).in('order_id', stale.map((o) => o.id)).eq('status', 'PENDING');
      await admin.from('deliveries').update({ current_status: 'CANCELLED' }).in('order_id', stale.map((o) => o.id));
    }

    // Nothing past this point affects what the browser is about to do (submit the eSewa form and leave the
    // site), so it runs in the background instead of making the buyer wait: just the delivery timeline row.
    void (async () => {
      const { data: deliveryRow } = await admin.from('deliveries').insert({ order_id: order.id, current_status: 'CREATED' }).select('id').single();
      if (deliveryRow) {
        await admin.from('delivery_events').insert({ delivery_id: deliveryRow.id, status: 'CREATED', description: 'Order placed', actor_id: profile.id, actor_type: 'buyer' });
      }
    })().catch((e) => console.error('[API] Orders POST background cleanup failed:', e instanceof Error ? e.message : e));

    // Ops heads-up: an order was placed (it is only PAID once eSewa confirms — that sends its own alert)
    TelegramService.sendAdminNotification(`NEW ORDER (awaiting payment)
Order: ${order.order_number}
Items: ${lines.map((l: any) => `${l.product.title} x${l.quantity}`).join(', ').slice(0, 200)}
Total: Rs. ${pricing.total}
Delivery: ${pricing.distanceKm} km`).catch(() => {});

    return NextResponse.json(
      {
        success: true,
        order_id: order.id,
        order_number: order.order_number,
        requires_payment: true,
        pricing,
        payment,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('[API] Orders POST error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
