'use client'

import Link from 'next/link'
import Image from 'next/image'
import { ArrowRight, ChevronRight, MapPin, ShieldCheck, Tag } from 'lucide-react'
import type { CardProduct } from '@/components/marketplace/ProductCard'
import { formatPrice, getSupabaseImageUrl, isCloudinaryUrl } from '@/lib/utils'

/**
 * The deals panel at the very top of the shop.
 *
 * Quick-commerce apps open with a bento of offer tiles, and the shape is worth borrowing: one tall
 * hero beside a 2×2 grid reads in a single glance on a phone. What is NOT worth borrowing is the
 * offer copy. Those apps own their stock and can promise "up to 60% off" all week; this shop sells
 * other people's used things, one of each, so a hand-written percentage would be a price claim it
 * cannot keep past the next sale.
 *
 * So every number here is computed from the listings on the page: the best real saving in each
 * group, and where nothing is discounted, how many items the group actually holds. A tile never
 * says "off" unless something in it is.
 */

export interface SpotlightPick {
  title: string
  href: string
  product?: CardProduct
  /** Best real saving in this group, as a whole percentage. 0 means nothing is discounted. */
  off: number
  count: number
  /** Lowest price in the group, for the budget tile. */
  from?: number
}

function imageFor(product?: CardProduct): string | null {
  if (!product) return null
  const images = product.images ?? product.product_images ?? []
  const primary = images.find((i) => i.is_primary) ?? images[0]
  if (!primary?.storage_path) return null
  return isCloudinaryUrl(primary.storage_path)
    ? primary.storage_path
    : getSupabaseImageUrl(primary.storage_path)
}

