// @vitest-environment happy-dom
// The press session registry: one session per primary
// pointer, shared listeners, every end from a real event, the back swipe's hand-off.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelLivePressesForOwnedGesture,
  observePointerPressCancellation,
} from '../gestureArbitration.ts'
import { onPressTouchDown } from './dispatcher.ts'
import type { PressTransition } from './pressSession.ts'
import { beginPressSession, claimPress, clearPress, type LivePressSession } from './registry.ts'

let target: HTMLButtonElement
let heard: PressTransition[]
let stops: Array<() => void>
let live: LivePressSession | undefined
const sessions: LivePressSession[] = []

/** Registers `target` with the dispatcher; each touch-down it takes starts a session heard here. */
function register(element: HTMLElement, control?: HTMLElement) {
  stops.push(
    onPressTouchDown(element, event => {
      const session = beginPressSession(event, { target: element, control, retention: 69 })
      if (!session) return
      live = session
      sessions.push(session)
      // A view hears the touch-down from the session's state, then every later transition.
      const state = session.state()
      heard.push({ type: 'press', at: state.downAt, point: state.point })
      stops.push(session.subscribe(transition => heard.push(transition)))
    }),
  )
}

function pointer(
  type: string,
  at: EventTarget,
  options: { x?: number; y?: number; id?: number; primary?: boolean; kind?: string } = {},
) {
  at.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerId: options.id ?? 3,
      pointerType: options.kind ?? 'touch',
      isPrimary: options.primary ?? true,
      button: 0,
      clientX: options.x ?? 30,
      clientY: options.y ?? 30,
    }),
  )
}

function touch(type: string, identifier: number, x: number, remaining: number) {
  const point = { identifier, clientX: x, clientY: 30, target: document.body }
  const event = new Event(type, { bubbles: true }) as TouchEvent
  Object.defineProperty(event, 'changedTouches', { value: [point] })
  Object.defineProperty(event, 'touches', {
    value: Array.from({ length: remaining }, () => point),
  })
  document.dispatchEvent(event)
}

const kinds = () => heard.map(t => (t.type === 'end' ? `end:${t.cause}:${t.reason ?? ''}` : t.type))

/** Document and window listeners the registry and dispatcher hold, by type. */
const listening = new Map<string, number>()
function countListeners() {
  for (const owner of [document, window] as EventTarget[]) {
    const add = owner.addEventListener.bind(owner)
    const remove = owner.removeEventListener.bind(owner)
    vi.spyOn(owner, 'addEventListener').mockImplementation((type, listener, options) => {
      listening.set(type, (listening.get(type) ?? 0) + 1)
      add(type, listener, options)
    })
    vi.spyOn(owner, 'removeEventListener').mockImplementation((type, listener, options) => {
      listening.set(type, (listening.get(type) ?? 0) - 1)
      remove(type, listener, options)
    })
  }
}
const total = () => [...listening.values()].reduce((sum, count) => sum + count, 0)

beforeEach(() => {
  heard = []
  stops = []
  live = undefined
  listening.clear()
  target = document.createElement('button')
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40))
  document.body.append(target)
})

const task = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(() => {
  for (const session of sessions.splice(0)) clearPress(session.pointerId, 'detached')
  for (const stop of stops.splice(0)) stop()
  target.remove()
  vi.restoreAllMocks()
})

describe('sessions', () => {
  it('a primary touch-down starts one session; the innermost target owns it', () => {
    const outer = document.createElement('div')
    outer.append(target)
    document.body.append(outer)
    register(target)
    register(outer)
    pointer('pointerdown', target)
    expect(kinds()).toEqual(['press'])
    pointer('pointerup', document.body)
    expect(kinds()).toEqual(['press', 'end:up:'])
    expect(heard.at(-1)).toMatchObject({ fire: true })
    outer.remove()
  })

  it('a second finger starts no session', () => {
    register(target)
    pointer('pointerdown', target)
    pointer('pointerdown', target, { id: 4, primary: false })
    pointer('pointerup', target, { id: 4, primary: false })
    expect(kinds()).toEqual(['press'])
  })

  it('drag off and back: deactivates past retention, reactivates on return, fires inside', () => {
    register(target)
    pointer('pointerdown', target)
    pointer('pointermove', document.body, { y: 200 })
    pointer('pointermove', document.body, { y: 40 })
    pointer('pointerup', document.body, { y: 40 })
    expect(kinds()).toEqual(['press', 'deactivate', 'move', 'reactivate', 'move', 'end:up:'])
    expect(heard.at(-1)).toMatchObject({ fire: true })
  })

  it('a lift past retention does not fire', () => {
    register(target)
    pointer('pointerdown', target)
    pointer('pointerup', document.body, { y: 200 })
    expect(heard.at(-1)).toMatchObject({ type: 'end', cause: 'up', fire: false })
  })
})

