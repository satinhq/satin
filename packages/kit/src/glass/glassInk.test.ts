import { frameworkStyleDeclarations } from '../../test/domStyles.ts'
import { expect, it } from 'vitest'

// While GPU glass presents, the glass appearance can trail the page's by up to 0.75 s
// (appearanceStore.ts). Anything drawn on glass must take its colours from the glass appearance:
// a value resolved from the page's appearance shows dark ink on dark glass, or light on light.
const css = frameworkStyleDeclarations().replace(/\/\*[\s\S]*?\*\//g, '')
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ')
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
  selector: normalize(match[1]!),
  body: match[2]!,
}))
const declared = (body: string) =>
  new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1]!, normalize(m[2]!)]))
const glassTokens = (mode: 'light' | 'dark') => {
  const rule = rules.find(r =>
    r.selector.startsWith(`:root[data-satin-glass-appearance='${mode}'] :is(`),
  )
  expect(rule, `${mode} glass token block`).toBeDefined()
  return { tokens: declared(rule!.body), selector: rule!.selector }
}

/** Elements that draw on glass, as their attribute names appear in selectors. */
const glassHosted = [
  'data-satin-navigation-chrome',
  'data-satin-navigation-toolbar-slot',
  'data-satin-entry-toolbar',
  'data-satin-toolbar-button',
  'data-satin-tab-bar',
  'data-satin-tab-item',
  'data-satin-tab-selection',
  'data-satin-glass-bar',
  'data-satin-glass-material',
  'data-satin-search-toolbar',
  'data-satin-general-menu',
  'data-satin-action-menu',
  'data-satin-action-section-header',
  'data-satin-navigation-subtitle',
  'data-satin-button-style=\'glass',
]

it('re-reads every page-keyed root colour token for the glass appearance on each glass host', () => {
  const pageDark = declared(
    rules
      .filter(r => r.selector === ":root[data-satin-appearance='dark']")
      .map(r => r.body)
      .join('\n'),
  )
  const pageLight = declared(
    rules
      .filter(r => r.selector === ':root')
      .map(r => r.body)
      .join('\n'),
  )
  const dark = glassTokens('dark')
  const light = glassTokens('light')
  expect(pageDark.size).toBeGreaterThan(30)
  for (const [token, value] of pageDark) {
    expect(dark.tokens.get(token), `${token} on dark glass`).toBe(value)
    expect(light.tokens.has(token), `${token} on light glass`).toBe(true)
    if (pageLight.has(token)) expect(light.tokens.get(token), token).toBe(pageLight.get(token))
  }
  for (const host of [
    '[data-satin-navigation-chrome]',
    '[data-satin-navigation-toolbar-slot]',
    '[data-satin-tab-bar]',
    '[data-satin-search-toolbar]',
    '[data-satin-general-menu]',
    '[data-satin-action-menu]',
    "[data-satin-button-style='glass']",
  ])
    expect(dark.selector, host).toContain(host)
})

it('keys no rule for an element on glass on the page appearance', () => {
  const pageKeyed = rules.filter(r => r.selector.includes('data-satin-appearance='))
  const offenders = pageKeyed
    .filter(r => glassHosted.some(name => r.selector.includes(name)))
    .map(r => r.selector)
  expect(offenders).toEqual([])
})

it('resolves no colour on glass through a variable that only the page appearance sets', () => {
  // Variables that some page-keyed rule sets, minus those every glass host re-reads.
  const pageSet = new Set(
    rules
      .filter(r => r.selector.includes('data-satin-appearance='))
      .flatMap(r => [...declared(r.body).keys()]),
  )
  const reread = glassTokens('dark').tokens
  const misses: string[] = []
  for (const rule of rules) {
    if (!glassHosted.some(name => rule.selector.includes(name))) continue
    for (const [, property, value] of rule.body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
      if (!/color|background|fill|stroke|shadow|caret|border/.test(property!)) continue
      for (const [, variable] of value!.matchAll(/var\((--[\w-]+)/g))
        if (pageSet.has(variable!) && !reread.has(variable!))
          misses.push(`${rule.selector} { ${property}: ${normalize(value!)} }`)
    }
  }
  expect(misses).toEqual([])
})
