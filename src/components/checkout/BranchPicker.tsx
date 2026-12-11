'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Loader2, MapPin, Search, X } from 'lucide-react'
import { popover } from '@/lib/motion'
import { cn } from '@/lib/utils'

export interface BranchSelection {
  name: string
  district?: string
  coveredAreas?: string
}

/**
 * Answers already fetched, shared across pickers and kept for the whole visit.
 *
 * NCM's branch list changes rarely, so a result is good far longer than a checkout lasts. Caching
 * means backspacing over a word costs nothing and editing an address twice does not wait twice.
 */
const BRANCH_CACHE = new Map<string, BranchSelection[]>()

/**
 * Pick an NCM branch.
 *
 * This is the whole of addressing now. NCM routes a parcel from one branch to another, so choosing
 * from their list is the address — there is nothing to match afterwards and no way for a parcel to
 * end up in the wrong place because two neighbourhoods share a name. The street line and landmark
 * collected separately are what the rider reads once the branch has put the parcel on the right van.
 */
export default function BranchPicker({
  value,
  onChange,
  label = 'Delivery branch',
  hint,
  assignedOnly,
  error,
}: {
  value: BranchSelection | null
  onChange: (branch: BranchSelection | null) => void
  label?: string
  hint?: string
  /** Only branches we may send FROM. For the seller's pickup picker. */
  assignedOnly?: boolean
  error?: boolean
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<BranchSelection[]>([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [active, setActive] = useState(-1)
  const box = useRef<HTMLDivElement>(null)
  const seq = useRef(0)

  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setResults([])
      setFailed(null)
      return
    }

    const key = `${assignedOnly ? 'mine' : 'all'}|${q.toLowerCase()}`
    const hit = BRANCH_CACHE.get(key)
    if (hit) {
      seq.current++
      setResults(hit)
      setFailed(null)
      setLoading(false)
      setActive(-1)
      setOpen(true)
      return
    }

    const mine = ++seq.current
    const t = setTimeout(async () => {
      setLoading(true)
      setFailed(null)
      try {
        const res = await fetch(`/api/delivery/branches?q=${encodeURIComponent(q)}${assignedOnly ? '&assigned=1' : ''}`)
        const json = await res.json().catch(() => ({}))
        if (mine !== seq.current) return
        if (!res.ok) throw new Error(json.error || `Could not load branches (${res.status})`)
        // The branch list has never been synced. Not the buyer's problem to solve, and telling them
        // "no branch covers that" would send them away believing their town is not served.
        if (json.unavailable) {
          setResults([])
          setFailed('Delivery branches are not loaded yet. Please contact support — this is on our side, not yours.')
          return
        }
        const branches: BranchSelection[] = json.branches ?? []
        BRANCH_CACHE.set(key, branches)
        if (BRANCH_CACHE.size > 200) BRANCH_CACHE.delete(BRANCH_CACHE.keys().next().value as string)
        setResults(branches)
        setActive(-1)
      } catch (e) {
        if (mine !== seq.current) return
        setResults([])
        setFailed(e instanceof Error ? e.message : 'Could not load branches')
      } finally {
        if (mine === seq.current) {
          setLoading(false)
          // Open on BOTH paths: a failed request that leaves the list shut makes the field look dead.
          setOpen(true)
        }
      }
    }, 250)
    return () => clearTimeout(t)
  }, [query, assignedOnly])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  const pick = (b: BranchSelection) => {
    onChange(b)
    setQuery('')
    setOpen(false)
    setResults([])
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open || !results.length) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(i + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault()
      pick(results[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div ref={box} className="relative">
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink-soft">
        {label}
      </label>

      {value ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-forest-300/50 bg-lime/10 px-4 py-3">
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink">
            <Check className="h-4 w-4 shrink-0 text-forest-600" />
            <span className="truncate">
              {value.name}
              {value.district && <span className="text-ink-muted"> · {value.district}</span>}
            </span>
          </span>
          <button
            type="button"
            onClick={() => {
              onChange(null)
              setQuery('')
            }}
            className="shrink-0 rounded-lg p-1 text-ink-muted transition-colors hover:bg-paper hover:text-ink"
            aria-label="Change branch"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            autoComplete="off"
            className={cn(
              'w-full rounded-xl border bg-paper py-3 pl-10 pr-10 text-sm outline-none transition-shadow placeholder:text-gray-400 focus:ring-4 focus:ring-forest-600/10',
              error ? 'border-red-300 focus:border-red-400' : 'border-gray-200 focus:border-forest-600',
            )}
            placeholder="Search your town or district, e.g. Butwal"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => results.length && setOpen(true)}
            onKeyDown={onKeyDown}
          />
          {loading && <Loader2 className="absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-gray-400" />}
        </div>
      )}

      <AnimatePresence>
        {open && !value && (results.length > 0 || failed || (!loading && query.trim().length >= 2)) && (
          <motion.ul
            id={`${id}-list`}
            variants={popover}
            initial="hidden"
            animate="show"
            exit="hidden"
            role="listbox"
            className="absolute z-30 mt-1.5 max-h-72 w-full overflow-auto rounded-xl border border-gray-200 bg-paper py-1 shadow-lg"
          >
            {failed ? (
              <li className="px-4 py-3 text-sm text-red-600">{failed}</li>
            ) : results.length === 0 ? (
              <li className="px-4 py-3 text-sm text-ink-muted">
                No branch covers that. Try your district, or the nearest town.
              </li>
            ) : (
              results.map((b, i) => (
                <li key={b.name} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(b)}
                    className={cn(
                      'flex w-full items-start gap-2.5 px-4 py-2.5 text-left text-sm transition-colors',
                      i === active ? 'bg-lime/10 text-ink' : 'text-ink-soft hover:bg-gray-50',
                    )}
                  >
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-forest-600" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-ink">
                        {b.name}
                        {b.district && <span className="font-normal text-ink-muted"> · {b.district}</span>}
                      </span>
                      {/* The areas a branch covers are how someone recognises theirs. */}
                      {b.coveredAreas && <span className="block truncate text-xs text-ink-muted">{b.coveredAreas}</span>}
                    </span>
                  </button>
                </li>
              ))
            )}
          </motion.ul>
        )}
      </AnimatePresence>

      <p className="mt-1.5 text-xs text-ink-muted">
        {hint ?? 'Our courier delivers through these branches. Pick the one that covers your address.'}
      </p>
    </div>
  )
}
