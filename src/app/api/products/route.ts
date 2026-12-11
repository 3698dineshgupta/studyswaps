import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { TelegramService } from '@/lib/telegram/service';
import { ensureBucket, uploadFile, validateImageFiles } from '@/lib/storage';
import { isCloudinaryConfigured, isOwnCloudinaryProductUrl, uploadImageToCloudinary } from '@/lib/cloudinary';
import { PHOTO_MAX, PHOTO_MIN } from '@/lib/photos';
import { verifyPlace } from '@/lib/geo';
import { storePickupAddress } from '@/lib/pickupAddress';
import { cityFromText, cityOfPoint, cityOrFilter, isCitySlug, withCityName } from '@/lib/cities';
import { canOfferFreeDelivery, centroidFor } from '@/lib/pricing';
import { resolveCityForUser } from '@/lib/city';
import { z } from 'zod';
import { rateLimit, LIMITS } from '@/lib/security/rateLimit';
import { verifyImage } from '@/lib/security/imageCheck';
import { logSecurity } from '@/lib/security/log';
import { notify } from '@/lib/notify';
import { listProducts } from '@/lib/productList';

const optionalNumber = (schema: z.ZodNumber) =>
  z.preprocess((v) => (v === '' || v == null ? undefined : Number(v)), schema.optional());

const listingSchema = z.object({
  category: z.string().min(1),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(10).max(5000),
  condition: z.enum(['NEW', 'LIKE_NEW', 'GOOD', 'FAIR', 'POOR']),
  brand: z.string().max(100).optional(),
  model: z.string().max(100).optional(),
  year_purchased: optionalNumber(z.number().int().min(1990).max(new Date().getFullYear())),
  quantity: z.coerce.number().int().min(1).max(50).default(1),
  // Photos already uploaded through /api/products/photos, in display order (first = cover)
  photo_refs: z.array(z.string().max(500)).max(PHOTO_MAX).optional(),
  price: z.coerce.number().positive().max(9999999),
  original_price: optionalNumber(z.number().positive().max(9999999)),
  negotiable: z.boolean().default(false),
  /** Parcel weight in kg, declared by the seller. The courier prices by it. */
  weight_kg: z.coerce.number().positive().max(200).optional(),
  /** Who pays the courier. SELLER means the listing advertises free delivery. */
  delivery_paid_by: z.enum(['BUYER', 'SELLER']).default('BUYER'),
  location: z.string().max(200).optional(),
  preferred_meeting_point: z.string().max(200).optional(),
  /**
   * Where the item is collected from.
   *
   * `area_id` is the seller's chosen Upaya pickup area and is the real address — it is what a parcel
   * is routed by. `place` is the old signed map point: still accepted so older clients keep working,
   * but no longer collected by the listing form and no longer required.
   */
  pickup: z.object({
    branch: z.string().trim().min(2).max(60),
    place: z.object({ label: z.string().max(300), lat: z.number(), lon: z.number(), sig: z.string(), city: z.string().optional() }).optional(),
    address_line: z.string().trim().min(5).max(200),
    landmark: z.string().trim().min(3).max(150),
  }).optional(),
});

