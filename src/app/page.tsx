import { Metadata } from 'next';
import { createClient } from '@/lib/supabase/server';
import { resolveCityForUser } from '@/lib/city';
import { cityBySlug, cityOrFilter } from '@/lib/cities';
import Header from '@/components/layout/Header';
import MobileNav from '@/components/layout/MobileNav';
import SiteFooter from '@/components/layout/SiteFooter';
import type { CardProduct } from '@/components/marketplace/ProductCard';
import DeliveryBar from '@/components/app/DeliveryBar';
import { ItemRail, RailHeading } from '@/components/app/Rails';
import ItemCard from '@/components/app/ItemCard';
import PromoBanners from '@/components/home/PromoBanners';
import DealsSpotlight from '@/components/home/DealsSpotlight';
import CategoryStrip from '@/components/home/CategoryStrip';
import SellCta from '@/components/home/SellCta';
import TrustSection from '@/components/home/TrustSection';
import { APP_NAME, CATEGORIES } from '@/lib/constants';
import { DEFAULT_SHARE_IMAGE, HOME_TITLE, SITE_DESCRIPTION } from '@/lib/seo';
import JsonLd from '@/components/seo/JsonLd';
import { organizationJsonLd, websiteJsonLd } from '@/lib/jsonld';

export const metadata: Metadata = {
  title: { absolute: HOME_TITLE },
  description: SITE_DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: { title: HOME_TITLE, description: SITE_DESCRIPTION, url: '/', siteName: APP_NAME, type: 'website', locale: 'en_NP', images: [DEFAULT_SHARE_IMAGE] },
  twitter: { card: 'summary_large_image', title: HOME_TITLE, description: SITE_DESCRIPTION, images: [DEFAULT_SHARE_IMAGE.url] },
};
// Listings change often and depend on RLS/session; never cache this page
export const dynamic = 'force-dynamic';

/** A rail is only worth its heading if it has enough to scroll. */
const MIN_RAIL = 3;

