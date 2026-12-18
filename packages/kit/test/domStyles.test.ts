// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { frameworkStyleDeclarations } from './domStyles.ts'

it('applies nested section selectors without applying the row box twice', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  const section = document.createElement('section')
  section.innerHTML = `
    <div data-satin-section-item>Plain item</div>
    <div data-satin-section-item><button data-satin-row="true">Row</button></div>
  `
  document.head.append(style)
  document.body.append(section)
  try {
    const [item, wrapper] = Array.from(section.children)
    expect(getComputedStyle(item!).display).toBe('flex')
    expect(getComputedStyle(item!).paddingBlock).toBe('14px 14px')
    expect(getComputedStyle(wrapper!).display).toBe('block')
    expect(getComputedStyle(wrapper!.firstElementChild!).minHeight).toBe('52px')
  } finally {
    section.remove()
    style.remove()
  }
})
