// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createScrollSurfaceRegistry } from './registry.ts'
import { insertionMotion } from './insertionMotion.ts'
import { SCROLL_POSITION_IDLE } from './readingPosition.ts'
import { createBottomInsetGeometry } from '../safe-area/bottomInsetGeometry.ts'
import { createScrollPositionController, type ScrollPositionOptions } from './position.ts'
import { beginHold, ownResumeGeometry, runResumeReaders } from '../app/resumeGeometry.ts'

let deliverLayout: (elements?: Element[]) => void
const cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.splice(0).forEach(stop => stop())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
function fixture(
  options: ScrollPositionOptions = {
    defaultScrollAnchor: 'bottom',
    maintainVisibleContentPosition: true,
  },
) {
  const surface = document.createElement('div')
  const content = document.createElement('div')
  surface.append(content)
  const owner = document.createElement('div')
  owner.dataset.satinSafeAreaInset = 'bottom'
  const accessory = document.createElement('div')
  accessory.dataset.satinInsetAccessory = 'true'
  owner.append(surface, accessory)
  document.body.append(owner)
  let width = 100
  let viewport = 100
  let extent = 300
  let shift = 0
  let offset = 0
  let unclampedOffset = false
  let synchronousScroll = false
  let writingScroll = false
  let frameId = 0
  const frames = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const advanceFrame = () => {
    const pending = [...frames.values()]
    frames.clear()
    pending.forEach(callback => callback(performance.now()))
  }
  const targets = new Map<string, HTMLElement>()
  const scrollHeight = () =>
    extent + (Number.parseFloat(surface.style.getPropertyValue('--satin-scroll-inset-bottom')) || 0)
  Object.defineProperties(surface, {
    scrollTop: {
      get: () => {
        if (!unclampedOffset) offset = Math.max(0, Math.min(scrollHeight() - viewport, offset))
        return offset
      },
      set: value => {
        const changed = offset !== value
        offset = value
        if (synchronousScroll && changed) {
          writingScroll = true
          surface.dispatchEvent(new Event('scroll'))
          writingScroll = false
        }
      },
    },
    clientWidth: { get: () => width },
    clientHeight: { get: () => viewport },
    scrollHeight: { get: scrollHeight },
  })
  const add = (id: string, position: number) => {
    const target = document.createElement('div')
    target.getBoundingClientRect = () =>
      ({
        top:
          position +
          shift -
          surface.scrollTop +
          (parseFloat(content.style.translate.split(' ')[1] ?? '0') || 0),
        height: 50,
      }) as DOMRect
    content.append(target)
    targets.set(id, target)
  }
  for (let index = 0; index < 6; index++) add(String(index), index * 50)
  surface.scrollTop = options.defaultScrollAnchor === 'bottom' ? extent - viewport : 0
  const NativeResizeObserver = ResizeObserver
  vi.stubGlobal(
    'ResizeObserver',
    class extends NativeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        super(callback)
        // An element with a `data-measured-height` reports that box height in its entry.
        deliverLayout = (elements = [surface, content, owner, accessory]) =>
          callback(
            elements.map(target => {
              const measured = (target as HTMLElement).dataset.measuredHeight
              return (measured === undefined
                ? { target }
                : {
                    target,
                    contentRect: { height: Number(measured) },
                  }) as unknown as ResizeObserverEntry
            }),
            this,
          )
      }
    },
  )
  const controller = createScrollPositionController(
    surface,
    content,
    targets,
    () => options,
    () => {},
  )
  cleanup.push(controller.dispose)
  return {
    surface,
    accessory,
    controller,
    add,
    frame: advanceFrame,
    layout: (elements?: Element[]) => deliverLayout(elements),
    settleLayout() {
      deliverLayout()
      advanceFrame()
      advanceFrame()
    },
    writingScroll: () => writingScroll,
    unclampedOffset(value: number) {
      unclampedOffset = true
      offset = value
    },
    clampOffset() {
      unclampedOffset = false
      controller.reconcile()
    },
    moveRows(amount: number) {
      shift += amount
      controller.reconcile()
    },
    synchronousScroll() {
      synchronousScroll = true
    },
    remove(id: string, height: number) {
      targets.get(id)?.remove()
      targets.delete(id)
      shift -= height
      extent -= height
      controller.targetsChanged()
      controller.reconcile()
    },
    grow(amount: number, notify = true) {
      extent += amount
      if (notify) controller.reconcile()
    },
    prepend(amount: number) {
      shift += amount
      extent += amount
      controller.reconcile()
    },
    reflow(amount: number) {
      width += 100
      shift += amount
      extent += amount
      controller.reconcile()
    },
    resize(height: number) {
      viewport = height
      controller.reconcile()
    },
    resizeAndPrepend(height: number, amount: number) {
      viewport = height
      shift += amount
      extent += amount
      controller.reconcile()
    },
    read(offset: number) {
      surface.scrollTop = offset
      surface.dispatchEvent(new Event('scroll'))
      surface.dispatchEvent(new Event('scrollend'))
    },
  }
}
it('follows appended and streamed content only while pinned, then resumes after jump to latest', () => {
  const run = fixture()
  expect(run.surface.scrollTop).toBe(200)
  run.grow(40)
  expect(run.surface.scrollTop).toBe(240)
  // WebKit can paint the new scroll offset before dispatching its scroll event.
  run.surface.scrollTop = 60
  run.grow(40)
  expect(run.surface.scrollTop).toBe(60)
  run.add('latest', 330)
  run.controller.targetsChanged()
  run.controller.scrollTo('latest', 'bottom')
  expect(run.surface.scrollTop).toBe(280)
  run.grow(30)
  expect(run.surface.scrollTop).toBe(310)
  // Navigation restoration takes precedence over the default bottom anchor.
  run.surface.scrollTop = 0
  run.controller.adoptRestoredOffset()
  run.grow(50)
  expect(run.surface.scrollTop).toBe(0)
})
it('follows an overflowing append after the transcript fits the viewport', () => {
  const run = fixture()
  run.read(0)
  run.resize(400)
  expect(run.surface.scrollTop).toBe(0)

  run.add('sent', 300)
  run.controller.targetsChanged()
  run.grow(150)

  expect(run.surface.scrollTop).toBe(50)
  expect(run.controller.followsEnd()).toBe(true)
})

