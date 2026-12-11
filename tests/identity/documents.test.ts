import { DOCUMENT_TYPES, DOCUMENT_TYPE_IDS, LEGACY_METHOD, documentLabel } from '@/lib/identityDocuments'
import { DOCUMENT_TYPES as SERVER_TYPES, DOCUMENT_TYPE_IDS as SERVER_IDS } from '@/lib/identity'

/**
 * The seller ID list is shared between the server validator and the upload UI. These tests exist
 * because the same list was duplicated once before and the two copies drifted — which is also how
 * 649 NCM branch rows ended up storing nulls.
 */
describe('identity documents', () => {
  it('accepts a government ID with no connection to studying', () => {
    expect(DOCUMENT_TYPE_IDS).toContain('CITIZENSHIP')
    expect(DOCUMENT_TYPE_IDS).toContain('NATIONAL_ID')
    expect(DOCUMENT_TYPE_IDS).toContain('DRIVING_LICENCE')
    expect(DOCUMENT_TYPE_IDS).toContain('PASSPORT')
  })

  it('still accepts a student card, as one option among several', () => {
    expect(DOCUMENT_TYPE_IDS).toContain('COLLEGE_ID')
    expect(DOCUMENT_TYPE_IDS).toContain('SCHOOL_ID')
    // Not first: a government ID is the normal case now.
    expect(DOCUMENT_TYPES[0].id).not.toBe('COLLEGE_ID')
  })

  it('is the same list the server validates against', () => {
    expect(SERVER_IDS).toEqual(DOCUMENT_TYPE_IDS)
    expect(SERVER_TYPES).toBe(DOCUMENT_TYPES)
  })

  it('has unique ids and a label for each', () => {
    expect(new Set(DOCUMENT_TYPE_IDS).size).toBe(DOCUMENT_TYPE_IDS.length)
    for (const d of DOCUMENT_TYPES) expect(d.label.length).toBeGreaterThan(2)
  })

  it('names no document "student ID" in the label a seller reads', () => {
    // A school or college ID is named for the institution, not for being a student.
    expect(DOCUMENT_TYPES.map((d) => d.label).join(' ')).not.toMatch(/student/i)
  })

  it('maps only the two new types onto the pre-migration enum', () => {
    expect(LEGACY_METHOD.DRIVING_LICENCE).toBe('NATIONAL_ID')
    expect(LEGACY_METHOD.PASSPORT).toBe('NATIONAL_ID')
    // Everything else must store its real value — a fallback for these would lose information.
    expect(LEGACY_METHOD.CITIZENSHIP).toBeUndefined()
    expect(LEGACY_METHOD.COLLEGE_ID).toBeUndefined()
    expect(LEGACY_METHOD.SCHOOL_ID).toBeUndefined()
    expect(LEGACY_METHOD.NATIONAL_ID).toBeUndefined()
  })

  it('falls back only to a value the old enum really holds', () => {
    // run-013 added CITIZENSHIP and NATIONAL_ID; anything else would 22P02 all over again.
    for (const target of Object.values(LEGACY_METHOD)) {
      expect(['CITIZENSHIP', 'NATIONAL_ID']).toContain(target)
    }
  })

  it('labels an unknown id as itself rather than throwing', () => {
    expect(documentLabel('PASSPORT')).toBe('Passport')
    expect(documentLabel('NOT_A_TYPE')).toBe('NOT_A_TYPE')
  })
})
