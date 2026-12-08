// @vitest-environment happy-dom
// The TabView minimize option in the WebGPU runtime, which real iPhones use. The fallback
// runtime has its own cases in fallback.test.ts.
import { expect, it, vi } from 'vitest'
import { ProductionGlassRuntime } from './production.ts'
import { TabBarMinimization } from '../../tabs/tabMinimization.ts'

/** A runtime with only what the minimize path touches, and a bar that is already compact. */
function minimizedRuntime() {
  const minimize = new TabBarMinimization('onScrollDown')
  ;(minimize as unknown as { isCompact: boolean }).isCompact = true
  const start = vi.fn(() => ({ specs: [], duration: 0, at: 0, finished: new Promise(() => {}) }))
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    pointer: true,
    options: { geometry: {} },
    currentSpecs: () => [{ id: 'dock' }],
    minimize,
    minimizeDom: { start },
    track: vi.fn(),
  })
  return { runtime, start, minimize: () => runtime['minimize'] as TabBarMinimization }
}

it('restores a minimized tab bar when the option changes to one that keeps it expanded', () => {
  const { runtime, start, minimize } = minimizedRuntime()
  runtime.setTabBarMinimizeBehavior('never')
  expect(minimize().compact).toBe(false)
  expect(start).toHaveBeenCalledTimes(1)
  expect(start.mock.calls[0]).toEqual(expect.arrayContaining(['restore']))
})

it('leaves a minimized tab bar alone when the option is re-sent unchanged', () => {
  const { runtime, start, minimize } = minimizedRuntime()
  runtime.setTabBarMinimizeBehavior('onScrollDown')
  expect(minimize().compact).toBe(true)
  expect(start).not.toHaveBeenCalled()
})

it('keeps the option across a teardown, so a rebound runtime still minimizes', () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
  })
  const scroller = document.createElement('div')
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  const options = { elements: { scroller, contentHost: scroller } }
  Object.assign(runtime, {
    options,
    owner: options,
    attached: true,
    revision: 0,
    navigationRevision: 0,
    minimize: new TabBarMinimization('onScrollDown'),
    minimizeDom: undefined,
    photoRecovery: { dispose: vi.fn() },
    appRegions: { unbind: vi.fn() },
    menuCancel: vi.fn(),
    coverageInstalled: vi.fn(),
    releasePinnedTops: vi.fn(),
    menuSurface: { cancel: vi.fn() },
    scrollScopes: [],
  })
  try {
    runtime.detach(options as never)
    const rebound = runtime['minimize'] as TabBarMinimization
    expect(rebound.behavior).toBe('onScrollDown')
    expect(rebound.compact).toBe(false)
  } finally {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else delete (document as unknown as { fonts?: unknown }).fonts
  }
})