it('retains a scrolled-up reader when an incoming message extends a long thread', () => {
  const run = fixture()
  run.read(60)
  run.add('incoming', 300)
  run.controller.targetsChanged()
  run.grow(50)

  expect(run.surface.scrollTop).toBe(60)
  expect(run.controller.followsEnd()).toBe(false)
})

it('keeps following its bottom when the page was resized while hidden', () => {
  const run = fixture()
  let visibility: DocumentVisibilityState = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  cleanup.push(() => delete (document as { visibilityState?: unknown }).visibilityState)
  const setVisibility = (next: DocumentVisibilityState) => {
    visibility = next
    document.dispatchEvent(new Event('visibilitychange'))
  }
  // iPadOS snapshots a hidden page at another size, and WebKit clamps the offset to that layout.
  // The clamp's scroll event arrives on return, after the size is back.
  setVisibility('hidden')
  run.surface.scrollTop = 120
  visibility = 'visible'
  run.surface.dispatchEvent(new Event('scroll'))
  setVisibility('visible')
  expect(run.surface.scrollTop).toBe(200)
  expect(run.controller.followsEnd()).toBe(true)
  // The visibility change can also come first.
  setVisibility('hidden')
  run.surface.scrollTop = 120
  setVisibility('visible')
  run.surface.dispatchEvent(new Event('scroll'))
  expect(run.surface.scrollTop).toBe(200)
  // A reader's own scroll after returning still leaves the bottom.
  run.read(50)
  expect(run.controller.followsEnd()).toBe(false)

  // A fitting app-switcher snapshot must not turn a reader into a bottom follower.
  setVisibility('hidden')
  run.resize(400)
  run.resize(100)
  setVisibility('visible')
  expect(run.controller.followsEnd()).toBe(false)
  const restored = run.surface.scrollTop
  run.grow(50)
  expect(run.surface.scrollTop).toBe(restored)
})
it('preserves the visible message through prepends and viewport changes while keeping a pinned bottom', () => {
  const run = fixture()
  run.read(65)
  run.prepend(150)
  expect(run.surface.scrollTop).toBe(215)
  run.resize(80)
  expect(run.surface.scrollTop).toBe(215)
  run.controller.scrollTo('5', 'bottom')
  expect(run.surface.scrollTop).toBe(370)
  run.resize(140)
  expect(run.surface.scrollTop).toBe(310)
})
it('resolves a late ID within its own scroller and lets user scrolling cancel an unresolved request', () => {
  const run = fixture()
  expect(run.controller.scrollTo('late', 'top')).toBe(false)
  run.add('late', 100)
  run.controller.targetsChanged()
  run.controller.reconcile()
  expect(run.surface.scrollTop).toBe(100)
  run.controller.scrollTo('cancelled', 'top')
  run.read(30)
  run.add('cancelled', 180)
  run.controller.targetsChanged()
  run.controller.reconcile()
  expect(run.surface.scrollTop).toBe(30)
  expect(document.documentElement.scrollTop).toBe(0)
})

