// @vitest-environment happy-dom
// A menu opened by holding its trigger stays open when the finger lifts where it was: only a
// finger that moves into the menu selects on lift (native).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const activated: Element[] = []
vi.mock('../actions/ActionMenu.tsx', () => ({
  activateMenuAction: (row: Element) => void activated.push(row),
}))
const { createMenuContact } = await import('./menuContact.ts')

let panel: HTMLElement
let row: HTMLButtonElement
let detach: () => void
let controller: ReturnType<typeof createMenuContact>

beforeEach(() => {
  vi.useFakeTimers()
  activated.length = 0
  panel = document.createElement('div')
  const glass = document.createElement('div')
  glass.dataset.satinGlassRegionId = 'menu'
  row = document.createElement('button')
  row.setAttribute('role', 'menuitem')
  glass.append(row)
  panel.append(glass)
  document.body.append(panel)
  glass.getBoundingClientRect = () => new DOMRect(20, 30, 240, 120)
  panel.getBoundingClientRect = () => new DOMRect(20, 30, 240, 120)
  // The whole panel is the one row.
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(row)
  controller = createMenuContact()
  detach = controller.attach(panel, () => {})
})

afterEach(() => {
  detach()
  panel.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('a held finger lifted where the menu opened under it selects nothing', () => {
  controller.transfer({ pointerId: 7, x: 80, y: 90 }, panel)
  // A few points of tremor while held.
  controller.sample({ pointerId: 7, x: 83, y: 92, phase: 'move' })
  vi.advanceTimersByTime(1500)
  controller.sample({ pointerId: 7, x: 82, y: 91, phase: 'end' })
  expect(activated).toEqual([])
  expect(controller.active).toBe(false)
})

it('a held finger that moves onto a row selects it on lift', () => {
  controller.transfer({ pointerId: 7, x: 80, y: 60 }, panel)
  controller.sample({ pointerId: 7, x: 80, y: 90, phase: 'move' })
  controller.sample({ pointerId: 7, x: 80, y: 90, phase: 'end' })
  expect(activated).toEqual([row])
})

it('a direct tap on an open menu row still selects it', () => {
  controller.begin({ pointerId: 3, x: 80, y: 90 })
  controller.sample({ pointerId: 3, x: 80, y: 90, phase: 'end' })
  expect(activated).toEqual([row])
})

it('travel counts from the hand-over: drift before the hold and tremor after it select nothing', () => {
  // Recognised after 8 px of drift (the hold allows 10), then 3 px of tremor for 1.5 s.
  controller.transfer({ pointerId: 7, x: 80, y: 98 }, panel)
  for (let step = 0; step < 15; step++) {
    controller.sample({ pointerId: 7, x: 80 + (step % 2) * 3, y: 98, phase: 'move' })
    vi.advanceTimersByTime(100)
  }
  expect(row.hasAttribute('data-satin-drag-selected')).toBe(false)
  controller.sample({ pointerId: 7, x: 82, y: 99, phase: 'end' })
  expect(activated).toEqual([])
})

it('rows the opening menu moves under a still, trembling finger do not count as entering one', () => {
  const other = document.createElement('button')
  other.setAttribute('role', 'menuitem')
  row.after(other)
  controller.transfer({ pointerId: 7, x: 80, y: 90 }, panel)
  // The morph carries the next row under the finger while it trembles by 1 px.
  vi.mocked(document.elementFromPoint).mockReturnValue(other)
  controller.sample({ pointerId: 7, x: 81, y: 90, phase: 'move' })
  expect(other.hasAttribute('data-satin-drag-selected')).toBe(false)
  controller.sample({ pointerId: 7, x: 80, y: 91, phase: 'end' })
  expect(activated).toEqual([])
})

it('a short slide from the panel’s empty space into a row highlights and selects it', () => {
  // The menu opens directly below its button: the finger is over the panel but no row yet.
  vi.mocked(document.elementFromPoint).mockImplementation((_x, y) => (y < 96 ? null : row))
  controller.transfer({ pointerId: 7, x: 80, y: 92 }, panel)
  controller.sample({ pointerId: 7, x: 80, y: 98, phase: 'move' })
  expect(row.hasAttribute('data-satin-drag-selected')).toBe(true)
  controller.sample({ pointerId: 7, x: 80, y: 98, phase: 'end' })
  expect(activated).toEqual([row])
})

it('a held finger that enters another row selects it on lift, however little it moved', () => {
  const other = document.createElement('button')
  other.setAttribute('role', 'menuitem')
  row.after(other)
  vi.mocked(document.elementFromPoint).mockImplementation((_x, y) => (y < 92 ? row : other))
  controller.transfer({ pointerId: 7, x: 80, y: 90 }, panel)
  controller.sample({ pointerId: 7, x: 80, y: 93, phase: 'move' })
  controller.sample({ pointerId: 7, x: 80, y: 93, phase: 'end' })
  expect(activated).toEqual([other])
})

it('the first row a held finger is seen over does not count as entering one', () => {
  // The panel is not hit-testable at the hand-over; at the lift the row under the finger is the
  // first one seen, and the finger never moved.
  vi.mocked(document.elementFromPoint).mockReturnValue(null)
  controller.transfer({ pointerId: 7, x: 80, y: 90 }, panel)
  vi.mocked(document.elementFromPoint).mockReturnValue(row)
  controller.sample({ pointerId: 7, x: 81, y: 90, phase: 'end' })
  expect(activated).toEqual([])
})

it('a 7 px slide across a row boundary highlights the new row and the lift selects it', () => {
  const other = document.createElement('button')
  other.setAttribute('role', 'menuitem')
  row.after(other)
  // Rows meet at y 94: the finger opens the menu over the first, 4 px above the boundary.
  vi.mocked(document.elementFromPoint).mockImplementation((_x, y) => (y < 94 ? row : other))
  controller.transfer({ pointerId: 7, x: 80, y: 90 }, panel)
  expect(row.hasAttribute('data-satin-drag-selected')).toBe(false)
  controller.sample({ pointerId: 7, x: 80, y: 97, phase: 'move' })
  expect(other.hasAttribute('data-satin-drag-selected')).toBe(true)
  expect(row.hasAttribute('data-satin-drag-selected')).toBe(false)
  controller.sample({ pointerId: 7, x: 80, y: 97, phase: 'end' })
  expect(activated).toEqual([other])
})

it('a 7 px slide inside the row the menu opened over highlights nothing and selects nothing', () => {
  controller.transfer({ pointerId: 7, x: 80, y: 90 }, panel)
  controller.sample({ pointerId: 7, x: 80, y: 97, phase: 'move' })
  expect(row.hasAttribute('data-satin-drag-selected')).toBe(false)
  controller.sample({ pointerId: 7, x: 80, y: 97, phase: 'end' })
  expect(activated).toEqual([])
})

it('recognizes a short slide across rows when the hold transferred before placement', () => {
  detach()
  const other = document.createElement('button')
  other.setAttribute('role', 'menuitem')
  row.after(other)
  vi.mocked(document.elementFromPoint).mockImplementation((_x, y) => (y < 94 ? row : other))
  controller.transfer({ pointerId: 7, x: 80, y: 90 }, panel)
  detach = controller.attach(panel, () => {})
  controller.sample({ pointerId: 7, x: 80, y: 97, phase: 'move' })
  controller.sample({ pointerId: 7, x: 80, y: 97, phase: 'end' })
  expect(activated).toEqual([other])
})
