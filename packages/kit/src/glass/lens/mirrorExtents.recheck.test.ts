// @vitest-environment happy-dom
// Re-check findings on the exact (navigation band) scan: each case draws a node inside the band in
// a whole-tree scan; the bounded exact scan must draw it too.
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { measureMirrorLayout } from './Scene.tsx'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const drawnIn = (
  nodes: readonly { y: number; height: number; id: string; color?: string }[],
  band: { top: number; bottom: number },
) =>
  nodes
    .filter(node => !(node.y + node.height < band.top - 64 || node.y > band.bottom + 64))
    .map(({ id: _id, ...node }) => node)

function stylesheet(css: string) {
  const sheet = document.createElement('style')
  sheet.textContent = css
  document.head.append(sheet)
  onTestFinished(() => sheet.remove())
  return sheet
}

/** 20 rows of 40 pt every 100 pt; `owner` gets the class and a mocked ::before that paints at
 * `paintTop` relative to its own top (what the browser computes from the case's CSS). */
function rows(ownerIndex: number, paintTop: number, paintHeight = 40) {
  const host = document.createElement('div')
  host.style.overflowY = 'auto'
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800)
  const list = Array.from({ length: 20 }, (_, index) => {
    const row = document.createElement('div')
    row.style.backgroundColor = 'rgb(255, 255, 255)'
    row.getBoundingClientRect = () => new DOMRect(0, index * 100 - host.scrollTop, 400, 40)
    host.append(row)
    return row
  })
  const owner = list[ownerIndex]!
  owner.className = 'owner'
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
    element === owner && pseudo === '::before'
      ? ({
          content: '""',
          display: 'block',
          position: 'absolute',
          backgroundColor: 'rgb(255, 0, 0)',
          height: `${paintHeight}px`,
          width: '400px',
          left: '0px',
          right: 'auto',
          top: `${paintTop}px`,
          bottom: 'auto',
          borderRadius: '0px',
        } as CSSStyleDeclaration)
      : computed(element, pseudo),
  )
  return { host, owner }
}

function expectSameInBand(host: HTMLElement, band: { top: number; bottom: number }) {
  const whole = measureMirrorLayout(host, 'root', true, 'viewport')!
  expect(drawnIn(whole.nodes, band).some(node => node.color === 'rgb(255, 0, 0)')).toBe(true)
  const bounded = measureMirrorLayout(host, 'root', true, 'viewport', band, true)!
  expect(drawnIn(bounded.nodes, band)).toEqual(drawnIn(whole.nodes, band))
}

it('3a: a pseudo-element offset by a custom property set on the row', () => {
  stylesheet('.owner::before { content: ""; position: absolute; top: var(--lift) }')
  const { host, owner } = rows(5, -450)
  owner.style.setProperty('--lift', '-450px')
  expectSameInBand(host, { top: 0, bottom: 120 })
})

it('3b: a pseudo-element offset by a logical property', () => {
  stylesheet('.owner::before { content: ""; position: absolute; inset-block-start: -450px }')
  const { host } = rows(5, -450)
  expectSameInBand(host, { top: 0, bottom: 120 })
})

it('3c: a pseudo-element positioned by two rules that are each within the slack', () => {
  stylesheet('.owner::before { content: ""; position: absolute; top: 120px } .owner::before { height: 120px }')
  // Owner at y = 760 (row 7.6 → use row 8 at 800 with the band reaching it through the paint).
  const { host } = rows(8, 120, 120)
  expectSameInBand(host, { top: 980, bottom: 1100 })
})

it('4: a style sheet replaced by another with the same number of rules', () => {
  const first = stylesheet('.unrelated::before { content: ""; position: absolute }')
  const { host } = rows(5, -450)
  const band = { top: 0, bottom: 120 }
  measureMirrorLayout(host, 'root', true, 'viewport', band, true)
  first.remove()
  stylesheet('.owner::before { content: ""; position: absolute; top: -450px }')
  expectSameInBand(host, band)
})

it('5: an inline position decided by a custom property', () => {
  const host = document.createElement('div')
  host.style.overflowY = 'auto'
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800)
  const wrapper = document.createElement('div')
  wrapper.getBoundingClientRect = () => new DOMRect(0, 0 - host.scrollTop, 400, 40)
  const pinned = document.createElement('div')
  pinned.setAttribute('style', 'position: var(--pin); background-color: rgb(0, 0, 255)')
  pinned.style.setProperty('--pin', 'fixed')
  pinned.getBoundingClientRect = () => new DOMRect(0, 0, 400, 30)
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo)
    return element === pinned && !pseudo
      ? (new Proxy(style, { get: (target, key) => (key === 'position' ? 'fixed' : Reflect.get(target, key)) }) as CSSStyleDeclaration)
      : style
  })
  wrapper.append(pinned)
  host.append(wrapper)
  for (let index = 1; index < 40; index++) {
    const row = document.createElement('div')
    row.style.backgroundColor = 'rgb(255, 255, 255)'
    row.getBoundingClientRect = () => new DOMRect(0, index * 100 - host.scrollTop, 400, 40)
    host.append(row)
  }
  measureMirrorLayout(host, 'root', true, 'viewport', { top: 0, bottom: 120 }, true)
  host.scrollTop = 1000
  const band = { top: 1000, bottom: 1120 }
  const whole = measureMirrorLayout(host, 'root', true, 'viewport')!
  const bounded = measureMirrorLayout(host, 'root', true, 'viewport', band, true)!
  expect(drawnIn(bounded.nodes, band)).toEqual(drawnIn(whole.nodes, band))
})