it('aligns a requested message above the combined bottom accessory instead of beneath its glass', () => {
  const run = fixture({ defaultScrollAnchor: 'top' })
  run.surface.style.setProperty('--satin-scroll-inset-bottom', '30px')
  run.controller.scrollTo('2', 'bottom')
  expect(run.surface.scrollTop).toBe(80)
})

it("aligns a target below a primary scroll view's bar inset, not under the bar (reference)", () => {
  const run = fixture({})
  run.surface.dataset.satinPrimary = 'true'
  run.surface.style.paddingTop = '30px'
  run.surface.style.paddingBottom = '20px'
  run.controller.scrollTo('3', 'top')
  expect(run.surface.scrollTop).toBe(120)
  run.controller.scrollTo('1')
  expect(run.surface.scrollTop).toBe(20)
})
it('waits for laid-out row sizes before following streamed text', () => {
  let mutation!: MutationCallback
  let resized!: ResizeObserverCallback
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(callback: MutationCallback) {
        mutation = callback
      }
      observe() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    },
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resized = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const run = fixture()
  const original = run.surface.getBoundingClientRect.bind(run.surface)
  run.surface.getBoundingClientRect = () => {
    throw Error('Layout read during token delivery')
  }
  const text = document.createTextNode('next token')
  expect(() =>
    mutation(
      [{ type: 'childList', addedNodes: [text], removedNodes: [] }] as unknown as MutationRecord[],
      {} as MutationObserver,
    ),
  ).not.toThrow()
  run.surface.getBoundingClientRect = original
  run.grow(40, false)
  resized([], {} as ResizeObserver)
  expect(run.surface.scrollTop).toBe(240)
})

it('publishes a complete geometry snapshot before consumer callbacks can change layout', () => {
  let callbackRan = false
  const run = fixture({
    defaultScrollAnchor: 'bottom',
    onScrollGeometryChange: () => {
      callbackRan = true
    },
  })
  callbackRan = false
  const original = run.surface.getBoundingClientRect.bind(run.surface)
  run.surface.getBoundingClientRect = () => {
    if (callbackRan) throw Error('Layout read after consumer write')
    return original()
  }
  expect(() => run.grow(30)).not.toThrow()
  expect(callbackRan).toBe(true)
  expect(run.surface.scrollTop).toBe(230)
})

it('keeps the latest message above a growing or cleared composer in the inset publication turn', () => {
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))

  // An accessory ResizeObserver can publish after the transcript's observer has
  // already run. The new terminal inset must not wait for another observer turn.
  inset.publish(66)
  expect(run.surface.scrollTop).toBe(266)
  inset.publish(22)
  expect(run.surface.scrollTop).toBe(222)

  run.read(65)
  inset.publish(88)
  expect(run.surface.scrollTop).toBe(65)
})

it('hands an in-flight insertion to native scrolling without pulling the reader back down', () => {
  const run = fixture()
  animatePresentedContent(run.surface)
  run.add('new-message', 300)
  run.controller.targetsChanged()
  run.grow(50)
  expect(run.surface.scrollTop).toBe(250)
  run.surface.dispatchEvent(new Event('pointerdown'))
  expect(run.surface.scrollTop).toBe(250)
  const reading = run.surface.scrollTop
  run.add('next-message', 350)
  run.controller.targetsChanged()
  run.grow(50)
  expect(run.surface.scrollTop).toBe(reading)
  window.dispatchEvent(new Event('pointerup'))
  run.surface.dispatchEvent(new Event('scrollend'))
  expect(run.surface.scrollTop).toBeCloseTo(200, 0)
})

