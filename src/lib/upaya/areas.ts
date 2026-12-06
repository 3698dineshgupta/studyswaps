/**
 * Serviceable locations and areas — and turning a buyer's address into Upaya's `area_id`.
 *
 * This is the hinge of the whole integration. Upaya addresses parcels by an integer area id, while
 * checkout gives us a free-text label from OpenStreetMap ("Shankhamul Marg, New Baneshwor, Kathmandu")
 * plus coordinates. Nothing in the Upaya API maps coordinates to an area, so we match on text against
 * the account's own area list, which the docs tell us to cache and refresh daily.
 *
 * The matcher is deliberately conservative. A wrong area id does not fail loudly — it produces a real
 * parcel sent to the wrong part of the country, so `matchArea` would rather report "ambiguous" and let
 * an admin choose than guess. `confident` is the only signal the booking path trusts.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { cached, forget } from '@/lib/cache'
import { upayaFetch } from './client'
import type { UpayaLocation } from './types'

/** One row of our cached copy of the account's serviceable areas. */
export interface AreaCandidate {
  areaId: number
  areaName: string
  /** Upaya's own "Area, City" string, when it sends one. */
  searchTitle: string
  locationId: number
  locationName: string
  hubName: string
}

const AREA_CACHE_KEY = 'upaya:areas'
const AREA_CACHE_MS = 10 * 60 * 1000

/* ------------------------------------------------------------------ *
 * Text matching (pure — unit-tested in tests/upaya/areas.test.ts)
 * ------------------------------------------------------------------ */

/**
 * Words that carry no location meaning in a Nepali street address. Dropping them stops "Ward No 10,
 * New Road" from scoring against an area simply because both contain "road".
 */
const NOISE = new Set([
  'nepal', 'ward', 'no', 'number', 'house', 'flat', 'apartment', 'floor', 'near', 'opposite', 'behind',
  'road', 'marg', 'street', 'st', 'lane', 'galli', 'path', 'sadak', 'chowk', 'tole',
  'municipality', 'metropolitan', 'submetropolitan', 'sub', 'city', 'rural', 'gaunpalika', 'nagarpalika',
  'district', 'province', 'area', 'zone', 'sector', 'block', 'building', 'colony',
])

/** Lowercase, strip accents and punctuation, collapse whitespace. */
export function normalizeText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

/** Meaningful tokens only: noise words and bare numbers removed. */
export function tokenize(value: unknown): string[] {
  return normalizeText(value)
    .split(' ')
    .filter((t) => t.length > 1 && !NOISE.has(t) && !/^\d+$/.test(t))
}

export interface AreaScore {
  candidate: AreaCandidate
  /**
   * A ranking score, not a probability: bonuses can push a very strong match above 1. Only the ordering
   * and the gap between the top two are meaningful, so clamp it before showing it to anyone.
   */
  score: number
  /** Fraction of the AREA's own words that appear in the address (1 = every word matched). */
  coverage: number
}

export type AreaMatchResult =
  | { ok: true; area: AreaCandidate; score: number; confident: true; alternatives: AreaScore[] }
  | { ok: false; reason: 'no_candidates' | 'no_match' | 'ambiguous'; alternatives: AreaScore[] }

/** A complete area-name match this strong is accepted without a human. */
const CONFIDENT_SCORE = 0.78
/** How far ahead of the runner-up the winner must be to count as unambiguous. */
const MARGIN = 0.08

/**
 * Score one area against an address.
 *
 * The comparison is deliberately one-directional: an address is long and an area name is short, so what
 * matters is whether *all* of the area's words appear in the address, not how much of the address the
 * area explains. "New Baneshwor" fully covered by "House 12, Shankhamul Marg, New Baneshwor, Kathmandu"
 * is a strong match; "Baneshwor" alone covers only part of "New Baneshwor" and scores lower, which is
 * what keeps neighbouring areas with overlapping names apart.
 */
function scoreCandidate(addressTokens: Set<string>, addressNorm: string, candidate: AreaCandidate): AreaScore {
  const areaTokens = tokenize(candidate.areaName)
  if (areaTokens.length === 0) return { candidate, score: 0, coverage: 0 }

  const matched = areaTokens.filter((t) => addressTokens.has(t)).length
  const coverage = matched / areaTokens.length

  let score = coverage * 0.7

  // The whole area name appearing as a phrase is much stronger evidence than the same words scattered.
  const areaNorm = normalizeText(candidate.areaName)
  if (areaNorm && addressNorm.includes(areaNorm)) score += 0.22

  // The longer the name that matched in full, the more specific the match. This has to outweigh the
  // margin test below, or a street line like "Shankhamul Marg, New Baneshwor" ties "Shankhamul"
  // against "New Baneshwor" — both complete matches — and the more precise area loses to a coin flip.
  if (coverage === 1) score += Math.min(0.36, 0.12 * (areaTokens.length - 1))

  // The city/hub showing up too.
  const hubTokens = tokenize(`${candidate.hubName} ${candidate.locationName}`)
  if (hubTokens.some((t) => addressTokens.has(t))) score += 0.1

  return { candidate, score, coverage }
}

