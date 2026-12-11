import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { provablyContained, selectorList } from './mirrorPaint.ts'

/** A rule's declarations as written, read as CSSStyleDeclaration does (last one wins). Values keep
 * their line breaks: WebKit returns a value holding a var() exactly as the stylesheet wrote it. */
function declarations(body: string) {
  const values = new Map<string, string>()
  for (const declaration of body.split(';')) {
    const at = declaration.indexOf(':')
    if (at < 0) continue
    values.set(declaration.slice(0, at).trim(), declaration.slice(at + 1).trim())
  }
  return { getPropertyValue: (name: string) => values.get(name) ?? '' } as CSSStyleDeclaration
}

const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors!.trim().replace(/\s+/g, ' '),
  body: body!,
}))

describe('--satin-mirror-paint: contained', () => {
  const marked = rules.filter(rule => /--satin-mirror-paint\s*:/.test(rule.body))
  it('is set only on pseudo-element rules that provably keep their paint inside the owner', () => {
    expect(marked.length).toBeGreaterThan(0)
    for (const rule of marked) {
      expect(rule.selectors.split(',').every(part => /::?(before|after)\b/.test(part)), rule.selectors).toBe(true)
      expect(declarations(rule.body).getPropertyValue('--satin-mirror-paint'), rule.selectors).toBe('contained')
      expect(provablyContained(declarations(rule.body)), rule.selectors).toBe(true)
    }
  })
  it('clamps every custom property a contained rule sizes or places itself with', () => {
    // A custom property can be set to anything on any element: inside a marked rule it must sit in
    // min(…, 100%) (a size) or max(0px, …) (an inline inset).
    const geometry =
      /^(top|bottom|inset(-block|-inline)?(-start|-end)?|(min-|max-)?(height|block-size|inline-size)|margin.*|translate|transform)$/
    for (const rule of marked)
      for (const declaration of rule.body.split(';')) {
        const value = declaration
          .slice(declaration.indexOf(':') + 1)
          .trim()
          .replace(/\s+/g, ' ')
          .replace(/\( /g, '(')
          .replace(/ \)/g, ')')
        const property = declaration.slice(0, declaration.indexOf(':')).trim()
        if (!value.includes('var(') || !geometry.test(property)) continue
        const parts = value.startsWith('max(') || value.startsWith('min(') ? [value] : value.split(' ')
        for (const part of parts.filter(part => part.includes('var(')))
          expect(/^min\(.+, ?100%\)$|^max\(0(px)?, ?.+\)$/.test(part), `${rule.selectors}: ${part}`).toBe(true)
      }
  })
  it.each([
    ['a negative offset', 'position: absolute; top: -1px; bottom: 0'],
    ['a logical block offset', 'position: absolute; inset-block-start: 0; bottom: 0'],
    ['a transform', 'position: absolute; inset: 0; transform: translateY(10px)'],
    ['a translate', 'position: absolute; inset: 0; translate: 0 4px'],
    ['a vertical margin', 'position: absolute; inset: 0; margin-top: -40px'],
    ['a fixed position', 'position: fixed; inset: 0'],
    ['a computed offset', 'position: absolute; top: calc(50% - 1px); height: 2px'],
    ['a size beyond a hairline', 'position: absolute; bottom: 0; height: 2px'],
    ['an unbounded custom size', 'position: absolute; bottom: 0; height: var(--tall)'],
    ['a custom size with a small fallback', 'position: absolute; bottom: 0; height: var(--satin-list-separator-height, 1px)'],
    ['a size clamped to a length', 'position: absolute; bottom: 0; height: min(var(--tall), 900px)'],
    ['a negative inline inset', 'position: absolute; bottom: 0; height: 1px; inset-inline-start: -20px'],
    ['an unclamped custom inline inset', 'position: absolute; bottom: 0; height: 1px; inset-inline: var(--lead) 0'],
    ['a font-relative offset', 'position: absolute; top: 1em; bottom: 0'],
    ['no vertical anchor', 'position: absolute; height: 1px'],
    ['a block size', 'position: absolute; inset: 0; block-size: 400px'],
  ])('is refused for %s', (_name, body) => {
    expect(provablyContained(declarations(body))).toBe(false)
  })
  it.each([
    ['an inset', 'position: absolute; inset: 8px 0'],
    ['top and bottom', 'position: absolute; top: 10px; bottom: 10px'],
    ['a top hairline', 'position: absolute; top: 0; height: 0.5px'],
    ['a size clamped to the owner', 'position: absolute; bottom: 0; height: min(var(--satin-list-separator-height, 1px), 100%)'],
    ['the clamp written the other way', 'position: absolute; top: 0; height: min(100%, var(--tall))'],
    [
      'inline insets clamped at zero',
      'position: absolute; bottom: 0; height: 1px; inset-inline: max(0px, var(--lead)) max(0px, var(--trail))',
    ],
  ])('is accepted for %s', (_name, body) => {
    expect(provablyContained(declarations(body))).toBe(true)
  })
  it('refuses any inline inset under a vertical writing mode, where it is a vertical offset', () => {
    const body = 'position: absolute; bottom: 0; height: 1px; inset-inline-start: max(0px, var(--lead))'
    expect(provablyContained(declarations(body), false)).toBe(false)
    expect(provablyContained(declarations('position: absolute; inset: 0'), false)).toBe(true)
  })
})

describe('selectorList', () => {
  it('does not split at an escaped comma', () => {
    expect(selectorList('.own\\,er::before')).toEqual(['.own\\,er::before'])
    expect(selectorList('.a::before, .b\\,c > d::after')).toEqual(['.a::before', '.b\\,c > d::after'])
  })
  it('does not split inside quotes, brackets or parentheses', () => {
    expect(selectorList('[title="a,b"]::before, :is(.c, .d)::after')).toEqual([
      '[title="a,b"]::before',
      ':is(.c, .d)::after',
    ])
  })
})

describe('values as WebKit returns them', () => {
  /** A style whose values are exactly the strings given, line breaks and all. */
  const raw = (values: Record<string, string>) =>
    ({ getPropertyValue: (name: string) => values[name] ?? '' }) as CSSStyleDeclaration
  it('proves the separator from the multi-line value WebKit returns for a var()', () => {
    // getPropertyValue on the separator rule, verbatim from the Catalyst host (WebKit keeps a
    // declaration that holds a var() exactly as written).
    const separator = raw({
      position: 'absolute',
      bottom: '0',
      'inset-inline-start':
        'max(\n    0px,\n    calc(var(--satin-row-separator-inset, 20px) + var(--satin-edit-leading-inset, 0px))\n  )',
      'inset-inline-end': 'max(0px, var(--satin-settings-separator-trailing, 20px))',
      height: 'min(var(--satin-list-separator-height, 1px), 100%)',
    })
    expect(provablyContained(separator)).toBe(true)
    expect(
      provablyContained(
        raw({ position: 'absolute', bottom: '0', height: 'min(\n  var(--tall),\n  100%\n)' }),
      ),
    ).toBe(true)
  })
})
