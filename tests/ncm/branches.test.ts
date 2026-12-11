/**
 * Reading NCM's branch list.
 *
 * This file exists because of a bug that cost real time and announced nothing. Our parser read
 * `district`, `region` and `covered_areas`; NCM's live API sends `district_name`, `province_name`
 * and `areas_covered`. Every one of the 649 cached branches therefore stored null for all three,
 * the sync reported success, and the damage only showed up two steps away:
 *
 *  - the branch picker's search matches on covered areas, so a seller in Devinagar could not find
 *    BUTWAL by typing the name of their own neighbourhood — the picker simply looked broken; and
 *  - a listing's launch city is resolved from its branch's district, so KALANKI (district
 *    KATHMANDU, a name containing no city keyword) could not say which city it was in, and
 *    publishing from it would have been rejected outright.
 *
 * The sample below is a verbatim branch object from https://portal.nepalcanmove.com/api/v2/branches.
 */
import { readBranch, rankBranches, type BranchRow } from '@/lib/ncm/branches'

/** Exactly as NCM's live v2 API returns it. */
const LIVE_SHAPE = {
  pk: 4,
  code: 'BUTW1',
  name: 'BUTWAL',
  geocode: '27.668509, 83.458637',
  address: 'Butwal-11, Dev Siddha Chowk, Aadarsha Path',
  surcharge: '0.00',
  phone: '9801984355',
  branch_type: 'Branch',
  areas_covered: 'SIDDABABA MANDIR, GOLPARK, DEVINAGAR CHOWK, JOGIKUTI, SHANKARNAGAR',
  phone2: '9801984357',
  province_name: 'LUMBINI',
  district_name: 'RUPANDEHI',
}

describe('readBranch, against what NCM actually sends', () => {
  it('keeps the district, province and covered areas', () => {
    const b = readBranch(LIVE_SHAPE)!
    expect(b.name).toBe('BUTWAL')
    // The three that silently went missing. A null here is not cosmetic — see the file header.
    expect(b.district).toBe('RUPANDEHI')
    expect(b.region).toBe('LUMBINI')
    expect(b.covered).toContain('DEVINAGAR CHOWK')
    expect(b.phone).toBe('9801984355')
  })

  it('still reads the older short field names', () => {
    // Kept as fallbacks so a different NCM deployment, or a fixture, does not regress to null.
    const b = readBranch({ name: 'kalanki', district: 'KATHMANDU', region: 'BAGMATI', covered_areas: 'KHASIBAZAR' })!
    expect(b.district).toBe('KATHMANDU')
    expect(b.region).toBe('BAGMATI')
    expect(b.covered).toBe('KHASIBAZAR')
  })

  it('upper-cases the name, because every other NCM call matches on it', () => {
    expect(readBranch({ name: '  newroad ' })!.name).toBe('NEWROAD')
  })

  it('accepts covered areas as a list as well as a string', () => {
    expect(readBranch({ name: 'X', areas_covered: ['A', 'B'] })!.covered).toBe('A, B')
  })

  it('refuses a branch with no name rather than caching a blank one', () => {
    expect(readBranch({ district_name: 'RUPANDEHI' })).toBeNull()
    expect(readBranch({ name: '   ' })).toBeNull()
  })

  it('leaves the fields empty rather than undefined when NCM omits them', () => {
    const b = readBranch({ name: 'SOMEWHERE' })!
    expect(b.district).toBe('')
    expect(b.covered).toBe('')
  })
})

describe('what the parsed fields let a seller do', () => {
  const rows: BranchRow[] = [
    { name: 'BUTWAL', district: 'RUPANDEHI', region: 'LUMBINI', coveredAreas: 'DEVINAGAR CHOWK, JOGIKUTI', isAssigned: true },
    { name: 'KALANKI', district: 'KATHMANDU', region: 'BAGMATI', coveredAreas: 'KHASIBAZAR, MADANNAGAR', isAssigned: true },
    { name: 'AARUGHAT', district: 'GORKHA', region: 'GANDAKI', coveredAreas: 'PAHADI CHOWK', isAssigned: true },
  ]

  it('finds a branch by the neighbourhood the seller actually lives in', () => {
    // The exact search that returned nothing while covered_areas was null.
    expect(rankBranches('devinagar', rows)[0]?.name).toBe('BUTWAL')
    expect(rankBranches('khasibazar', rows)[0]?.name).toBe('KALANKI')
  })

  it('finds a branch by its district', () => {
    expect(rankBranches('rupandehi', rows)[0]?.name).toBe('BUTWAL')
  })

  it('prefers the branch whose own name matches over one that merely covers the word', () => {
    expect(rankBranches('butwal', rows)[0]?.name).toBe('BUTWAL')
  })
})