/**
 * Which areas does this address plausibly belong to?
 *
 * Returns a confident single match, or a reason plus the best alternatives for an admin to choose from.
 * Never throws and never guesses: `ok: false` is a normal outcome that the booking path handles by
 * parking the order for a human.
 */
export function matchArea(address: string, candidates: AreaCandidate[]): AreaMatchResult {
  if (!candidates.length) return { ok: false, reason: 'no_candidates', alternatives: [] }

  const addressNorm = normalizeText(address)
  const addressTokens = new Set(tokenize(address))
  if (!addressTokens.size) return { ok: false, reason: 'no_match', alternatives: [] }

  // If the address names a city we serve, areas under a different hub are not just unlikely, they are
  // wrong. Disqualifying them outright is what stops "Baneshwor, Kathmandu" matching a Butwal area.
  const hubsInAddress = new Set(
    candidates
      .flatMap((c) => tokenize(c.hubName))
      .filter((t) => addressTokens.has(t)),
  )

  const eligible = hubsInAddress.size
    ? candidates.filter((c) => tokenize(c.hubName).some((t) => hubsInAddress.has(t)))
    : candidates

  const scored = eligible
    .map((c) => scoreCandidate(addressTokens, addressNorm, c))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || tokenize(b.candidate.areaName).length - tokenize(a.candidate.areaName).length)

  const alternatives = scored.slice(0, 5)
  const best = scored[0]
  if (!best) return { ok: false, reason: 'no_match', alternatives }

  // Partial name matches are never accepted automatically.
  if (best.coverage < 1 || best.score < CONFIDENT_SCORE) {
    return { ok: false, reason: 'no_match', alternatives }
  }

  const runnerUp = scored.find((s) => s.candidate.areaId !== best.candidate.areaId)
  if (runnerUp && best.score - runnerUp.score < MARGIN) {
    return { ok: false, reason: 'ambiguous', alternatives }
  }

  return { ok: true, area: best.candidate, score: best.score, confident: true, alternatives: alternatives.slice(1) }
}

/* ------------------------------------------------------------------ *
 * Fetching from Upaya
 * ------------------------------------------------------------------ */

/**
 * GET /locations — every location we may deliver to, each with its areas.
 *
 * Without `pagination` the whole list comes back in one response and the hub field is `hubName`; with
 * `pagination=true` it is `hub`. We ask for the unpaginated form and read whichever field is present.
 * If the account is restricted to certain locations, only those are returned.
 */
export async function fetchUpayaLocations(): Promise<UpayaLocation[]> {
  const res = await upayaFetch<UpayaLocation[]>({ path: '/locations' })
  return Array.isArray(res.data) ? res.data : []
}

/** GET /locations/{id}. A location id Upaya does not know returns 422. */
export async function fetchUpayaLocation(locationId: number): Promise<UpayaLocation | null> {
  const res = await upayaFetch<UpayaLocation>({ path: `/locations/${locationId}` })
  return res.data ?? null
}

/**
 * GET /productCategories — note this returns an OBJECT keyed by id, not an array, so it is flattened
 * into entries here.
 */
export async function fetchUpayaCategories(): Promise<{ id: number; name: string }[]> {
  const res = await upayaFetch<{ productCategories?: Record<string, string> }>({ path: '/productCategories' })
  const map = res.data?.productCategories ?? {}
  return Object.entries(map)
    .map(([id, name]) => ({ id: Number(id), name: String(name) }))
    .filter((c) => Number.isFinite(c.id))
    .sort((a, b) => a.id - b.id)
}

/** Flatten the /locations tree into the rows we store. */
export function flattenLocations(locations: UpayaLocation[]): AreaCandidate[] {
  const rows: AreaCandidate[] = []
  for (const loc of locations) {
    const locationId = Number(loc?.id)
    if (!Number.isFinite(locationId)) continue
    const locationName = String(loc?.name ?? '')
    const hubName = String(loc?.hubName ?? loc?.hub ?? '')
    for (const area of loc?.areas ?? []) {
      const areaId = Number(area?.id)
      if (!Number.isFinite(areaId)) continue
      rows.push({
        areaId,
        areaName: String(area?.name ?? ''),
        searchTitle: String(area?.searchTitle ?? `${area?.name ?? ''}, ${hubName}`).trim(),
        locationId,
        locationName,
        hubName,
      })
    }
  }
  return rows
}

