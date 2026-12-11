// @vitest-environment happy-dom
// A tap on an open swipe row's content closes the row and does not act. The row
// claims that touch at its down: the press session decides the lift before the row's own lift
// listener runs, so a claim made at the lift came too late for mouse and pen.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Row } from '../list-form/ListForm.tsx'
import { resetPointerClickSuppression } from '../press/activation.ts'

let root: Root
let node: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  node = document.createElement('div')
  document.body.append(node)
  root = createRoot(node)
})

afterEach(() => {
  act(() => root.unmount())
  node.remove()
  resetPointerClickSuppression()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const ROW = { left: 0, top: 0, right: 400, bottom: 52, width: 400, height: 52 } as DOMRect

/** A Row with an action and a leading swipe action, opened by a touch drag. */
function openRow() {
  const onPress = vi.fn()
  act(() =>
    root.render(
      <Row
        label="Note"
        onPress={onPress}
        swipeActions={{
          edge: 'leading' as const,
          actions: [{ id: 'read', label: 'Read', onPress() {} }],
        }}
      />,
    ),
  )
  const host = node.querySelector<HTMLElement>('[data-satin-row-actions]')!
  const content = host.querySelector<HTMLElement>('[data-satin-row-action-content]')!
  content.getAnimations = () => []
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(ROW)
  const pressable = content.querySelector<HTMLElement>('[data-satin-pressable]')!
  vi.spyOn(pressable, 'getBoundingClientRect').mockReturnValue(ROW)
  for (const name of ['setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(pressable, name, { configurable: true, value: () => {} })
  Object.defineProperty(pressable, 'hasPointerCapture', { configurable: true, value: () => false })
  // The drag runs on its own clock, one sample every 16 ms: on a loaded host the wall-clock gap
  // between dispatches could outlast the row's hold timer and turn the drag into a hold.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const origin = performance.now()
  const at = (event: Event, index: number) =>
    Object.defineProperty(event, 'timeStamp', { value: origin + index * 16 })
  ;[20, 60, 120, 170].forEach((x, index) =>
    act(() =>
      host.dispatchEvent(
        at(
          Object.assign(
            new Event(index === 0 ? 'touchstart' : 'touchmove', {
              bubbles: true,
              cancelable: true,
            }),
            { changedTouches: [{ identifier: 1, clientX: x, clientY: 26 }], touches: [{}] },
          ),
          index,
        ),
      ),
    ),
  )
  act(() =>
    host.dispatchEvent(
      at(
        Object.assign(new Event('touchend', { bubbles: true, cancelable: true }), {
          changedTouches: [{ identifier: 1, clientX: 170, clientY: 26 }],
          touches: [],
        }),
        4,
      ),
    ),
  )
  vi.useRealTimers()
  expect(host.dataset.satinSwipeActive).toBe('true')
  return { host, pressable, onPress }
}

function pointer(type: string, at: Element, kind: string, x = 300) {
  act(
    () =>
      void at.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 9,
          pointerType: kind,
          isPrimary: true,
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: 26,
        }),
      ),
  )
}

/** WebKit's compatibility click after a lift (the press suppresses it after acting or a claim). */
function click(at: Element) {
  act(
    () =>
      void at.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
      ),
  )
}

function touch(type: string, at: Element) {
  act(
    () =>
      void at.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          changedTouches: [{ identifier: 2, clientX: 300, clientY: 26 }],
          touches: type === 'touchend' ? [] : [{}],
        }),
      ),
  )
}

it.each(['mouse', 'pen'])('a %s tap on an open row closes it and does not act', kind => {
  const { host, pressable, onPress } = openRow()
  pointer('pointerdown', pressable, kind)
  expect(pressable.dataset.satinPressState ?? 'idle').toBe('idle')
  pointer('pointerup', pressable, kind)
  click(pressable)
  expect(onPress).not.toHaveBeenCalled()
  expect(host.dataset.satinSwipeActive).not.toBe('true')
})

