// @vitest-environment happy-dom
// A list row that pushes a screen (native reference: row-press-cost-pushing-row): its highlight
// stays on through the push and while the pushed screen covers it, comes with the push after a
// quick tap, and fades as the pop uncovers the row.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Pressable } from './Pressable.tsx'
import { PushHighlightContext } from './pushHighlight.ts'
import { resetPointerClickSuppression } from './activation.ts'
import { ROW_HIGHLIGHT_DELAY_MS } from './tokens.ts'

const BOUNDS = new DOMRect(20, 80, 320, 44)
let container: HTMLDivElement
let root: Root
let button: HTMLButtonElement
let now = 1_000

function pointer(type: string, at: EventTarget) {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 7,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: 60,
    clientY: 100,
  })
  Object.defineProperty(event, 'timeStamp', { value: performance.now() })
  act(() => void at.dispatchEvent(event))
}

/** Advances both clocks: the page's `performance.now` and the timers (frames every 16 ms). */
function advance(ms: number) {
  now += ms
  act(() => void vi.advanceTimersByTime(ms))
}

/** The row's screen in its navigator, as ScreenContainer marks it while another screen covers
 * it; `pushed` is the screen above it (present while covering, and while it is being popped),
 * whose motion layer is translated by `x`. Each screen sits in its own wrapper, as in the host. */
function screen(
  covered: boolean,
  node: ReactNode,
  pushed: string | undefined = covered ? 'detail' : undefined,
  x = 0,
) {
  return (
    <div data-satin-navigator-host="true">
      <div>
        <div data-satin-screen-container="true" data-satin-covered={covered ? 'true' : 'false'}>
          {node}
        </div>
      </div>
      {pushed && (
        <div key={pushed}>
          <div data-satin-screen-container="true" data-satin-covered="false">
            <div style={{ transform: `translateX(${x}px)` }} />
          </div>
        </div>
      )}
    </div>
  )
}

/** A row in a list's screen, whose press pushes (`pushes`) or not. */
function row(covered: boolean, onPress: () => unknown, pushes = true, pushed?: string, x = 0) {
  return screen(
    covered,
    <PushHighlightContext value={pushes}>
      <Pressable feedback="row" onPress={onPress as () => void}>
        Message 3
      </Pressable>
    </PushHighlightContext>,
    pushed ?? (covered ? 'detail' : undefined),
    x,
  )
}

function render(node: ReactNode) {
  act(() => root.render(node))
  button = container.querySelector('button')!
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(BOUNDS)
  for (const name of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(button, name, { configurable: true, value: () => false })
}
/** Re-renders, then lets the covered attribute's observer run. */
const update = async (node: ReactNode) => {
  act(() => root.render(node))
  await act(async () => {})
}
const feedback = () => button.dataset.satinRowFeedback

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  })
  now = 1_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  resetPointerClickSuppression()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  resetPointerClickSuppression()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('a quick tap never lights while the finger is down, then lights as the push starts moving', async () => {
  const push = vi.fn(() => true)
  render(row(false, push))
  pointer('pointerdown', button)
  advance(80)
  expect(feedback()).toBe('pending')
  pointer('pointerup', document.body)
  advance(0)
  expect(push).toHaveBeenCalledOnce()
  expect(feedback()).toBe('idle')
  // The pushed screen mounts and prepares off screen: still not lit.
  await update(row(false, push, true, 'detail', 390))
  advance(16)
  advance(16)
  expect(feedback()).toBe('idle')
  // Its first moved frame lights the row.
  await update(row(false, push, true, 'detail', 371))
  advance(16)
  expect(feedback()).toBe('selected')
})

it('waits for a push that prepares for over a second before it moves', async () => {
  const push = vi.fn(() => true)
  render(row(false, push))
  pointer('pointerdown', button)
  advance(80)
  pointer('pointerup', document.body)
  advance(0)
  await update(row(false, push, true, 'detail', 390))
  // 1.2 s of preparation (73 frames, as one phone receipt): still not lit.
  for (let frame = 0; frame < 73; frame++) advance(16)
  expect(feedback()).toBe('idle')
  await update(row(false, push, true, 'detail', 378))
  advance(16)
  expect(feedback()).toBe('selected')
})

