import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { TelegramService } from '@/lib/telegram/service';
import { releaseOrderFunds } from '@/lib/wallet/release';
import { notify } from '@/lib/notify';
import { WITHDRAWAL } from '@/lib/pricing';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';
import { bookDelivery } from '@/lib/upaya/service';
import { isUpayaConfigured } from '@/lib/upaya/client';

const updateStatusSchema = z.object({
  status: z.enum([
    'SELLER_ACCEPTED', 'PACKING', 'READY_FOR_PICKUP', 'PICKED_UP', 'IN_TRANSIT',
    'OUT_FOR_DELIVERY', 'DELIVERED', 'BUYER_CONFIRMED', 'CANCELLED', 'RETURN_REQUESTED',
  ]),
  note: z.string().max(500).optional(),
});

// Valid transitions: who can make them
const VALID_TRANSITIONS: Record<string, { from: string[]; role: 'buyer' | 'seller' | 'both' }> = {
  SELLER_ACCEPTED: { from: ['SELLER_NOTIFIED', 'PAYMENT_CONFIRMED'], role: 'seller' },
  PACKING: { from: ['SELLER_ACCEPTED'], role: 'seller' },
  READY_FOR_PICKUP: { from: ['PACKING'], role: 'seller' },
  PICKED_UP: { from: ['READY_FOR_PICKUP'], role: 'seller' },
  IN_TRANSIT: { from: ['PICKED_UP'], role: 'seller' },
  OUT_FOR_DELIVERY: { from: ['IN_TRANSIT'], role: 'seller' },
  DELIVERED: { from: ['OUT_FOR_DELIVERY', 'READY_FOR_PICKUP'], role: 'seller' },
  BUYER_CONFIRMED: { from: ['DELIVERED'], role: 'buyer' },
  CANCELLED: { from: ['CREATED', 'PAYMENT_PENDING', 'SELLER_NOTIFIED', 'SELLER_ACCEPTED'], role: 'both' },
  RETURN_REQUESTED: { from: ['DELIVERED', 'BUYER_CONFIRMED'], role: 'buyer' },
};

/** Stages that belong to the courier once a parcel has been handed over (see the guard in POST). */
const COURIER_OWNED = ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED'];

const DESCRIPTIONS: Record<string, string> = {
  SELLER_ACCEPTED: 'Seller has accepted your order',
  PACKING: 'Seller is packing your order',
  READY_FOR_PICKUP: 'Order is ready for pickup',
  PICKED_UP: 'Order has been picked up',
  IN_TRANSIT: 'Order is in transit',
  OUT_FOR_DELIVERY: 'Order is out for delivery',
  DELIVERED: 'Order has been delivered',
  BUYER_CONFIRMED: 'Buyer confirmed receipt',
  CANCELLED: 'Order has been cancelled',
  RETURN_REQUESTED: 'Buyer requested a return',
};

