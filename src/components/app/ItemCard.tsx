'use client'

import Link from 'next/link'
import Image from 'next/image'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Heart, ImageOff, Plus, ShoppingBag, Star, Truck } from 'lucide-react'
import { useCartControls } from '@/hooks/useCartItem'
import { useCartUI } from '@/components/cart/CartUIProvider'
import { useWishlist } from '@/hooks/useWishlist'
import type { CardProduct } from '@/components/marketplace/ProductCard'
import { SPRING } from '@/lib/motion'
import { cn, formatPrice, formatRelativeTime, getSupabaseImageUrl, isCloudinaryUrl } from '@/lib/utils'

/**
 * The item card — the one element this design is built around.
 *
 * A quick-commerce card sells abundance: a quantity chip ("400 ml"), a + you press repeatedly, an
 * infinite shelf. A second-hand marketplace is the opposite. Every listing is one object that exists
 * once, and when it is gone it is gone. The card says so in three places:
 *
 *   - the spec chip, where a grocery app prints "400 ml", prints the condition grade instead
 *   - a "1 of 1" seal sits on any listing with a single unit, which is nearly all of them
 *   - the add control is single-shot: it fills, becomes a tick, and stops being pressable, because
 *     there is no second one to add
 *
 * Scarcity is the honest reason to hurry here, so it is the thing the design makes visible.
 *
 * Two shapes, one card. `rail` is the fixed-width tile that runs off the edge of the screen inside a
 * horizontal row; `grid` is the full-width, image-dominant card for the two-column mobile grid, and
 * it earns the extra height with the things a grid shopper compares on: the seller, their rating,
 * and a real Add button rather than a 36px icon.
 */

const CONDITION: Record<string, { label: string; tone: string }> = {
  NEW: { label: 'New', tone: 'bg-violet-100 text-violet-800' },
  LIKE_NEW: { label: 'Like new', tone: 'bg-violet-100 text-violet-800' },
  GOOD: { label: 'Good', tone: 'bg-violet-900/10 text-violet-900' },
  FAIR: { label: 'Fair', tone: 'bg-amber-100 text-amber-800' },
  POOR: { label: 'Well used', tone: 'bg-stone-200 text-stone-700' },
}

function imageFor(product: CardProduct): string | null {
  const images = product.images ?? product.product_images ?? []
  const primary = images.find((i) => i.is_primary) ?? images[0]
  if (!primary?.storage_path) return null
  return isCloudinaryUrl(primary.storage_path) ? primary.storage_path : getSupabaseImageUrl(primary.storage_path)
}

/**
 * Single-shot add.
 *
 * Uses the shared cart controls, so it is optimistic, queues against the same product, and sends a
 * signed-out visitor to log in — the same behaviour as every other add control on the site.
 *
 * It also launches the photo at the cart icon, which this card never did: the flight only ever ran
 * from the product page and from AddToCartButton, so adding from a grid or a rail happened in
 * silence and there was nothing to tell you the tap had registered. If the server refuses the add —
 * your own listing, already sold — the flight is called back and the cache rolls back with it.
 *
 * It deliberately does NOT turn into a quantity stepper. There is one of these in the world; once it
 * is in the cart the only honest next state is a tick.
 */
