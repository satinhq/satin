// @vitest-environment happy-dom
import { ControlStyleProvider } from '../public/controlStyle.tsx'
import { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { GlassPresentation } from './GlassPresentation.tsx'
import { Tab, TabView } from '../tabs/TabView.tsx'
import { MaterialEffectContext, type RegisteredTabBar } from './liquidContext.ts'

vi.mock('../root/runtimeContext.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useLayoutClass: () => ({ horizontal: 'compact', vertical: 'regular' }),
  useSatinLayoutRuntime: () => ({ metrics: { layoutViewport: { width: 402, height: 874 } } }),
}))
vi.mock('./context.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useGlassMaterialContext: () => ({ chromeLayer: null, registerRegion: () => () => {} }),
}))

// StrictMode cleanup must release only its own pending runtime request.
const state = vi.hoisted(() => ({
  calls: [] as unknown[][],
  created: [] as { menuEnabled: boolean; options: unknown }[],
  resolvers: [] as (() => void)[],
}))
vi.mock('./webgpu/production.ts', () => {
  const runtime = new Proxy(
    {},
    {
      get: (_target, key) =>
        key === 'then'
          ? undefined
          : (...args: unknown[]) => {
              state.calls.push([key, ...args])
            },
    },
  )
  return {
    ProductionGlassRuntime: {
      create(options: { menuEnabled: boolean; onPresented?: (ready: boolean) => void }) {
        state.created.push({ menuEnabled: options.menuEnabled, options })
        options.onPresented?.(true)
        return new Promise(resolve => {
          state.resolvers.push(() => resolve(runtime))
        })
      },
    },
  }
})

afterEach(() => {
  state.calls = []
  state.created = []
  state.resolvers = []
})

it('StrictMode (setup → cleanup → setup while create is pending): the cancelled call releases only as its own owner', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const mount = document.createElement('div'),
    scroller = document.createElement('div'),
    content = document.createElement('div')
  document.body.append(mount, scroller, content)
  const root = createRoot(mount)
  try {
    act(() =>
      root.render(
        <StrictMode>
          <GlassPresentation consumer={{ scroller, content, onReady() {} }} />
        </StrictMode>,
      ),
    )
    expect(state.created.length).toBe(2)
    await act(async () => {
      for (const resolve of state.resolvers) resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const releases = state.calls.filter(call => call[0] === 'dispose' || call[0] === 'detach')
    // The shared runtime is released once, by the cancelled first call, with ITS options: the runtime
    // ignores that stale owner once the second call has rebound it. The bound (second) owner is never released.
    expect(releases.length).toBe(1)
    expect(releases[0][1]).toBe(state.created[0].options)
    expect(releases.some(call => call[1] === state.created[1].options)).toBe(false)
  } finally {
    act(() => root.unmount())
    mount.remove()
    scroller.remove()
    content.remove()
  }
})

it('renders symbol tab declarations in the bottom glass path and updates selected fills', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const mount = document.createElement('div')
  const scroller = document.createElement('div')
  const content = document.createElement('div')
  document.body.append(mount, scroller, content)
  const root = createRoot(mount)
  const renderTabs = (selected: string) =>
    root.render(
      <GlassPresentation
        consumer={{
          scroller,
          content,
          onReady() {},
          tabs: {
            items: [
              { id: 'star', label: 'Star', symbol: 'star' },
              { id: 'house', label: 'House', symbol: 'house' },
            ],
            selected,
            onSelect() {},
          },
        }}
      />,
    )
  try {
    act(() => renderTabs('star'))
    const star = mount.querySelector('[data-satin-symbol="star"]')!
    const initialPath = star.querySelector('g path')!.getAttribute('d')
    expect(star.closest('[role="tab"]')?.getAttribute('aria-selected')).toBe('true')
    act(() => renderTabs('house'))
    expect(star.querySelector('g path')!.getAttribute('d')).not.toBe(initialPath)
    expect(star.closest('[role="tab"]')?.getAttribute('aria-selected')).toBe('false')
    expect(mount.querySelector('[data-satin-symbol="house"]')).not.toBeNull()
  } finally {
    act(() => root.unmount())
    mount.remove()
    scroller.remove()
    content.remove()
  }
})

