/**
 * Address -> Upaya area_id.
 *
 * A wrong area id does not fail loudly: it sends a real parcel to the wrong part of Nepal. So these
 * tests care at least as much about what the matcher REFUSES to decide as about what it gets right.
 */
import { flattenLocations, matchArea, normalizeText, tokenize, type AreaCandidate } from '@/lib/upaya/areas'

const area = (areaId: number, areaName: string, hubName: string, locationName = hubName): AreaCandidate => ({
  areaId,
  areaName,
  searchTitle: `${areaName}, ${hubName}`,
  locationId: 600 + (areaId % 100),
  locationName,
  hubName,
})

const CANDIDATES: AreaCandidate[] = [
  area(9118, 'New Baneshwor', 'Kathmandu', 'Baneshwor'),
  area(9119, 'Shankhamul', 'Kathmandu', 'Baneshwor'),
  area(9120, 'Old Baneshwor', 'Kathmandu', 'Baneshwor'),
  area(9130, 'Thamel', 'Kathmandu'),
  area(9140, 'Kalanki', 'Kathmandu'),
  area(6822, 'Baidam', 'Pokhara'),
  area(7310, 'Milanchowk', 'Butwal'),
  area(7311, 'Golpark', 'Butwal'),
  area(7312, 'Thamel', 'Butwal'),
]

describe('normalizeText / tokenize', () => {
  it('folds punctuation, case and accents', () => {
    expect(normalizeText('New  Baneshwor,  Kathmandu!')).toBe('new baneshwor kathmandu')
  })

  it('drops words that carry no location meaning', () => {
    // Otherwise "Ward No 10, New Road" matches any area simply because both contain "road".
    expect(tokenize('House 12, Shankhamul Marg, Ward No 5')).toEqual(['shankhamul'])
  })

  it('drops bare numbers', () => {
    expect(tokenize('Block 7 Sector 22')).toEqual([])
  })
})

describe('matchArea', () => {
  it('matches a full area name inside a long street address', () => {
    const result = matchArea('House 12, Shankhamul Marg, New Baneshwor, Kathmandu', CANDIDATES)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.area.areaId).toBe(9118)
  })

  it('keeps areas with overlapping names apart', () => {
    const old = matchArea('Old Baneshwor, Kathmandu', CANDIDATES)
    expect(old.ok).toBe(true)
    if (old.ok) expect(old.area.areaId).toBe(9120)
  })

  it('refuses a partial name rather than picking one of the variants', () => {
    // "Baneshwor" alone could be New or Old. Sending a parcel on a coin flip is not acceptable.
    const result = matchArea('Baneshwor, Kathmandu', CANDIDATES)
    expect(result.ok).toBe(false)
  })

  it('never crosses cities, even on an exact area-name match', () => {
    // Both Kathmandu and Butwal have a "Thamel" in this list.
    const ktm = matchArea('Thamel, Kathmandu', CANDIDATES)
    expect(ktm.ok).toBe(true)
    if (ktm.ok) {
      expect(ktm.area.areaId).toBe(9130)
      expect(ktm.area.hubName).toBe('Kathmandu')
    }

    const btl = matchArea('Thamel, Butwal', CANDIDATES)
    expect(btl.ok).toBe(true)
    if (btl.ok) {
      expect(btl.area.areaId).toBe(7312)
      expect(btl.area.hubName).toBe('Butwal')
    }
  })

  it('reports ambiguity when the city is not stated and two cities match', () => {
    const result = matchArea('Thamel', CANDIDATES)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('ambiguous')
  })

  it('offers alternatives for the admin picker when it gives up', () => {
    const result = matchArea('Baneshwor, Kathmandu', CANDIDATES)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.alternatives.length).toBeGreaterThan(0)
      expect(result.alternatives.map((a) => a.candidate.areaId)).toContain(9118)
    }
  })

  it('returns no_match for an address nowhere near the service area', () => {
    const result = matchArea('221B Baker Street, London', CANDIDATES)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('no_match')
  })

  it('handles an empty area list and empty input without throwing', () => {
    expect(matchArea('New Baneshwor', [])).toMatchObject({ ok: false, reason: 'no_candidates' })
    expect(matchArea('', CANDIDATES)).toMatchObject({ ok: false, reason: 'no_match' })
    expect(matchArea('   ,,,  ', CANDIDATES)).toMatchObject({ ok: false, reason: 'no_match' })
  })
})

describe('flattenLocations', () => {
  it('reads the unpaginated shape, where the hub field is hubName', () => {
    const rows = flattenLocations([
      {
        id: 603,
        name: 'Baneshwor',
        hubName: 'Kathmandu',
        areas: [
          { id: 9118, name: 'New Baneshwor', searchTitle: 'New Baneshwor, Kathmandu' },
          { id: 9119, name: 'Shankhamul', searchTitle: 'Shankhamul, Kathmandu' },
        ],
      },
    ])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ areaId: 9118, hubName: 'Kathmandu', locationId: 603, locationName: 'Baneshwor' })
  })

  it('reads the paginated shape too, where the same field is called hub', () => {
    const rows = flattenLocations([
      { id: 603, name: 'Baneshwor', hub: 'Kathmandu', areas: [{ id: 9118, name: 'New Baneshwor' }] },
    ])
    expect(rows[0].hubName).toBe('Kathmandu')
    // searchTitle is absent in this shape, so one is composed for the matcher to use.
    expect(rows[0].searchTitle).toBe('New Baneshwor, Kathmandu')
  })

  it('skips malformed rows instead of failing the whole sync', () => {
    const rows = flattenLocations([
      { id: 603, name: 'Baneshwor', hubName: 'Kathmandu', areas: [{ id: 9118, name: 'New Baneshwor' }] },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { name: 'No id' } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { id: 604, name: 'No areas' } as any,
    ])
    expect(rows).toHaveLength(1)
  })
})
