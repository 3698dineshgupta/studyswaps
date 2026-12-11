import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import ItemCard from './ItemCard'
import type { CardProduct } from '@/components/marketplace/ProductCard'
import { CATEGORIES } from '@/lib/constants'
import { cn } from '@/lib/utils'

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

/**
 * The category rail.
 *
 * Counts are shown because on a second-hand marketplace an empty category is a real possibility, and
 * finding that out after a tap is worse than seeing it before one.
 */
export function CategoryRail({
  counts,
  cityPath,
  active,
}: {
  counts: Record<string, number>
  /** Base path for a category link, e.g. "/second-hand/butwal". Falls back to /browse. */
  cityPath?: string
  active?: string
}) {
  return (
    <nav aria-label="Categories" className="rail">
      {CATEGORIES.map((c) => {
        const n = counts[c.slug] ?? 0
        const isActive = active === c.slug
        return (
          <Link
            key={c.slug}
            href={cityPath ? `${cityPath}/${c.slug}` : `/browse?category=${c.slug}`}
            className={cn(
              'pressable flex w-[72px] flex-col items-center gap-1.5 rounded-2xl border px-1 py-2.5 text-center transition-colors',
              isActive
                ? 'border-violet-900 bg-violet-900 text-paper'
                : 'border-black/5 bg-paper text-ink-soft hover:border-violet-900/30',
              n === 0 && !isActive && 'opacity-55',
            )}
          >
            <span aria-hidden className="text-xl leading-none">{c.icon}</span>
            <span className="text-[10px] font-semibold leading-tight">{c.name.split(' ')[0]}</span>
            <span className={cn('tnum text-[9px]', isActive ? 'text-sun' : 'text-sage')}>{n}</span>
          </Link>
        )
      })}
    </nav>
  )
}