export default async function HomePage() {
  const supabase = await createClient();
  // Kathmandu and Butwal shoppers each see their own city's listings
  const city = await resolveCityForUser(supabase);
  const place = cityBySlug(city);

  /**
   * One query, many rails.
   *
   * The shop is built from groupings of the same pool rather than a query per rail: a second-hand
   * marketplace in two cities does not have the volume to justify six round trips, and slicing in
   * memory keeps every rail consistent with the others.
   */
  let latest = supabase
    .from('products')
    .select(`
        id, title, price, original_price, condition, location, is_negotiable, quantity, delivery_paid_by, weight_kg, created_at,
        profiles!products_seller_id_fkey(full_name, verification_status, profile_photo, seller_rating, seller_review_count),
        product_images(storage_path, is_primary),
        categories(name, slug)
      `)
    .eq('status', 'ACTIVE')
    .order('created_at', { ascending: false })
    .limit(80);
  let slugs = supabase.from('products').select('categories(slug)').eq('status', 'ACTIVE').limit(1000);
  if (city) { latest = latest.or(cityOrFilter(city)); slugs = slugs.or(cityOrFilter(city)); }
  const [{ data: listings }, { data: catRows }] = await Promise.all([latest, slugs]);

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const all: CardProduct[] = ((listings ?? []) as any[]).map((p) => ({
    ...p,
    images: p.product_images,
    seller: p.profiles,
    category: p.categories,
  }));

  const counts: Record<string, number> = {};
  for (const r of (catRows ?? []) as any[]) { const slug = r.categories?.slug; if (slug) counts[slug] = (counts[slug] ?? 0) + 1; }

  const inCategory = (slug: string) => all.filter((p) => (p.category ?? (p as any).categories)?.slug === slug);

  // Rails, in the order people actually shop: what is new, what is cheap, then by subject.
  const budget = all.filter((p) => Number(p.price) <= 500);
  const deals = all.filter((p) => Number(p.original_price ?? 0) > Number(p.price));
  // The two biggest categories get their own rail; the rest stay in the category strip.
  const featured = [...CATEGORIES]
    .map((c) => ({ ...c, items: inCategory(c.slug) }))
    .filter((c) => c.items.length >= MIN_RAIL)
    .sort((a, b) => b.items.length - a.items.length)
    .slice(0, 3);

  const empty = all.length === 0;

  /**
   * The spotlight's numbers are read off the listings, never written by hand.
   *
   * A hard-coded "up to 60% off" is a price claim the shop cannot keep: the moment the one
   * discounted textbook sells, the homepage is lying. These compute the best real saving in each
   * group, and a group with nothing discounted says how many items it has instead of inventing a
   * percentage.
   */
  const bestDiscount = (items: CardProduct[]) =>
    items.reduce((best, p) => {
      const was = Number(p.original_price ?? 0);
      const now = Number(p.price);
      return was > now ? Math.max(best, Math.round(((was - now) / was) * 100)) : best;
    }, 0);

  const cheapest = (items: CardProduct[]) =>
    items.reduce((low, p) => Math.min(low, Number(p.price)), Infinity);

  const topDeal = deals[0] ?? all[0];

  /**
   * Five tiles drawing from one small pool will show the same photo more than once unless they are
   * told not to. In two launch cities that is the normal case, not the edge case, so each tile
   * takes the first listing nobody above it has claimed, and falls back to the general pool.
   */
  const claimed = new Set<string>(topDeal ? [topDeal.id] : []);
  const claim = (...pools: CardProduct[][]) => {
    for (const pool of pools) {
      const found = pool.find((p) => !claimed.has(p.id));
      if (found) { claimed.add(found.id); return found; }
    }
    return undefined;
  };

  const hostelish = [...inCategory('hostel-items'), ...inCategory('furniture')];
  const tile = (title: string, href: string, items: CardProduct[]) => ({
    title,
    href,
    product: claim(items, all),
    off: bestDiscount(items),
    count: items.length,
  });

  const categoryPicks = [
    tile('Books & Notes', '/browse?category=books', inCategory('books')),
    tile('Tech & Gadgets', '/browse?category=electronics', inCategory('electronics')),
    tile('Hostel & Room', '/browse?category=hostel-items', hostelish),
    {
      // The budget tile leads with the real floor price; a percentage says less here than a number.
      ...tile('Under Rs 500', '/browse?sort=price_asc', budget),
      from: budget.length ? cheapest(budget) : undefined,
    },
  ];

  return (
    <>
      <JsonLd data={organizationJsonLd()} />
      <JsonLd data={websiteJsonLd()} />
      <Header />

      <DeliveryBar />

      <main className="min-h-[60vh] bg-canvas">
        <div className="page-container">
          {/* The order of the shop front, top to bottom: the best real prices right now, where to
              go, then what this place is. */}
          <DealsSpotlight topDeal={topDeal} categoryPicks={categoryPicks} cityName={place?.name} />

          <section className="pt-5" aria-label="Browse by category">
            <h2 className="app-title mb-3 text-[15px] text-ink">Shop by category</h2>
            <CategoryStrip counts={counts} />
          </section>

          <div className="mt-4">
            <PromoBanners />
          </div>

          {empty ? (
            // An empty shop is an invitation, not an apology.
            <section className="mt-5 rounded-3xl border border-black/5 bg-paper px-5 py-12 text-center shadow-[0_1px_2px_rgba(22,10,58,0.05)]">
              <h2 className="app-title text-xl text-ink">
                Nothing listed in {place?.name ?? 'your city'} yet
              </h2>
              <p className="mx-auto mt-2 max-w-sm text-sm text-ink-soft">
                Be the first. List a textbook you have finished with and someone nearby gets it tomorrow.
              </p>
              <a href="/sell" className="btn-primary mt-5 inline-flex px-5 py-2.5">List an item</a>
            </section>
          ) : (
            <>
              <ItemRail
                priority
                eyebrow={place ? `Just listed in ${place.name}` : 'Just listed'}
                title="Fresh finds"
                href="/browse"
                count={all.length}
                products={all.slice(0, 14)}
              />

              {deals.length >= MIN_RAIL && (
                <ItemRail
                  eyebrow="Below what the seller paid"
                  title="Price drops"
                  href="/browse"
                  products={deals.slice(0, 14)}
                />
              )}

              {budget.length >= MIN_RAIL && (
                <ItemRail
                  eyebrow="Rs 500 and under"
                  title="Everyday budgets"
                  href="/browse"
                  products={budget.slice(0, 14)}
                />
              )}

              {featured.map((c) => (
                <ItemRail
                  key={c.slug}
                  eyebrow={`${counts[c.slug] ?? c.items.length} listed`}
                  title={c.name}
                  href={`/browse?category=${c.slug}`}
                  products={c.items.slice(0, 14)}
                />
              ))}

              {/* The grid at the bottom is the "and everything else" drawer, after the curated
                  rails. Two columns on a phone, and the cards switch to their tall shape: a grid
                  shopper is comparing, so each card earns the extra height by naming the seller,
                  their rating and a real Add button. */}
              {all.length > 14 && (
                <section className="py-4">
                  <RailHeading eyebrow="Everything available" title={`All in ${place?.name ?? 'your area'}`} href="/browse" count={all.length} />
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
                    {all.slice(0, 20).map((p) => (
                      <ItemCard key={`grid-${p.id}`} product={p} variant="grid" />
                    ))}
                  </div>
                  <div className="mt-5 flex justify-center">
                    <a href="/browse" className="btn-secondary px-6 py-3">See all {all.length} listings</a>
                  </div>
                </section>
              )}
            </>
          )}
        </div>

        <SellCta />
        <TrustSection />
        <SiteFooter />
      </main>
      <MobileNav />
    </>
  );
}