describe('listeners', () => {
  it('1 with a target registered, 8 more while a session lives, back to 1 after it ends', () => {
    countListeners()
    register(target)
    // The dispatcher's one capture-phase touch-down listener.
    expect(total()).toBe(1)
    pointer('pointerdown', target)
    expect(total()).toBe(9)
    pointer('pointerup', document.body)
    expect(total()).toBe(1)
    for (const stop of stops.splice(0)) stop()
    expect(total()).toBe(0)
  })

  it('one touchmove more during a hand-off, removed with the session', () => {
    countListeners()
    register(target)
    pointer('pointerdown', target)
    const retired = new AbortController()
    claimPress(3, 'back-swipe', { touchIdentifier: 9, retired: retired.signal })
    expect(listening.get('touchmove')).toBe(1)
    retired.abort()
    expect(listening.get('touchmove')).toBe(0)
    expect(total()).toBe(1)
  })
})

describe('ends without an event of their own', () => {
  it('the page hidden', () => {
    register(target)
    pointer('pointerdown', target)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(kinds()).toEqual(['press', 'end:clear:hidden'])
  })

  it('pagehide', () => {
    register(target)
    pointer('pointerdown', target)
    window.dispatchEvent(new Event('pagehide'))
    expect(kinds()).toEqual(['press', 'end:clear:hidden'])
  })

  it('window blur', () => {
    register(target)
    pointer('pointerdown', target)
    window.dispatchEvent(new Event('blur'))
    expect(kinds()).toEqual(['press', 'end:clear:blur'])
  })

  it('the target removed mid-press: its next input clears the session', () => {
    register(target)
    pointer('pointerdown', target)
    target.remove()
    pointer('pointermove', document.body)
    expect(kinds()).toEqual(['press', 'end:clear:detached'])
  })

  it('the control disabled mid-press', async () => {
    register(target, target)
    pointer('pointerdown', target)
    target.disabled = true
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(kinds()).toEqual(['press', 'end:clear:disabled'])
  })

  it('a new primary touch-down supersedes a session that missed its lift', () => {
    register(target)
    pointer('pointerdown', target)
    pointer('pointerdown', document.body, { id: 5 })
    expect(kinds()).toEqual(['press', 'end:clear:superseded'])
  })

  it('a finger landing while a pen holds a press leaves the pen its session', () => {
    register(target)
    pointer('pointerdown', target, { id: 7, kind: 'pen' })
    pointer('pointerdown', document.body, { id: 5 })
    expect(kinds()).toEqual(['press'])
    pointer('pointerup', document.body, { id: 7, kind: 'pen' })
    expect(heard.at(-1)).toMatchObject({ type: 'end', cause: 'up', fire: true })
  })

  it('a touchend that leaves no touches while the session is live: stalled, a task later', async () => {
    register(target)
    pointer('pointerdown', target)
    touch('touchend', 1, 30, 0)
    expect(kinds()).toEqual(['press'])
    await task()
    expect(kinds()).toEqual(['press', 'end:clear:stalled'])
  })

  it('a lift: pointerup then touchend ends up and fires, never stalled', async () => {
    register(target)
    pointer('pointerdown', target)
    pointer('pointerup', document.body)
    touch('touchend', 1, 30, 0)
    await task()
    expect(kinds()).toEqual(['press', 'end:up:'])
    expect(heard.at(-1)).toMatchObject({ fire: true })
  })

  it('a lift whose touchend comes before its pointerup still ends up and fires', async () => {
    register(target)
    pointer('pointerdown', target)
    touch('touchend', 1, 30, 0)
    pointer('pointerup', document.body)
    await task()
    expect(kinds()).toEqual(['press', 'end:up:'])
    expect(heard.at(-1)).toMatchObject({ fire: true })
  })
})

