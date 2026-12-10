// @vitest-environment happy-dom
import { act, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { NavigatorHost } from './NavigatorHost.tsx'
import { createScreenRegistry, defineScreen } from './registry.ts'
import { createNavigator } from './store.ts'
import { Screen, ScreenChromeContext, ToolbarItem, createScreenChrome } from '../public/chrome.tsx'
import { ScrollSurface } from '../scroll/ScrollSurface.tsx'
import { setProgrammaticScrollTop } from '../scroll/nativeScroll.ts'

vi.mock('../glass/GlassEffect.tsx', () => ({
  GlassBackground: () => null,
  ToolbarGroup: ({ children }: { children: ReactNode }) => children,
  ToolbarSpacer: () => null,
  GlassEffect: ({ children, style }: { children: ReactNode; style?: CSSProperties }) => (
    <div style={style}>{children}</div>
  ),
  GlassLayer: ({ children }: HTMLAttributes<HTMLDivElement>) => <div>{children}</div>,
}))
vi.mock('../root/runtimeContext.ts', () => ({
  useLayoutClass: () => ({ horizontal: 'compact' }),
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: 'compact' },
    metrics: { layoutViewport: { width: 390 }, screen: { width: 390, height: 844 } },
  }),
}))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: ReactNode }) => children,
}))

let root: Root | undefined
let container: HTMLDivElement | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = undefined
  container?.remove()
  container = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('preserves linear collapse on large-title search pages without hiding the large title', () => {
  const registry = createScreenRegistry(
    defineScreen('search', {
      navigation: { title: 'Inbox', display: 'large' },
      component: () => (
        <Screen title="Inbox" titleDisplay="large">
          <ScrollSurface id="inbox" axis="vertical">
            <div data-satin-search="true" />
            <div style={{ height: 1200 }}>Rows</div>
          </ScrollSurface>
        </Screen>
      ),
    }),
  )
  const navigator = createNavigator({ registry, initial: { id: 'search' } })
  act(() =>
    root!.render(
      <MaterialEffectContext value={{ ready: true, regions: { invalidate: () => {} } } as never}>
        <ScreenChromeContext value={createScreenChrome()}>
          <NavigatorHost navigator={navigator} />
        </ScreenChromeContext>
      </MaterialEffectContext>,
    ),
  )
  const scroller = container!.querySelector<HTMLElement>('[data-satin-scroll="inbox"]')!
  // Move the search drawer directly under scroller as SearchDrawer renders it.
  const drawer = scroller.querySelector<HTMLElement>('[data-satin-search="true"]')!
  scroller.prepend(drawer)
  const layer = container!.querySelector<HTMLElement>('[data-satin-navigation-title-layer]')!
  const h1 = scroller.querySelector<HTMLElement>('[data-satin-scroll-title]')!

  scroller.scrollTop = 34
  scroller.dispatchEvent(new Event('scroll'))
  const mid = Number(layer.style.getPropertyValue('--satin-large-title-collapsed'))
  expect(mid).toBeGreaterThan(0.4)
  expect(mid).toBeLessThan(0.6)
  expect(h1.hasAttribute('data-satin-large-title-collapsed')).toBe(false)

  scroller.scrollTop = 60
  scroller.dispatchEvent(new Event('scroll'))
  expect(layer.style.getPropertyValue('--satin-large-title-collapsed')).toBe('1')
  expect(h1.hasAttribute('data-satin-large-title-collapsed')).toBe(false)
})