it.each([
  ['a universal owner (no key)', '.host-wrap > *::before'],
  ['an :is() owner (no top-level key)', ':is(.owner, .other)::before'],
  ['a keyed owner with :has()', 'div.owner:not(:has(span))::before'],
])('measures a pseudo-element from %s', (_name, selector) => {
  stylesheet(`${selector} { content: ""; position: absolute; top: -450px }`)
  const { host } = rows(5, -450)
  host.classList.add('host-wrap')
  const band = { top: 0, bottom: 120 }
  // Warm the extents, then measure again: the candidate must still not be skipped.
  measureMirrorLayout(host, 'root', true, 'viewport', band, true)
  expectSameInBand(host, band)
})

it('measures a pseudo-element from a rule inserted into an existing sheet', async () => {
  const sheet = stylesheet('.unrelated::before { content: ""; position: absolute }')
  const { host } = rows(5, -450)
  const band = { top: 0, bottom: 120 }
  measureMirrorLayout(host, 'root', true, 'viewport', band, true)
  // In place, as CSS-in-JS libraries do: no DOM change, the sheet's rule count grows.
  sheet.sheet!.insertRule('.owner::before { content: ""; position: absolute; top: -450px }', 1)
  // Sheets are counted once per task (a measure pass): the next pass is a later one.
  await Promise.resolve()
  expectSameInBand(host, band)
})

it('treats a marked rule with an inline inset as a candidate under a vertical writing mode', () => {
  stylesheet(`
    .vertical { writing-mode: vertical-rl }
    .owner::before {
      --satin-mirror-paint: contained; content: ""; position: absolute;
      bottom: 0; height: 1px; inset-inline-start: max(0px, 450px)
    }`)
  const { host } = rows(5, -450)
  expectSameInBand(host, { top: 0, bottom: 120 })
})

/** 20 rows of 40 pt every 100 pt in a wrapped host. Row 5 holds a red child that sits on it, or at
 * y = 40 while `lifted()` holds (a transform a rule from outside the host would give it): the row
 * itself does not move. */
function movedFromOutside(lifted: () => boolean) {
  const wrapper = document.createElement('div')
  const host = document.createElement('div')
  host.style.overflowY = 'auto'
  wrapper.append(host)
  document.body.append(wrapper)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800)
  for (let index = 0; index < 20; index++) {
    const row = document.createElement('div')
    row.style.backgroundColor = 'rgb(255, 255, 255)'
    row.getBoundingClientRect = () => new DOMRect(0, index * 100 - host.scrollTop, 400, 40)
    if (index === 5) {
      const child = document.createElement('div')
      child.style.backgroundColor = 'rgb(255, 0, 0)'
      child.getBoundingClientRect = () => new DOMRect(0, (lifted() ? 40 : 500) - host.scrollTop, 400, 40)
      row.append(child)
    }
    host.append(row)
  }
  return { host, wrapper }
}

/** The bounded scan first (on the extents recorded before), then the whole one. */
function expectBoundedFirst(host: HTMLElement, band: { top: number; bottom: number }) {
  const bounded = measureMirrorLayout(host, 'root', true, 'viewport', band, true)!
  const whole = measureMirrorLayout(host, 'root', true, 'viewport')!
  expect(drawnIn(whole.nodes, band).some(node => node.color === 'rgb(255, 0, 0)')).toBe(true)
  expect(drawnIn(bounded.nodes, band)).toEqual(drawnIn(whole.nodes, band))
}

it('measures again after an ancestor class moves what is inside a row', () => {
  const { host, wrapper } = movedFromOutside(() => wrapper.classList.contains('lifted'))
  const band = { top: 0, bottom: 120 }
  measureMirrorLayout(host, 'root', true, 'viewport', band, true)
  wrapper.classList.add('lifted')
  expectBoundedFirst(host, band)
})

it('measures again after the viewport resizes', () => {
  let height = 800
  const own = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => height })
  onTestFinished(() => {
    if (own) Object.defineProperty(window, 'innerHeight', own)
    else delete (window as { innerHeight?: number }).innerHeight
  })
  const { host } = movedFromOutside(() => height > 900)
  const band = { top: 0, bottom: 120 }
  measureMirrorLayout(host, 'root', true, 'viewport', band, true)
  height = 1000
  expectBoundedFirst(host, band)
})
