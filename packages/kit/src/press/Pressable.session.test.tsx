// @vitest-environment happy-dom
// The Pressable as a view of the touch's press session:
// its own session or a glass's, retention from its declaration, the row highlight from the
// touch's own down time, and every claim ending it.
import { act } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pressable } from './Pressable.tsx'
import { resetPointerClickSuppression } from './activation.ts'
import { cancelPointerPressForOwnedGesture } from './gestureArbitration.ts'
import { PRESSABLE_RETENTION_OFFSET_PX, ROW_HIGHLIGHT_DELAY_MS } from './tokens.ts'
import { onPressTouchDown } from './session/dispatcher.ts'
import { beginPressSession, livePressPointerIds, pressSessionFor } from './session/registry.ts'
import type { PressTransition } from './session/pressSession.ts'
import { installScrollPressOwnership } from '../scroll/pressOwnership.ts'
import { bindMenuOutside } from '../menu/menuOutside.ts'

vi.mock('../glass/pressHighlight.ts', () => ({
  glassPressHighlight: () => {},
  glassPressScale: () => 1,
}))
const { GlassButton } = await import('../glass/GlassEffect.tsx')
const { MaterialEffectContext } = await import('../glass/liquidContext.ts')
const { GlassRegionRegistry } = await import('../../../glass/dist/regionRegistry.js')

const BOUNDS = new DOMRect(20, 80, 120, 40)
let container: HTMLDivElement
let root: Root
let button: HTMLButtonElement
let onPress: ReturnType<typeof vi.fn<() => void>>
const stops: Array<() => void> = []

function pointer(
  type: string,
  at: EventTarget,
  options: { x?: number; y?: number; age?: number; kind?: string } = {},
) {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 7,
    pointerType: options.kind ?? 'touch',
    isPrimary: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: options.x ?? 60,
    clientY: options.y ?? 100,
  })
  // The event's own time: `age` ms before now (an event delivered late).
  Object.defineProperty(event, 'timeStamp', { value: performance.now() - (options.age ?? 0) })
  act(() => void at.dispatchEvent(event))
}

function stubCapture(element: HTMLElement) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(BOUNDS)
  Object.defineProperty(element, 'hasPointerCapture', { configurable: true, value: () => false })
  Object.defineProperty(element, 'setPointerCapture', { configurable: true, value: () => {} })
  Object.defineProperty(element, 'releasePointerCapture', { configurable: true, value: () => {} })
}

function render(node: React.ReactNode) {
  act(() => root.render(node))
  button = container.querySelector('button')!
  stubCapture(button)
}

let now = 1_000
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  })
  now = 1_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  resetPointerClickSuppression()
  onPress = vi.fn<() => void>()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  act(() => root.unmount())
  container.remove()
  resetPointerClickSuppression()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Advances both clocks: the page's `performance.now` and the timers. */
function advance(ms: number) {
  now += ms
  act(() => void vi.advanceTimersByTime(ms))
}

/** Runs the next animation frame (fake frames come every 16 ms of the timer clock). */
function frame() {
  now += 16
  act(() => void vi.advanceTimersByTime(16))
}

const state = () => button.dataset.satinPressState
const row = () => button.dataset.satinRowFeedback

