// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
  statusToolbarCapacity,
  fitsStatusColumn,
  statusColumn,
  observeStatusColumn,
} from './statusColumn.ts'
import * as keyboard from '../keyboard/adapter.ts'
import { resolveSearchPlacement } from '../search/searchPlacement.ts'

const metrics = {
  standalone: true,
  screen: { width: 466, height: 678 },
  layoutViewport: { width: 951, height: 669 },
  insets: { top: 0, right: 84, bottom: 34, left: 0 },
}
const safari = 'iPhone OS 18_7 Version/27.3 Mobile/15E148 Safari/604.1'
it('recognizes the unfolded 27.3 canvas even with stale cover-display dimensions', () => {
  expect(statusColumn(metrics, 'phone', safari)?.capacity).toBe(411)
  expect(
    statusColumn({ ...metrics, screen: metrics.layoutViewport }, 'phone', safari)?.capacity,
  ).toBe(411)
})
it('places a compact stack toolbar on the full cover display only', () => {
  const folded = { ...metrics, layoutViewport: metrics.screen }
  expect(statusColumn(folded, 'phone', safari)?.capacity).toBe(420)
  expect(statusColumn(folded, 'phone', 'Version/27.2')?.capacity).toBe(0)
})
it('reserves the status strip without moving actions in ambiguous or fitted windows', () => {
  for (const ua of ['Version/27.2', 'Version/26.5', 'iPhone OS 27_3', ''])
    expect(statusColumn(metrics, 'phone', ua)?.capacity).toBe(0)
  for (const changes of [
    { standalone: false },
    { layoutViewport: { width: 951, height: 648 } },
    { layoutViewport: { width: 382, height: 678 } },
  ])
    expect(statusColumn({ ...metrics, ...changes }, 'phone', safari)?.capacity).toBe(0)
  expect(statusColumn(metrics, 'pad', safari)?.capacity).toBe(0)
  expect(
    statusColumn({ ...metrics, insets: { ...metrics.insets, right: 0 } }, 'phone', safari),
  ).toBeUndefined()
})
it('admits only icon buttons with room for every group and rechecks portal mutations', async () => {
  const slot = document.createElement('div')
  const button =
    '<div data-satin-toolbar-item="item"><button data-satin-toolbar-button data-satin-icon-only></button></div>'
  slot.innerHTML = button.repeat(3) + '<span data-satin-toolbar-spacer="flexible"></span>' + button
  expect(fitsStatusColumn(slot, 212)).toBe(true)
  expect(fitsStatusColumn(slot, 211)).toBe(false)
  // A zero-height viewport can persist after unfolding with the keyboard dismissed.
  const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport')
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: { height: 0, scale: 1 },
  })
  const dispose = observeStatusColumn(slot, 411)
  if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor)
  else Reflect.deleteProperty(window, 'visualViewport')
  expect(slot.hasAttribute('data-satin-status-rail')).toBe(true)
  slot.querySelector('button')!.removeAttribute('data-satin-icon-only')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(slot.hasAttribute('data-satin-status-rail')).toBe(false)
  slot.innerHTML = button + '<div data-satin-toolbar-item="search"></div>'
  expect(fitsStatusColumn(slot, 411)).toBe(false)
  dispose()
})
it('keeps a retained list search at its own bottom, honoring explicit drawer placement', () => {
  const args = {
    pane: 'content',
    compact: false,
    idiom: 'pad',
    bottomBarItems: false,
    searchToolbarItem: false,
  } as const
  expect(resolveSearchPlacement(undefined, args)).toBe('toolbar')
  expect(resolveSearchPlacement('navigationBarDrawer', args)).toBe('navigationBarDrawer')
  expect(resolveSearchPlacement(undefined, { ...args, pane: 'detail' })).toBe(
    'navigationBarToolbar',
  )
})

it('reserves Back and the gap before laying out right-edge actions', () => {
  expect(statusToolbarCapacity(420, true)).toBe(360)
  expect(statusToolbarCapacity(411, false)).toBe(411)
  expect(statusToolbarCapacity(undefined, true)).toBeUndefined()
  expect(statusToolbarCapacity(0, true)).toBe(0)
})

it('keeps reader actions vertical and withdraws only a rail that would overlap the keyboard', () => {
  const height = vi.spyOn(keyboard, 'currentKeyboardHeight').mockReturnValue(0)
  let notify = () => {}
  const subscribe = vi.spyOn(keyboard, 'subscribeKeyboardMetrics').mockImplementation(fn => {
    notify = fn
    return () => {}
  })
  const slot = document.createElement('div')
  slot.innerHTML =
    '<div data-satin-toolbar-item="item"><button data-satin-toolbar-button data-satin-icon-only></button></div>'.repeat(
      4,
    )
  const dispose = observeStatusColumn(slot, 411)
  try {
    for (const h of [120, 322, 0]) {
      height.mockReturnValue(h)
      notify()
      expect(slot.hasAttribute('data-satin-status-rail')).toBe(true)
      expect(slot.hasAttribute('data-satin-rail-occluded')).toBe(h === 322)
    }
  } finally {
    dispose()
    subscribe.mockRestore()
    height.mockRestore()
  }
})