function AddOne({ product, wide }: { product: CardProduct; wide?: boolean }) {
  const { quantity, add } = useCartControls(product)
  const { fly, cancelFly } = useCartUI()
  const inCart = quantity > 0

  const press = (e: React.MouseEvent<HTMLElement>) => {
    // The whole card is a link; this button sits inside it.
    e.preventDefault()
    e.stopPropagation()
    if (inCart) return
    // The photo the buyer is looking at: this card's own image.
    const photo = e.currentTarget.closest('a')?.querySelector('img') ?? null
    let flight: string | null = null
    if (!add(() => cancelFly(flight))) return
    flight = fly(photo ?? e.currentTarget, photo)
  }

  if (wide) {
    return (
      <motion.button
        type="button"
        onClick={press}
        whileTap={{ scale: inCart ? 1 : 0.95 }}
        transition={SPRING.snappy}
        aria-label={inCart ? `${product.title} is in your cart` : `Add ${product.title} to cart`}
        className={cn(
          'mt-auto flex h-9 w-full items-center justify-center gap-1.5 rounded-xl text-[12.5px] font-bold transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-700 focus-visible:ring-offset-1',
          inCart
            ? 'cursor-default bg-violet-900 text-sun'
            : 'bg-gradient-to-br from-violet-600 to-violet-700 text-paper shadow-[0_6px_16px_-8px_rgba(103,61,230,0.8),inset_0_1px_0_0_rgba(255,255,255,0.22)] hover:brightness-110',
        )}
      >
        <AnimatePresence mode="wait" initial={false}>
          {inCart ? (
            <motion.span key="in" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={SPRING.bouncy} className="flex items-center gap-1.5">
              <Check className="h-4 w-4" strokeWidth={3} /> In cart
            </motion.span>
          ) : (
            <motion.span key="out" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex items-center gap-1.5">
              <ShoppingBag className="h-4 w-4" strokeWidth={2.4} /> Add to cart
            </motion.span>
          )}
        </AnimatePresence>
      </motion.button>
    )
  }

  return (
    <button
      type="button"
      onClick={press}
      aria-label={inCart ? `${product.title} is in your cart` : `Add ${product.title} to cart`}
      className={cn(
        'absolute bottom-2 right-2 z-10 flex h-9 w-9 items-center justify-center rounded-xl border-2 shadow-sm transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-900 focus-visible:ring-offset-1',
        inCart
          ? 'cursor-default border-violet-900 bg-violet-900 text-sun'
          : 'border-sun-600/70 bg-sun text-violet-800 hover:scale-105 active:scale-95',
      )}
    >
      {inCart ? <Check className="h-4 w-4" strokeWidth={3} /> : <Plus className="h-4 w-4" strokeWidth={3} />}
    </button>
  )
}

/** The save control. Lives on the grid card only: a rail tile has no room for two controls. */
function Save({ product }: { product: CardProduct }) {
  const { isWishlisted, toggle } = useWishlist()
  const saved = isWishlisted(product.id)
  return (
    <motion.button
      type="button"
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggle(product.id) }}
      whileTap={{ scale: 0.82 }}
      transition={SPRING.bouncy}
      aria-pressed={saved}
      aria-label={saved ? `Remove ${product.title} from saved items` : `Save ${product.title}`}
      className="absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-paper/90 shadow-[0_2px_8px_-2px_rgba(22,10,58,0.3)] backdrop-blur-sm transition-colors hover:bg-paper"
    >
      <Heart
        className={cn('h-[15px] w-[15px] transition-colors', saved ? 'fill-ember text-ember' : 'text-ink-muted')}
        strokeWidth={2.4}
      />
    </motion.button>
  )
}

