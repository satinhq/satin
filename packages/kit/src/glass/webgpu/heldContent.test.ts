// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { openModal } from '../../modal/lifecycle.ts'
import { ProductionGlassRuntime } from './production.ts'
import { deferredHeldContent } from './heldContent.ts'

afterEach(() => document.body.replaceChildren())

type Region = { element: HTMLElement; descriptor: { material: { treatment?: string } } }

/** A closing menu and a sheet it opened, held for its first glass, with the sheet's own material
 * registered (it samples the page below the sheet, never the sheet's content). */
function menuItemSheet() {
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'closing'
  const sheet = document.createElement('dialog')
  sheet.innerHTML =
    '<div data-satin-glass-layer></div><div data-satin-presentation-content><button></button></div>'
  sheet.setAttribute('data-satin-glass-hold', '1')
  document.body.append(menu, sheet)
  vi.spyOn(sheet, 'matches').mockImplementation(selector => selector === ':modal')
  openModal(sheet)
  const surface = sheet.querySelector<HTMLElement>('[data-satin-glass-layer]')!
  const regions: Region[] = [{ element: surface, descriptor: { material: { treatment: 'sheet' } } }]
  const registry = { values: () => regions } as never
  return { menu, sheet, regions, registry }
}

it("leaves out a menu item sheet's content while the menu morphs when no glass samples it", () => {
  const { menu, sheet, regions, registry } = menuItemSheet()
  expect([...deferredHeldContent(registry)]).toEqual([sheet])
  // Once the morph ends, the next preparation captures it.
  menu.remove()
  expect(deferredHeldContent(registry).size).toBe(0)
  // Glass nested in the sheet samples its content: it is captured with the sheet.
  document.body.prepend(menu)
  regions.push({ element: sheet.querySelector('button')!, descriptor: { material: {} } })
  expect(deferredHeldContent(registry).size).toBe(0)
})

it('makes glass that samples left-out content wait for a capture of it', () => {
  const { sheet, regions, registry } = menuItemSheet()
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    planes: new Map(),
    options: { regions: registry },
    deferredContent: new Set([sheet]),
    record: () => {},
    schedulePrepare: vi.fn(),
  })
  // The sheet's own material does not sample its content: nothing waits.
  expect(runtime.coverFor(() => [])).toBeUndefined()
  // A control mounts in the sheet before its content is captured: its glass waits for one.
  regions.push({ element: sheet.querySelector('button')!, descriptor: { material: {} } })
  const waiting = runtime.coverFor(() => [])
  expect(waiting).toBeInstanceOf(Promise)
  waiting?.catch(() => {})
  expect(runtime.schedulePrepare).toHaveBeenCalledWith('coverage-demand')
})