it('animates late subtitle slots, keeps remounted large titles collapsed, and suppresses animation on programmatic scroll restore', async () => {
  let setShowSubtitle!: (v: boolean) => void
  let setExtraContentTop!: (v: number) => void
  let contentTopPx = 153
  const resizeCallbacks: Array<() => void> = []
  const observeSpy = vi.fn()
  const unobserveSpy = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb)
      }
      observe = observeSpy
      unobserve = unobserveSpy
      disconnect() {}
    },
  )

  function DynamicScreen() {
    const [showSub, setShowSub] = useState(false)
    const [extra, setExtra] = useState(0)
    setShowSubtitle = setShowSub
    setExtraContentTop = setExtra
    return (
      <Screen
        title="Library"
        titleDisplay="large"
        toolbar={
          showSub ? (
            <ToolbarItem placement="subtitle">
              <span>42 items</span>
            </ToolbarItem>
          ) : undefined
        }
      >
        <ScrollSurface id="lib" axis="vertical">
          <div id="lib-body" data-extra={extra} style={{ height: 1200 }}>
            Body
          </div>
        </ScrollSurface>
      </Screen>
    )
  }

  const registry = createScreenRegistry(
    defineScreen('lib', {
      navigation: { title: 'Library', display: 'large' },
      component: () => <DynamicScreen />,
    }),
  )
  const navigator = createNavigator({ registry, initial: { id: 'lib' } })
  act(() =>
    root!.render(
      <MaterialEffectContext value={{ ready: true, regions: { invalidate: () => {} } } as never}>
        <ScreenChromeContext value={createScreenChrome()}>
          <NavigatorHost navigator={navigator} />
        </ScreenChromeContext>
      </MaterialEffectContext>,
    ),
  )

  const scroller = container!.querySelector<HTMLElement>('[data-satin-scroll="lib"]')!
  const edge = container!.querySelector<HTMLElement>('[data-satin-scroll-edge]')!
  const body = container!.querySelector<HTMLElement>('#lib-body')!
  const layer = container!.querySelector<HTMLElement>('[data-satin-navigation-title-layer]')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 101))
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, contentTopPx - scroller.scrollTop, 390, 1200),
  )
  // Trigger initial threshold measurement with mocked geometry.
  for (const cb of resizeCallbacks) cb()

  const animatedEls: HTMLElement[] = []
  const origAnimate = HTMLElement.prototype.animate
  HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement) {
    animatedEls.push(this)
    return { cancel: vi.fn(), playState: 'finished' } as unknown as Animation
  })
  try {
    // 1. Programmatic scroll restoration lands collapsed without calling animate().
    setProgrammaticScrollTop(scroller, 200)
    scroller.dispatchEvent(new Event('scroll'))
    expect(layer.style.getPropertyValue('--satin-large-title-collapsed')).toBe('1')
    expect(
      scroller
        .querySelector('[data-satin-scroll-title]')!
        .getAttribute('data-satin-large-title-collapsed'),
    ).toBe('true')
    expect(animatedEls).toHaveLength(0)

    // 2. Remounting <h1> while collapsed immediately syncs data-satin-large-title-collapsed="true".
    const flow = scroller.querySelector<HTMLElement>('[data-satin-scroll-content]')!
    const oldH1 = flow.querySelector<HTMLElement>('[data-satin-scroll-title]')!
    const newH1 = document.createElement('h1')
    newH1.setAttribute('data-satin-scroll-title', 'true')
    newH1.textContent = 'Library'
    oldH1.replaceWith(newH1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(newH1.getAttribute('data-satin-large-title-collapsed')).toBe('true')

    // 3. Scroll back to top (user scroll), then mount subtitle slot late and collapse again.
    scroller.scrollTop = 0
    scroller.dispatchEvent(new Event('scroll'))
    expect(layer.style.getPropertyValue('--satin-large-title-collapsed')).toBe('0')
    act(() => {
      setShowSubtitle(true)
      setExtraContentTop(1)
    })
    // Simulate a taller largeSubtitle shifting resting content top from 153 to 175 (threshold 74).
    contentTopPx = 175
    for (const cb of resizeCallbacks) cb()
    animatedEls.length = 0
    // At scrollTop 60 (past old 52 pt threshold, before new 74 pt threshold), still expanded.
    scroller.scrollTop = 60
    scroller.dispatchEvent(new Event('scroll'))
    expect(layer.style.getPropertyValue('--satin-large-title-collapsed')).toBe('0')
    expect(animatedEls).toHaveLength(0)

    // Crossing the re-measured 74 + 2 = 76 pt threshold animates h1, strong, AND the late subtitle slot.
    scroller.scrollTop = 80
    scroller.dispatchEvent(new Event('scroll'))
    expect(layer.style.getPropertyValue('--satin-large-title-collapsed')).toBe('1')
    const subSlot = layer.querySelector<HTMLElement>(
      "[data-satin-navigation-title-slot='subtitle']",
    )!
    expect(animatedEls).toContain(newH1)
    expect(animatedEls).toContain(subSlot)

    // 4. Scrolling further while already collapsed produces zero DOM mutation records.
    const mutations: MutationRecord[] = []
    const observer = new MutationObserver(records => mutations.push(...records))
    observer.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      childList: true,
    })
    for (const nextTop of [96, 120, 160, 220, 300]) {
      scroller.scrollTop = nextTop
      scroller.dispatchEvent(new Event('scroll'))
    }
    mutations.push(...observer.takeRecords())
    observer.disconnect()
    expect(mutations).toHaveLength(0)

    // 5. Mounting and unmounting non-first direct rows while scrolling triggers zero re-measures.
    const edgeRectSpy = vi.mocked(edge.getBoundingClientRect)
    const bodyRectSpy = vi.mocked(body.getBoundingClientRect)
    edgeRectSpy.mockClear()
    bodyRectSpy.mockClear()
    const rowA = document.createElement('div')
    const rowB = document.createElement('div')
    flow.append(rowA, rowB)
    await new Promise(resolve => setTimeout(resolve, 0))
    rowA.remove()
    const rowC = document.createElement('div')
    flow.append(rowC)
    scroller.scrollTop = 340
    scroller.dispatchEvent(new Event('scroll'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(edgeRectSpy).toHaveBeenCalledTimes(0)
    expect(bodyRectSpy).toHaveBeenCalledTimes(0)

    // 6. With a zero-size anchor ahead of the first sized sibling, inserting a new sized sibling
    // after the anchor triggers threshold re-measurement.
    const anchor = document.createElement('div')
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 0, 0))
    body.before(anchor)
    await new Promise(resolve => setTimeout(resolve, 0))
    edgeRectSpy.mockClear()
    const banner = document.createElement('div')
    vi.spyOn(banner, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 140 - scroller.scrollTop, 390, 32),
    )
    anchor.after(banner)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(edgeRectSpy.mock.calls.length).toBeGreaterThan(0)
    // Swapping a non-first sibling after banner still causes zero re-measures.
    edgeRectSpy.mockClear()
    const tail = document.createElement('div')
    flow.append(tail)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(edgeRectSpy).toHaveBeenCalledTimes(0)

    // 7. Firing ResizeObserver when tracked elements have not changed must NOT call observe/unobserve
    // again (re-observing the same element inside ResizeObserver triggers an infinite 60 fps idle loop).
    observeSpy.mockClear()
    unobserveSpy.mockClear()
    for (const cb of resizeCallbacks) cb()
    expect(observeSpy).toHaveBeenCalledTimes(0)
    expect(unobserveSpy).toHaveBeenCalledTimes(0)
  } finally {
    HTMLElement.prototype.animate = origAnimate
  }
})

