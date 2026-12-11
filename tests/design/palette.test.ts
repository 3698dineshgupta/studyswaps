import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import config from '../../tailwind.config'

/**
 * Every brand-palette class in the codebase must name a step that exists.
 *
 * A Tailwind class naming a step the config does not define is not an error anywhere — it compiles,
 * it ships, and the element simply renders with no colour. This repo collected three of them: two
 * from a config that replaced Tailwind's own `lime` scale, and one from sweeping the palette with
 * substring rules, where `bg-green-500` matched the PREFIX of a `bg-green-50` rule and the result
 * then matched the prefix of another, landing on a plausible-looking class that painted nothing.
 *
 * This test reads the real config, so adding a step makes it pass without touching the test.
 */

const BRAND = ['violet', 'azure', 'sun', 'grass', 'ink', 'paper', 'canvas', 'sage', 'ember'] as const

const UTILITIES = [
  'bg', 'text', 'border', 'ring', 'from', 'to', 'via', 'fill', 'stroke',
  'divide', 'outline', 'decoration', 'shadow', 'accent', 'caret', 'placeholder',
].join('|')

/** Steps the config actually defines for each family; '' means the family's DEFAULT. */
function definedSteps(): Record<string, Set<string>> {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const colors = (config.theme?.extend as any)?.colors ?? {}
  const out: Record<string, Set<string>> = {}
  for (const family of BRAND) {
    const value = colors[family]
    if (value === undefined) continue
    if (typeof value === 'string') {
      out[family] = new Set([''])
      continue
    }
    out[family] = new Set(Object.keys(value).map((k) => (k === 'DEFAULT' ? '' : k)))
  }
  return out
}

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sourceFiles(full, found)
    else if (/\.(tsx?|css)$/.test(entry)) found.push(full)
  }
  return found
}

describe('brand palette classes', () => {
  const steps = definedSteps()
  const files = sourceFiles(join(__dirname, '..', '..', 'src'))

  it('defines every family this test knows about', () => {
    // If a family is renamed in the config, fail loudly rather than silently checking nothing.
    for (const family of BRAND) expect(steps[family]).toBeDefined()
  })

  it('names only steps the config defines', () => {
    const pattern = new RegExp(`\\b(?:${UTILITIES})-(${BRAND.join('|')})(?:-([a-z0-9]+))?`, 'g')
    const dead: string[] = []

    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(pattern)) {
        const [token, family, step = ''] = match
        if (!steps[family].has(step)) {
          dead.push(`${token} in ${file.replace(/.*[\\/]src[\\/]/, 'src/')}`)
        }
      }
    }

    // Reported in full: a class that paints nothing is invisible in review and in the browser.
    expect(dead).toEqual([])
  })

  it('keeps the roles the design system depends on', () => {
    // Violet carries the brand and every interactive state, so it needs a light tint, a mid fill
    // and a deep surface — otherwise components start inventing their own.
    for (const step of ['', '50', '100', '600', '900']) expect(steps.violet.has(step)).toBe(true)
    // Sun needs a dark label colour: yellow cannot reach AA with white or grey text on it.
    expect(steps.sun.has('ink')).toBe(true)
    // Money has its own colour so a price never has to compete with a promotion.
    expect(steps.grass.has('')).toBe(true)
  })

  it('leaves no trace of the previous green palette', () => {
    const stale = /\b(?:bg|text|border|ring|from|to|via|fill|stroke|shadow)-(?:jade|forest|lime)\b/
    const offenders = files.filter((f) => stale.test(readFileSync(f, 'utf8')))
    expect(offenders.map((f) => f.replace(/.*[\\/]src[\\/]/, 'src/'))).toEqual([])
  })
})
