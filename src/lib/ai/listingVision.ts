/**
 * Claude reads a listing photo so the seller does not have to type the obvious.
 *
 * Server-side only — ANTHROPIC_API_KEY never reaches the browser.
 *
 * Shape of the call, and why:
 *
 * - **Structured outputs, not a tool.** We want one JSON object back, not a conversation. Forced
 *   `tool_choice` returns a 400 on this model anyway; `output_config.format` is the supported way
 *   to constrain the response, and the enums in the schema make an unusable category impossible.
 * - **`effort: 'low'`.** A seller is watching a spinner. This is photo-to-fields extraction, not
 *   reasoning, and low effort is both faster and cheaper on work of this shape.
 * - **Cached system prompt.** The instructions and the category list are identical on every call
 *   and run to roughly a thousand tokens; only the photo changes. One `cache_control` breakpoint
 *   turns that into a cache read on the second listing of the day onward.
 * - **Server-side fallbacks.** A safety classifier can decline a request outright. A photo of a
 *   second-hand textbook will not trip one, but a seller mid-form should never see a dead end
 *   because of a false positive, so the API retries on another model inside the same call.
 */
import Anthropic from '@anthropic-ai/sdk'
import { CATEGORIES, PRODUCT_CONDITIONS } from '@/lib/constants'
import { coerceSuggestion, suggestionJsonSchema, type ListingSuggestion } from '@/lib/ai/suggestion'

export const AI_MODEL = 'claude-opus-5-5'

/**
 * Images we will hand to the model, keyed by the format sharp actually found in the bytes.
 * Deliberately the same three formats verifyImage allows, so the two cannot drift apart.
 */
const MEDIA_TYPE_BY_FORMAT = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const
export type ImageMediaType = (typeof MEDIA_TYPE_BY_FORMAT)[keyof typeof MEDIA_TYPE_BY_FORMAT]

export const isAiConfigured = () => !!process.env.ANTHROPIC_API_KEY

let client: Anthropic | null = null
function anthropic(): Anthropic {
  if (!client) client = new Anthropic()
  return client
}

/** The media type for a format verifyImage reported, or null if we cannot send it. */
export function mediaTypeForFormat(format: string): ImageMediaType | null {
  return MEDIA_TYPE_BY_FORMAT[format as keyof typeof MEDIA_TYPE_BY_FORMAT] ?? null
}

const categoryList = CATEGORIES.map((c) => `- ${c.slug}: ${c.name}`).join('\n')
const conditionList = PRODUCT_CONDITIONS.map((c) => `- ${c.value}: ${c.label}`).join('\n')

/**
 * The instructions. Stable byte-for-byte so the prefix caches; the photo arrives after it.
 *
 * The honesty rules are not decoration. A listing that promises a charger that is not in the photo
 * becomes a dispute three days later, and the seller pays for it — so the model is told, in as many
 * words, to describe only what it can see.
 */
const SYSTEM = `You help people in Nepal list second-hand items on StudySwaps, a second-hand marketplace. A seller has just uploaded a photo of the item they want to sell. Fill in the listing details for them from that photo.

Categories, by slug:
${categoryList}

Conditions, from best to worst:
${conditionList}

Rules:
- Describe only what is visible in the photo. Never invent a charger, cable, box, receipt, manual or accessory you cannot see.
- Give the brand and model only if you can actually read them in the photo. If you cannot, return an empty string. A guessed brand is worse than none — the buyer will hold the seller to it.
- Judge the condition from visible wear alone. Be fair rather than generous: a visible scratch means GOOD, not LIKE_NEW.
- Mention visible damage, wear or missing parts in the description. An honest listing sells; a flattering one becomes a dispute.
- Write plainly, in the voice of someone selling their own thing. No marketing language, no exclamation marks, no emoji, no price.
- For books, the title should carry the book's name, author and edition where legible, because that is what buyers search.
- weight_kg is the packed weight the courier will charge for, in kilograms. Estimate it generously: a textbook is around 1 kg, a laptop with its charger around 2.5 kg, a desk fan around 3 kg, a bicycle around 15 kg, a mattress around 8 kg.
- If the photo is blurry, is a screenshot, shows a person, shows several unrelated items, or shows something you cannot identify, set recognised to false and leave the other text fields empty.

Write for the seller, not about them: the description is text they will publish as their own.`

export interface SuggestOutcome {
  suggestion: ListingSuggestion | null
  /** Why we have nothing, in words the seller can act on. Null when `suggestion` is set. */
  error: string | null
}

/**
 * Asks Claude to read one photo.
 *
 * Never throws for a model-side problem: the listing form is a six-step flow a seller is halfway
 * through, and an API hiccup must degrade to "type it yourself", not to a broken page. The caller
 * logs; the seller sees one calm line.
 */
export async function suggestFromPhoto(
  image: { base64: string; mediaType: ImageMediaType },
): Promise<SuggestOutcome> {
  if (!isAiConfigured()) return { suggestion: null, error: 'Photo auto-fill is not switched on yet.' }

  try {
    const response = await anthropic().beta.messages.create({
      model: AI_MODEL,
      max_tokens: 2048,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: suggestionJsonSchema } },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } },
            { type: 'text', text: 'Fill in the listing details for this item.' },
          ],
        },
      ],
    })

    // A classifier can decline even after fallbacks have been tried. Nothing to parse if so.
    if (response.stop_reason === 'refusal') {
      return { suggestion: null, error: 'We could not read that photo. Please fill the details in yourself.' }
    }
    if (response.stop_reason === 'max_tokens') {
      return { suggestion: null, error: 'That took longer than expected. Please fill the details in yourself.' }
    }

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return { suggestion: null, error: 'We could not read that photo. Please fill the details in yourself.' }
    }

    const suggestion = coerceSuggestion(raw)
    if (!suggestion || !suggestion.recognised) {
      return {
        suggestion: null,
        error: suggestion?.note || 'We could not tell what this is from the photo — please fill the details in yourself.',
      }
    }
    return { suggestion, error: null }
  } catch (err) {
    // Typed, most specific first, so a rate limit reads differently from a bad key in the logs.
    if (err instanceof Anthropic.AuthenticationError) {
      console.error('[ai] ANTHROPIC_API_KEY is missing or rejected')
      return { suggestion: null, error: 'Photo auto-fill is unavailable right now.' }
    }
    if (err instanceof Anthropic.RateLimitError) {
      return { suggestion: null, error: 'Auto-fill is busy. Try again in a moment, or just type the details.' }
    }
    if (err instanceof Anthropic.APIError) {
      console.error(`[ai] listing suggestion failed (${err.status}):`, err.message)
      return { suggestion: null, error: 'Auto-fill could not run. Please fill the details in yourself.' }
    }
    console.error('[ai] listing suggestion failed:', err)
    return { suggestion: null, error: 'Auto-fill could not run. Please fill the details in yourself.' }
  }
}