it('keeps a following bottom when idle arrives during insertion presentation without input', () => {
  const run = fixture()
  animatePresentedContent(run.surface)
  let visibility: DocumentVisibilityState = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  cleanup.push(() => delete (document as { visibilityState?: unknown }).visibilityState)
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  run.add('new-message', 300)
  run.grow(50)
  run.resize(200)
  run.resize(100)
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(run.surface.scrollTop).toBe(250)
  expect(insertionMotion(run.surface)).toBeDefined()
  run.surface.dispatchEvent(new Event('scrollend'))
  expect(run.surface.scrollTop).toBe(250)
  expect(run.controller.followsEnd()).toBe(true)
  // A composer or inset delivered after resume must still extend the pinned bottom.
  run.grow(65)
  expect(run.surface.scrollTop).toBe(315)
  expect(run.controller.followsEnd()).toBe(true)
})

function animatePresentedContent(surface: HTMLElement) {
  const content = surface.firstElementChild as HTMLElement
  const animate = vi.fn((frames: Keyframe[]) => {
    content.style.translate = String(frames[0]!.translate)
    return {
      cancel() {
        content.style.translate = ''
      },
      finished: new Promise(() => {}),
    } as unknown as Animation
  })
  content.animate = animate as typeof content.animate
  return animate
}

it('fulfills a pending terminal request with one insertion, without replaying it on resize', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const animate = animatePresentedContent(run.surface)
  run.controller.scrollTo('sent', 'bottom')
  run.add('sent', 300)
  run.grow(50)
  expect(animate).toHaveBeenCalledOnce()
  expect(animate.mock.calls[0]![0][0]!.translate).toBe('0 50px')
  run.controller.reconcile()
  expect(animate).toHaveBeenCalledOnce()
})

it('combines a pending send with the presented composer collapse', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  run.surface.style.paddingBottom = '66px'
  inset.publish(66)
  const animate = animatePresentedContent(run.surface)
  run.settleLayout()
  run.controller.scrollTo('sent', 'bottom')
  run.surface.style.paddingBottom = '22px'
  inset.publish(22)
  expect(animate.mock.calls[0]![0][0]!.translate).toBe('0 -44px')
  expect(insertionMotion(run.surface)?.stops).toEqual([
    [0, -44],
    [1, -44],
  ])
  run.add('sent', 300)
  run.grow(50)
  // New 50pt row minus the 44pt composer collapse, not a second 50pt rise.
  expect(animate.mock.calls[1]![0][0]!.translate).toBe('0 6px')
  run.controller.reconcile()
  expect(animate).toHaveBeenCalledTimes(2)
})

it('opens at the first composer inset, then animates composer growth and a new message', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  inset.publish(0)
  run.frame()
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  expect(run.surface.scrollTop).toBe(296)
  expect(animate).not.toHaveBeenCalled()
  run.settleLayout()
  run.surface.style.paddingBottom = '118px'
  inset.publish(118)
  expect(animate.mock.calls[0]![0][0]!.translate).toBe('0 22px')
  run.add('sent', 300)
  run.grow(50)
  expect(animate.mock.calls[1]![0][0]!.translate).toBe('0 72px')
})

it('settles a positive inner inset and the later parent contribution without insertion', () => {
  const run = fixture()
  const outer = createBottomInsetGeometry()
  const inner = createBottomInsetGeometry()
  cleanup.push(inner.attach(run.surface))
  let accessoryHeight = 0
  cleanup.push(
    outer.attach(
      document.createElement('div'),
      () => inner.publish(accessoryHeight + outer.value),
      inner,
    ),
  )
  const animate = animatePresentedContent(run.surface)
  accessoryHeight = 70
  run.surface.style.paddingBottom = '70px'
  inner.publish(accessoryHeight)
  run.frame()
  run.surface.style.paddingBottom = '96px'
  outer.publish(26)
  expect(run.surface.scrollTop).toBe(296)
  expect(animate).not.toHaveBeenCalled()
})