export default function ItemCard({
  product,
  priority,
  className,
  variant = 'rail',
}: {
  product: CardProduct
  priority?: boolean
  className?: string
  /** `rail` for the fixed-width horizontal tile, `grid` for the full-width two-column card. */
  variant?: 'rail' | 'grid'
}) {
  const src = imageFor(product)
  const condition = CONDITION[product.condition ?? ''] ?? null
  const units = Number(product.quantity ?? 1)
  const soldOut = units < 1
  const original = Number(product.original_price ?? 0)
  const price = Number(product.price)
  // Only claim a saving when the seller actually gave a higher original price.
  const off = original > price ? Math.round(((original - price) / original) * 100) : 0
  const grid = variant === 'grid'
  const seller = product.seller ?? product.profiles ?? null
  const rating = Number(seller?.seller_rating ?? 0)

  return (
    <Link
      href={`/product/${product.id}`}
      className={cn(
        'pressable group relative flex flex-col overflow-hidden rounded-2xl border border-black/5 bg-paper text-left shadow-[0_1px_2px_rgba(22,10,58,0.05)] transition-shadow hover:shadow-[0_8px_24px_-12px_rgba(22,10,58,0.35)]',
        grid ? 'w-full' : 'w-[150px] sm:w-[168px]',
        soldOut && 'opacity-60',
        className,
      )}
    >
      <div className={cn('relative w-full overflow-hidden bg-canvas', grid ? 'aspect-[4/5]' : 'aspect-square')}>
        {src ? (
          <Image
            src={src}
            alt={product.title}
            fill
            sizes={grid ? '(max-width: 640px) 48vw, (max-width: 1024px) 31vw, 220px' : '(max-width: 640px) 150px, 168px'}
            priority={priority}
            className="object-cover transition-transform duration-500 group-hover:scale-[1.04]"
          />
        ) : (
          <span className="flex h-full items-center justify-center text-sage">
            <ImageOff className="h-6 w-6" />
          </span>
        )}

        {/* The seal. Quiet, but on nearly every card — it is the fact that defines the marketplace. */}
        {!soldOut && units === 1 && (
          <span className="micro absolute left-2 top-2 rounded-md bg-violet-900/90 px-1.5 py-1 text-paper backdrop-blur-sm">
            1 of 1
          </span>
        )}
        {soldOut && (
          <span className="micro absolute left-2 top-2 rounded-md bg-ember px-1.5 py-1 text-white">Gone</span>
        )}
        {off > 0 && !soldOut && (
          <span className={cn('micro absolute rounded-md bg-ember px-1.5 py-1 text-white tnum', grid ? 'left-2 top-[34px]' : 'right-2 top-2')}>
            {off}% off
          </span>
        )}

        {grid ? <Save product={product} /> : !soldOut && <AddOne product={product} />}
      </div>

      <div className={cn('flex flex-1 flex-col gap-1.5', grid ? 'p-3' : 'p-2.5')}>
        {/* Where a grocery card prints "400 ml", this prints what actually varies here. */}
        <div className="flex items-center gap-1.5">
          {condition && (
            <span className={cn('micro rounded px-1.5 py-1', condition.tone)}>{condition.label}</span>
          )}
          {product.created_at && (
            <span className="truncate text-[10px] text-sage">{formatRelativeTime(product.created_at)}</span>
          )}
        </div>

        <p className={cn('line-clamp-2 font-semibold leading-snug text-ink', grid ? 'text-[13px]' : 'order-2 text-xs font-normal text-ink-soft')}>
          {product.title}
        </p>

        <div className={cn('flex flex-wrap items-baseline gap-x-1.5', grid ? '' : 'order-1')}>
          <span className={cn('app-title tnum text-ink', grid ? 'text-[16px]' : 'text-[15px]')}>{formatPrice(price)}</span>
          {off > 0 && <span className="tnum text-[11px] text-sage line-through">{formatPrice(original)}</span>}
        </div>

        {grid && (
          <div className="flex min-w-0 items-center gap-1.5 text-[10.5px]">
            <span className="truncate font-semibold text-ink-muted">{seller?.full_name ?? 'StudySwaps seller'}</span>
            {rating > 0 ? (
              <span className="tnum ml-auto flex shrink-0 items-center gap-0.5 font-bold text-ink-soft" aria-label={`Seller rated ${rating.toFixed(1)} out of 5`}>
                <Star className="h-3 w-3 fill-sun text-sun" aria-hidden /> {rating.toFixed(1)}
              </span>
            ) : (
              // No invented stars. An unrated seller says so.
              <span className="ml-auto shrink-0 font-semibold text-sage">New seller</span>
            )}
          </div>
        )}

        {/* The seller is covering the courier. Worth its own line: it is the difference between the
            price shown and the price paid, which is the thing buyers compare on. */}
        {product.delivery_paid_by === 'SELLER' && !soldOut && (
          <span className={cn('micro inline-flex w-fit items-center gap-1 rounded bg-grass/10 px-1.5 py-1 text-grass-700', grid ? '' : 'order-3 mt-auto')}>
            <Truck className="h-3 w-3" />
            Free delivery
          </span>
        )}

        {grid && !soldOut && <div className="mt-1.5 flex flex-1 flex-col justify-end"><AddOne product={product} wide /></div>}
      </div>
    </Link>
  )
}
