'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * The promotional carousel at the top of the shop.
 *
 * Every panel is a true statement about how this marketplace works, not a discount we invented:
 * the courier really is booked for the seller, sellers really are ID-checked before they can list,
 * and the price-drop panel links to a real sort. A second-hand marketplace cannot run "20% off
 * today" promotions, so the banners sell the mechanics instead, which is what a first-time visitor
 * actually needs to be told.
 *
 * Swipe is native scroll-snap rather than a carousel library: it is the gesture the phone already
 * knows, it costs no JavaScript to drag, and it keeps working if the script never loads.
 */

interface Panel {
  id: string
  eyebrow: string
  title: string
  body: string
  cta: string
  href: string
  /** Tailwind gradient for the panel field. */
  gradient: string
  /** Colour of the illustration's ink, so each panel's art sits in its own family. */
  art: 'books' | 'courier' | 'shield' | 'tag'
}

const PANELS: Panel[] = [
  {
    id: 'sell',
    eyebrow: 'Clear your shelf',
    title: 'List it in two minutes',
    body: 'Photos, a price, done. We book the courier and the money lands in your wallet.',
    cta: 'Start selling',
    href: '/sell',
    gradient: 'from-violet-700 via-violet-600 to-azure-600',
    art: 'books',
  },
  {
    id: 'delivery',
    eyebrow: 'Door to door',
    title: 'Couriered, not met in a car park',
    body: 'Every order ships with a tracking number you can follow the whole way.',
    cta: 'See how it works',
    href: '/how-it-works',
    gradient: 'from-azure-700 via-azure-600 to-violet-600',
    art: 'courier',
  },
  {
    id: 'verified',
    eyebrow: 'Who you are buying from',
    title: 'Every seller ID-checked',
    body: 'A government or institution document is verified before a listing can go live.',
    cta: 'Our safety rules',
    href: '/policies',
    gradient: 'from-violet-900 via-violet-800 to-violet-600',
    art: 'shield',
  },
  {
    id: 'cheap',
    eyebrow: 'Smallest budgets first',
    title: 'Sorted cheapest to dearest',
    body: 'The whole catalogue, lowest price at the top. No bidding, no haggling required.',
    cta: 'Browse by price',
    href: '/browse?sort=price_asc',
    gradient: 'from-violet-600 via-azure-600 to-azure-500',
    art: 'tag',
  },
]