/* ------------------------------------------------------------------ *
 * Our cached copy
 * ------------------------------------------------------------------ */

/**
 * Refresh `upaya_areas` from the API. Run daily (the docs ask for it) and after any contract change.
 *
 * Areas the account can no longer deliver to are removed, so a shrinking service area cannot leave us
 * booking to an id Upaya has withdrawn.
 */
export async function syncUpayaAreas(admin: SupabaseClient): Promise<{ areas: number; locations: number; removed: number }> {
  const locations = await fetchUpayaLocations()
  const rows = flattenLocations(locations)
  if (!rows.length) return { areas: 0, locations: locations.length, removed: 0 }

  const now = new Date().toISOString()
  const { error } = await admin.from('upaya_areas').upsert(
    rows.map((r) => ({
      area_id: r.areaId,
      area_name: r.areaName,
      search_title: r.searchTitle,
      location_id: r.locationId,
      location_name: r.locationName,
      hub_name: r.hubName,
      synced_at: now,
    })),
    { onConflict: 'area_id' },
  )
  if (error) throw new Error(`Could not store Upaya areas: ${error.message}`)

  const { data: removedRows } = await admin.from('upaya_areas').delete().lt('synced_at', now).select('area_id')

  forget(AREA_CACHE_KEY)
  return { areas: rows.length, locations: locations.length, removed: removedRows?.length ?? 0 }
}

/**
 * The cached area list. Read from our own table (not Upaya) so booking an order never depends on the
 * courier API being up, and memoised briefly per instance because every booking reads the whole list.
 */
export async function loadAreaCandidates(admin: SupabaseClient): Promise<AreaCandidate[]> {
  return cached(AREA_CACHE_KEY, AREA_CACHE_MS, async () => {
    const rows: AreaCandidate[] = []
    // Supabase caps a single select at 1000 rows; the national area list is larger than that.
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin
        .from('upaya_areas')
        .select('area_id, area_name, search_title, location_id, location_name, hub_name')
        .order('area_id', { ascending: true })
        .range(from, from + 999)
      if (error) throw new Error(`Could not read Upaya areas: ${error.message}`)
      for (const r of data ?? []) {
        rows.push({
          areaId: Number(r.area_id),
          areaName: String(r.area_name ?? ''),
          searchTitle: String(r.search_title ?? ''),
          locationId: Number(r.location_id),
          locationName: String(r.location_name ?? ''),
          hubName: String(r.hub_name ?? ''),
        })
      }
      if (!data || data.length < 1000) break
    }
    return rows
  })
}

/**
 * Resolve a delivery address to an Upaya area.
 *
 * `label` is the signed place from checkout ("New Baneshwor, Kathmandu"); `addressLine` and `landmark`
 * are what the buyer typed. All three are searched, because the area name sometimes only appears in the
 * street line.
 */
export async function resolveArea(
  admin: SupabaseClient,
  address: { label?: string | null; addressLine?: string | null; landmark?: string | null },
): Promise<AreaMatchResult> {
  const candidates = await loadAreaCandidates(admin)
  const text = [address.label, address.addressLine, address.landmark].filter(Boolean).join(', ')
  return matchArea(text, candidates)
}

/**
 * The distinctive part of an Upaya area name.
 *
 * Production names areas "City-Area-District" — "Kathmandu-New Baneshwore Chowk-Kathmandu" — so the
 * middle segment is the neighbourhood and the outer two are the city, which every area in that hub
 * repeats. Searching has to weigh the middle part far more heavily, or typing "butwal" returns all
 * 272 Butwal areas tied on the hub name and the list looks random.
 *
 * (AreaPicker has its own copy for display. Deliberate: this module reaches the database and must not
 * be pulled into a client bundle.)
 */
export function areaPrimaryName(area: { searchTitle?: string; areaName?: string }): string {
  const full = (area.searchTitle || area.areaName || '').trim()
  const parts = full.split('-').map((p) => p.trim()).filter(Boolean)
  if (parts.length >= 3) return parts.slice(1, -1).join(' - ') || full
  if (parts.length === 2) return parts[1]
  return full
}

/**
 * Rank areas for a typed query.
 *
 * Weighted so a match in the area's own name always beats a match in the city or hub that every one
 * of its neighbours shares, and a prefix beats a mid-word hit. Without that, the first suggestion for
 * "butwal" is whichever Butwal area happens to sort first alphabetically.
 */
