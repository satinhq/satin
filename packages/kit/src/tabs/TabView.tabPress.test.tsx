// @vitest-environment happy-dom
import { act, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Tab, TabView } from './TabView.tsx'
import { MaterialEffectContext, type RegisteredTabBar } from '../glass/liquidContext.ts'
import { GlassPresentation } from '../glass/GlassPresentation.tsx'
import { ProductionGlassRuntime } from '../glass/webgpu/production.ts'
import type { RuntimeOptions } from '../glass/renderSpecs.ts'
import { installRenderClock } from '../../test/renderClock.ts'

type LiveRuntime = {
  options: RuntimeOptions
  sent: Array<Record<string, unknown>>
  tabPointerDown: ProductionGlassRuntime['tabPointerDown']
  tabPointerMove: ProductionGlassRuntime['tabPointerMove']
  tabPointerUp: ProductionGlassRuntime['tabPointerUp']
  setTabSelection: ProductionGlassRuntime['setTabSelection']
  handleTabLensLifted: (lifted: boolean) => void
}

const runtimeState = vi.hoisted(() => ({
  current: undefined as LiveRuntime | undefined,
}))

vi.mock('../root/runtimeContext.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useLayoutClass: () => ({ horizontal: 'compact', vertical: 'regular' }),
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: 'compact' },
    metrics: {
      layoutViewport: { width: 390, height: 844 },
      screen: { width: 390, height: 844 },
      insets: { top: 0, right: 0, bottom: 34, left: 0 },
      physicalInsets: { top: 47, right: 0, bottom: 34, left: 0 },
    },
  }),
}))
vi.mock('../safe-area/useSafeAreaMetrics.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useSafeAreaMetrics: () => ({
    layoutViewport: { width: 390, height: 844 },
    screen: { width: 390, height: 844 },
    insets: { top: 0, right: 0, bottom: 34, left: 0 },
    physicalInsets: { top: 47, right: 0, bottom: 34, left: 0 },
    viewportFit: 'auto',
    orientation: 'portrait',
  }),
}))
vi.mock('../navigation/NavigationChrome.tsx', () => ({ NavigationChrome: () => null }))
vi.mock('../reachability/react.tsx', async importOriginal => ({
  ...(await importOriginal<typeof import('../reachability/react.tsx')>()),
  ReachabilityRoute: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('../glass/context.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useGlassMaterialContext: () => ({ chromeLayer: null, registerRegion: () => () => {} }),
}))
vi.mock('../glass/webgpu/production.ts', async importOriginal => {
  const original = await importOriginal<typeof import('../glass/webgpu/production.ts')>()
  const Base = original.ProductionGlassRuntime
  const createStub = (options: RuntimeOptions) => {
    const sent: Array<Record<string, unknown>> = []
    const instance = Object.create(Base.prototype) as LiveRuntime & Record<string, unknown>
    Object.assign(instance, {
      options,
      sent,
      pointer: false,
      navigationActive: false,
      pointerX: 0,
      pointerY: undefined,
      pointerStart: 0,
      pointerIndex: 0,
      domSelectedTabIndex: options.geometry.tabBarSelectedIndex ?? 0,
      tabLensLifted: false,
      pendingTabCommitIndex: undefined,
      pendingTabTransitionManaged: false,
      lastScrollAt: 0,
      minimize: { compact: false, behavior: 'never', unbind() {}, setBehavior() {} },
      fire: (msg: Record<string, unknown>) => sent.push(msg),
      commitAppearance() {},
      updateGeometry(next: Record<string, unknown>) {
        instance.options = {
          ...instance.options,
          geometry: { ...instance.options.geometry, ...next },
        }
      },
      setTabBarMinimizeBehavior() {},
      setContentHost() {},
      regionDiagnostics() {
        return []
      },
      resetMetrics() {},
      setGlassEnabled() {},
      setLensMode() {},
      setScroll() {},
      startLiquidMotion() {},
      dispose() {},
      detach() {},
    })
    runtimeState.current = instance
    options.onPresented?.(true)
    return Promise.resolve(instance)
  }
  const Mocked = Object.assign(function ProductionGlassRuntime() {}, {
    prototype: Base.prototype,
    create: createStub,
  })
  return { ...original, ProductionGlassRuntime: Mocked }
})

let root: Root
let host: HTMLDivElement
let scroller: HTMLDivElement
let content: HTMLDivElement

beforeEach(() => {
  runtimeState.current = undefined
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  scroller = document.createElement('div')
  content = document.createElement('div')
  document.body.append(host, scroller, content)
  // happy-dom has no layout; give the tab bar's inset host the measured 348 x 62 pt dock frame so
  // GlassPresentation treats the bar as visible, as it is on a phone.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const frame = this.dataset.satinTabInset
      ? { x: 21, y: 761, width: 348, height: 62 }
      : { x: 0, y: 0, width: 0, height: 0 }
    return {
      ...frame,
      top: frame.y,
      left: frame.x,
      right: frame.x + frame.width,
      bottom: frame.y + frame.height,
      toJSON() {},
    } as DOMRect
  })
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  scroller.remove()
  content.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function Harness({
  preparingSources = false,
  children,
}: {
  preparingSources?: boolean
  children: ReactNode
}) {
  const [tabs, setTabs] = useState<RegisteredTabBar>()
  const registerTabs = useCallback((_id: string, next: RegisteredTabBar | undefined) => {
    setTabs(next)
  }, [])
  return (
    <MaterialEffectContext
      value={{
        backend: 'webgpu',
        ready: true,
        preparingSources,
        registerTabs,
      }}
    >
      {children}
      <GlassPresentation
        consumer={{
          backend: 'webgpu',
          scroller,
          content,
          onReady() {},
          tabs,
        }}
      />
    </MaterialEffectContext>
  )
}

function dragToTab(rt: LiveRuntime, fromX: number, fromIdx: number, toX: number) {
  rt.tabPointerDown(fromX, fromIdx, 31)
  rt.handleTabLensLifted(true)
  rt.tabPointerMove(toX, 31)
  rt.tabPointerUp(false)
}

it('clears pressing state and resets the pill when a controlled TabView parent ignores onSelectionChange', async () => {
  const onChange = vi.fn()
  await act(async () => {
    root.render(
      <Harness>
        <TabView selection="a" onSelectionChange={onChange}>
          <Tab id="a" label="A">
            <div>Pane A</div>
          </Tab>
          <Tab id="b" label="B">
            <div>Pane B</div>
          </Tab>
          <Tab id="c" label="C">
            <div>Pane C</div>
          </Tab>
        </TabView>
      </Harness>,
    )
    await Promise.resolve()
    await Promise.resolve()
  })
  const rt = runtimeState.current!
  const dock = rt.options.elements.chrome.dock

  await act(async () => {
    dragToTab(rt, 49.5, 0, 174)
    await Promise.resolve()
  })
  expect(onChange).toHaveBeenCalledWith('b')

  // Once the lifted lens lands, grey ink must clear and the pill must reset to tab 0 (A).
  act(() => {
    rt.handleTabLensLifted(false)
  })
  expect(dock.dataset.satinTabPressing).toBeUndefined()
  expect(rt.sent.filter(m => m.type === 'tab-input' && m.event === 'reset').at(-1)).toMatchObject({
    index: 0,
  })
})

it('clears pressing state when a controlled parent refuses a switch that only commits through starvation promotion', async () => {
  let tick = 0
  const listeners = new Set<() => void>()
  const store = {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get: () => tick,
    emit() {
      tick++
      for (const listener of listeners) listener()
    },
  }
  const clock = installRenderClock()
  function SlowRow({ index }: { index: number }) {
    clock.work(1)
    return <div>Row {index}</div>
  }
  function StreamingPane() {
    const value = useSyncExternalStore(store.subscribe, store.get)
    useEffect(() => {
      const id = setInterval(() => store.emit(), 16)
      return () => clearInterval(id)
    }, [])
    return <div>Streaming #{value}</div>
  }
  const onChange = vi.fn()
  // The parent counts refused requests in state, so the transition re-renders its slow page while
  // urgent updates keep restarting it: the switch can only settle through the forced commit.
  function RefusingApp() {
    const [refused, setRefused] = useState(0)
    return (
      <Harness>
        <TabView
          selection="a"
          onSelectionChange={id => {
            onChange(id)
            setRefused(count => count + 1)
          }}
        >
          <Tab id="a" label="A">
            <StreamingPane />
            <div data-refused={refused}>
              {Array.from({ length: 100 }, (_, index) => (
                <SlowRow key={index} index={index} />
              ))}
            </div>
          </Tab>
          <Tab id="b" label="B">
            <div>Pane B</div>
          </Tab>
          <Tab id="c" label="C">
            <div>Pane C</div>
          </Tab>
        </TabView>
      </Harness>
    )
  }
  const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  try {
    await act(async () => {
      root.render(<RefusingApp />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const rt = runtimeState.current!
    const dock = rt.options.elements.chrome.dock
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
    rt.sent.length = 0

    dragToTab(rt, 49.5, 0, 174)
    rt.handleTabLensLifted(false)
    // The lens has landed but the refused switch has not settled: the bar stays neutral.
    expect(dock.dataset.satinTabPressing).toBe('true')
    const elapsed = await clock.until(() => dock.dataset.satinTabPressing === undefined, 2500)
    expect(elapsed).toBeGreaterThan(0)
    expect(onChange).toHaveBeenCalledWith('b')
    expect(rt.options.geometry.tabBarSelectedIndex).toBe(0)
    expect(rt.sent.filter(m => m.type === 'tab-input' && m.event === 'reset').at(-1)).toMatchObject(
      { index: 0 },
    )
  } finally {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
  }
}, 6000)

it('keeps pressing state through a slow uncontrolled tab prepare and clears once satin:tab-source-ready commits', async () => {
  await act(async () => {
    root.render(
      <Harness preparingSources>
        <TabView defaultSelection="a">
          <Tab id="a" label="A">
            <div>Pane A</div>
          </Tab>
          <Tab id="b" label="B">
            <div>Pane B</div>
          </Tab>
          <Tab id="c" label="C">
            <div>Pane C</div>
          </Tab>
        </TabView>
      </Harness>,
    )
    await Promise.resolve()
    await Promise.resolve()
  })
  const rt = runtimeState.current!
  const dock = rt.options.elements.chrome.dock

  await act(async () => {
    dragToTab(rt, 49.5, 0, 174)
    await Promise.resolve()
  })
  // Lens lands while panel B is still waiting for satin:tab-source-ready:
  // neutral ink MUST stay on so tab A never flashes selected again.
  act(() => {
    rt.handleTabLensLifted(false)
  })
  expect(dock.dataset.satinTabPressing).toBe('true')

  // Once the incoming panel signals its glass source is ready, selection commits and ink clears.
  const panelB = host.querySelector<HTMLElement>('[data-satin-tab-panel="b"]')!
  await act(async () => {
    panelB.dispatchEvent(new CustomEvent('satin:tab-source-ready'))
    await Promise.resolve()
  })
  expect(dock.dataset.satinTabPressing).toBeUndefined()
  expect(rt.options.geometry.tabBarSelectedIndex).toBe(1)
})

it('moves the lens straight to the tab a controlled parent redirects to, never back to the old tab', async () => {
  function RedirectingApp() {
    const [selection, setSelection] = useState<'a' | 'b' | 'c'>('a')
    return (
      <Harness preparingSources>
        <TabView
          selection={selection}
          onSelectionChange={next => setSelection(next === 'b' ? 'c' : (next as 'a' | 'c'))}
        >
          <Tab id="a" label="A">
            <div>Pane A</div>
          </Tab>
          <Tab id="b" label="B">
            <div>Pane B</div>
          </Tab>
          <Tab id="c" label="C">
            <div>Pane C</div>
          </Tab>
        </TabView>
      </Harness>
    )
  }
  await act(async () => {
    root.render(<RedirectingApp />)
    await Promise.resolve()
    await Promise.resolve()
  })
  const rt = runtimeState.current!
  const dock = rt.options.elements.chrome.dock
  const resets = () =>
    rt.sent.filter(m => m.type === 'tab-input' && m.event === 'reset').map(m => m.index)
  rt.sent.length = 0

  await act(async () => {
    dragToTab(rt, 49.5, 0, 174)
    await Promise.resolve()
  })
  act(() => {
    rt.handleTabLensLifted(false)
  })
  // C's glass is still preparing, so A stays presented; the lens must wait rather than go back to A.
  expect(resets()).toEqual([])
  expect(dock.dataset.satinTabPressing).toBe('true')

  const panelC = host.querySelector<HTMLElement>('[data-satin-tab-panel="c"]')!
  await act(async () => {
    panelC.dispatchEvent(new CustomEvent('satin:tab-source-ready'))
    await Promise.resolve()
  })
  expect(resets()).toEqual([2])
  expect(rt.options.geometry.tabBarSelectedIndex).toBe(2)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('does not turn a released lens back while a slow controlled parent has not committed yet', async () => {
  let commit: (() => void) | undefined
  function SlowApp() {
    const [selection, setSelection] = useState<'a' | 'b' | 'c'>('a')
    return (
      <Harness>
        <TabView
          selection={selection}
          onSelectionChange={next => {
            commit = () => setSelection(next as 'a' | 'b' | 'c')
          }}
        >
          <Tab id="a" label="A">
            <div>Pane A</div>
          </Tab>
          <Tab id="b" label="B">
            <div>Pane B</div>
          </Tab>
          <Tab id="c" label="C">
            <div>Pane C</div>
          </Tab>
        </TabView>
      </Harness>
    )
  }
  await act(async () => {
    root.render(<SlowApp />)
    await Promise.resolve()
    await Promise.resolve()
  })
  const rt = runtimeState.current!
  const resets = () => rt.sent.filter(m => m.type === 'tab-input' && m.event === 'reset')
  rt.sent.length = 0
  await act(async () => {
    dragToTab(rt, 49.5, 0, 174)
    await Promise.resolve()
  })
  // The lens lowers before the parent commits. The renderer holds any redirect until the lens
  // has finished its trip (renderer.tabConfig.test.ts), so the late commit wins.
  act(() => {
    rt.handleTabLensLifted(false)
  })
  expect(resets().filter(m => m.follow && m.index !== 0)).toEqual([])
  await act(async () => {
    commit?.()
    await Promise.resolve()
  })
  expect(resets().at(-1)).toMatchObject({ index: 1, follow: true })
})