it('keeps inset-slot tab foreground in the glass presentation layer', () => {
  const mount = document.createElement('div')
  const tabMount = document.createElement('div')
  const content = document.createElement('div')
  const scroller = document.createElement('div')
  document.body.append(mount, tabMount, content, scroller)
  const tabsRoot = createRoot(tabMount)
  let registered: RegisteredTabBar | undefined
  act(() =>
    tabsRoot.render(
      <MaterialEffectContext
        value={{
          ready: false,
          registerTabs: (_id, tabs) => {
            registered = tabs
          },
        }}
      >
        <ControlStyleProvider tint="#d9480f">
          <TabView bottomAccessory={<textarea aria-label="Message" />}>
            <Tab id="star" label="Star" symbol="star">
              Thread
            </Tab>
            <Tab id="house" label="House" symbol="house">
              Home
            </Tab>
          </TabView>
        </ControlStyleProvider>
      </MaterialEffectContext>,
    ),
  )
  expect(registered?.tint).toBe('#d9480f')
  const insetHost = registered!.insetHost!
  expect(insetHost.closest('[data-satin-safe-area-inset]')).not.toBeNull()
  const rect = vi.spyOn(insetHost, 'getBoundingClientRect').mockReturnValue({
    x: 20,
    y: 870,
    width: 400,
    height: 62,
  } as DOMRect)
  // The host gets its size only when the presentation commits (a read during render sees zero).
  rect.mockImplementation(
    () =>
      (mount.querySelector('[data-satin-liquid="consumer"]')
        ? { x: 20, y: 870, width: 400, height: 62 }
        : { x: 0, y: 0, width: 0, height: 0 }) as DOMRect,
  )
  let measure = () => {}
  const observe = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        measure = () => callback([], this as unknown as ResizeObserver)
      }
      observe = observe
      disconnect() {}
    },
  )
  const root = createRoot(mount)
  try {
    act(() =>
      root.render(
        <GlassPresentation
          consumer={{
            content,
            scroller,
            onReady() {},
            tabs: registered,
          }}
        />,
      ),
    )
    const shell = mount.querySelector('[data-satin-liquid="consumer"]')!
    const dock = document.querySelector('.satin-lens-glass-chrome--dock')!
    // The slot is in the content stacking context, below the GPU chrome canvas. Merely having
    // glyphs in the DOM is insufficient: their foreground must share the canvas's chrome layer.
    expect(shell.contains(dock)).toBe(true)
    const tab = dock.querySelector<HTMLElement>('[role=tab]')!
    expect(tab.style.getPropertyValue('--tab-selected-icon')).toBe('#d9480f')
    expect(tab.style.getPropertyValue('--satin-tab-tint')).toBe('#d9480f')
    expect(dock.querySelector('[data-satin-symbol="star"]')).not.toBeNull()
    expect(dock.querySelector('small')?.textContent).toBe('Star')
    expect((dock as HTMLElement).style.left).toBe('20px')
    expect((dock as HTMLElement).style.top).toBe('870px')
    // Initial runtime creation must already carry the committed tab bar geometry so revision 1
    // installs the dock instead of revealing before first-present-complete and re-preparing.
    expect(state.created).toHaveLength(1)
    const initialGeometry = (
      state.created[0]?.options as { geometry?: { tabBarSelectedIndex?: number; dockY?: number } }
    )?.geometry
    expect(initialGeometry?.tabBarSelectedIndex).toBe(0)
    expect(initialGeometry?.dockY).toBe(870)
    expect(observe).toHaveBeenCalledWith(insetHost.closest('[data-satin-bottom-boundary="root"]'))
    rect.mockImplementation(() => ({ x: 20, y: 700, width: 400, height: 62 }) as DOMRect)
    act(() => measure())
    expect((dock as HTMLElement).style.top).toBe('700px')
  } finally {
    act(() => root.unmount())
    act(() => tabsRoot.unmount())
    for (const element of [mount, tabMount, content, scroller]) element.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it('creates the first runtime only with usable tab bar geometry, and never waits past a rendering update', () => {
  const tabMount = document.createElement('div')
  document.body.append(tabMount)
  const tabsRoot = createRoot(tabMount)
  let registered: RegisteredTabBar | undefined
  act(() =>
    tabsRoot.render(
      <MaterialEffectContext
        value={{ ready: false, registerTabs: (_id, tabs) => (registered = tabs) }}
      >
        <TabView>
          <Tab id="star" label="Star" symbol="star">
            Thread
          </Tab>
          <Tab id="house" label="House" symbol="house">
            Home
          </Tab>
        </TabView>
      </MaterialEffectContext>,
    ),
  )
  const insetHost = registered!.insetHost!
  // The host reads zero through the layout effects and gets its size on a resize notification.
  let size = { x: 0, y: 0, width: 0, height: 0 }
  vi.spyOn(insetHost, 'getBoundingClientRect').mockImplementation(() => size as DOMRect)
  let resize = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this as unknown as ResizeObserver)
      }
      observe() {}
      disconnect() {}
    },
  )
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const nextFrame = () => act(() => frames.shift()?.(0))
  const geometry = (index: number) =>
    (state.created[index]!.options as { geometry: { tabBarSelectedIndex?: number } }).geometry
  const mounts: HTMLElement[] = []
  const present = (tabs: RegisteredTabBar | undefined) => {
    const mount = document.body.appendChild(document.createElement('div'))
    const content = document.body.appendChild(document.createElement('div'))
    mounts.push(mount, content)
    const root = createRoot(mount)
    act(() =>
      root.render(
        <GlassPresentation consumer={{ content, scroller: content, onReady() {}, tabs }} />,
      ),
    )
    return root
  }
  const roots = []
  try {
    roots.push(present(registered))
    expect(state.created).toHaveLength(0)
    size = { x: 20, y: 870, width: 400, height: 62 }
    act(() => resize())
    expect(state.created).toHaveLength(1)
    expect(geometry(0).tabBarSelectedIndex).toBe(0)

    // A tab bar in the DOM that has not registered yet is waited for too, but a host that never
    // gets a size holds the first revision for one rendering update at most.
    size = { x: 0, y: 0, width: 0, height: 0 }
    frames.length = 0
    roots.push(present(undefined))
    expect(state.created).toHaveLength(1)
    nextFrame()
    expect(state.created).toHaveLength(1)
    nextFrame()
    expect(state.created).toHaveLength(2)
    expect(geometry(1).tabBarSelectedIndex).toBeUndefined()
  } finally {
    for (const root of roots) act(() => root.unmount())
    act(() => tabsRoot.unmount())
    for (const element of [...mounts, tabMount]) element.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it('hands the TabView minimize option to the bound runtime and follows changes to it', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const mount = document.createElement('div')
  const scroller = document.createElement('div')
  const content = document.createElement('div')
  document.body.append(mount, scroller, content)
  const root = createRoot(mount)
  const render = (minimizeBehavior: 'onScrollDown' | 'never') =>
    root.render(
      <GlassPresentation
        consumer={{
          scroller,
          content,
          onReady() {},
          tabs: {
            items: [
              { id: 'a', label: 'A', symbol: 'star' },
              { id: 'b', label: 'B', symbol: 'house' },
            ],
            selected: 'a',
            onSelect() {},
            minimizeBehavior,
          },
        }}
      />,
    )
  const sent = () =>
    state.calls.filter(call => call[0] === 'setTabBarMinimizeBehavior').map(call => call[1])
  try {
    act(() => render('onScrollDown'))
    await act(async () => {
      for (const resolve of state.resolvers) resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Without this, an app that opted in would never minimize: the runtime starts at 'automatic'.
    expect(sent().at(-1)).toBe('onScrollDown')
    act(() => render('never'))
    expect(sent().at(-1)).toBe('never')
  } finally {
    act(() => root.unmount())
    mount.remove()
    scroller.remove()
    content.remove()
  }
})
