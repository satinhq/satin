// @vitest-environment happy-dom
import { frameworkStyleDeclarations } from '../../../test/domStyles.ts'
import { expect, it } from 'vitest'
import { glyphBaseline } from '../webgpu/minimize.ts'
import { DOCK_BORDER_PX } from '../tabBarModel.ts'

it('places landscape icons beside their labels within the dock height', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  const dock = document.createElement('div')
  dock.dataset.satinTabLayout = 'compact'
  const items = document.createElement('div')
  items.className = 'satin-lens-tab-items'
  const item = document.createElement('button')
  item.className = 'satin-lens-tab-item'
  const label = document.createElement('small')
  label.textContent = 'Library'
  item.append(label)
  items.append(item)
  dock.append(items)
  document.head.append(style)
  document.body.append(dock)
  try {
    expect(getComputedStyle(items).height).toBe('36px')
    expect(getComputedStyle(item).display).toBe('flex')
    expect(getComputedStyle(item).transform).toBe('none')
    expect(getComputedStyle(label).fontSize).toBe('12px')
  } finally {
    dock.remove()
    style.remove()
  }
})

it('starts a minimize from where the stylesheet rests each bar’s tab ink', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  const restY = (attributes: Record<string, string>) => {
    const items = document.createElement('div')
    items.className = 'satin-lens-tab-items'
    for (const [name, value] of Object.entries(attributes)) items.setAttribute(name, value)
    const item = document.createElement('button')
    item.className = 'satin-lens-tab-item'
    items.append(item)
    document.body.append(items)
    const transform = getComputedStyle(item).transform
    items.remove()
    return Number(/translateY\(([-\d.]+)px\)/.exec(transform)?.[1] ?? NaN)
  }
  // The measured phone bars sit their ink 1 pt above other bars with custom icons.
  expect(restY({ 'data-satin-custom-icons': 'true', 'data-satin-tab-phone': 'true' })).toBe(
    glyphBaseline(false, true, true),
  )
  expect(restY({ 'data-satin-custom-icons': 'true' })).toBe(glyphBaseline(false, true, false))
  expect(restY({})).toBe(glyphBaseline(false, false, false))
  expect(glyphBaseline(false, true, true)).toBeLessThan(glyphBaseline(false, true, false))
  style.remove()
})

it('puts a phone bar\'s tab row on the bar\'s outer edge, where the lens measures from', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  const dock = document.createElement('div')
  dock.className = 'satin-lens-glass-chrome satin-lens-glass-chrome--dock'
  document.body.append(dock)
  try {
    // The row's -DOCK_BORDER_PX offset cancels the border the dock draws its content inside.
    expect(getComputedStyle(dock).borderLeftWidth).toBe(`${DOCK_BORDER_PX}px`)
  } finally {
    dock.remove()
    style.remove()
  }
})
