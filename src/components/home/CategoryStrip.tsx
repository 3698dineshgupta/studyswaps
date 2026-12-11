import Link from 'next/link'
import { CATEGORIES } from '@/lib/constants'
import { categoryMeta } from '@/components/marketplace/categoryMeta'
import { cn } from '@/lib/utils'

/**
 * The category navigation on the shop front.
 *
 * A quick-commerce app puts a scrolling row of illustrated tiles here, and it works because a tile
 * is a bigger, more forgiving tap target than a text pill and tells you what it is before you read
 * it. The difference on a second-hand marketplace is that a category can genuinely be empty, so the
 * count rides on the tile: finding out after a tap that there are no bicycles is worse than seeing
 * it before one.
 *
 * Two scrolling rows on a phone rather than one, so nine categories stay reachable with a short
 * swipe instead of a long one; a plain grid from the tablet width up, where they all fit.
 */
export default function CategoryStrip({ counts, cityPath, active }: { counts: Record<string, number>; cityPath?: string; active?: string }) {
  const href = (slug: string) => (cityPath ? `${cityPath}/${slug}` : `/browse?category=${slug}`)

  return (
    <nav aria-label="Shop by category">
      {/* Phone: two snapped rows that scroll together as one column-flow grid. */}
      <div className="rail sm:hidden">
        <div className="grid grid-flow-col grid-rows-2 gap-x-3 gap-y-3">
          {CATEGORIES.map((c) => (
            <Tile key={c.slug} slug={c.slug} name={c.name} n={counts[c.slug] ?? 0} href={href(c.slug)} active={active === c.slug} />
          ))}
        </div>
      </div>

      {/* Tablet and up: everything visible at once. */}
      <div className="hidden gap-3 sm:grid sm:grid-cols-5 lg:grid-cols-9">
        {CATEGORIES.map((c) => (
          <Tile key={c.slug} slug={c.slug} name={c.name} n={counts[c.slug] ?? 0} href={href(c.slug)} active={active === c.slug} wide />
        ))}
      </div>
    </nav>
  )
}

function Tile({ slug, name, n, href, active, wide }: { slug: string; name: string; n: number; href: string; active?: boolean; wide?: boolean }) {
  const { Icon, field } = categoryMeta(slug)
  const empty = n === 0

  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'pressable group flex flex-col items-center gap-1.5 text-center',
        wide ? 'w-full' : 'w-[76px]',
        empty && !active && 'opacity-60',
      )}
    >
      <span
        className={cn(
          'relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-[22px] bg-gradient-to-br shadow-[0_2px_10px_-4px_rgba(22,10,58,0.25)] transition-all duration-300 group-hover:-translate-y-0.5 group-hover:shadow-[0_10px_22px_-10px_rgba(22,10,58,0.4)]',
          wide ? 'max-w-[92px]' : '',
          active ? 'from-violet-700 to-violet-600 text-paper ring-2 ring-violet-700 ring-offset-2' : field,
        )}
      >
        {/* The highlight that lifts a flat tile off the page */}
        <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_70%_at_30%_0%,rgba(255,255,255,0.65),transparent_60%)]" />
        <Icon className="relative h-7 w-7" strokeWidth={1.9} aria-hidden />
        {n > 0 && (
          <span className="tnum absolute bottom-1 right-1 rounded-md bg-paper/85 px-1 text-[9px] font-bold text-ink-soft backdrop-blur-sm">
            {n > 99 ? '99+' : n}
          </span>
        )}
      </span>
      <span className={cn('text-[10.5px] font-bold leading-tight', active ? 'text-violet-900' : 'text-ink-soft')}>
        {name.replace(' & Notes', '').replace(' Equipment', '').replace(' Items', '')}
      </span>
    </Link>
  )
}