// GET /api/products — public search/browse
// Serverless hosts (Vercel) stop a function after 10 s by default; uploads and payment checks may need longer
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  try {
    const supabase = await createServerClient();
    const sp = new URL(request.url).searchParams;
    const n = (v: string | null) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);

    // Launch cities: a Butwal shopper sees Butwal listings, a Kathmandu shopper sees Kathmandu ones
    const cityParam = sp.get('city');
    const city = cityParam === 'all' ? null : isCitySlug(cityParam) ? cityParam : await resolveCityForUser(supabase);

    const result = await listProducts(supabase, {
      q: sp.get('q') || sp.get('search') || '',
      category: sp.get('category') || '',
      condition: sp.get('condition') || '',
      minPrice: n(sp.get('minPrice') ?? sp.get('min_price')),
      maxPrice: n(sp.get('maxPrice') ?? sp.get('max_price')),
      negotiable: sp.get('negotiable') === 'true',
      sort: sp.get('sort') || 'newest',
      page: n(sp.get('page')),
      pageSize: n(sp.get('pageSize') ?? sp.get('limit')) ?? 20,
      city,
    });

    // The listing is PUBLIC data (only ACTIVE items, identical for everyone), so when the city is explicit it can be
    // cached briefly by the browser and any CDN. When the city came from the visitor's cookie it varies per person: don't.
    const cacheable = cityParam === 'all' || isCitySlug(cityParam);
    return NextResponse.json(result, { headers: { 'Cache-Control': cacheable ? 'public, max-age=15, s-maxage=30, stale-while-revalidate=120' : 'private, no-store' } });
  } catch (error) {
    console.error('[API] Products GET error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
// POST /api/products — create listing (verified students only)
// multipart: data (JSON), photos[]
export async function POST(request: NextRequest) {
  try {
    const supabase = await createServerClient();

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('id, full_name, verification_status, account_status, location, college_name, is_seller')
      .eq('auth_user_id', user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }
    if (profile.verification_status !== 'VERIFIED') {
      return NextResponse.json({ error: 'Only verified students can create listings' }, { status: 403 });
    }
    if (profile.account_status !== 'ACTIVE') {
      return NextResponse.json({ error: 'Your account is not active' }, { status: 403 });
    }

    const limited = await rateLimit(request, LIMITS.listing, user.id);
    if (limited) return limited;

    const formData = await request.formData();

    let raw: unknown;
    try {
      raw = JSON.parse(String(formData.get('data') ?? '{}'));
    } catch {
      return NextResponse.json({ error: 'Invalid form data' }, { status: 400 });
    }
    const parsed = listingSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Please check the listing details', details: parsed.error.flatten() }, { status: 400 });
    }
    const data = parsed.data;

    const photos = formData.getAll('photos').filter((f): f is File => f instanceof File && f.size > 0);
    // Photos arrive either pre-uploaded (refs, the normal path) or as files. Either way: PHOTO_MIN to PHOTO_MAX, enforced here too.
    const refs = data.photo_refs ?? [];
    const trusted = (r: string) => (r.startsWith('https://') ? isOwnCloudinaryProductUrl(r) : r.startsWith(`${profile.id}/`) && !r.includes('..'));
    if (refs.some((r) => !trusted(r))) return NextResponse.json({ error: 'One of the photos is not valid. Please upload it again.' }, { status: 400 });
    if (new Set(refs).size !== refs.length) return NextResponse.json({ error: 'The same photo was added twice' }, { status: 400 });
    const photoCount = refs.length + photos.length;
    if (photoCount < PHOTO_MIN) return NextResponse.json({ error: `Please upload at least ${PHOTO_MIN} photo${PHOTO_MIN === 1 ? '' : 's'}` }, { status: 400 });
    if (photoCount > PHOTO_MAX) return NextResponse.json({ error: `You can upload up to ${PHOTO_MAX} photos` }, { status: 400 });
    let photoError = photos.length ? validateImageFiles(photos, { min: 0, max: PHOTO_MAX, label: 'photos' }) : null;
    // Trust the bytes, not the Content-Type header
    for (const p of photos) { if (photoError) break; const v = await verifyImage(p); if (!v.ok) photoError = v.error; }
    if (photoError) { logSecurity('upload_rejected', request, { userId: user.id, reason: photoError }); return NextResponse.json({ error: photoError }, { status: 400 }); }

    const admin = createAdminClient();

    const { data: category } = await admin
      .from('categories')
      .select('id, name')
      .eq('slug', data.category)
      .maybeSingle();
    if (!category) {
      return NextResponse.json({ error: 'Choose a valid category' }, { status: 400 });
    }

    /**
     * Free delivery is re-checked here, never taken on the browser's word.
     *
     * The seller agrees to absorb the courier's charge out of this sale, so a listing priced too low
     * to cover one would hand them a payout of nothing. The form disables the choice in that case;
     * this is the server saying the same thing, because the form can be bypassed.
     */
    const deliveryPaidBy = data.delivery_paid_by === 'SELLER' && canOfferFreeDelivery(data.price) ? 'SELLER' : 'BUYER';

    // A map point is optional now, but one we did not sign is tampered with — drop it rather than trust it.
    const pickup = data.pickup && (!data.pickup.place || verifyPlace(data.pickup.place)) ? data.pickup : null;

    /**
     * The seller's pickup branch, resolved from our own cache. Only the name comes from the browser,
     * and it must be one WE may send from — `is_assigned` — or a parcel could be booked from a branch
     * our account cannot originate at, which NCM would reject at create time.
     */
    const { data: pickupBranch } = pickup?.branch
      ? await admin.from('ncm_branches').select('name, district, is_assigned').eq('name', pickup.branch.toUpperCase()).maybeSingle()
      : { data: null };
    if (pickup?.branch && (!pickupBranch || !pickupBranch.is_assigned)) {
      return NextResponse.json({ error: 'That pickup branch is not one we can collect from. Please choose another.' }, { status: 422 });
    }

    /**
     * Which launch city the listing belongs to, used for city filtering across the marketplace.
     *
     * The chosen branch decides it: its name and district carry the town. The map point is only
     * consulted for older clients that still send one, and the free-text location last of all.
     */
    const branchText = pickupBranch ? `${pickupBranch.name} ${pickupBranch.district ?? ''}` : '';
    const listingCity =
      cityFromText(branchText) ??
      (pickup?.place ? cityOfPoint(pickup.place.lat, pickup.place.lon) : null) ??
      cityFromText(data.location);
    if (!listingCity) return NextResponse.json({ error: 'We currently serve Kathmandu and Butwal. Please choose a pickup branch inside one of them.' }, { status: 400 });
    const listingLocation = withCityName(pickupBranch?.district || pickupBranch?.name || pickup?.place?.label || data.location || '', listingCity);
    const { data: product, error: productError } = await admin.from('products').insert({
        seller_id: profile.id,
        category_id: category.id,
        title: data.title,
        description: data.description,
        brand: data.brand || null,
        model: data.model || null,
        condition: data.condition,
        price: data.price,
        original_price: data.original_price ?? null,
        is_negotiable: data.negotiable,
        weight_kg: data.weight_kg ?? null,
        // The branch our courier collects this listing from. bookDelivery reads it as fbranch.
        ncm_branch: pickupBranch?.name ?? null,
        delivery_paid_by: deliveryPaidBy,
        location: listingLocation,
        preferred_meeting_point: data.preferred_meeting_point || null,
        year_purchased: data.year_purchased ?? null,
        quantity: data.quantity,
        status: 'PENDING_REVIEW',
      }).select('id, listing_number').single();

    if (productError || !product) throw productError;

    if (pickup) {
      /**
       * Coordinates are optional now that the area addresses the parcel. Where they are absent we
       * store the centre of the listing's city, because other things still read them: "near you",
       * map display, and the straight-line distance behind the fallback delivery price.
       */
      const point = pickup.place ?? centroidFor(listingLocation);
      const { error: pickupError } = await admin.from('product_pickups').insert({
        product_id: product.id,
        latitude: pickup.place ? pickup.place.lat : point.lat,
        longitude: pickup.place ? pickup.place.lon : point.lon,
        // Only a pin the seller dropped may ever be handed to a rider as a location.
        has_exact_pin: !!pickup.place,
        address: storePickupAddress(pickup.address_line, pickupBranch?.name ?? pickup.place?.label),
        landmark: pickup.landmark,

      });
      if (pickupError) console.error('[products] pickup location not saved (run migration 006):', pickupError.message);
    }

    // Photos: Cloudinary resizes/compresses on upload and serves from a CDN.
    // Without Cloudinary credentials, fall back to a public Supabase bucket.
    const useCloudinary = isCloudinaryConfigured();
    if (!useCloudinary) await ensureBucket(admin, 'product-images', true);
    const imageRows: { product_id: string; storage_path: string; is_primary: boolean; sort_order: number }[] = [];
    const paths = [...refs];
    for (const file of photos) {
      paths.push(useCloudinary
        ? (await uploadImageToCloudinary(file, 'studentmarket/products')).url
        : await uploadFile(admin, 'product-images', profile.id, file));
    }
    paths.forEach((storage_path, i) => imageRows.push({ product_id: product.id, storage_path, is_primary: i === 0, sort_order: i }));
    const { error: imageError } = await admin.from('product_images').insert(imageRows);
    if (imageError) throw imageError;

    // First listing makes the user a seller (DB trigger creates their wallet)
    if (!profile.is_seller) {
      await admin.from('profiles').update({ is_seller: true }).eq('id', profile.id);
    }

    await admin.from('audit_logs').insert({
      actor_id: profile.id,
      actor_email: user.email,
      action: 'LISTING_CREATED',
      entity_type: 'product',
      entity_id: product.id,
      new_data: { title: data.title, price: data.price },
    });

    // Tell the seller we have it (email + in-app); they'll hear again when a moderator decides
    await notify(profile.id, { type: 'LISTING_STATUS', title: 'We received your listing', body: `"${data.title}" is waiting for approval. A moderator will review it soon — you'll get an email as soon as it goes live.`, actionUrl: '/dashboard/listings', email: { subject: 'We received your listing on StudySwaps', cta: 'View my listings' } });

    // Alert moderators on Telegram; on failure queue a retry instead of failing the request
    try {
      const result = await TelegramService.archiveListing({
        listingId: product.id,
        listingNumber: product.listing_number,
        sellerId: profile.id,
        sellerName: profile.full_name,
        college: profile.college_name || '—',
        title: data.title,
        category: category.name,
        condition: data.condition,
        price: data.price,
        location: data.location || profile.location || 'Nepal',
        isNegotiable: data.negotiable,
        description: data.description,
      });
      if (!result.ok) throw new Error(result.error);
    } catch (telegramError) {
      console.error('[Telegram] Listing archive failed:', telegramError);
      await admin.from('telegram_sync_jobs').insert({
        entity_type: 'product',
        entity_id: product.id,
        operation: 'ARCHIVE_LISTING',
        status: 'FAILED',
        last_error: String(telegramError),
        next_retry_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      });
    }

    return NextResponse.json(
      { success: true, id: product.id, listing_number: product.listing_number, status: 'PENDING_REVIEW' },
      { status: 201 }
    );
  } catch (error) {
    console.error('[API] Product POST error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
