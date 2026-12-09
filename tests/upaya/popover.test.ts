/**
 * Motion presets must be passed as `variants`, never spread as props.
 *
 * The area picker showed no suggestions at all for days. The API was correct, the ranking was
 * correct, the component fetched and set state correctly — and the list was invisible, because it
 * was written as:
 *
 *     <motion.ul {...popover}>
 *
 * `popover` is a Variants object, `{ hidden, show }`. Spreading it puts `hidden={{...}}` on the
 * element. `hidden` is a real HTML attribute, a non-empty object is truthy, so the browser applied
 * display:none to a perfectly good list. Nothing threw and nothing logged.
 *
 * Every variants preset in lib/motion has this landmine, because they all use the `hidden` key. This
 * test fails if any of them is ever spread again.
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const SRC = join(process.cwd(), 'src')

/** Presets in lib/motion that are Variants objects keyed by `hidden` — the dangerous ones. */
const VARIANTS_PRESETS = ['popover', 'fadeUp', 'stagger']

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(tsx|ts)$/.test(entry)) out.push(full)
  }
  return out
}

describe('motion variants presets', () => {
  const files = walk(SRC)

  it('finds source files to check', () => {
    expect(files.length).toBeGreaterThan(50)
  })

  it('is never spread as props, which would set the HTML hidden attribute', () => {
    const offenders: string[] = []

    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      for (const preset of VARIANTS_PRESETS) {
        // `{...popover}` — the exact mistake. `variants={popover}` is the correct form and is ignored.
        if (new RegExp(`\\{\\s*\\.\\.\\.\\s*${preset}\\s*\\}`).test(source)) {
          offenders.push(`${file.replace(SRC, 'src')} spreads {...${preset}}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })

  it('still describes popover with a hidden key, so the rule stays necessary', () => {
    // If the preset is ever renamed away from `hidden`, this test's reason for existing changes.
    const motion = readFileSync(join(SRC, 'lib', 'motion.ts'), 'utf8')
    expect(motion).toMatch(/popover[\s\S]{0,120}hidden:/)
  })
})