describe('a Pressable with no glass', () => {
  it('starts its own session, with itself as the control, and fires once from its end', () => {
    render(<Pressable onPress={onPress}>Save</Pressable>)
    let started: ReturnType<typeof pressSessionFor>
    const look = (event: Event) => (started = pressSessionFor(event))
    document.addEventListener('pointerdown', look)
    pointer('pointerdown', button)
    document.removeEventListener('pointerdown', look)
    expect(started?.control).toBe(button)
    expect(livePressPointerIds()).toEqual([7])
    expect(state()).toBe('pressed')
    pointer('pointerup', document.body)
    expect(livePressPointerIds()).toEqual([])
    expect(state()).toBe('idle')
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('adds the shared listeners with its touch and removes every one after the lift', () => {
    let count = 0
    for (const owner of [document, window] as EventTarget[]) {
      const add = owner.addEventListener.bind(owner)
      const remove = owner.removeEventListener.bind(owner)
      vi.spyOn(owner, 'addEventListener').mockImplementation((type, listener, options) => {
        count++
        add(type, listener, options)
      })
      vi.spyOn(owner, 'removeEventListener').mockImplementation((type, listener, options) => {
        count--
        remove(type, listener, options)
      })
    }
    render(<Pressable onPress={onPress}>Save</Pressable>)
    // The first lift installs the click receipt's document listeners, which stay (contactReceipt).
    pointer('pointerdown', button)
    pointer('pointerup', document.body)
    const between = count
    pointer('pointerdown', button)
    expect(count).toBeGreaterThan(between)
    pointer('pointerup', document.body)
    expect(count).toBe(between)
    pointer('pointerdown', button)
    act(() => void cancelPointerPressForOwnedGesture(7, 'scroll'))
    pointer('pointerup', document.body)
    expect(count).toBe(between)
    expect(onPress).toHaveBeenCalledTimes(2)
  })

  it('keeps its press out to the retention edge, loses it past the edge and takes it back', () => {
    render(<Pressable onPress={onPress}>Save</Pressable>)
    const edge = BOUNDS.right + PRESSABLE_RETENTION_OFFSET_PX
    pointer('pointerdown', button)
    pointer('pointermove', document.body, { x: edge })
    expect(state()).toBe('pressed')
    pointer('pointermove', document.body, { x: edge + 1 })
    expect(state()).toBe('deactivated')
    pointer('pointerup', document.body, { x: edge + 1 })
    expect(onPress).not.toHaveBeenCalled()

    pointer('pointerdown', button)
    pointer('pointermove', document.body, { x: edge + 1 })
    pointer('pointermove', document.body, { x: edge })
    expect(state()).toBe('pressed')
    pointer('pointerup', document.body, { x: edge })
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('a row has no retention: one point past its bounds is off', () => {
    render(
      <Pressable feedback="row" onPress={onPress}>
        Row
      </Pressable>,
    )
    pointer('pointerdown', button)
    pointer('pointermove', document.body, { x: BOUNDS.right })
    expect(state()).toBe('pressed')
    pointer('pointermove', document.body, { x: BOUNDS.right + 1 })
    expect(state()).toBe('deactivated')
    pointer('pointerup', document.body, { x: BOUNDS.right + 1 })
    expect(onPress).not.toHaveBeenCalled()
  })

  it('a lift whose dispatch never reaches the control’s listener still activates, a task later', () => {
    render(<Pressable onPress={onPress}>Save</Pressable>)
    const add = document.addEventListener.bind(document)
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      // A lift stopped before the control's own listeners: they never hear it.
      if (
        (type === 'pointerup' || type === 'touchend') &&
        typeof options === 'object' &&
        options.passive
      )
        return
      add(type, listener, options)
    })
    pointer('pointerdown', button)
    pointer('pointerup', document.body)
    expect(onPress).not.toHaveBeenCalled()
    advance(0)
    expect(onPress).toHaveBeenCalledOnce()
    expect(state()).toBe('idle')
  })

  it('a lift still waiting for its task acts when the next touch-down reaches the control', () => {
    render(<Pressable onPress={onPress}>Save</Pressable>)
    const add = document.addEventListener.bind(document)
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      // A lift stopped before the control's own listeners: they never hear it.
      if (
        (type === 'pointerup' || type === 'touchend') &&
        typeof options === 'object' &&
        options.passive
      )
        return
      add(type, listener, options)
    })
    pointer('pointerdown', button)
    pointer('pointerup', document.body)
    expect(onPress).not.toHaveBeenCalled()
    // The next tap lands in the same task, before the lift's own task runs.
    pointer('pointerdown', button)
    expect(onPress).toHaveBeenCalledOnce()
    advance(0)
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('a claim ends the press: no action from the lift, no click', () => {
    render(<Pressable onPress={onPress}>Save</Pressable>)
    pointer('pointerdown', button)
    act(() => void cancelPointerPressForOwnedGesture(7, 'scroll'))
    expect(state()).toBe('idle')
    pointer('pointerup', document.body)
    act(() => void button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    expect(onPress).not.toHaveBeenCalled()
  })
})

describe('the row highlight', () => {
  beforeEach(() =>
    render(
      <Pressable feedback="row" onPress={onPress}>
        Row
      </Pressable>,
    ),
  )

  it('lights in the frame after the delay from the touch’s own down time, not the handler’s', () => {
    pointer('pointerdown', button, { age: 100 })
    expect(row()).toBe('pending')
    advance(ROW_HIGHLIGHT_DELAY_MS - 100 - 1)
    expect(row()).toBe('pending')
    advance(1)
    // The delay has passed; the highlight waits for the next frame.
    expect(row()).toBe('pending')
    frame()
    expect(row()).toBe('pressed')
  })

  it('commits the highlight inside the frame callback, so the frame that runs it paints it', () => {
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS)
    // A callback queued after the highlight's own, in the same frame, sees it committed. Outside
    // act(), so React commits only what the frame callback itself flushed.
    let seen: string | undefined
    window.requestAnimationFrame(() => (seen = row()))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    now += 16
    vi.advanceTimersByTime(16)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    expect(seen).toBe('pressed')
  })

  it('a lift handled between the delay and the next frame never lights the row', () => {
    // A 167 ms tap whose lift WebKit hands over 8 ms late: the delay passes while the lift waits,
    // and the lift is handled before the frame that would show the highlight.
    // Every value the attribute held: each record's old value, then the last one.
    const shown: Array<string | null> = []
    const watch = new MutationObserver(records => {
      for (const record of records) shown.push(record.oldValue)
    })
    watch.observe(button, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['data-satin-row-feedback'],
    })
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS)
    pointer('pointerup', document.body, { age: 8 })
    frame()
    frame()
    shown.push(...watch.takeRecords().map(record => record.oldValue), row() ?? null)
    watch.disconnect()
    expect(shown).not.toContain('pressed')
    expect(row()).toBe('idle')
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('a tap shorter than the delay never lights, and still fires', () => {
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS - 15)
    pointer('pointerup', document.body)
    advance(500)
    expect(row()).toBe('idle')
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('a scroll claim before the delay keeps it from lighting', () => {
    pointer('pointerdown', button)
    advance(100)
    act(() => void cancelPointerPressForOwnedGesture(7, 'scroll'))
    advance(500)
    expect(row()).toBe('idle')
    pointer('pointerup', document.body)
    expect(onPress).not.toHaveBeenCalled()
  })

  it('a lift that came before the delay, handled after it lit, puts it out at once with no fade', () => {
    // The phone delivers a lift 10-25 ms after the finger left: a 167 ms tap lit at 175 ms and
    // was handled a few ms later. By the lift's own time it never reached the delay.
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS)
    frame()
    expect(row()).toBe('pressed')
    pointer('pointerup', document.body, { age: 19 })
    expect(row()).toBe('idle')
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('a lift after the delay by its own time fades the highlight it showed', () => {
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS + 30)
    frame()
    pointer('pointerup', document.body, { age: 13 })
    expect(row()).toBe('releasing')
  })

  it('a lit row the finger leaves goes out at once', () => {
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS + 10)
    expect(row()).toBe('pressed')
    pointer('pointermove', document.body, { x: BOUNDS.right + 1 })
    expect(state()).toBe('deactivated')
    expect(row()).toBe('idle')
  })

  it('a scroll claim after it lit puts it out at once', () => {
    pointer('pointerdown', button)
    advance(ROW_HIGHLIGHT_DELAY_MS + 50)
    expect(row()).toBe('pressed')
    act(() => void cancelPointerPressForOwnedGesture(7, 'scroll'))
    expect(row()).toBe('idle')
    pointer('pointerup', document.body)
    expect(onPress).not.toHaveBeenCalled()
  })
})

describe('a glass and its Pressable share the touch', () => {
  it('a glass Button is one session with two views: the glass presses, the button fires once', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    const regions = new GlassRegionRegistry()
    const interact = vi.spyOn(regions, 'interact').mockImplementation(() => {})
    render(
      <MaterialEffectContext value={{ backend: 'webgpu', regions, ready: true, registerTabs() {} }}>
        <GlassButton onPress={onPress}>Save</GlassButton>
      </MaterialEffectContext>,
    )
    const host = button.parentElement as HTMLElement
    stubCapture(host)
    pointer('pointerdown', button)
    expect(livePressPointerIds()).toEqual([7])
    expect(interact).toHaveBeenCalled()
    expect(state()).toBe('pressed')
    pointer('pointerup', document.body)
    expect(livePressPointerIds()).toEqual([])
    expect(state()).toBe('idle')
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('the button acts in its own lift listener, after the glass sent its release', () => {
    // A real dispatch runs the microtasks queued by one listener before the next listener (the
    // glass's release goes on in microtasks to the renderer); happy-dom does not, so this pins
    // the listener boundary itself.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    const order: string[] = []
    const regions = new GlassRegionRegistry()
    vi.spyOn(regions, 'interact').mockImplementation(input => {
      if (input.phase === 'releasing') order.push('glass release')
    })
    render(
      <MaterialEffectContext value={{ backend: 'webgpu', regions, ready: true, registerTabs() {} }}>
        <GlassButton onPress={() => order.push('action')}>Save</GlassButton>
      </MaterialEffectContext>,
    )
    stubCapture(button.parentElement as HTMLElement)
    const add = document.addEventListener.bind(document)
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      // The control's own lift listener (passive capture); the registry's is plain capture.
      if (type === 'pointerup' && typeof options === 'object' && options.passive) {
        const own = listener as EventListener
        listener = event => {
          order.push('control listener')
          own(event)
          order.push('control listener done')
        }
      }
      add(type, listener, options)
    })
    pointer('pointerdown', button)
    pointer('pointerup', document.body)
    expect(order).toEqual(['glass release', 'control listener', 'action', 'control listener done'])
  })

  it.each([
    { feedback: 'opacity' as const, retention: PRESSABLE_RETENTION_OFFSET_PX },
    { feedback: 'row' as const, retention: 0 },
  ])(
    'a glass inside a $feedback Pressable that starts the session gives it the Pressable’s retention ($retention)',
    ({ feedback, retention }) => {
      render(
        <Pressable feedback={feedback} onPress={onPress}>
          <span data-glass="" />
        </Pressable>,
      )
      const glass = button.querySelector<HTMLElement>('[data-glass]')!
      const glassHeard: PressTransition[] = []
      stops.push(
        onPressTouchDown(glass, event => {
          // A view that names no control: the registry finds the Pressable on the path.
          const session = beginPressSession(event, { target: glass, retention: 999 })
          if (session) stops.push(session.subscribe(t => void glassHeard.push(t)))
        }),
      )
      pointer('pointerdown', glass)
      expect(state()).toBe('pressed')
      pointer('pointermove', document.body, { x: BOUNDS.right + retention })
      expect(state()).toBe('pressed')
      pointer('pointermove', document.body, { x: BOUNDS.right + retention + 1 })
      expect(state()).toBe('deactivated')
      expect(glassHeard.map(t => t.type)).toContain('deactivate')
      pointer('pointerup', document.body, { x: BOUNDS.right + retention + 1 })
      expect(onPress).not.toHaveBeenCalled()
    },
  )
})

describe('a scroller that moves under a held press', () => {
  it('takes the press at its scroll event though the finger never passed the slop', () => {
    // A host scroller moved by a pixel under a wobbled hold,
    // with no pointercancel; its scroll event claims the touch, so the lift fires nothing. A
    // scroll that moves the content under the finger takes the touch, as a native scroll view's
    // pan would.
    render(
      <div data-scroller="">
        <Pressable onPress={onPress}>Save</Pressable>
      </div>,
    )
    const scroller = container.querySelector<HTMLElement>('[data-scroller]')!
    stops.push(installScrollPressOwnership(scroller, 'vertical'))
    pointer('pointerdown', button)
    pointer('pointermove', document.body, { y: 102 })
    expect(state()).toBe('pressed')
    act(() => void scroller.dispatchEvent(new Event('scroll')))
    expect(state()).toBe('idle')
    pointer('pointerup', document.body, { y: 102 })
    expect(onPress).not.toHaveBeenCalled()
  })
})

describe('a touch-down an open menu owns', () => {
  it('starts no press under the menu: the tap only dismisses it', () => {
    render(<Pressable onPress={onPress}>Row</Pressable>)
    let open = true
    const dismiss = vi.fn(() => void (open = false))
    stops.push(bindMenuOutside({ contains: () => false, isOpen: () => open, dismiss }))
    const states: (string | undefined)[] = []
    const watch = new MutationObserver(() => states.push(state()))
    watch.observe(button, { attributes: true, attributeFilter: ['data-satin-press-state'] })
    pointer('pointerdown', button)
    expect(livePressPointerIds()).toEqual([])
    pointer('pointerup', button)
    watch.disconnect()
    expect(dismiss).toHaveBeenCalledOnce()
    expect(onPress).not.toHaveBeenCalled()
    expect(states).not.toContain('pressed')
    // Closed, the menu owns nothing: the next tap presses the control.
    pointer('pointerdown', button)
    pointer('pointerup', button)
    expect(onPress).toHaveBeenCalledOnce()
  })
})

describe('a scroll whose slop the finger passes only at the lift', () => {
  it('takes the press before the lift is decided: no action, no click', () => {
    render(
      <div data-scroller="">
        <Pressable onPress={onPress}>Save</Pressable>
      </div>,
    )
    const scroller = container.querySelector<HTMLElement>('[data-scroller]')!
    stops.push(installScrollPressOwnership(scroller, 'vertical'))
    pointer('pointerdown', button, { y: 100 })
    pointer('pointermove', document.body, { y: 109 })
    expect(state()).toBe('pressed')
    pointer('pointerup', document.body, { y: 112 })
    act(() => void button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    expect(onPress).not.toHaveBeenCalled()
  })
})

describe('nested controls: the innermost presses and fires', () => {
  it('a Pressable inside a Pressable', () => {
    const outer = vi.fn()
    render(
      <Pressable onPress={outer}>
        <span>
          <Pressable onPress={onPress}>Inner</Pressable>
        </span>
      </Pressable>,
    )
    const inner = container.querySelectorAll('button')[1]
    stubCapture(inner)
    pointer('pointerdown', inner)
    expect(state()).toBe('idle')
    expect(inner.dataset.satinPressState).toBe('pressed')
    pointer('pointerup', document.body)
    expect(onPress).toHaveBeenCalledOnce()
    expect(outer).not.toHaveBeenCalled()
  })

  it('a Pressable around a glass whose control is a Pressable inside it', () => {
    const outer = vi.fn()
    render(
      <Pressable onPress={outer}>
        <span data-glass="">
          <Pressable onPress={onPress}>Inner</Pressable>
        </span>
      </Pressable>,
    )
    const glass = container.querySelector<HTMLElement>('[data-glass]')!
    stops.push(
      onPressTouchDown(glass, event => {
        // A glass view naming no control: the registry finds the innermost declared one.
        if (!beginPressSession(event, { target: glass, retention: 999 })) pressSessionFor(event)
      }),
    )
    const inner = container.querySelectorAll('button')[1]
    stubCapture(inner)
    pointer('pointerdown', inner)
    pointer('pointerup', document.body)
    expect(onPress).toHaveBeenCalledOnce()
    expect(outer).not.toHaveBeenCalled()
  })
})

describe('a control that leaves the document under the finger', () => {
  it('ends the touch at once: its glass rests with no further input, and the lift fires nothing', () => {
    render(
      <Pressable onPress={onPress}>
        <span data-glass="" />
      </Pressable>,
    )
    const glass = button.querySelector<HTMLElement>('[data-glass]')!
    const glassHeard: PressTransition[] = []
    stops.push(
      onPressTouchDown(glass, event => {
        const session = beginPressSession(event, { target: glass, retention: 0 })
        if (session) stops.push(session.subscribe(t => void glassHeard.push(t)))
      }),
    )
    pointer('pointerdown', glass)
    expect(state()).toBe('pressed')
    act(() => root.render(<p>Gone</p>))
    expect(glassHeard.at(-1)).toMatchObject({ type: 'end', cause: 'clear', reason: 'detached' })
    expect(livePressPointerIds()).toEqual([])
    pointer('pointerup', document.body)
    expect(onPress).not.toHaveBeenCalled()
  })
})

describe('touch-downs the Pressable does not hear', () => {
  it('a descendant that stops the touch-down keeps the Pressable from pressing', () => {
    render(
      <Pressable onPress={onPress}>
        <span data-inner="" onPointerDown={event => event.stopPropagation()}>
          Own
        </span>
      </Pressable>,
    )
    const inner = container.querySelector<HTMLElement>('[data-inner]')!
    pointer('pointerdown', inner)
    expect(state()).toBe('idle')
    pointer('pointerup', document.body)
    expect(state()).toBe('idle')
    expect(onPress).not.toHaveBeenCalled()
    expect(livePressPointerIds()).toEqual([])
    // The next touch-down that reaches it presses as usual.
    pointer('pointerdown', button)
    pointer('pointerup', document.body)
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('content it renders through a portal is not inside it: a tap there neither presses nor activates it', () => {
    const portal = document.createElement('div')
    document.body.append(portal)
    render(
      <Pressable onPress={onPress}>
        Anchor
        {createPortal(<span data-popover="">Popover</span>, portal)}
      </Pressable>,
    )
    const popover = portal.querySelector<HTMLElement>('[data-popover]')!
    pointer('pointerdown', popover)
    expect(state()).toBe('idle')
    pointer('pointerup', document.body)
    // The click WebKit sends after the tap reaches the Pressable through React's tree.
    act(() => void popover.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    expect(onPress).not.toHaveBeenCalled()
    portal.remove()
  })
})
