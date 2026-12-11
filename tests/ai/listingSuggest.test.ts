/**
 * What a photo is allowed to put into a seller's listing.
 *
 * The model is reading one picture and will sometimes be wrong. These tests pin the rules that
 * keep a wrong answer harmless:
 *
 *  - a suggestion that cannot clear the form's own validation is thrown away, not shown, because
 *    filling a field with something the form then rejects strands the seller;
 *  - a category or condition we do not have is dropped rather than coerced;
 *  - nothing the seller has typed is ever overwritten;
 *  - the seller's own earlier answer (condition, weight) outranks a guess from a picture.
 */
import { clean, coerceSuggestion, mergeSuggestion, SUGGEST_LIMITS, type DetailFields } from '@/lib/ai/suggestion'
import { storePickupAddress, streetFromStoredAddress } from '@/lib/pickupAddress'

const good = {
  recognised: true,
  category: 'books',
  title: 'Engineering Mathematics — Kreyszig, 10th edition',
  description: 'Hardback textbook, all pages intact. Some pencil underlining in the first two chapters and a scuff on the spine.',
  condition: 'GOOD',
  brand: 'Wiley',
  model: '10th edition',
  weight_kg: 1.2,
  confidence: 'high',
  note: 'Check whether the solutions manual is included.',
}

describe('coerceSuggestion', () => {
  it('passes a usable suggestion through', () => {
    const s = coerceSuggestion(good)!
    expect(s.recognised).toBe(true)
    expect(s.category).toBe('books')
    expect(s.condition).toBe('GOOD')
    expect(s.weight_kg).toBe(1.2)
    expect(s.brand).toBe('Wiley')
  })

  it('returns null when the response is not the shape we asked for', () => {
    expect(coerceSuggestion(null)).toBeNull()
    expect(coerceSuggestion({ title: 'A chair' })).toBeNull()
    expect(coerceSuggestion({ ...good, weight_kg: 'heavy' })).toBeNull()
  })

  it('refuses to fill anything when the photo was not recognised', () => {
    const s = coerceSuggestion({ ...good, recognised: false })!
    expect(s.recognised).toBe(false)
    expect(s.title).toBe('')
    expect(s.category).toBe('')
  })

  it('drops a category or condition we do not have', () => {
    expect(coerceSuggestion({ ...good, category: 'livestock' })!.recognised).toBe(false)
    expect(coerceSuggestion({ ...good, condition: 'MINT' })!.recognised).toBe(false)
  })

  it('throws away a suggestion too thin for the form to accept', () => {
    // The form needs a 3-character title and a 10-character description.
    expect(coerceSuggestion({ ...good, title: 'TV' })!.recognised).toBe(false)
    expect(coerceSuggestion({ ...good, description: 'A book.' })!.recognised).toBe(false)
  })

  it('clamps the weight into what the courier will carry', () => {
    expect(coerceSuggestion({ ...good, weight_kg: 9999 })!.weight_kg).toBe(SUGGEST_LIMITS.weightMax)
    expect(coerceSuggestion({ ...good, weight_kg: 0.001 })!.weight_kg).toBe(SUGGEST_LIMITS.weightMin)
    expect(coerceSuggestion({ ...good, weight_kg: 2.46 })!.weight_kg).toBe(2.5)
  })

  it('keeps the rest of a suggestion when it could not judge the weight', () => {
    // A weight of zero is "no idea" and must not be clamped up to the floor and then billed —
    // but the title and description it did give us are still worth having.
    const s = coerceSuggestion({ ...good, weight_kg: 0 })!
    expect(s.recognised).toBe(true)
    expect(s.title).toBe(good.title)
    expect(s.weight_kg).toBe(0)

    const blank: DetailFields = { category: '', title: '', description: '', condition: 'GOOD', brand: '', model: '', weight_kg: '1' }
    const { next, filled } = mergeSuggestion(blank, s, { condition: true, weight: true })
    expect(next.weight_kg).toBe('1')
    expect(filled).not.toContain('weight_kg')
    expect(filled).toContain('title')
  })

  it('caps and tidies the text it hands to the form', () => {
    const long = coerceSuggestion({ ...good, title: 'x'.repeat(500), description: 'y  \n  y'.repeat(400) })!
    expect(long.title.length).toBe(SUGGEST_LIMITS.title)
    expect(long.description.length).toBeLessThanOrEqual(SUGGEST_LIMITS.description)
    expect(long.description).not.toMatch(/\s\s/)
  })

  it('leaves the brand empty rather than carrying junk', () => {
    expect(coerceSuggestion({ ...good, brand: '   ' })!.brand).toBe('')
    expect(clean(undefined, 10)).toBe('')
  })
})

describe('mergeSuggestion', () => {
  const blank: DetailFields = { category: '', title: '', description: '', condition: 'GOOD', brand: '', model: '', weight_kg: '1' }
  const s = coerceSuggestion(good)!

  it('fills the blanks and says which', () => {
    const { next, filled } = mergeSuggestion(blank, s, { condition: true, weight: true })
    expect(next.title).toBe(s.title)
    expect(next.category).toBe('books')
    expect(next.weight_kg).toBe('1.2')
    expect(filled).toEqual(expect.arrayContaining(['category', 'title', 'description', 'brand', 'model', 'condition', 'weight_kg']))
  })

  it('never overwrites what the seller typed', () => {
    const typed: DetailFields = { ...blank, title: 'My own title', category: 'electronics', description: 'I wrote this myself.' }
    const { next, filled } = mergeSuggestion(typed, s, { condition: true, weight: true })
    expect(next.title).toBe('My own title')
    expect(next.category).toBe('electronics')
    expect(next.description).toBe('I wrote this myself.')
    expect(filled).not.toContain('title')
    expect(filled).not.toContain('category')
  })

  it('leaves condition and weight alone once they have been decided', () => {
    // 'decided' covers both the seller touching the control and their last listing answering it.
    const { next, filled } = mergeSuggestion(blank, s, { condition: false, weight: false })
    expect(next.condition).toBe('GOOD')
    expect(next.weight_kg).toBe('1')
    expect(filled).not.toContain('condition')
    expect(filled).not.toContain('weight_kg')
  })

  it('does not report a field it had nothing to put in', () => {
    const noBrand = { ...s, brand: '', model: '' }
    const { filled } = mergeSuggestion(blank, noBrand, { condition: true, weight: true })
    expect(filled).not.toContain('brand')
    expect(filled).not.toContain('model')
  })
})

describe('the pickup address, written and read back', () => {
  it('round-trips the street a seller typed', () => {
    const stored = storePickupAddress('House 23, Ward 10', 'TINKUNE')
    expect(stored).toBe('House 23, Ward 10, TINKUNE')
    expect(streetFromStoredAddress(stored, 'TINKUNE')).toBe('House 23, Ward 10')
  })

  it('matches the branch however it was cased', () => {
    expect(streetFromStoredAddress('House 23, Tinkune', 'TINKUNE')).toBe('House 23')
  })

  it('hands back the whole string when the tail is not the branch', () => {
    // Older rows stored a place label instead. Returning everything beats cutting at a guess.
    expect(streetFromStoredAddress('House 23, Ward 10, Baneshwor Chowk', 'TINKUNE')).toBe('House 23, Ward 10, Baneshwor Chowk')
  })

  it('survives the empties', () => {
    expect(streetFromStoredAddress(null, 'TINKUNE')).toBe('')
    expect(streetFromStoredAddress('House 23', null)).toBe('House 23')
    expect(storePickupAddress('House 23', null)).toBe('House 23')
  })
})