export default function DealsSpotlight({
  topDeal,
  categoryPicks,
  cityName,
}: {
  topDeal?: CardProduct
  categoryPicks: SpotlightPick[]
  cityName?: string
}) {
  const topImg = imageFor(topDeal)
  const topOrig = Number(topDeal?.original_price ?? 0)
  const topPrice = Number(topDeal?.price ?? 0)

  return (
    <section
      aria-label="Best prices right now"
      className="relative -mx-4 overflow-hidden rounded-b-[28px] bg-gradient-to-b from-violet-100 via-violet-50 to-canvas px-4 pb-4 pt-4 sm:mx-0 sm:mt-3 sm:rounded-[28px] sm:px-5 sm:pb-5 sm:pt-5"
    >
      <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/60 blur-2xl" />
      <div aria-hidden className="pointer-events-none absolute -left-10 top-20 h-32 w-32 rounded-full bg-violet-300/25 blur-2xl" />

      <div className="relative flex flex-col items-center text-center">
        <span className="inline-flex items-center gap-1.5 rounded-md bg-violet-700 px-2.5 py-1 text-[11px] font-black uppercase tracking-wider text-paper shadow-sm">
          <MapPin className="h-3 w-3" />
          {cityName ? `Delivering across ${cityName}` : 'Delivering in two cities'}
        </span>

        {/* Four claims, each one the site can back up elsewhere. */}
        <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] font-bold tracking-wide text-ink-soft">
          <span>ID-VERIFIED</span>
          <span className="text-violet-300">•</span>
          <span>DOORSTEP COURIER</span>
          <span className="text-violet-300">•</span>
          <span>PAID AFTER DELIVERY</span>
          <span className="text-violet-300">•</span>
          <span>NO MEET-UPS</span>
        </div>

        <Link
          href="/browse?sort=price_asc"
          className="pressable mt-3 flex w-full max-w-md items-center justify-between gap-2 rounded-full border border-violet-200/80 bg-paper/95 px-3.5 py-1.5 text-xs font-semibold text-ink shadow-sm backdrop-blur transition hover:border-violet-300 hover:shadow"
        >
          <span className="flex items-center gap-2 truncate">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-100 text-violet-700">
              <Tag className="h-3 w-3" />
            </span>
            <span className="truncate">
              The whole shop, <strong className="text-violet-700">cheapest first</strong>
            </span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
        </Link>
      </div>

      {/* One tall hero beside a 2×2 grid. */}
      <div className="relative mt-3.5 grid grid-cols-3 gap-2.5 sm:gap-3">
        <Link
          href={topDeal ? `/product/${topDeal.id}` : '/browse'}
          className="pressable group col-span-1 flex flex-col overflow-hidden rounded-2xl border border-violet-100 bg-paper p-2.5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md sm:p-3.5"
        >
          <div className="text-center">
            <p className="text-[11px] font-black uppercase leading-none tracking-wider text-violet-700 sm:text-xs">
              {topOrig > topPrice ? 'Biggest' : 'Just'}
            </p>
            <p className="mt-0.5 text-[10px] font-extrabold uppercase tracking-wider text-violet-700/75">
              {topOrig > topPrice ? 'drop' : 'listed'}
            </p>

            {topDeal ? (
              <div className="mt-2 flex flex-col items-center gap-1">
                {topOrig > topPrice && (
                  <span className="tnum rounded bg-ink px-1.5 py-0.5 text-[10px] font-bold text-white line-through">
                    {formatPrice(topOrig)}
                  </span>
                )}
                <span className="tnum rounded-lg bg-violet-700 px-2.5 py-0.5 text-xs font-black text-paper shadow-sm sm:text-sm">
                  {formatPrice(topPrice)}
                </span>
              </div>
            ) : (
              <div className="mt-2">
                <span className="rounded-lg bg-violet-700 px-2.5 py-0.5 text-xs font-black text-paper">Fresh drop</span>
              </div>
            )}

            <p className="mt-2 line-clamp-2 text-[11px] font-bold leading-tight text-ink sm:text-xs">
              {topDeal?.title ?? 'Verified finds near you'}
            </p>
          </div>

          <div className="relative mt-auto aspect-square w-full overflow-hidden rounded-xl bg-canvas pt-0">
            {topImg ? (
              <Image
                src={topImg}
                alt={topDeal?.title ?? ''}
                fill
                sizes="(max-width: 640px) 30vw, 200px"
                className="object-cover transition-transform duration-300 group-hover:scale-105"
              />
            ) : (
              <span className="flex h-full items-center justify-center text-violet-300"><ShieldCheck className="h-10 w-10" /></span>
            )}
          </div>
        </Link>

        <div className="col-span-2 grid grid-cols-2 gap-2.5 sm:gap-3">
          {categoryPicks.slice(0, 4).map((p) => {
            const img = imageFor(p.product)
            return (
              <Link
                key={p.title}
                href={p.href}
                className="pressable group relative flex flex-col overflow-hidden rounded-2xl border border-violet-100 bg-paper p-2 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md sm:p-3"
              >
                {/* The badge only claims a saving when one exists in this group. */}
                <div className="mx-auto flex items-center overflow-hidden rounded-md text-[9px] font-extrabold leading-none shadow-sm sm:text-[10px]">
                  {p.from !== undefined ? (
                    <>
                      <span className="bg-ink px-1.5 py-1 text-white">From</span>
                      <span className="tnum bg-violet-700 px-1.5 py-1 text-paper">{formatPrice(p.from)}</span>
                    </>
                  ) : p.off > 0 ? (
                    <>
                      <span className="bg-ink px-1.5 py-1 text-white">Up to</span>
                      <span className="tnum bg-ember px-1.5 py-1 text-white">{p.off}% off</span>
                    </>
                  ) : (
                    <span className="tnum bg-violet-700 px-2 py-1 text-paper">
                      {p.count > 0 ? `${p.count} listed` : 'Be the first'}
                    </span>
                  )}
                </div>

                <p className="mt-1.5 line-clamp-2 text-center text-[11px] font-extrabold leading-tight text-ink sm:text-xs">
                  {p.title}
                </p>

                <div className="relative mt-1.5 h-16 w-full overflow-hidden rounded-xl bg-canvas sm:h-20">
                  {img ? (
                    <Image
                      src={img}
                      alt=""
                      fill
                      sizes="(max-width: 640px) 28vw, 180px"
                      className="object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <span className="flex h-full items-center justify-center text-[11px] font-bold text-violet-400">Explore →</span>
                  )}
                </div>
              </Link>
            )
          })}
        </div>
      </div>

      <Link
        href="/sell"
        className="pressable mt-3 flex items-center justify-between rounded-xl bg-sun-100 px-3.5 py-2 text-xs font-bold text-sun-ink shadow-sm transition hover:bg-sun-300"
      >
        <span className="truncate">Sell something you no longer use</span>
        <span className="ml-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-900 text-paper">
          <ArrowRight className="h-3.5 w-3.5" />
        </span>
      </Link>
    </section>
  )
}