/** Flat, geometric panel art. Deliberately abstract: nothing here pretends to be a real product. */
function Art({ kind }: { kind: Panel['art'] }) {
  const common = 'absolute -right-4 bottom-0 h-full w-[42%] opacity-90'
  if (kind === 'books') {
    return (
      <svg viewBox="0 0 120 120" aria-hidden className={common} fill="none">
        <rect x="26" y="74" width="74" height="13" rx="3" fill="#FFC857" />
        <rect x="32" y="59" width="62" height="13" rx="3" fill="#FFFFFF" opacity=".92" />
        <rect x="22" y="44" width="70" height="13" rx="3" fill="#FFC857" opacity=".7" />
        <rect x="38" y="29" width="48" height="13" rx="3" fill="#FFFFFF" opacity=".55" />
        <circle cx="86" cy="24" r="9" fill="#FFC857" opacity=".55" />
      </svg>
    )
  }
  if (kind === 'courier') {
    return (
      <svg viewBox="0 0 120 120" aria-hidden className={common} fill="none">
        <rect x="24" y="48" width="56" height="42" rx="6" fill="#FFFFFF" opacity=".92" />
        <path d="M24 62h56" stroke="#673DE6" strokeWidth="4" />
        <path d="M52 48v42" stroke="#673DE6" strokeWidth="4" />
        <rect x="44" y="38" width="16" height="12" rx="3" fill="#FFC857" />
        <circle cx="38" cy="96" r="8" fill="#FFC857" />
        <circle cx="74" cy="96" r="8" fill="#FFC857" />
        <path d="M86 40h18M92 54h12" stroke="#FFFFFF" strokeWidth="4" strokeLinecap="round" opacity=".6" />
      </svg>
    )
  }
  if (kind === 'shield') {
    return (
      <svg viewBox="0 0 120 120" aria-hidden className={common} fill="none">
        <path d="M58 24l30 11v26c0 20-13 32-30 38-17-6-30-18-30-38V35l30-11z" fill="#FFFFFF" opacity=".92" />
        <path d="M45 62l10 10 20-21" stroke="#673DE6" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="96" cy="34" r="7" fill="#FFC857" opacity=".7" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 120 120" aria-hidden className={common} fill="none">
      <path d="M62 26h28a8 8 0 018 8v28a8 8 0 01-2.3 5.6L62 102 24 64l33.6-35.6A8 8 0 0162 26z" fill="#FFFFFF" opacity=".92" />
      <circle cx="80" cy="44" r="8" fill="#673DE6" />
      <path d="M38 64l24 24" stroke="#FFC857" strokeWidth="6" strokeLinecap="round" />
    </svg>
  )
}

export default function PromoBanners() {
  const trackRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)
  // Any touch or click stops the auto-advance for good: fighting a user's scroll is the thing
  // carousels are hated for.
  const [auto, setAuto] = useState(true)

  const scrollTo = useCallback((i: number) => {
    const track = trackRef.current
    if (!track) return
    const panel = track.children[i] as HTMLElement | undefined
    if (panel) track.scrollTo({ left: panel.offsetLeft - track.offsetLeft, behavior: 'smooth' })
  }, [])

  // Which panel is under the viewport centre, read from the scroll position itself
  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    let frame = 0
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const centre = track.scrollLeft + track.clientWidth / 2
        let best = 0
        let bestGap = Infinity
        Array.from(track.children).forEach((el, i) => {
          const node = el as HTMLElement
          const gap = Math.abs(node.offsetLeft - track.offsetLeft + node.clientWidth / 2 - centre)
          if (gap < bestGap) { bestGap = gap; best = i }
        })
        setActive(best)
      })
    }
    track.addEventListener('scroll', onScroll, { passive: true })
    return () => { cancelAnimationFrame(frame); track.removeEventListener('scroll', onScroll) }
  }, [])

  useEffect(() => {
    if (!auto) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const id = window.setInterval(() => {
      const next = (active + 1) % PANELS.length
      scrollTo(next)
    }, 5200)
    return () => window.clearInterval(id)
  }, [active, auto, scrollTo])

  return (
    <section aria-label="What StudySwaps does" aria-roledescription="carousel" className="pt-3">
      <div
        ref={trackRef}
        onPointerDown={() => setAuto(false)}
        onKeyDown={() => setAuto(false)}
        className="rail"
      >
        {PANELS.map((p, i) => (
          <Link
            key={p.id}
            href={p.href}
            aria-label={`${p.title} — ${p.cta}`}
            aria-roledescription="slide"
            aria-current={i === active ? 'true' : undefined}
            className={cn(
              'pressable group relative w-[86vw] max-w-[420px] overflow-hidden rounded-[26px] bg-gradient-to-br p-5 text-paper shadow-[0_18px_40px_-20px_rgba(22,10,58,0.6)] sm:w-[440px] lg:w-[48%] lg:max-w-none',
              p.gradient,
            )}
          >
            {/* The specular wash that makes the panel look lit rather than filled */}
            <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_90%_at_12%_0%,rgba(255,255,255,0.3),transparent_55%)]" />
            <Art kind={p.art} />
            <div className="relative max-w-[62%]">
              <p className="micro text-sun">{p.eyebrow}</p>
              <h2 className="app-title mt-1.5 text-[19px] leading-tight text-paper sm:text-[22px]">{p.title}</h2>
              <p className="mt-2 text-[12.5px] leading-snug text-paper/85">{p.body}</p>
              <span className="mt-3.5 inline-flex items-center gap-1 rounded-full bg-paper/15 px-3 py-1.5 text-[12px] font-bold text-paper ring-1 ring-inset ring-paper/25 backdrop-blur-sm transition-colors group-hover:bg-paper/25">
                {p.cta}
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </div>
          </Link>
        ))}
      </div>

      {/* Dots double as controls, so the carousel is operable without a swipe. */}
      <div className="mt-1 flex items-center justify-center gap-1.5">
        {PANELS.map((p, i) => (
          <button
            key={p.id}
            type="button"
            onClick={() => { setAuto(false); scrollTo(i) }}
            aria-label={`Show ${p.title}`}
            aria-current={i === active}
            className={cn(
              'h-1.5 rounded-full transition-all duration-300',
              i === active ? 'w-6 bg-violet-600' : 'w-1.5 bg-violet-600/25 hover:bg-violet-600/50',
            )}
          />
        ))}
      </div>
    </section>
  )
}
