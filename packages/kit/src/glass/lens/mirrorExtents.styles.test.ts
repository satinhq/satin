import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { ANCESTOR_PAINT_PROPERTIES, ANCESTOR_TRANSITION_FLAGS } from './mirrorExtents.ts'

// mirrorExtents.ts keeps a list's recorded extents when `data-satin-scroll-indicator-owned`
// changes (SELF_STYLED_FLAGS), because its rules style only the flagged element's own scrollbar.
// A rule that reaches a descendant or a ::before/::after, or sets anything else, breaks that.
it('styles only the flagged element’s own scrollbar from data-satin-scroll-indicator-owned', () => {
  const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  )
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selectors, body]) => ({ selectors: selectors!.trim(), body: body!.trim() }))
    .filter(rule => rule.selectors.includes('scroll-indicator-owned'))
  expect(rules.length).toBeGreaterThan(0)
  for (const rule of rules) {
    for (const selector of rule.selectors.split(',').map(part => part.trim())) {
      if (!selector.includes('scroll-indicator-owned')) continue
      // Nothing may follow the flag except the element's own scrollbar pseudo-element.
      const after = selector.slice(selector.indexOf(']', selector.indexOf('scroll-indicator-owned')) + 1)
      expect(['', '::-webkit-scrollbar'], selector).toContain(after)
      const declarations = rule.body
        .split(';')
        .map(declaration => declaration.trim())
        .filter(Boolean)
        .map(declaration => declaration.replace(/\s+/g, ' '))
      expect(
        declarations,
        selector,
      ).toEqual(after === '' ? ['scrollbar-width: none'] : ['display: none'])
    }
  }
})

const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors!.trim().replace(/\s+/g, ' '),
  declarations: body!
    .split(';')
    .map(declaration => declaration.trim().replace(/\s+/g, ' '))
    .filter(Boolean),
}))

// A tracker keeps its extents when one of these flags changes on an ancestor of its host: their
// rules may only composite, hide or move a whole layer, or show the flagged element's own scroll
// indicator track (absolutely positioned, outside any host), never move anything inside it.
it.each(ANCESTOR_TRANSITION_FLAGS)('styles nothing inside a host from the ancestor flag %s', flag => {
  const flagged = rules.filter(rule => new RegExp(`\\[${flag}[=\\]]`).test(rule.selectors))
  for (const rule of flagged) {
    if (flag === 'data-satin-menu-shown') {
      // Only shows or hides the web view touch catchers (their base rule is checked below).
      for (const selector of rule.selectors.split(',').map(part => part.trim()))
        expect(selector.endsWith('[data-satin-webview-catcher]'), selector).toBe(true)
      for (const declaration of rule.declarations)
        expect(declaration.slice(0, declaration.indexOf(':')).trim(), `${rule.selectors} { ${declaration} }`).toBe(
          'display',
        )
      continue
    }
    if (flag === 'data-satin-scroll-indicator-owner') {
      for (const selector of rule.selectors.split(',').map(part => part.trim()))
        expect(selector.slice(selector.indexOf(']') + 1).trim(), selector).toBe(
          "> [data-satin-scroll-indicator-track='true']",
        )
      continue
    }
    for (const declaration of rule.declarations)
      expect(['will-change', 'pointer-events', 'visibility', 'transform'], `${rule.selectors} { ${declaration} }`).toContain(
        declaration.slice(0, declaration.indexOf(':')).trim(),
      )
  }
})

it('keeps the web view touch catchers out of flow and unpainted', () => {
  const base = rules.filter(rule => rule.selectors === '[data-satin-webview-catcher]')
  expect(base.length).toBeGreaterThan(0)
  for (const rule of base) {
    const names = rule.declarations.map(declaration => declaration.slice(0, declaration.indexOf(':')).trim())
    const position = rule.declarations.find(declaration => declaration.startsWith('position:'))
    expect(position, rule.selectors).toMatch(/^position: (absolute|fixed)$/)
    for (const painted of ['background', 'background-color', 'background-image', 'border', 'box-shadow', 'outline', 'content'])
      expect(names.some(name => name === painted || name.startsWith(`${painted}-`)), `${rule.selectors}: ${painted}`).toBe(false)
  }
})

it('positions the scroll indicator track absolutely', () => {
  const track = rules.find(rule => rule.selectors === "[data-satin-scroll-indicator-track='true']")
  expect(track?.declarations).toContain('position: absolute')
})

// Custom properties a tracker ignores on an ancestor: each is used only by the property named.
it.each([
  ['--satin-status-band', 'background-color'],
  ['--satin-row-compositor-touch-action', 'touch-action'],
])('uses %s only for %s', (custom, property) => {
  expect(ANCESTOR_PAINT_PROPERTIES).toContain(custom)
  const uses = rules.flatMap(rule =>
    rule.declarations.filter(declaration => new RegExp(`var\\(${custom}[,)\\s]`).test(declaration)),
  )
  expect(uses.length).toBeGreaterThan(0)
  for (const declaration of uses) expect(declaration.startsWith(`${property}:`), declaration).toBe(true)
})
