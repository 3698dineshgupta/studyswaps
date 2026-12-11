'use client'

import { Zap } from 'lucide-react'
import { useCity } from '@/components/city/CityProvider'
import { cityBySlug } from '@/lib/cities'
import { cn } from '@/lib/utils'

/**
 * The courier promise, directly under the header.
 *
 * A delivery app's first job is to answer "where is this going, and what will it cost" before you
 * have looked at a single item. The header now answers the first half — the city picker and the
 * search field both live up there — so this strip is only the half the header cannot say: who
 * carries the parcel and what the rate is.
 *
 * It deliberately does not promise minutes. Blinkit can say "8 mins" because it holds the stock;
 * StudySwaps collects a used item from another seller and hands it to a courier, so a countdown
 * here would be a lie. The honest equivalent is who carries it and what the rate is.
 *
 * One strip, one line, and it scrolls away: the header is the thing that stays.
 */
export default function DeliveryBar({
  /** Shown once a quote exists for this visitor's area — otherwise the generic courier promise. */
  rate,
  className,
}: {
  rate?: number | null
  className?: string
}) {
  const { city } = useCity()
  const current = cityBySlug(city)

  return (
    <div className={cn('bg-gradient-to-r from-violet-900 via-violet-800 to-violet-900 text-paper', className)}>
      <div className="page-container flex items-center gap-3 py-2">
        <Zap className="h-3.5 w-3.5 shrink-0 text-sun" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-[11.5px] leading-tight text-violet-100">
          {/* Short enough to survive a 360px screen without an ellipsis; the full sentence is on
              the wider layout, where there is room for it. */}
          <span className="sm:hidden">Doorstep delivery — no meetups.</span>
          <span className="hidden sm:inline">Collected from the seller{current ? ` in ${current.name}` : ''} and couriered to your door — you never meet.</span>
        </p>
        {/* The one ambient pulse in the whole design lives on this dot. */}
        <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-violet-950/60 px-2.5 py-1">
          <span className="live-dot h-1.5 w-1.5 rounded-full bg-sun" />
          <span className="tnum text-[11px] font-bold text-sun">
            {typeof rate === 'number' ? `Rs ${rate}` : 'Rate at checkout'}
          </span>
        </span>
      </div>
    </div>
  )
}
