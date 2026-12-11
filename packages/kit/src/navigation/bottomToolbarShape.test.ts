// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { frameworkStyleDeclarations } from '../../test/domStyles.ts'

afterEach(() => {
  document.head.replaceChildren()
  document.body.replaceChildren()
})

/** Resolves the `calc(var(--x, fallback) - n)` / `var(--x, fallback)` lengths these rules use. */
function points(value: string, variables: Record<string, number>): number {
  const text = value.trim()
  const variable = /^var\((--[\w-]+)(?:,\s*([\d.]+)px)?\)$/.exec(text)
  if (variable) return variables[variable[1]!] ?? Number(variable[2])
  const difference = /^calc\((var\([^)]*\)|[\d.]+px)\s*-\s*([\d.]+)px\)$/.exec(text)
  if (difference) return points(difference[1]!, variables) - Number(difference[2])
  const length = /^([\d.]+)px$/.exec(text)
  if (length) return Number(length[1])
  throw Error(`Unresolved length: ${value}`)
}

/** The value the framework stylesheet declares for `property` on `element`: the last matching
 * top-level rule in source order (the DOM emulator does not compute custom properties or
 * `var()`, and media-dependent rules are not the default). */
function declared(element: Element, property: string) {
  let value = ''
  const source = frameworkStyleDeclarations().replace(/\/\*[\s\S]*?\*\//g, '')
  for (const [, selector, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declaration = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(body!)
    if (!declaration) continue
    const matches = selector!
      .split(/,(?![^(]*\))/)
      .map(part => part.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim())
      .some(part => {
        try {
          return element.matches(part)
        } catch {
          return false
        }
      })
    if (matches) value = declaration[1]!.trim()
  }
  return value
}

/** A bottom bar with a three-symbol group, a spacer and a lone symbol after it. */
function bar() {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  const slot = document.createElement('div')
  slot.setAttribute('data-satin-navigation-toolbar-slot', 'bottom')
  const item = (symbol: boolean) => {
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-satin-toolbar-item', symbol ? 'item' : 'spacer')
    const button = document.createElement('button')
    button.setAttribute('data-satin-toolbar-button', '')
    button.setAttribute('data-satin-icon-only', '')
    if (symbol) wrapper.append(button)
    slot.append(wrapper)
    return { wrapper, button }
  }
  const group = [item(true), item(true), item(true)]
  item(false)
  const lone = item(true)
  document.body.append(slot)
  return { group, lone }
}

it.each([44, 48])(
  'draws a %s pt bar’s lone symbol as a circle as tall as the group capsule',
  height => {
    const { group, lone } = bar()
    const variables = { '--satin-bottom-toolbar-height': height }
    const pad = points(
      declared(group[1]!.wrapper, '--satin-toolbar-member-pad'),
      variables,
    )
    const memberHeight = points(
      declared(group[1]!.wrapper, '--satin-toolbar-member-height'),
      variables,
    )
    // The capsule around the group: its members plus the padding above and below.
    expect(memberHeight + 2 * pad).toBe(height)
    expect(points(declared(lone.button, 'width'), variables)).toBe(height)
    expect(points(declared(lone.button, 'height'), variables)).toBe(height)
    // The lone item is not stretched to a taller neighbour's height. Its wrapper lays out
    // nothing (display: contents), so the alignment is on the button, the actual flex item.
    expect(declared(lone.wrapper, 'display')).toBe('contents')
    expect(declared(lone.button, 'align-self')).toBe('center')
  },
)