it('collapses again when an upward fling stops inside its lead, and flips once on a fast pass', () => {
  const resizeCallbacks: Array<() => void> = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const registry = createScreenRegistry(
    defineScreen('lib', {
      navigation: { title: 'Library', display: 'large' },
      component: () => (
        <Screen title="Library" titleDisplay="large">
          <ScrollSurface id="lib" axis="vertical">
            <div id="lib-body" style={{ height: 1200 }}>
              Body
            </div>
          </ScrollSurface>
        </Screen>
      ),
    }),
  )
  const navigator = createNavigator({ registry, initial: { id: 'lib' } })
  act(() =>
    root!.render(
      <MaterialEffectContext value={{ ready: true, regions: { invalidate: () => {} } } as never}>
        <ScreenChromeContext value={createScreenChrome()}>
          <NavigatorHost navigator={navigator} />
        </ScreenChromeContext>
      </MaterialEffectContext>,
    ),
  )
  const scroller = container!.querySelector<HTMLElement>('[data-satin-scroll="lib"]')!
  const edge = container!.querySelector<HTMLElement>('[data-satin-scroll-edge]')!
  const body = container!.querySelector<HTMLElement>('#lib-body')!
  const layer = container!.querySelector<HTMLElement>('[data-satin-navigation-title-layer]')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 101))
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 153 - scroller.scrollTop, 390, 1200),
  )
  for (const cb of resizeCallbacks) cb()
  const origAnimate = HTMLElement.prototype.animate
  HTMLElement.prototype.animate = vi.fn(
    () => ({ cancel: vi.fn(), playState: 'finished' }) as unknown as Animation,
  )
  vi.useFakeTimers()
  const collapsed = () => layer.style.getPropertyValue('--satin-large-title-collapsed')
  const scrollAt = (top: number, at: number) => {
    scroller.scrollTop = top
    const event = new Event('scroll')
    Object.defineProperty(event, 'timeStamp', { value: at })
    scroller.dispatchEvent(event)
  }
  try {
    scrollAt(200, 1000)
    expect(collapsed()).toBe('1')

    // 300 pt/s upward: the title expands once and stays expanded past the 54 pt line.
    const flips: number[] = []
    let last = collapsed()
    for (let frame = 1, top = 90; top >= 20; frame += 1, top -= 5) {
      scrollAt(top, 2000 + frame * 16.67)
      if (collapsed() !== last) flips.push(top)
      last = collapsed()
    }
    expect(flips).toHaveLength(1)
    expect(collapsed()).toBe('0')

    // A fast fling caught by a tap at 65 pt (13 pt past the bar line): it expands on the last
    // scroll event, then collapses again once no further scroll event arrives.
    scrollAt(200, 4000)
    scrollAt(100, 4500)
    scrollAt(85, 4516.7)
    scrollAt(65, 4533.3)
    expect(collapsed()).toBe('0')
    vi.advanceTimersByTime(150)
    expect(collapsed()).toBe('1')

    // 400 pt/s upward: expands early, then a 0.5 pt wobble back does not collapse it.
    scrollAt(200, 6000)
    scrollAt(72, 6500)
    scrollAt(65.3, 6516.7)
    scrollAt(58.6, 6533.3)
    expect(collapsed()).toBe('0')
    scrollAt(59.1, 6550)
    expect(collapsed()).toBe('0')

    // A long task holds the next scroll event back past the settle time while the content keeps
    // moving up: the settle waits instead of collapsing at a stale offset.
    scrollAt(200, 8000)
    scrollAt(100, 8500)
    scrollAt(85, 8516.7)
    scrollAt(65, 8533.3)
    expect(collapsed()).toBe('0')
    scroller.scrollTop = 40
    vi.advanceTimersByTime(150)
    expect(collapsed()).toBe('0')
    scrollAt(40, 8700)
    expect(collapsed()).toBe('0')
  } finally {
    vi.useRealTimers()
    HTMLElement.prototype.animate = origAnimate
  }
})
