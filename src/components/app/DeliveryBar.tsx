'use client'

import Link from 'next/link'
import { ChevronDown, Search, Zap } from 'lucide-react'
import { useCity } from '@/components/city/CityProvider'
import { cityBySlug } from '@/lib/cities'
import { cn } from '@/lib/utils'

/**
 * The top of the app.
 *
 * A delivery app's first job is to answer "where is this going, and what will it cost" before you
 * have looked at a single item — that is what makes the rest of the screen feel like a shop you are
 * standing in rather than a website you are reading. This states the city, the courier promise and
 * the search, in that order, and stays stuck to the top as you scroll.
 *
 * It deliberately does not promise minutes. Blinkit can say "8 mins" because it holds the stock;
 * StudySwaps collects a used item from another student and hands it to a courier, so a countdown
 * here would be a lie. The honest equivalent is who carries it and what the rate is.
 */
export default function DeliveryBar({
  /** Shown once a quote exists for this visitor's area — otherwise the generic courier promise. */
  rate,
  className,
}: {
  rate?: number | null
  className?: string
}) {
  const { city, setCity } = useCity()
  const current = cityBySlug(city)

  return (
    <div className={cn('sticky top-0 z-30 bg-forest text-paper shadow-[0_8px_24px_-16px_rgba(11,43,31,0.9)]', className)}>
      <div className="page-container py-3 lg:py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="micro text-forest-300">Delivering to</p>
            <button
              type="button"
              onClick={() => setCity(city === 'kathmandu' ? 'butwal' : 'kathmandu')}
              className="group mt-1 flex items-center gap-1.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime"
            >
              <span className="app-title truncate text-lg leading-tight text-paper lg:text-xl">
                {current?.name ?? 'Choose your city'}
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 text-forest-300 transition-transform group-hover:translate-y-0.5" />
            </button>
            <p className="mt-0.5 truncate text-xs text-forest-300">{current?.blurb ?? 'Kathmandu & Butwal'}</p>
          </div>

          {/* The courier promise. One ambient pulse in the whole design lives on this dot. */}
          <div className="shrink-0 rounded-xl bg-forest-700 px-3 py-2 text-right">
            <span className="flex items-center justify-end gap-1.5">
              <span className="live-dot h-1.5 w-1.5 rounded-full bg-lime" />
              <span className="micro text-forest-300">Courier rate</span>
            </span>
            <p className="app-title tnum mt-1 text-base text-lime">
              {typeof rate === 'number' ? `Rs ${rate}` : 'At checkout'}
            </p>
          </div>
        </div>

        {/* Search is a link, not an input: the real search lives on /browse with its filters, and a
            dead-looking box that does nothing until you type is worse than an obvious doorway. */}
        <Link
          href="/browse"
          className="mt-3 flex items-center gap-2.5 rounded-xl bg-paper px-3.5 py-3 text-sage shadow-sm transition-colors hover:bg-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lime"
        >
          <Search className="h-4 w-4 shrink-0" />
          <span className="truncate text-sm">Search books, electronics, hostel items…</span>
        </Link>

        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-forest-300">
          <Zap className="h-3 w-3 shrink-0 text-lime" />
          We collect from the seller and deliver to your door — you never meet.
        </p>
      </div>
    </div>
  )
}
