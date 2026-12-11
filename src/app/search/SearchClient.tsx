'use client'

import Link from 'next/link'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, Clock, ImageOff, Search, TrendingUp, X } from 'lucide-react'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useProducts } from '@/hooks/useProducts'
import { CATEGORIES } from '@/lib/constants'
import { categoryMeta } from '@/components/marketplace/categoryMeta'
import { Skeleton } from '@/components/ui/Skeleton'
import { cn, formatPrice, getSupabaseImageUrl, isCloudinaryUrl } from '@/lib/utils'
import type { CardProduct } from '@/components/marketplace/ProductCard'

/**
 * The search screen.
 *
 * A search field in a header is a promise; this is where it is kept. It opens with the keyboard up
 * and three things that need no typing — what you searched before, what people search here, and the
 * nine categories — because on a phone the fastest search is usually the one you do not type.
 *
 * Suggestions are real listings, not a word list: tapping one goes straight to the item. The
 * popular terms are the categories and the two things this marketplace is actually full of, not an
 * invented trending feed, because there is no search-log table to build one from.
 */

const RECENT_KEY = 'ss_recent_searches'
const RECENT_MAX = 6

/** Terms that match what is genuinely listed here. Not a fabricated "trending" list. */
const POPULAR = ['Textbooks', 'Laptop', 'Study table', 'Cycle', 'Hostel mattress', 'Calculator', 'Lab coat']

function readRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY)
    const list = raw ? JSON.parse(raw) : []
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

function imageFor(p: CardProduct): string | null {
  const images = p.images ?? p.product_images ?? []
  const primary = images.find((i) => i.is_primary) ?? images[0]
  if (!primary?.storage_path) return null
  return isCloudinaryUrl(primary.storage_path) ? primary.storage_path : getSupabaseImageUrl(primary.storage_path)
}