it('a held row keeps its highlight through the release and the push', () => {
  render(row(false, () => true))
  pointer('pointerdown', button)
  advance(ROW_HIGHLIGHT_DELAY_MS + 16)
  expect(feedback()).toBe('pressed')
  pointer('pointerup', document.body)
  advance(0)
  expect(feedback()).toBe('selected')
})

it('stays lit while the pushed screen covers it, and fades as the pop uncovers it', async () => {
  const push = () => true
  render(row(false, push))
  pointer('pointerdown', button)
  advance(ROW_HIGHLIGHT_DELAY_MS + 16)
  pointer('pointerup', document.body)
  advance(0)
  await update(row(true, push))
  advance(5_000)
  expect(feedback()).toBe('selected')
  await update(row(false, push))
  expect(feedback()).toBe('deselecting')
})

it('lets the highlight go when the push never covers the row', () => {
  render(row(false, () => true))
  pointer('pointerdown', button)
  advance(ROW_HIGHLIGHT_DELAY_MS + 16)
  pointer('pointerup', document.body)
  advance(0)
  expect(feedback()).toBe('selected')
  advance(2_000)
  expect(feedback()).toBe('releasing')
})

it('does not hold for a press that did not push, or a row that does not push', () => {
  for (const [onPress, pushes] of [
    [() => false, true],
    [() => undefined, true],
    [() => true, false],
  ] as const) {
    render(row(false, onPress, pushes))
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS + 16)
    pointer('pointerup', document.body)
    advance(16)
    expect(feedback()).toBe('releasing')
    advance(1_000)
  }
})

it('lights again when a back swipe is cancelled, and not after the pop completed', async () => {
  const push = () => true
  render(row(false, push))
  pointer('pointerdown', button)
  advance(ROW_HIGHLIGHT_DELAY_MS + 16)
  pointer('pointerup', document.body)
  advance(0)
  await update(row(true, push))
  // A back swipe starts: the row's screen is uncovered while the pushed screen is still there.
  await update(row(false, push, true, 'detail'))
  expect(feedback()).toBe('deselecting')
  // Cancelled: the same screen covers the row again.
  await update(row(true, push))
  expect(feedback()).toBe('selected')
  // Popped for good: the pushed screen is gone.
  await update(row(false, push, true, 'detail'))
  await update(row(false, push, true, undefined))
  expect(feedback()).toBe('deselecting')
  // Another row's push later covers this screen: this row stays as it is.
  await update(row(true, push, true, 'other'))
  expect(feedback()).toBe('deselecting')
})

/** MutationObservers currently watching the navigator host (observe called, not disconnected). */
function trackHostObservers() {
  const Native = window.MutationObserver
  const watching = new Set<MutationObserver>()
  class Tracking extends Native {
    override observe(target: Node, options?: MutationObserverInit) {
      if ((target as HTMLElement).dataset?.satinNavigatorHost === 'true') watching.add(this)
      super.observe(target, options)
    }
    override disconnect() {
      watching.delete(this)
      super.disconnect()
    }
  }
  vi.stubGlobal('MutationObserver', Tracking)
  return watching
}

it('stops watching the navigator once the pop completes', async () => {
  const watching = trackHostObservers()
  const push = () => true
  render(row(false, push))
  pointer('pointerdown', button)
  advance(ROW_HIGHLIGHT_DELAY_MS + 16)
  pointer('pointerup', document.body)
  advance(0)
  await update(row(true, push))
  // The pop starts: fading, and watching the navigator for the pushed screen's removal.
  await update(row(false, push, true, 'detail'))
  expect(feedback()).toBe('deselecting')
  expect(watching.size).toBe(1)
  // The pop completes: the pushed screen is gone.
  await update(row(false, push, true, undefined))
  expect(watching.size).toBe(0)
})

it('stops watching the navigator when the row unmounts mid-fade', async () => {
  const watching = trackHostObservers()
  const push = () => true
  render(row(false, push))
  pointer('pointerdown', button)
  advance(ROW_HIGHLIGHT_DELAY_MS + 16)
  pointer('pointerup', document.body)
  advance(0)
  await update(row(true, push))
  await update(row(false, push, true, 'detail'))
  expect(watching.size).toBe(1)
  // The row's list goes away while its highlight fades.
  await update(screen(false, null, 'detail'))
  expect(watching.size).toBe(0)
})