export function rankAreas(query: string, candidates: AreaCandidate[], limit = 20): AreaCandidate[] {
  const q = normalizeText(query)
  if (q.length < 2) return []
  const tokens = tokenize(query)

  return candidates
    .map((c) => {
      const primary = normalizeText(areaPrimaryName(c))
      const full = normalizeText(`${c.searchTitle} ${c.areaName}`)
      const wider = normalizeText(`${c.locationName} ${c.hubName}`)

      let score = 0
      // The area's own name: what the person is actually typing.
      if (primary.startsWith(q)) score += 100
      else if (primary.split(' ').some((w) => w.startsWith(q))) score += 70
      else if (primary.includes(q)) score += 50
      else if (tokens.length && tokens.every((t) => primary.includes(t))) score += 35

      // The full title, which also carries the city.
      if (!score && full.includes(q)) score += 12
      score += tokens.filter((t) => full.includes(t)).length * 3

      // City or hub only: enough to stay in the list, never enough to lead it.
      if (!score && (wider.includes(q) || tokens.some((t) => wider.includes(t)))) score += 1

      return { c, score, len: primary.length }
    })
    .filter((r) => r.score > 0)
    // Shorter names first on a tie: "Thamel" before "Thamel Marg Extension".
    .sort((a, b) => b.score - a.score || a.len - b.len || a.c.areaName.localeCompare(b.c.areaName))
    .slice(0, limit)
    .map((r) => r.c)
}

/** Area search for the pickers and the admin tools. */
export async function searchAreas(admin: SupabaseClient, query: string, limit = 20): Promise<AreaCandidate[]> {
  if (normalizeText(query).length < 2) return []
  return rankAreas(query, await loadAreaCandidates(admin), limit)
}

/** Strip the characters PostgREST reads as filter syntax, so a typed query cannot break the query. */
const forFilter = (value: string) => value.replace(/[,()%*\\:"'`.]/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * Search the areas table itself, rather than every row in memory.
 *
 * The first version loaded all 6465 areas on each cold start and filtered them in JavaScript. That
 * measured at ~5.9 seconds against the live account — enough to blow a serverless function's default
 * 10s budget once auth and rate limiting are added, so the picker's request simply died and the field
 * looked dead while typing. Postgres does the narrowing now and only a small pool is ranked here.
 *
 * The city restriction is applied in the same query, so it happens BEFORE the row limit: filtering a
 * top-N afterwards leaves a Butwal buyer with nothing whenever the nationwide leaders sit elsewhere.
 */
export async function searchAreasInCity(
  admin: SupabaseClient,
  query: string,
  keywords: string[] | null,
  limit = 20,
): Promise<{ areas: AreaCandidate[]; filtered: boolean }> {
  const term = forFilter(query)
  if (normalizeText(term).length < 2) return { areas: [], filtered: false }

  const SELECT = 'area_id, area_name, search_title, location_id, location_name, hub_name'
  const toCandidate = (r: Record<string, unknown>): AreaCandidate => ({
    areaId: Number(r.area_id),
    areaName: String(r.area_name ?? ''),
    searchTitle: String(r.search_title ?? ''),
    locationId: Number(r.location_id),
    locationName: String(r.location_name ?? ''),
    hubName: String(r.hub_name ?? ''),
  })

  // A generous pool, because ranking still has to pick the best few out of it.
  const POOL = 300
  const matches = `area_name.ilike.%${term}%,search_title.ilike.%${term}%`

  const run = async (cityKeywords: string[] | null) => {
    let q = admin.from('upaya_areas').select(SELECT).or(matches)
    if (cityKeywords?.length) {
      // Two .or() filters are ANDed by PostgREST: matches the text AND sits in this city.
      const city = cityKeywords
        .map(forFilter)
        .filter(Boolean)
        .flatMap((k) => [`search_title.ilike.%${k}%`, `hub_name.ilike.%${k}%`, `location_name.ilike.%${k}%`])
        .join(',')
      if (city) q = q.or(city)
    }
    const { data, error } = await q.limit(POOL)
    if (error) throw new Error(`Could not search Upaya areas: ${error.message}`)
    return (data ?? []).map((r) => toCandidate(r as Record<string, unknown>))
  }

  if (keywords?.length) {
    const ranked = rankAreas(query, await run(keywords), limit)
    // Only widen to the whole country when this city genuinely has nothing to offer.
    if (ranked.length) return { areas: ranked, filtered: true }
  }
  return { areas: rankAreas(query, await run(null), limit), filtered: false }
}
