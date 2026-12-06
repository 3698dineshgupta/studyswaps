/**
 * Ranking the area picker's suggestions.
 *
 * Real Upaya area names are "City-Area-District" — "Butwal-Golpark-Rupandehi" — so the city appears
 * in every area belonging to that hub. The first version scored all three parts equally, which meant
 * typing "butwal" matched all 272 Butwal areas on the hub name alone, ties broke alphabetically, and
 * the top suggestion was "Amuwa". The list looked broken even though it was full.
 *
 * Fixtures below are verbatim from the production account.
 */
import { areaPrimaryName, rankAreas, type AreaCandidate } from '@/lib/upaya/areas'

const area = (areaId: number, searchTitle: string, hubName: string, locationName = ''): AreaCandidate => ({
  areaId,
  areaName: searchTitle,
  searchTitle,
  locationId: 764,
  locationName,
  hubName,
})

const BUTWAL: AreaCandidate[] = [
  area(1, 'Butwal-Golpark-Rupandehi', 'Butwal Hub', 'Butwal'),
  area(2, 'Butwal-Milanchowk-Rupandehi', 'Butwal Hub', 'Butwal'),
  area(3, 'Butwal-Traffic Chowk-Rupandehi', 'Butwal Hub', 'Butwal'),
  area(4, 'Butwal-Dhabaha-Rupandehi', 'Butwal Hub', 'Butwal'),
  area(5, 'Butwal-Belbaas-Rupandehi', 'Butwal Hub', 'Butwal'),
  area(6, 'Butwal-Bel Bhariyaa-Rupandehi', 'Butwal Hub', 'Butwal'),
  area(7, 'Amuwa', 'Butwal Hub', 'Butwal'),
  area(8, 'Butwal-Butwal Majuwa-Rupandehi', 'Butwal Hub', 'Butwal'),
  area(9, 'Siddharthanagar-Bellaiya-Rupandehi', 'Butwal Hub', 'Siddharthanagar'),
]

const first = (q: string, pool = BUTWAL) => rankAreas(q, pool, 20)[0]

describe('areaPrimaryName', () => {
  it('pulls the neighbourhood out of City-Area-District', () => {
    expect(areaPrimaryName({ searchTitle: 'Butwal-Golpark-Rupandehi' })).toBe('Golpark')
    expect(areaPrimaryName({ searchTitle: 'Kathmandu-New Baneshwore Chowk-Kathmandu' })).toBe('New Baneshwore Chowk')
  })

  it('leaves a bare name alone', () => {
    expect(areaPrimaryName({ searchTitle: 'Milanchowk' })).toBe('Milanchowk')
  })

  it('falls back to areaName when there is no searchTitle', () => {
    expect(areaPrimaryName({ areaName: 'Amuwa' })).toBe('Amuwa')
  })
})

describe('rankAreas', () => {
  it('puts the area whose own name matches first, not whatever sorts first alphabetically', () => {
    // The regression this file exists for: "Amuwa" used to win because every Butwal area tied on
    // the hub name "Butwal Hub".
    expect(first('golpark')?.areaId).toBe(1)
    expect(first('milan')?.areaId).toBe(2)
    expect(first('traffic')?.areaId).toBe(3)
    expect(first('dhabaha')?.areaId).toBe(4)
  })

  it('matches on a prefix, so results appear while typing', () => {
    expect(first('gol')?.areaId).toBe(1)
    expect(first('dhab')?.areaId).toBe(4)
    expect(first('traf')?.areaId).toBe(3)
  })

  it('prefers the shorter name when two start the same way', () => {
    // "Belbaas" before "Bel Bhariyaa"; "Bellaiya" is in another location and must not lead.
    expect(first('bel')?.areaId).toBe(5)
  })

  it('ranks a city-name query by the areas that carry it in their own name', () => {
    const top = rankAreas('butwal', BUTWAL, 5)
    expect(top[0].areaId).toBe(8) // "Butwal Majuwa"
    // Everything still appears — the hub match keeps them in the list, just not at the top.
    expect(rankAreas('butwal', BUTWAL, 20).length).toBe(BUTWAL.length)
    expect(top.map((a) => a.areaId)).not.toContain(7) // "Amuwa" is no longer the headline
  })

  it('is case- and punctuation-insensitive', () => {
    expect(first('GOLPARK')?.areaId).toBe(1)
    expect(first('  golpark  ')?.areaId).toBe(1)
    expect(first('traffic chowk')?.areaId).toBe(3)
  })

  it('returns nothing for a query too short to be meaningful', () => {
    expect(rankAreas('g', BUTWAL)).toEqual([])
    expect(rankAreas('', BUTWAL)).toEqual([])
  })

  it('returns nothing rather than noise when nothing matches', () => {
    expect(rankAreas('zzzzqqq', BUTWAL)).toEqual([])
  })

  it('respects the limit', () => {
    expect(rankAreas('butwal', BUTWAL, 3)).toHaveLength(3)
  })

  it('survives an empty pool and malformed rows', () => {
    expect(rankAreas('golpark', [])).toEqual([])
    const odd = [area(99, '', ''), ...BUTWAL]
    expect(() => rankAreas('golpark', odd)).not.toThrow()
    expect(first('golpark', odd)?.areaId).toBe(1)
  })
})