describe('claims', () => {
  it('the back swipe hands off: the pointer cancel is ignored, the touch is followed to its end', () => {
    register(target)
    pointer('pointerdown', target)
    claimPress(3, 'back-swipe', { touchIdentifier: 9, retired: new AbortController().signal })
    pointer('pointercancel', document.body)
    touch('touchmove', 9, 90, 1)
    touch('touchend', 9, 100, 0)
    expect(kinds()).toEqual(['press', 'claim', 'move', 'end:up:'])
    expect(heard.at(-1)).toMatchObject({ point: { x: 100, y: 30 }, fire: false })
  })

  it('a retired hand-off ends the session with cause gesture', () => {
    register(target)
    pointer('pointerdown', target)
    const retired = new AbortController()
    claimPress(3, 'back-swipe', { touchIdentifier: 9, retired: retired.signal })
    retired.abort()
    expect(kinds()).toEqual(['press', 'claim', 'end:gesture:'])
  })

  it('a navigation transition claims every live session inside it and cancels the presses there not on one', () => {
    register(target)
    pointer('pointerdown', target)
    const cancelled: number[] = []
    const stop = observePointerPressCancellation(3, () => void cancelled.push(3), target)
    const stopOther = observePointerPressCancellation(11, () => void cancelled.push(11), target)
    cancelLivePressesForOwnedGesture('navigation', document.body)
    stop()
    stopOther()
    expect(cancelled.sort()).toEqual([11, 3])
    claimPress(3, 'scroll')
    pointer('pointerup', document.body)
    expect(heard.filter(t => t.type === 'claim')).toEqual([
      expect.objectContaining({ owner: 'navigation' }),
    ])
    expect(heard.at(-1)).toMatchObject({ cause: 'up', fire: false })
  })

  it('a navigation transition takes only the presses inside its navigator', () => {
    const navigator = document.createElement('div')
    const inside = document.createElement('button')
    vi.spyOn(inside, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40))
    navigator.append(inside)
    document.body.append(navigator)
    register(inside)
    register(target)
    pointer('pointerdown', inside, { id: 4 })
    pointer('pointerdown', target, { id: 5, kind: 'pen' })
    const cancelled: number[] = []
    const stops = [
      observePointerPressCancellation(21, () => void cancelled.push(21), inside),
      observePointerPressCancellation(22, () => void cancelled.push(22), target),
      observePointerPressCancellation(23, () => void cancelled.push(23)),
    ]
    cancelLivePressesForOwnedGesture('navigation', navigator)
    for (const stop of stops) stop()
    // The session and the observer inside the navigator; nothing outside it, and nothing
    // whose place is unknown.
    expect(cancelled).toEqual([21])
    expect(heard.filter(t => t.type === 'claim')).toHaveLength(1)
    pointer('pointerup', document.body, { id: 5, kind: 'pen' })
    expect(heard.at(-1)).toMatchObject({ cause: 'up', fire: true })
    pointer('pointerup', document.body, { id: 4 })
    navigator.remove()
  })

  it('a finger’s last lift leaves a held mouse press alone', async () => {
    register(target)
    pointer('pointerdown', target, { kind: 'mouse', id: 1 })
    touch('touchend', 1, 30, 0)
    await task()
    expect(kinds()).toEqual(['press'])
    pointer('pointerup', document.body, { kind: 'mouse', id: 1 })
    expect(heard.at(-1)).toMatchObject({ cause: 'up', fire: true })
  })

  it('the pointer cancelled by the browser', () => {
    register(target)
    pointer('pointerdown', target)
    pointer('pointercancel', document.body)
    expect(kinds()).toEqual(['press', 'end:cancel:'])
  })
})

it('a stale touch-down puts the session on handler time', () => {
  register(target)
  const event = new PointerEvent('pointerdown', {
    bubbles: true,
    pointerId: 3,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX: 30,
    clientY: 30,
  })
  Object.defineProperty(event, 'timeStamp', { value: 1 })
  const now = vi.spyOn(performance, 'now').mockReturnValue(500)
  target.dispatchEvent(event)
  now.mockRestore()
  expect(live?.state().clock).toBe('handler')
  expect(heard[0]).toMatchObject({ at: performance.timeOrigin + 500 })
})

it('no press module (tests aside) imports from glass (press ← glass, never the reverse)', () => {
  const root = join(import.meta.dirname, '..')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path)
    }
  }
  walk(root)
  const offenders = files.filter(file =>
    /from\s+['"]((\.\.\/)+glass\/|@satinhq\/glass)/.test(readFileSync(file, 'utf8')),
  )
  expect(offenders.map(file => relative(root, file))).toEqual([])
})