it('animates a message added by a reentrant scroll geometry callback during the initial inset', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  let append = false
  const run = fixture({
    defaultScrollAnchor: 'bottom',
    onScrollGeometryChange() {
      if (!append) return
      append = false
      run.add('sent', 300)
      run.grow(50)
    },
  })
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.synchronousScroll()
  append = true
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 50px')
})

it.each([true, false])('baselines the first inset before a pending target, present=%s', present => {
  const binding = { id: null as string | null, anchor: 'bottom' as const, onChange() {} }
  const run = fixture({ defaultScrollAnchor: 'bottom', scrollPosition: binding })
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  binding.id = present ? '5' : 'later'
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  run.controller.reconcile()
  expect(animate).not.toHaveBeenCalled()
})

it.each([false, true])('animates the first inset after zero has settled, appended=%s', appended => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  run.settleLayout()
  const animate = animatePresentedContent(run.surface)
  if (appended) {
    run.add('sent', 300)
    run.grow(50, false)
  }
  run.surface.style.paddingBottom = '52px'
  inset.publish(52)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe(appended ? '0 102px' : '0 52px')
})

it('animates an actual append while the initial inset layout is still settling', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.add('sent', 300)
  run.grow(50, false)
  run.surface.style.paddingBottom = '52px'
  inset.publish(52)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 50px')
  run.surface.style.paddingBottom = '78px'
  inset.publish(78)
  expect(animate).toHaveBeenCalledOnce()
  expect(run.surface.style.clipPath).toBe('inset(0 0 78px 0)')
})

it('does not insert a fitting transcript while its initial inset settles', () => {
  const run = fixture()
  run.resize(500)
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.surface.style.paddingBottom = '52px'
  inset.publish(52)
  expect(run.surface.scrollTop).toBe(0)
  expect(animate).not.toHaveBeenCalled()
})

it('cancels a same-height synchronous scroll before publishing its completed geometry', () => {
  const seen: { translate: string; writing: boolean }[] = []
  let record = false
  const options = {
    defaultScrollAnchor: 'bottom' as 'top' | 'bottom',
    maintainVisibleContentPosition: true,
    onScrollGeometryChange() {
      if (record)
        seen.push({
          translate: run.surface.firstElementChild!.getAttribute('style') ?? '',
          writing: run.writingScroll(),
        })
    },
  }
  const run = fixture(options)
  run.settleLayout()
  animatePresentedContent(run.surface)
  run.add('sent', 300)
  run.grow(50)
  expect(insertionMotion(run.surface)).toBeDefined()
  options.defaultScrollAnchor = 'top'
  run.surface.dispatchEvent(new Event('scrollend'))
  run.synchronousScroll()
  record = true
  run.moveRows(-20)
  expect(run.surface.scrollTop).toBe(230)
  expect(insertionMotion(run.surface)).toBeUndefined()
  expect(seen).toHaveLength(1)
  expect(seen[0]?.writing).toBe(false)
  expect(seen[0]?.translate).not.toContain('50px')
})

it('adopts an explicit jump from a scrolled-up position without replaying an append', () => {
  const run = fixture()
  const animate = animatePresentedContent(run.surface)
  run.read(60)
  run.controller.scrollTo('sent', 'bottom')
  run.add('sent', 300)
  run.grow(50)
  expect(run.surface.scrollTop).toBe(250)
  run.controller.reconcile()
  expect(animate).not.toHaveBeenCalled()
})

it('sees a queued typing replacement before a React layout-effect reconciliation', () => {
  const run = fixture()
  const content = run.surface.firstElementChild as HTMLElement
  const terminal = content.lastElementChild!
  const typing = document.createElement('span')
  terminal.append(typing, document.createElement('svg'))
  run.controller.reconcile()
  content.animate = vi.fn(() => ({ cancel() {} }) as unknown as Animation)
  typing.replaceWith(document.createElement('p'))
  run.grow(-2)
  expect(insertionMotion(run.surface)?.stops[0]?.[1]).toBe(-2)
  expect(content.animate).toHaveBeenCalledOnce()
  run.controller.reconcile()
  expect(content.animate).toHaveBeenCalledOnce()
})

