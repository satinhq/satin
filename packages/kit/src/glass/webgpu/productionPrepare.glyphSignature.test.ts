// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { RuntimeGeometry, RuntimeOptions, SurfaceRenderSpec } from '../../../../glass/dist/renderSpecs.js'
import { glyphSignature } from './productionPrepare.ts'

// The ink capture draws every box of a tab that has a background (foreground.ts): a dot badge is
// such a box and has no text. The signature that decides whether ink is captured again, or an
// image the renderer keeps is installed again, must see it.

function dock(badge?: 'dot' | 'number') {
  const element = document.createElement('div')
  for (const label of ['Inbox', 'Settings']) {
    const tab = document.createElement('button')
    tab.setAttribute('role', 'tab')
    const text = document.createElement('span')
    text.textContent = label
    tab.append(text)
    if (label === 'Inbox' && badge) {
      const mark = document.createElement('span')
      mark.setAttribute('data-satin-tab-badge', badge)
      mark.style.backgroundColor = 'rgb(255, 59, 48)'
      mark.style.borderRadius = '9px'
      if (badge === 'number') mark.textContent = '3'
      tab.append(mark)
    }
    element.append(tab)
  }
  document.body.replaceChildren(element)
  return element
}
const signature = (element: HTMLElement) =>
  glyphSignature(
    {
      id: 'dock',
      sampleWidth: 526,
      sampleHeight: 318,
      sampleInsetX: 64,
      sampleInsetY: 128,
      shape: { first: { centerX: 0, centerY: 0, halfWidth: 0, halfHeight: 0 } },
    } as unknown as SurfaceRenderSpec,
    {
      chrome: { dock: element },
      menu: { trigger: element },
    } as unknown as RuntimeOptions['elements'],
    'light',
    3,
    { width: 440, height: 956, tabBarCentres: [110, 330] } as unknown as RuntimeGeometry,
  )

it('a dot badge that appears or goes is other ink', () => {
  const plain = signature(dock())
  const dotted = signature(dock('dot'))
  expect(dotted).not.toBe(plain)
  // The same bar again is the same ink (it can be installed again from the kept image).
  expect(signature(dock('dot'))).toBe(dotted)
  expect(signature(dock())).toBe(plain)
})

it('a badge that changes colour, and a dot that becomes a number, are other ink', () => {
  const bar = dock('dot')
  const dotted = signature(bar)
  bar.querySelector<HTMLElement>('[data-satin-tab-badge]')!.style.backgroundColor =
    'rgb(0, 122, 255)'
  expect(signature(bar)).not.toBe(dotted)
  expect(signature(dock('number'))).not.toBe(dotted)
})

it('ignores unselected style.color churn on dock tabs when --tab-selected-* is set, and rounds sub-LSB rgb() jitter', () => {
  const bar = dock()
  const tabs = [...bar.querySelectorAll<HTMLElement>('[role="tab"]')]
  for (const tab of tabs) {
    tab.style.setProperty('--tab-selected-icon', 'rgb(250.100 45.200 72.300)')
    tab.style.setProperty('--tab-selected-label', 'rgb(250.100 45.200 72.300)')
    tab.style.color = 'rgb(193.100 193.100 193.100)'
  }
  const baseline = signature(bar)
  // Unselected style.color changes (as backdrop luminance shifts under a tinted dock): identical ink.
  tabs[0]!.style.color = 'rgb(220.400 220.400 220.400)'
  expect(signature(bar)).toBe(baseline)
  // Sub-LSB fractional rgb() jitter on --tab-selected-* rounds to the same 8-bit integer channel.
  tabs[0]!.style.setProperty('--tab-selected-icon', 'rgb(250.400 44.800 71.700)')
  tabs[0]!.style.setProperty('--tab-selected-label', 'rgb(250.400 44.800 71.700)')
  expect(signature(bar)).toBe(baseline)
  // A real >=1 RGB step change on --tab-selected-* invalidates the signature.
  tabs[0]!.style.setProperty('--tab-selected-icon', 'rgb(248.000 45.000 72.000)')
  expect(signature(bar)).not.toBe(baseline)
})