describe('documents', () => {
  /** A second document (an iframe's, a window the app opened) and listener counts for both. */
  function twoDocuments() {
    const other = document.implementation.createHTMLDocument('popup')
    // A live frame's document has a window; removing the frame takes it away.
    let view: Window | null = window
    Object.defineProperty(other, 'defaultView', { configurable: true, get: () => view })
    const remote = other.createElement('button')
    vi.spyOn(remote, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 40, 40))
    other.body.append(remote)
    const counts = new Map<Document, number>()
    for (const owner of [document, other]) {
      const add = owner.addEventListener.bind(owner)
      const remove = owner.removeEventListener.bind(owner)
      counts.set(owner, 0)
      vi.spyOn(owner, 'addEventListener').mockImplementation((type, listener, options) => {
        counts.set(owner, counts.get(owner)! + 1)
        add(type, listener, options)
      })
      vi.spyOn(owner, 'removeEventListener').mockImplementation((type, listener, options) => {
        counts.set(owner, counts.get(owner)! - 1)
        remove(type, listener, options)
      })
    }
    return {
      other,
      remote,
      counts,
      removeFrame() {
        view = null
      },
    }
  }
  /** Starts a session on `element`; returns the causes of its end as they arrive. */
  function down(element: Element, id: number, kind: string) {
    const event = new PointerEvent('pointerdown', {
      bubbles: true,
      pointerId: id,
      pointerType: kind,
      isPrimary: true,
      button: 0,
      clientX: 30,
      clientY: 30,
    })
    const session = beginPressSession(event, { target: element, retention: 69 })!
    sessions.push(session)
    const ends: string[] = []
    session.subscribe(transition => {
      if (transition.type === 'end')
        ends.push(transition.reason ? `${transition.cause}:${transition.reason}` : transition.cause)
    })
    return ends
  }

  it('a session in a second document hears its own lift, and each document lets go of its listeners', () => {
    const { other, remote, counts } = twoDocuments()
    // A finger in this document, then a pen in the other one while it is still down.
    const here = down(target, 1, 'touch')
    const there = down(remote, 2, 'pen')
    pointer('pointerup', remote, { id: 2, kind: 'pen' })
    expect(there).toEqual(['up'])
    expect(here).toEqual([])
    // The first document's session ends after the second's: neither keeps a listener.
    pointer('pointerup', target, { id: 1 })
    expect(here).toEqual(['up'])
    expect(counts.get(document)).toBe(0)
    expect(counts.get(other)).toBe(0)
  })

  it("a cancel or an unmount mid-press releases that document's listeners only", () => {
    const { other, remote, counts } = twoDocuments()
    const here = down(target, 1, 'touch')
    const there = down(remote, 2, 'pen')
    pointer('pointercancel', remote, { id: 2, kind: 'pen' })
    expect(there).toEqual(['cancel'])
    expect(counts.get(other)).toBe(0)
    expect(counts.get(document)).toBeGreaterThan(0)
    // This document's control unmounts under the finger: its next input clears the session.
    target.remove()
    pointer('pointermove', document.body, { id: 1 })
    expect(here).toEqual(['clear:detached'])
    expect(counts.get(document)).toBe(0)
  })

  it("one window's blur, hiding or last lifted finger ends only that document's sessions", () => {
    const { remote } = twoDocuments()
    const here = down(target, 1, 'touch')
    const there = down(remote, 2, 'pen')
    window.dispatchEvent(new Event('blur'))
    expect(here).toEqual(['clear:blur'])
    expect(there).toEqual([])
    const again = down(target, 3, 'touch')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(again).toEqual(['clear:hidden'])
    expect(there).toEqual([])
  })

  it("a session in a removed frame ends at the next touch-down anywhere", () => {
    const { remote, removeFrame } = twoDocuments()
    const there = down(remote, 2, 'pen')
    removeFrame()
    const here = down(target, 1, 'touch')
    expect(there).toEqual(['clear:detached'])
    expect(here).toEqual([])
  })
})

it('observes pointer movement passively in capture and removes it at lift', () => {
  const add = vi.spyOn(document, 'addEventListener')
  const remove = vi.spyOn(document, 'removeEventListener')
  register(target)
  pointer('pointerdown', target)
  const move = add.mock.calls.find(([type]) => type === 'pointermove')
  expect(move?.[2]).toMatchObject({ passive: true, capture: true })
  pointer('pointerup', target)
  expect(remove).toHaveBeenCalledWith('pointermove', move?.[1], true)
})