export default function SearchClient({ initialQuery = '' }: { initialQuery?: string }) {
  const router = useRouter()
  const [query, setQuery] = useState(initialQuery)
  const [recent, setRecent] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const term = useDebouncedValue(query.trim(), 280)

  // localStorage is read after mount so the server and the first client paint agree
  useEffect(() => { setRecent(readRecent()) }, [])
  useEffect(() => { inputRef.current?.focus() }, [])

  const { data, isFetching } = useProducts({ search: term, limit: 8 }, undefined, term.length >= 2)
  const suggestions: CardProduct[] = data?.products ?? []

  const remember = useCallback((value: string) => {
    const v = value.trim()
    if (v.length < 2) return
    const next = [v, ...readRecent().filter((s) => s.toLowerCase() !== v.toLowerCase())].slice(0, RECENT_MAX)
    setRecent(next)
    try { window.localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  }, [])

  const run = useCallback((value: string) => {
    const v = value.trim()
    if (!v) return
    remember(v)
    router.push(`/browse?q=${encodeURIComponent(v)}`)
  }, [remember, router])

  const clearRecent = () => {
    setRecent([])
    try { window.localStorage.removeItem(RECENT_KEY) } catch { /* private mode */ }
  }

  const idle = term.length < 2

  return (
    <div className="min-h-screen bg-canvas">
      {/* The field stays put; only the results below it move. */}
      <div className="sticky top-0 z-30 border-b border-black/5 bg-paper/95 backdrop-blur-xl">
        <div className="page-container flex items-center gap-2 py-3">
          <button
            type="button"
            onClick={() => router.back()}
            aria-label="Go back"
            className="pressable -ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink-soft hover:bg-violet-50 hover:text-violet-700"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>

          <form
            role="search"
            onSubmit={(e) => { e.preventDefault(); run(query) }}
            className="relative min-w-0 flex-1"
          >
            <label className="sr-only" htmlFor="search-field">Search the marketplace</label>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-violet-600" />
            <input
              id="search-field"
              ref={inputRef}
              // Not type="search": Chrome draws its own clear button, which lands next to ours.
              type="text"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search books, laptops, hostel items…"
              className="h-12 w-full rounded-2xl border border-violet-100 bg-violet-50/60 pl-11 pr-11 text-[15px] text-ink outline-none transition-all placeholder:text-ink-muted focus:border-violet-400 focus:bg-paper focus:ring-4 focus:ring-violet-600/10"
            />
            <AnimatePresence>
              {!!query && (
                <motion.button
                  type="button"
                  initial={{ opacity: 0, scale: 0.7 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.7 }}
                  onClick={() => { setQuery(''); inputRef.current?.focus() }}
                  aria-label="Clear search"
                  className="absolute right-3 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-violet-100 text-violet-700"
                >
                  <X className="h-4 w-4" />
                </motion.button>
              )}
            </AnimatePresence>
          </form>
        </div>
      </div>

      <div className="page-container pb-28 pt-4 lg:pb-14">
        {idle ? (
          <div className="space-y-7">
            {recent.length > 0 && (
              <section aria-labelledby="recent-heading">
                <div className="mb-2.5 flex items-center justify-between">
                  <h2 id="recent-heading" className="app-title flex items-center gap-1.5 text-[15px] text-ink">
                    <Clock className="h-4 w-4 text-ink-muted" aria-hidden /> Recent
                  </h2>
                  <button type="button" onClick={clearRecent} className="text-xs font-bold text-violet-700 hover:text-violet-900">
                    Clear
                  </button>
                </div>
                <ul className="flex flex-wrap gap-2">
                  {recent.map((r) => (
                    <li key={r}>
                      <button
                        type="button"
                        onClick={() => run(r)}
                        className="pressable flex items-center gap-1.5 rounded-full border border-black/5 bg-paper px-3.5 py-2 text-[13px] font-semibold text-ink-soft shadow-[0_1px_2px_rgba(22,10,58,0.05)] hover:border-violet-200 hover:text-violet-800"
                      >
                        <Clock className="h-3.5 w-3.5 text-ink-muted" aria-hidden /> {r}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section aria-labelledby="popular-heading">
              <h2 id="popular-heading" className="app-title mb-2.5 flex items-center gap-1.5 text-[15px] text-ink">
                <TrendingUp className="h-4 w-4 text-violet-600" aria-hidden /> People search for
              </h2>
              <ul className="flex flex-wrap gap-2">
                {POPULAR.map((p) => (
                  <li key={p}>
                    <button
                      type="button"
                      onClick={() => run(p)}
                      className="pressable rounded-full bg-gradient-to-br from-violet-50 to-azure-50 px-3.5 py-2 text-[13px] font-semibold text-violet-800 ring-1 ring-inset ring-violet-100 hover:from-violet-100 hover:to-violet-50"
                    >
                      {p}
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section aria-labelledby="cats-heading">
              <h2 id="cats-heading" className="app-title mb-3 text-[15px] text-ink">Or jump to a category</h2>
              <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {CATEGORIES.map((c) => {
                  const { Icon, field } = categoryMeta(c.slug)
                  return (
                    <li key={c.slug}>
                      <Link
                        href={`/browse?category=${c.slug}`}
                        className="pressable flex items-center gap-2.5 rounded-2xl border border-black/5 bg-paper p-2.5 shadow-[0_1px_2px_rgba(22,10,58,0.05)] transition-shadow hover:shadow-[0_8px_20px_-12px_rgba(22,10,58,0.35)]"
                      >
                        <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br', field)}>
                          <Icon className="h-5 w-5" strokeWidth={1.9} aria-hidden />
                        </span>
                        <span className="min-w-0 truncate text-[13px] font-bold text-ink">{c.name}</span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </section>
          </div>
        ) : (
          <section aria-live="polite" aria-busy={isFetching}>
            {isFetching && suggestions.length === 0 ? (
              <ul className="space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <li key={i} className="flex items-center gap-3 rounded-2xl border border-black/5 bg-paper p-2.5">
                    <Skeleton className="h-14 w-14 rounded-xl" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-3.5 w-3/4" />
                      <Skeleton className="h-3 w-1/3" />
                    </div>
                  </li>
                ))}
              </ul>
            ) : suggestions.length === 0 ? (
              <div className="rounded-2xl border border-black/5 bg-paper px-5 py-12 text-center">
                <p className="app-title text-[17px] text-ink">Nothing matches “{term}”</p>
                <p className="mx-auto mt-2 max-w-xs text-sm text-ink-soft">
                  Try a shorter word, or browse the categories — second-hand stock turns over fast.
                </p>
                <Link href="/browse" className="btn-primary mt-5 inline-flex px-5 py-2.5">Browse everything</Link>
              </div>
            ) : (
              <>
                <ul className="space-y-2">
                  {suggestions.map((p) => {
                    const src = imageFor(p)
                    return (
                      <li key={p.id}>
                        <Link
                          href={`/product/${p.id}`}
                          onClick={() => remember(term)}
                          className="pressable flex items-center gap-3 rounded-2xl border border-black/5 bg-paper p-2.5 shadow-[0_1px_2px_rgba(22,10,58,0.05)] transition-shadow hover:shadow-[0_8px_20px_-12px_rgba(22,10,58,0.35)]"
                        >
                          <span className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-canvas">
                            {src ? (
                              <Image src={src} alt="" fill sizes="56px" className="object-cover" />
                            ) : (
                              <span className="flex h-full items-center justify-center text-sage"><ImageOff className="h-4 w-4" /></span>
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 block text-[13px] font-semibold leading-snug text-ink">{p.title}</span>
                            <span className="tnum mt-0.5 block text-[13px] font-extrabold text-violet-800">{formatPrice(Number(p.price))}</span>
                          </span>
                        </Link>
                      </li>
                    )
                  })}
                </ul>
                <button
                  type="button"
                  onClick={() => run(term)}
                  className="btn-primary mt-4 flex w-full items-center justify-center gap-1.5 py-3"
                >
                  <Search className="h-4 w-4" /> See all results for “{term}”
                </button>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
