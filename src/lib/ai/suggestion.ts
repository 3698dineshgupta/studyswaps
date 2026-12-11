/**
 * What Claude is allowed to suggest for a listing, and how we normalise it.
 *
 * This module is deliberately free of the Anthropic SDK so the listing form can import the types
 * and the merge rule. The model call lives in `listingVision.ts`, server-side only.
 *
 * Two rules shape everything here:
 *
 * 1. **A suggestion is never authority.** Claude looks at one photo. It cannot know what a seller
 *    paid, what is in the box, or whether the scratch on the back matters. So every field comes
 *    back as a suggestion the seller sees and can overwrite, and we only ever fill a field the
 *    seller has left empty — typing beats guessing, always.
 * 2. **Price is not suggested, ever.** A wrong number anchors a seller against their own interest,
 *    and the model has no idea what a used textbook fetches in Butwal this month. Weight we do
 *    suggest, because the courier prices by it and a seller guessing "1 kg" for a desk fan is a
 *    booking that fails later.
 */
import { z } from 'zod'
import { CATEGORIES, PRODUCT_CONDITIONS } from '@/lib/constants'

export const CATEGORY_SLUGS = CATEGORIES.map((c) => c.slug)
export const CONDITION_VALUES = PRODUCT_CONDITIONS.map((c) => c.value) as string[]

/** Field limits mirror the listing schema in /api/products, so a suggestion can never fail it. */
export const SUGGEST_LIMITS = {
  title: 120,
  description: 600,
  brand: 60,
  model: 60,
  weightMin: 0.1,
  weightMax: 200,
} as const

export interface ListingSuggestion {
  /** False when the photo shows nothing we can list (a blurry wall, a screenshot, a person). */
  recognised: boolean
  category: string
  title: string
  description: string
  condition: string
  /** Empty string when no brand is legible in the photo — we never guess one. */
  brand: string
  model: string
  weight_kg: number
  confidence: 'high' | 'medium' | 'low'
  /** One short line for the seller, in their words, about what the model could not tell. */
  note: string
}

/**
 * The JSON schema handed to the model. Enums do the work that prose cannot: the model physically
 * cannot return a category slug we do not have a page for, or a condition our database rejects.
 */