it('waits for the inset owner layout delivery rather than elapsed frames', () => {
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.frame()
  run.frame()
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  expect(animate).not.toHaveBeenCalled()
  run.settleLayout()
  run.surface.style.paddingBottom = '118px'
  inset.publish(118)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 22px')
})

it.each([false, true])('keeps a hidden initial inset pending, delivered=%s', delivered => {
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  if (delivered) run.layout()
  run.resize(0)
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  run.layout()
  run.frame()
  run.frame()
  run.resize(100)
  expect(run.surface.scrollTop).toBe(296)
  expect(animate).not.toHaveBeenCalled()
  run.settleLayout()
  run.surface.style.paddingBottom = '118px'
  inset.publish(118)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 22px')
})

it.each([20, 50, 80])(
  'animates the append independently of an initial inset shrink of %s',
  shrink => {
    const run = fixture()
    const inset = createBottomInsetGeometry()
    cleanup.push(inset.attach(run.surface))
    run.surface.style.paddingBottom = '96px'
    inset.publish(96)
    const animate = animatePresentedContent(run.surface)
    run.add('sent', 300)
    run.grow(50, false)
    run.surface.style.paddingBottom = `${96 - shrink}px`
    inset.publish(96 - shrink)
    expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 50px')
  },
)

it('keeps a nonzero subpixel append when an initial inset shrinks', () => {
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  const animate = animatePresentedContent(run.surface)
  run.add('sent', 300)
  run.grow(0.25, false)
  run.surface.style.paddingBottom = '16px'
  inset.publish(16)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 0.25px')
})

it('waits for separately delivered inset owners before closing initial layout', () => {
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.layout([run.surface, run.surface.firstElementChild!])
  run.frame()
  run.frame()
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  expect(animate).not.toHaveBeenCalled()
  run.settleLayout()
  run.surface.style.paddingBottom = '118px'
  inset.publish(118)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 22px')
})

it('opens at a composer whose first measured height arrives on a later layout', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.accessory.dataset.measuredHeight = '0'
  run.layout()
  run.frame()
  run.frame()
  run.accessory.dataset.measuredHeight = '96'
  run.layout([run.accessory])
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  expect(run.surface.scrollTop).toBe(296)
  expect(animate).not.toHaveBeenCalled()
  run.frame()
  run.surface.style.paddingBottom = '118px'
  inset.publish(118)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 22px')
})

it("animates an accessory that first appears after the reader's input", () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.accessory.dataset.measuredHeight = '0'
  run.layout()
  run.frame()
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  run.frame()
  run.accessory.dataset.measuredHeight = '96'
  run.layout([run.accessory])
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  expect(run.surface.scrollTop).toBe(296)
  expect(animate).toHaveBeenCalledOnce()
})

it('settles opening around an accessory that stays at zero height', () => {
  vi.spyOn(performance, 'now').mockReturnValue(100)
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.accessory.dataset.measuredHeight = '0'
  run.layout()
  for (let frame = 0; frame < 120; frame++) run.frame()
  // Long after opening, the accessory appears: an ordinary resize, not part of opening.
  run.accessory.dataset.measuredHeight = '96'
  run.layout([run.accessory])
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  expect(run.surface.scrollTop).toBe(296)
  expect(animate).toHaveBeenCalledOnce()
})

it('keeps initial layout open when its closing reconcile cannot adopt the inset', () => {
  const run = fixture()
  const inset = createBottomInsetGeometry()
  cleanup.push(inset.attach(run.surface))
  const animate = animatePresentedContent(run.surface)
  run.layout()
  // WebKit can leave the old offset beyond the shrunken range until it clamps.
  run.unclampedOffset(400)
  run.surface.style.paddingBottom = '96px'
  inset.publish(96)
  run.frame()
  expect(animate).not.toHaveBeenCalled()
  run.clampOffset()
  expect(run.surface.scrollTop).toBe(296)
  expect(animate).not.toHaveBeenCalled()
  // Successful adoption closes the window without another owner delivery.
  run.surface.style.paddingBottom = '118px'
  inset.publish(118)
  expect(animate.mock.calls[0]?.[0][0]?.translate).toBe('0 22px')
})