// POST /api/orders/[id]/status — advance an order (buyer or seller, per the table above)
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const supabase = await createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    { const limited = await rateLimit(request, LIMITS.orderStatus, user.id); if (limited) return limited; }

    const { data: profile } = await supabase.from('profiles').select('id, full_name').eq('auth_user_id', user.id).single();
    if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });

    const parsed = updateStatusSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Invalid input', details: parsed.error.flatten() }, { status: 400 });
    const { status: newStatus, note } = parsed.data;

    // Order writes are server-only (RLS has no update policy for users), so use the service role
    const admin = createAdminClient();

    const { data: order } = await admin
      .from('orders')
      .select('id, order_number, status, buyer_id, seller_id')
      .eq('id', id)
      .single();
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });

    const isBuyer = order.buyer_id === profile.id;
    const isSeller = order.seller_id === profile.id;
    if (!isBuyer && !isSeller) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const transition = VALID_TRANSITIONS[newStatus];
    if (!transition.from.includes(order.status)) {
      return NextResponse.json({ error: `Cannot change from ${order.status} to ${newStatus}` }, { status: 409 });
    }

    // Once a parcel is with the courier, the courier is the only thing that may say where it is. Letting
    // the seller hand-set DELIVERED would let them release their own held earnings, and letting either
    // side hand-set a transit status would fight with the Upaya webhook over the same column.
    // StudySwaps staff can still override any of these through the admin tools.
    if (COURIER_OWNED.includes(newStatus)) {
      const { data: parcel } = await admin
        .from('deliveries')
        .select('upaya_tracking_code')
        .eq('order_id', id)
        .maybeSingle();
      if (parcel?.upaya_tracking_code) {
        return NextResponse.json(
          { error: 'This parcel is with Upaya — its delivery status updates automatically. Contact support if something looks wrong.' },
          { status: 409 }
        );
      }
    }
    if (transition.role === 'buyer' && !isBuyer) return NextResponse.json({ error: 'Only the buyer can do this' }, { status: 403 });
    if (transition.role === 'seller' && !isSeller) return NextResponse.json({ error: 'Only the seller can do this' }, { status: 403 });

    // Compare-and-set so two requests can't both move the same order
    const { data: moved, error: updateError } = await admin
      .from('orders')
      .update({ status: newStatus, ...(newStatus === 'CANCELLED' ? { cancelled_by: profile.id, cancelled_at: new Date().toISOString() } : {}) })
      .eq('id', id)
      .eq('status', order.status)
      .select('id');
    if (updateError) throw updateError;
    if (!moved?.length) return NextResponse.json({ error: 'This order was just updated. Please refresh.' }, { status: 409 });

    const { data: delivery } = await admin
      .from('deliveries')
      .update({ current_status: newStatus, ...(newStatus === 'DELIVERED' ? { actual_delivery: new Date().toISOString() } : {}) })
      .eq('order_id', id)
      .select('id')
      .maybeSingle();

    if (delivery) {
      await admin.from('delivery_events').insert({
        delivery_id: delivery.id,
        status: newStatus,
        description: note || DESCRIPTIONS[newStatus] || newStatus,
        actor_id: profile.id,
        actor_type: isBuyer ? 'buyer' : 'seller',
      });
    }

    // Money: once the order is delivered (or the buyer confirms), the seller's held earnings become withdrawable
    let released: number | undefined;
    if (newStatus === 'DELIVERED' || newStatus === 'BUYER_CONFIRMED') {
      const r = await releaseOrderFunds(admin, id);
      if (r.released) released = r.amount;
      else if (r.reason === 'rpc_failed') {
        await admin.from('audit_logs').insert({ actor_id: profile.id, action: 'WALLET_RELEASE_FAILED', entity_type: 'order', entity_id: id });
      }
    }

    // Tell the other party what happened
    const other = isBuyer ? order.seller_id : order.buyer_id;
    const link = isBuyer ? '/dashboard/orders' : `/orders/${id}`;
    const extra = newStatus === 'DELIVERED' ? ` Please confirm that you received it.` : '';
    await notify(other, {
      type: newStatus === 'DELIVERED' || newStatus === 'OUT_FOR_DELIVERY' ? 'DELIVERY_UPDATE' : 'ORDER_UPDATE',
      title: `Order ${order.order_number}: ${(DESCRIPTIONS[newStatus] ?? newStatus).replace(/^(Seller|Buyer|Order) (has |is )?/i, '')}`,
      body: `${DESCRIPTIONS[newStatus] ?? newStatus}.${extra}`,
      actionUrl: link,
      email: { subject: `Order ${order.order_number} update`, cta: 'View the order' },
    });

    await admin.from('audit_logs').insert({
      actor_id: profile.id,
      actor_email: user.email,
      action: 'ORDER_STATUS_CHANGED',
      entity_type: 'order',
      entity_id: id,
      new_data: { from: order.status, to: newStatus, actor: isBuyer ? 'buyer' : 'seller' },
    });

    TelegramService.sendAdminNotification(`📦 ORDER UPDATE\n\nOrder: ${order.order_number}\nStatus: ${order.status} → ${newStatus}\nBy: ${profile.full_name}`)
      .catch((e) => console.error('[Telegram] Order status notification failed:', e));

    /**
     * Hand the parcel to Upaya.
     *
     * PICKED_UP is the moment StudySwaps has the item, which is exactly when Upaya can carry it the
     * rest of the way: /add-order has no per-order pickup address, so Upaya always collects from our
     * registered address on our account schedule. From here on the webhook drives the status.
     *
     * Awaited, but a failure never undoes the status change: the item really has been collected. When
     * booking does not go through (most often an address no area matches confidently), the order sits
     * in the admin dispatch queue and ops is told. `courier` lets the caller show that.
     */
    let courier: { booked: boolean; trackingCode?: string; reason?: string; message?: string } | undefined;
    if (newStatus === 'PICKED_UP' && isUpayaConfigured()) {
      const result = await bookDelivery(admin, id, { actorId: profile.id }).catch((e) => {
        console.error('[Upaya] booking threw during status change:', e instanceof Error ? e.message : 'unknown');
        return null;
      });
      courier = result
        ? result.ok
          ? { booked: true, trackingCode: result.trackingCode }
          : { booked: false, reason: result.reason, message: result.message }
        : { booked: false, reason: 'upaya_error', message: 'Could not reach Upaya' };
    }

    return NextResponse.json({ success: true, orderId: id, newStatus, released, courier });
  } catch (error) {
    console.error('[API] Order status update error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