export const suggestionJsonSchema = {
  type: 'object',
  properties: {
    recognised: {
      type: 'boolean',
      description:
        'True only if the photo clearly shows a single second-hand item a student could sell. False for screenshots, blurry photos, photos of people, or anything you cannot identify.',
    },
    category: { type: 'string', enum: CATEGORY_SLUGS, description: 'Best-fitting marketplace category.' },
    title: {
      type: 'string',
      description:
        'A specific, factual listing title a buyer would search for. Include the brand and model only if you can actually read them in the photo. No marketing words, no price, no emoji.',
    },
    description: {
      type: 'string',
      description:
        'Two to four plain sentences: what the item is, what is visibly included, and any wear, scratch or damage you can see. Honest about flaws. Never invent accessories, receipts or history.',
    },
    condition: { type: 'string', enum: CONDITION_VALUES, description: 'Condition judged from visible wear only.' },
    brand: { type: 'string', description: 'The brand if it is legible in the photo, otherwise an empty string.' },
    model: { type: 'string', description: 'The model or edition if legible in the photo, otherwise an empty string.' },
    weight_kg: {
      type: 'number',
      description:
        'Estimated weight in kilograms of the item once packed for courier. The courier prices by this, so estimate generously rather than optimistically.',
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    note: {
      type: 'string',
      description:
        'One short sentence addressed to the seller about what you could not tell from the photo and should check, or an empty string. No greeting.',
    },
  },
  required: ['recognised', 'category', 'title', 'description', 'condition', 'brand', 'model', 'weight_kg', 'confidence', 'note'],
  additionalProperties: false,
} as const

/** Collapse whitespace and cap length. Model output is text we display, so it gets the same care as any input. */
export function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

const rawSuggestion = z.object({
  recognised: z.boolean(),
  category: z.string(),
  title: z.string(),
  description: z.string(),
  condition: z.string(),
  brand: z.string(),
  model: z.string(),
  weight_kg: z.number(),
  confidence: z.string(),
  note: z.string(),
})

/**
 * Turns whatever came back into something the form can safely use, or null.
 *
 * Structured outputs make the shape reliable, not the contents: this still clamps the weight,
 * drops a category or condition we do not recognise, and refuses a suggestion whose title or
 * description is too thin to pass the form's own validation. Returning null is a normal outcome —
 * the seller then simply types, which is what they would have done anyway.
 */
export function coerceSuggestion(raw: unknown): ListingSuggestion | null {
  const parsed = rawSuggestion.safeParse(raw)
  if (!parsed.success) return null
  const d = parsed.data

  const title = clean(d.title, SUGGEST_LIMITS.title)
  const description = clean(d.description, SUGGEST_LIMITS.description)
  const category = CATEGORY_SLUGS.includes(d.category) ? d.category : ''
  const condition = CONDITION_VALUES.includes(d.condition) ? d.condition : ''
  /**
   * Zero means "no idea", and we keep it as zero rather than clamping it up to the floor.
   *
   * A weight is what the courier bills by, so a made-up one is worse than none: the seller finds
   * out at booking. But it is only one field — a photo that gave us a usable title and description
   * still saved the seller most of their typing, so a missing weight does not void the rest.
   */
  const weight =
    Number.isFinite(d.weight_kg) && d.weight_kg > 0
      ? Math.min(SUGGEST_LIMITS.weightMax, Math.max(SUGGEST_LIMITS.weightMin, Math.round(d.weight_kg * 10) / 10))
      : 0

  // The form demands a 3-character title and a 10-character description. A suggestion that cannot
  // clear that bar is not worth showing — it would fill the fields and then block the seller.
  if (!d.recognised || title.length < 3 || description.length < 10 || !category || !condition) {
    return {
      recognised: false,
      category: '',
      title: '',
      description: '',
      condition: '',
      brand: '',
      model: '',
      weight_kg: 0,
      confidence: 'low',
      note: clean(d.note, 200),
    }
  }

  return {
    recognised: true,
    category,
    title,
    description,
    condition,
    brand: clean(d.brand, SUGGEST_LIMITS.brand),
    model: clean(d.model, SUGGEST_LIMITS.model),
    weight_kg: weight,
    confidence: d.confidence === 'high' || d.confidence === 'medium' ? d.confidence : 'low',
    note: clean(d.note, 200),
  }
}

/** What a seller already typed, as the form holds it. */
export interface DetailFields {
  category: string
  title: string
  description: string
  condition: string
  brand: string
  model: string
  weight_kg: string
}

/**
 * Fills the blanks and nothing else, and reports which fields it touched.
 *
 * `condition` and `weight_kg` start at a default rather than empty ('GOOD', '1'), so "did the
 * seller choose this?" cannot be read off the value. The caller passes `untouched` for those —
 * it knows whether the seller has been to that step yet.
 */
export function mergeSuggestion(
  current: DetailFields,
  s: ListingSuggestion,
  untouched: { condition: boolean; weight: boolean },
): { next: DetailFields; filled: (keyof DetailFields)[] } {
  const next = { ...current }
  const filled: (keyof DetailFields)[] = []
  const put = <K extends keyof DetailFields>(k: K, v: string, empty: boolean) => {
    if (!v || !empty) return
    next[k] = v
    filled.push(k)
  }

  put('category', s.category, !current.category)
  put('title', s.title, !current.title.trim())
  put('description', s.description, !current.description.trim())
  put('brand', s.brand, !current.brand.trim())
  put('model', s.model, !current.model.trim())
  put('condition', s.condition, untouched.condition)
  // A zero weight is the model saying it could not tell. Leave the seller's default standing.
  put('weight_kg', s.weight_kg > 0 ? String(s.weight_kg) : '', untouched.weight)

  return { next, filled }
}

/** Human names for the fields we filled, for the one line the seller reads. */
export const FIELD_LABELS: Record<keyof DetailFields, string> = {
  category: 'category',
  title: 'title',
  description: 'description',
  condition: 'condition',
  brand: 'brand',
  model: 'model',
  weight_kg: 'weight',
}