it('keeps a plain reader and its checkpoint through hidden reflow and a changed resume width', () => {
  const run = fixture({})
  run.read(113)
  let visibility: DocumentVisibilityState = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  cleanup.push(() => delete (document as { visibilityState?: unknown }).visibilityState)
  const registry = createScrollSurfaceRegistry({ development: false })
  cleanup.push(
    registry.register({
      id: 'reader',
      axis: 'vertical',
      primary: true,
      element: run.surface,
      captureReadingPosition: () => run.controller.captureReadingPosition(),
      canRestoreReadingPosition: () => run.controller.canRestoreReadingPosition(),
      restoreReadingAnchor: anchor => run.controller.restoreReadingAnchor(anchor),
    }),
  )
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  run.surface.scrollTop = 0
  run.reflow(80)
  run.surface.dispatchEvent(new Event('scroll'))
  const saved = registry.capture().get('reader')!
  expect(saved.anchor).toEqual({ id: '2', top: -13 })
  run.reflow(40)
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(run.surface.scrollTop).toBe(233)
  run.surface.scrollTop = 0
  run.controller.adoptRestoredOffset()
  run.surface.scrollTo = options => {
    run.surface.scrollTop = (options as ScrollToOptions).top ?? 0
  }
  registry.restore(new Map([['reader', saved]]))
  expect(run.surface.scrollTop).toBe(233)
  run.read(150)
  run.controller.scrollTo('4', 'top')
  run.surface.dispatchEvent(new Event('scrollend'))
  expect(run.controller.readingAnchor()?.id).toBe('4')
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  run.prepend(50)
  run.add('earlier', -100)
  run.remove('0', 50)
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(run.controller.readingAnchor()).toEqual({ id: '4', top: 0 })
  visibility = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  run.controller.scrollTo('3', 'top')
  visibility = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  run.surface.dispatchEvent(new Event('scrollend'))
  expect(run.controller.readingAnchor()).toEqual({ id: '3', top: 0 })
})
it('keeps a plain reader through visible width reflow without following appended rows', () => {
  const run = fixture({})
  run.read(113)
  run.reflow(80)
  expect(run.surface.scrollTop).toBe(193)
  run.prepend(50)
  expect(run.surface.scrollTop).toBe(193)
  run.grow(100)
  expect(run.surface.scrollTop).toBe(193)
})

// Native iOS 27: a ScrollView over an eager VStack keeps its offset when rows are inserted,
// removed or collapsed above the reader. Without maintainVisibleContentPosition, so does Satin.
it.each<[string, ScrollPositionOptions]>([
  ['a ref alone', {}],
  ['a top anchor', { defaultScrollAnchor: 'top' }],
  ['a geometry observer', { onScrollGeometryChange() {} }],
  ['a bound position', { scrollPosition: { id: null, onChange() {} } }],
  ['a bottom anchor scrolled up', { defaultScrollAnchor: 'bottom' }],
  ['keeping visible content turned off', { maintainVisibleContentPosition: false }],
])('keeps its offset when rows change above the reader, with %s', (_, options) => {
  const run = fixture(options)
  run.read(65)
  run.prepend(150)
  expect(run.surface.scrollTop).toBe(65)
  run.moveRows(-40)
  expect(run.surface.scrollTop).toBe(65)
})

it('keeps the row being read through edits above it when asked to', () => {
  const run = fixture({ maintainVisibleContentPosition: true })
  run.read(65)
  run.prepend(150)
  expect(run.surface.scrollTop).toBe(215)
  run.moveRows(-40)
  expect(run.surface.scrollTop).toBe(175)
})

it('does not move the reader to an anchor that is not laid out when content changes above it', () => {
  const run = fixture({ maintainVisibleContentPosition: true })
  run.read(65)
  expect(run.controller.readingAnchor()?.id).toBe('1')
  // hidden and display:none both lay the target out as an empty box at the origin.
  const anchor = run.surface.firstElementChild!.children[1] as HTMLElement
  anchor.hidden = true
  anchor.getBoundingClientRect = () => ({ top: 0, height: 0 }) as DOMRect
  run.prepend(150)
  expect(run.surface.scrollTop).toBe(65)
})

