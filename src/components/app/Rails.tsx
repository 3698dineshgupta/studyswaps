import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import ItemCard from './ItemCard'
import type { CardProduct } from '@/components/marketplace/ProductCard'

/**
 * The horizontal rails the whole shop is built from.
 *
 * Rails rather than a grid because a grid asks you to evaluate twenty things at once, while a rail
 * asks one question at a time and lets the rest run off the edge of the screen. That edge-bleed is
 * most of what makes an app feel like an app, and it is why .rail breaks the page gutter on mobile.
 */

/** A rail's heading. The eyebrow carries the reason these items are grouped, which is real information. */
export function RailHeading({
  eyebrow,
  title,
  href,
  count,
}: {
  eyebrow?: string
  title: string
  href?: string
  count?: number
}) {
  return (
    <div className="mb-2.5 flex items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow && <p className="micro mb-1 text-sage">{eyebrow}</p>}
        <h2 className="app-title truncate text-[17px] text-ink lg:text-xl">{title}</h2>
      </div>
      {href && (
        <Link
          href={href}
          className="flex shrink-0 items-center gap-0.5 rounded-lg px-1 py-0.5 text-xs font-semibold text-violet-900 transition-colors hover:text-violet-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-900"
        >
          {typeof count === 'number' ? <span className="tnum">All {count}</span> : 'See all'}
          <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  )
}

/** A scrolling row of items. Renders nothing at all when there is nothing to show. */
export function ItemRail({
  eyebrow,
  title,
  href,
  count,
  products,
  priority,
}: {
  eyebrow?: string
  title: string
  href?: string
  count?: number
  products: CardProduct[]
  /** Eager-load the images in the first rail only. */
  priority?: boolean
}) {
  if (!products.length) return null
  return (
    <section className="py-3">
      <RailHeading eyebrow={eyebrow} title={title} href={href} count={count} />
      <div className="rail">
        {products.map((p, i) => (
          <ItemCard key={p.id} product={p} priority={priority && i < 3} />
        ))}
      </div>
    </section>
  )
}