it('a touch tap on an open row closes it and does not act', async () => {
  const { host, pressable, onPress } = openRow()
  // WebKit's order for a finger: pointerdown, touchstart, pointerup, touchend, click.
  const states: string[] = []
  const watch = new MutationObserver(() => states.push(pressable.dataset.satinPressState ?? 'idle'))
  watch.observe(pressable, { attributes: true, attributeFilter: ['data-satin-press-state'] })
  pointer('pointerdown', pressable, 'touch')
  // Never pressed, not even between the pointerdown and the touchstart (the phone showed 2–3 ms).
  expect(pressable.dataset.satinPressState ?? 'idle').toBe('idle')
  touch('touchstart', pressable)
  expect(pressable.dataset.satinPressState ?? 'idle').toBe('idle')
  pointer('pointerup', pressable, 'touch')
  touch('touchend', pressable)
  click(pressable)
  await Promise.resolve()
  watch.disconnect()
  expect(states).not.toContain('pressed')
  expect(onPress).not.toHaveBeenCalled()
  expect(host.dataset.satinSwipeActive).not.toBe('true')
})

it('a tap on a closed row still acts', () => {
  const onPress = vi.fn()
  act(() =>
    root.render(
      <Row
        label="Note"
        onPress={onPress}
        swipeActions={{
          edge: 'leading' as const,
          actions: [{ id: 'read', label: 'Read', onPress() {} }],
        }}
      />,
    ),
  )
  const pressable = node.querySelector<HTMLElement>(
    '[data-satin-row-action-content] [data-satin-pressable]',
  )!
  vi.spyOn(pressable, 'getBoundingClientRect').mockReturnValue(ROW)
  vi.spyOn(
    node.querySelector<HTMLElement>('[data-satin-row-actions]')!,
    'getBoundingClientRect',
  ).mockReturnValue(ROW)
  for (const name of ['setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(pressable, name, { configurable: true, value: () => {} })
  Object.defineProperty(pressable, 'hasPointerCapture', { configurable: true, value: () => false })
  pointer('pointerdown', pressable, 'mouse')
  pointer('pointerup', pressable, 'mouse')
  click(pressable)
  expect(onPress).toHaveBeenCalledOnce()
})

/** A closed row whose press stays live (no claim), for lift-sample cases. */
function closedRow() {
  const onPress = vi.fn()
  act(() =>
    root.render(
      <Row
        label="Note"
        onPress={onPress}
        swipeActions={{
          edge: 'leading' as const,
          actions: [{ id: 'read', label: 'Read', onPress() {} }],
        }}
      />,
    ),
  )
  const pressable = node.querySelector<HTMLElement>(
    '[data-satin-row-action-content] [data-satin-pressable]',
  )!
  vi.spyOn(pressable, 'getBoundingClientRect').mockReturnValue(ROW)
  vi.spyOn(
    node.querySelector<HTMLElement>('[data-satin-row-actions]')!,
    'getBoundingClientRect',
  ).mockReturnValue(ROW)
  for (const name of ['setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(pressable, name, { configurable: true, value: () => {} })
  Object.defineProperty(pressable, 'hasPointerCapture', { configurable: true, value: () => false })
  return { pressable, onPress }
}

it('a lift past the row’s hold slop does not act, though no move passed it', () => {
  const { pressable, onPress } = closedRow()
  pointer('pointerdown', pressable, 'mouse', 100)
  pointer('pointermove', pressable, 'mouse', 108)
  pointer('pointerup', pressable, 'mouse', 112)
  click(pressable)
  expect(onPress).not.toHaveBeenCalled()
})

it('a lift inside the hold slop acts', () => {
  const { pressable, onPress } = closedRow()
  pointer('pointerdown', pressable, 'mouse', 100)
  pointer('pointermove', pressable, 'mouse', 105)
  pointer('pointerup', pressable, 'mouse', 108)
  click(pressable)
  expect(onPress).toHaveBeenCalledOnce()
})
