'use client'

import Link from 'next/link'
import Image from 'next/image'
import { Check, ImageOff, Plus, Truck } from 'lucide-react'
import { useCartControls } from '@/hooks/useCartItem'
import type { CardProduct } from '@/components/marketplace/ProductCard'
import { cn, formatPrice, formatRelativeTime, getSupabaseImageUrl, isCloudinaryUrl } from '@/lib/utils'

/**
 * The item card — the one element this design is built around.
 *
 * A grocery app's card sells abundance: a quantity chip ("400 ml"), a + that you press repeatedly,
 * an infinite shelf. A second-hand marketplace is the opposite. Every listing is one object that
 * exists once, and when it is gone it is gone. The card says so in three places:
 *
 *   - the spec chip, where a grocery app prints "400 ml", prints the condition grade instead
 *   - a "1 of 1" seal sits on any listing with a single unit, which is nearly all of them
 *   - the add control is single-shot: it fills, becomes a tick, and stops being pressable, because
 *     there is no second one to add
 *
 * Scarcity is the honest reason to hurry here, so it is the thing the design makes visible.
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
 * It deliberately does NOT turn into a quantity stepper. There is one of these in the world; once it
 * is in the cart the only honest next state is a tick.
 */
function AddOne({ product }: { product: CardProduct }) {
  const { quantity, add } = useCartControls(product)
  const inCart = quantity > 0

  return (
    <button
      type="button"
      onClick={(e) => {
        // The whole card is a link; this button sits inside it.
        e.preventDefault()
        e.stopPropagation()
        if (!inCart) add()
      }}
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

export default function ItemCard({
  product,
  priority,
  className,
}: {
  product: CardProduct
  priority?: boolean
  className?: string
}) {
  const src = imageFor(product)
  const condition = CONDITION[product.condition ?? ''] ?? null
  const units = Number(product.quantity ?? 1)
  const soldOut = units < 1
  const original = Number(product.original_price ?? 0)
  const price = Number(product.price)
  // Only claim a saving when the seller actually gave a higher original price.
  const off = original > price ? Math.round(((original - price) / original) * 100) : 0

  return (
    <Link
      href={`/product/${product.id}`}
      className={cn(
        'pressable group relative flex w-[150px] flex-col overflow-hidden rounded-2xl border border-black/5 bg-paper text-left shadow-[0_1px_2px_rgba(22,10,58,0.05)] transition-shadow hover:shadow-[0_8px_24px_-12px_rgba(22,10,58,0.35)] sm:w-[168px]',
        soldOut && 'opacity-60',
        className,
      )}
    >
      <div className="relative aspect-square w-full overflow-hidden bg-canvas">
        {src ? (
          <Image
            src={src}
            alt={product.title}
            fill
            sizes="(max-width: 640px) 150px, 168px"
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
          <span className="micro absolute right-2 top-2 rounded-md bg-ember px-1.5 py-1 text-white tnum">
            {off}% off
          </span>
        )}

        {!soldOut && <AddOne product={product} />}
      </div>

      <div className="flex flex-1 flex-col gap-1.5 p-2.5">
        {/* Where a grocery card prints "400 ml", this prints what actually varies here. */}
        <div className="flex items-center gap-1.5">
          {condition && (
            <span className={cn('micro rounded px-1.5 py-1', condition.tone)}>{condition.label}</span>
          )}
          {product.created_at && (
            <span className="truncate text-[10px] text-sage">{formatRelativeTime(product.created_at)}</span>
          )}
        </div>

        <div className="flex items-baseline gap-1.5">
          <span className="app-title tnum text-[15px] text-ink">{formatPrice(price)}</span>
          {off > 0 && <span className="tnum text-[11px] text-sage line-through">{formatPrice(original)}</span>}
        </div>

        <p className="line-clamp-2 text-xs leading-snug text-ink-soft">{product.title}</p>

        {/* The seller is covering the courier. Worth its own line: it is the difference between the
            price shown and the price paid, which is the thing buyers compare on. */}
        {product.delivery_paid_by === 'SELLER' && !soldOut && (
          <span className="micro mt-auto inline-flex w-fit items-center gap-1 rounded bg-violet-100 px-1.5 py-1 text-violet-800">
            <Truck className="h-3 w-3" />
            Free delivery
          </span>
        )}
      </div>
    </Link>
  )
}
