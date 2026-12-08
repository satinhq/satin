// @vitest-environment happy-dom
import { act, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { NavigatorHost } from '../navigation/NavigatorHost.tsx'
import { SystemScrollRegistryContext } from '../navigation/navigationContext.tsx'
import { createScreenRegistry, defineScreen } from '../navigation/registry.ts'
import { createNavigator } from '../navigation/store.ts'
import type { TransitionController } from '../navigation/types.ts'
import { ScreenChromeContext, createScreenChrome } from '../public/chrome.tsx'
import { createScrollSurfaceRegistry } from './registry.ts'
import { ScrollSurface } from './ScrollSurface.tsx'

// A scroll view without scroll targets or position options has no reading-position controller.
// Its navigation snapshot must still be the offset the reader left, or the pop that uncovers the
// screen restores it to the top (a zoom pop's source fade is the content change that applies it).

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
    metrics: { layoutViewport: { width: 440 }, screen: { width: 440, height: 956 } },
  }),
}))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: ReactNode }) => children,
}))

let root: Root, host: HTMLDivElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it.each(['vertical', 'horizontal'] as const)(
  'captures the live offset of a %s scroll view without a position controller',
  axis => {
    const registry = createScrollSurfaceRegistry({ development: false })
    act(() =>
      root.render(
        <SystemScrollRegistryContext.Provider value={registry}>
          <ScrollSurface id="home" axis={axis} primary>
            <div>Rows</div>
          </ScrollSurface>
        </SystemScrollRegistryContext.Provider>,
      ),
    )
    const surface = registry.get('home')!.element
    if (axis === 'vertical') surface.scrollTop = 198
    else surface.scrollLeft = 198

    const snapshot = registry.capture().get('home')
    expect(snapshot).toMatchObject(axis === 'vertical' ? { x: 0, y: 198 } : { x: 198, y: 0 })
  },
)

it('keeps the scrolled position when content changes after a pop uncovers the screen', async () => {
  const controllers: TransitionController[] = []
  const registry = createScreenRegistry(
    defineScreen('home', {
      navigation: { title: 'Home' },
      component: () => (
        <ScrollSurface id="home" axis="vertical">
          <div data-test-tile="true">Album</div>
        </ScrollSurface>
      ),
    }),
    defineScreen('album', {
      navigation: { title: 'Album' },
      component: () => (
        <ScrollSurface id="album" axis="vertical">
          <p>Tracks</p>
        </ScrollSurface>
      ),
    }),
  )
  const navigator = createNavigator({
    registry,
    initial: { id: 'home' },
    transitionControllerFactory: completion => {
      const controller: TransitionController = {
        progress: 0,
        finish: () => completion.finish(),
        cancel: () => completion.cancel(),
      }
      controllers.push(controller)
      return controller
    },
  })
  act(() =>
    root.render(
      <MaterialEffectContext value={{ ready: true, regions: { invalidate: () => {} } } as never}>
        <ScreenChromeContext value={createScreenChrome()}>
          <NavigatorHost navigator={navigator} />
        </ScreenChromeContext>
      </MaterialEffectContext>,
    ),
  )
  const home = host.querySelector<HTMLElement>('[data-satin-scroll="home"]')!
  Object.defineProperties(home, {
    clientHeight: { configurable: true, value: 800 },
    scrollHeight: { configurable: true, value: 3000 },
  })
  home.scrollTop = 198

  act(() => navigator.push('album'))
  act(() => controllers.at(-1)!.finish())
  act(() => navigator.pop())
  act(() => controllers.at(-1)!.finish())
  expect(home.scrollTop).toBe(198)

  // The zoom pop shows its source tile again once the screen has settled: a style change
  // inside the uncovered scroll view, which retries any restoration still waiting there.
  const tile = home.querySelector<HTMLElement>('[data-test-tile]')!
  await act(async () => {
    tile.style.visibility = 'visible'
    await Promise.resolve()
  })
  expect(home.scrollTop).toBe(198)
})
