/**
 * NCM branches — the list buyers and sellers choose from.
 *
 * This replaces the whole area-matching apparatus the previous courier needed. NCM routes by branch
 * name, both ends are picked from their own list, and nothing is matched after the fact. The cache
 * exists so a booking never depends on the courier API being reachable at that moment and so the
 * pickers do not spend a request per keystroke.
 *
 * Two kinds of branch, and the difference matters:
 *   every branch      GET /api/v2/branches             — where a parcel can be DELIVERED
 *   assigned branches GET /api/v2/vendor/assigned-branches — where WE may send FROM
 * Only an assigned branch is a legal `fbranch`, so the two are stored in one table with a flag.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAssignedBranches, fetchBranches } from './service'
import { parseGeocode, type Coordinates } from './geocode'

export interface BranchRow {
  name: string
  district: string
  region: string
  coveredAreas: string
  isAssigned: boolean
  /** Null when NCM gave no usable geocode. The map draws no point rather than a guessed one. */
  coordinates?: Coordinates | null
}

/**
 * NCM's branch objects vary in shape; read the fields that exist and ignore the rest.
 *
 * The names NCM's live API actually sends come FIRST in each chain — `district_name`,
 * `province_name`, `areas_covered` — because reading only the shorter guesses silently stored null
 * for all 649 branches, and a null district or covered-areas list is not a cosmetic loss:
 *
 *  - `rankBranches` and the picker's search match on covered areas, so a seller in Devinagar could
 *    not find BUTWAL by typing their own neighbourhood; and
 *  - city resolution when a listing is published reads the district, so without it a branch cannot
 *    say which launch city it belongs to.
 */
export function readBranch(raw: Record<string, unknown>): { name: string; district: string; region: string; phone: string; covered: string; coordinates: Coordinates | null } | null {
  const name = String(raw.name ?? raw.branch ?? raw.branch_name ?? '').trim()
  if (!name) return null
  const covered = raw.areas_covered ?? raw.covered_areas ?? raw.coveredAreas ?? raw.areas ?? ''
  return {
    name: name.toUpperCase(),
    district: String(raw.district_name ?? raw.district ?? '').trim(),
    region: String(raw.province_name ?? raw.region ?? '').trim(),
    phone: String(raw.phone ?? '').trim(),
    covered: Array.isArray(covered) ? covered.join(', ') : String(covered ?? ''),
    // NCM sends one string, "27.668509, 83.458637". Unreadable or out-of-Nepal becomes null.
    coordinates: parseGeocode(raw.geocode),
  }
}

/**
 * Refresh `ncm_branches` from NCM.
 *
 * Branches that no longer exist are removed, so a withdrawn branch cannot stay bookable. Run daily
 * from the reconcile job.
 */
export async function syncBranches(admin: SupabaseClient): Promise<{ branches: number; assigned: number; removed: number }> {
  const [all, assigned] = await Promise.all([fetchBranches(), fetchAssignedBranches()])
  const assignedSet = new Set(assigned.map((b) => b.trim().toUpperCase()))

  const rows = all
    .map((b) => readBranch(b as Record<string, unknown>))
    .filter((b): b is NonNullable<typeof b> => !!b)
    .map((b) => ({
      name: b.name,
      district: b.district || null,
      region: b.region || null,
      phone: b.phone || null,
      covered_areas: b.covered || null,
      latitude: b.coordinates?.latitude ?? null,
      longitude: b.coordinates?.longitude ?? null,
      is_assigned: assignedSet.has(b.name),
      synced_at: new Date().toISOString(),
    }))

  // An assigned branch missing from the full list would otherwise be unbookable as an origin.
  for (const name of assignedSet) {
    if (!rows.some((r) => r.name === name)) {
      rows.push({ name, district: null, region: null, phone: null, covered_areas: null, latitude: null, longitude: null, is_assigned: true, synced_at: new Date().toISOString() })
    }
  }

  if (!rows.length) return { branches: 0, assigned: assignedSet.size, removed: 0 }

  const stamp = rows[0].synced_at
  const { error } = await admin.from('ncm_branches').upsert(rows, { onConflict: 'name' })
  if (error) throw new Error(`Could not store NCM branches: ${error.message}`)

  const { data: removed } = await admin.from('ncm_branches').delete().lt('synced_at', stamp).select('name')
  return { branches: rows.length, assigned: assignedSet.size, removed: removed?.length ?? 0 }
}

/**
 * Rank branches for a typed query.
 *
 * Pure and exported so it can be tested without a database. A hit on the branch's own name outranks
 * one in the areas it covers, and a prefix outranks a mid-word match — otherwise typing a district
 * returns every branch in it, tied, in alphabetical order.
 */
export function rankBranches(query: string, rows: BranchRow[], limit = 20): BranchRow[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []

  return rows
    .map((b) => {
      const name = b.name.toLowerCase()
      const district = b.district.toLowerCase()
      const covered = b.coveredAreas.toLowerCase()

      let score = 0
      if (name === q) score += 120
      else if (name.startsWith(q)) score += 100
      else if (name.includes(q)) score += 60

      if (!score && district.startsWith(q)) score += 45
      else if (!score && district.includes(q)) score += 30

      // The areas a branch covers are how a buyer finds the right one from their neighbourhood.
      if (!score && covered.includes(q)) score += 25

      return { b, score }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.b.name.length - b.b.name.length || a.b.name.localeCompare(b.b.name))
    .slice(0, limit)
    .map((r) => r.b)
}

/** Search the cached branches. `assignedOnly` for the seller's origin picker. */
export async function searchBranches(
  admin: SupabaseClient,
  query: string,
  opts: { assignedOnly?: boolean; limit?: number } = {},
): Promise<BranchRow[]> {
  const q = query.trim()
  if (q.length < 2) return []

  // Narrow in SQL first so only a small pool is ranked in memory.
  const term = q.replace(/[,()%*\\:"'`.]/g, ' ').trim()
  let sql = admin
    .from('ncm_branches')
    .select('name, district, region, covered_areas, is_assigned')
    .or(`name.ilike.%${term}%,district.ilike.%${term}%,covered_areas.ilike.%${term}%`)
  if (opts.assignedOnly) sql = sql.eq('is_assigned', true)

  const { data, error } = await sql.limit(200)
  if (error) throw new Error(`Could not search NCM branches: ${error.message}`)

  const rows: BranchRow[] = (data ?? []).map((r) => ({
    name: String(r.name),
    district: String(r.district ?? ''),
    region: String(r.region ?? ''),
    coveredAreas: String(r.covered_areas ?? ''),
    isAssigned: !!r.is_assigned,
  }))
  return rankBranches(q, rows, opts.limit ?? 20)
}