it('keeps the row being read as close as the range allows when edits push it past an end', () => {
  const nearTop = fixture({ maintainVisibleContentPosition: true })
  nearTop.read(30)
  nearTop.moveRows(-40)
  expect(nearTop.surface.scrollTop).toBe(0)
  cleanup.splice(0).forEach(stop => stop())
  document.body.replaceChildren()
  const nearBottom = fixture({ maintainVisibleContentPosition: true })
  nearBottom.read(150)
  nearBottom.moveRows(80)
  expect(nearBottom.surface.scrollTop).toBe(200)
})

it('goes idle after keeping the row being read', () => {
  vi.useFakeTimers()
  const run = fixture({ maintainVisibleContentPosition: true })
  // After the controller's own disposal, which still cancels its frames.
  cleanup.push(() => vi.useRealTimers())
  let idles = 0
  run.surface.addEventListener(SCROLL_POSITION_IDLE, () => idles++)
  run.read(65)
  run.prepend(150)
  vi.advanceTimersByTime(150 * 20)
  expect(run.surface.scrollTop).toBe(215)
  expect(idles).toBeLessThanOrEqual(3)
})

it('settles when a geometry callback resizes content above the row being read', () => {
  let armed = false
  let grown = false
  let calls = 0
  const run = fixture({
    maintainVisibleContentPosition: true,
    onScrollGeometryChange() {
      calls++
      if (!armed || grown) return
      grown = true
      run.prepend(30)
    },
  })
  run.read(65)
  armed = true
  calls = 0
  run.prepend(150)
  expect(run.surface.scrollTop).toBe(245)
  expect(calls).toBeLessThanOrEqual(3)
  run.controller.reconcile()
  expect(run.surface.scrollTop).toBe(245)
})

it('keeps the row being read when the viewport resizes in the same layout as an edit above', () => {
  const run = fixture({ maintainVisibleContentPosition: true })
  run.read(65)
  run.resizeAndPrepend(80, 50)
  expect(run.surface.scrollTop).toBe(115)
})

it('reference adopts an append baseline while a finger holds a pinned chat', () => {
  const run = fixture()
  const animate = animatePresentedContent(run.surface)
  run.surface.dispatchEvent(new Event('pointerdown'))
  run.add('held-message', 300)
  run.grow(50)
  expect(run.surface.scrollTop).toBe(200)
  expect(animate).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('pointerup'))
  run.surface.dispatchEvent(new Event('scrollend'))
  expect(run.surface.scrollTop).toBe(250)
  expect(run.controller.followsEnd()).toBe(true)
  expect(animate).not.toHaveBeenCalled()
})

function visibilityControl() {
  let visibility: DocumentVisibilityState = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  cleanup.push(() => delete (document as { visibilityState?: unknown }).visibilityState)
  return (next: DocumentVisibilityState) => {
    visibility = next
    document.dispatchEvent(new Event('visibilitychange'))
  }
}

it('a following view on an abandoned switch reconciles after the geometry owner commits', () => {
  const run = fixture()
  expect(run.surface.scrollTop).toBe(200)
  const setVisibility = visibilityControl()
  cleanup.push(ownResumeGeometry())
  // The switcher pictures begin; the page is never seen hidden.
  beginHold()
  run.grow(100, false)
  setVisibility('visible')
  // Not against the held layout: the owner has not committed the returning window yet.
  expect(run.surface.scrollTop).toBe(200)
  runResumeReaders()
  expect(run.surface.scrollTop).toBe(300)
})

it('reconciles a return once when the owner commits before visibilitychange', () => {
  const run = fixture()
  // After the fixture, so its controller is disposed before real timers return.
  vi.useFakeTimers()
  cleanup.push(() => vi.useRealTimers())
  const setVisibility = visibilityControl()
  cleanup.push(ownResumeGeometry())
  beginHold()
  setVisibility('hidden')
  run.grow(100, false)
  // The owner takes the return at focus and runs its readers.
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  runResumeReaders()
  expect(run.surface.scrollTop).toBe(300)
  // The late visibilitychange belongs to the return the owner already reconciled: it neither
  // reconciles again nor leaves a deferred reconcile behind.
  const timers = vi.getTimerCount()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(run.surface.scrollTop).toBe(300)
  expect(vi.getTimerCount()).toBe(timers)
})
