// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { ProductionGlassRuntime } from './production.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function bindHost(initial: { width: number; height: number }) {
  let callback: ResizeObserverCallback | undefined
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: ResizeObserverCallback) {
        callback = cb
      }
      observe() {}
      disconnect() {}
    },
  )
  if (!document.fonts)
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { addEventListener() {}, removeEventListener() {} },
    })
  const host = document.createElement('div')
  const scroller = document.createElement('div')
  host.append(scroller)
  document.body.append(host)
  let box = initial
  const readBox = () => new DOMRect(0, 0, box.width, box.height)
  host.getBoundingClientRect = readBox
  scroller.getBoundingClientRect = readBox
  const schedulePrepare = vi.fn()
  const viewportResized = vi.fn()
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    options: {
      recovery: true,
      elements: { contentHost: host, scroller, chrome: { dock: null, left: null, right: null } },
    },
    appRegions: { bind: vi.fn(), unbind: vi.fn() },
    scrollScopes: [],
    scene: undefined,
    schedulePrepare,
    viewportResized,
    bindAppearance: () => {},
    scroll: () => {},
    searchGeometry: () => {},
    visibility: () => {},
    fontsChanged: () => {},
    keyboardGeometry: () => {},
    scrolled: () => {},
    queueMutationDamage: () => {},
    sourceLoaded: () => {},
    barEdgeChanged: () => {},
    prepareScrollToTop: () => undefined,
  })
  ;(runtime as unknown as { bind: () => void }).bind()
  const fire = (border: { width: number; height: number }, content = border) => {
    box = border
    callback!(
      [
        {
          target: scroller,
          borderBoxSize: [{ inlineSize: border.width, blockSize: border.height }],
          contentRect: new DOMRect(0, 0, content.width, content.height),
        } as unknown as ResizeObserverEntry,
      ],
      {} as ResizeObserver,
    )
  }
  const cleanup = () => {
    const bound = runtime as unknown as {
      resize?: ResizeObserver
      mutation?: MutationObserver
      barEdgeObserver?: MutationObserver
      unsubscribeNativeScroll?: () => void
      unsubscribeScrollJump?: () => void
    }
    bound.resize?.disconnect()
    bound.mutation?.disconnect()
    bound.barEdgeObserver?.disconnect()
    bound.unsubscribeNativeScroll?.()
    bound.unsubscribeScrollJump?.()
    window.removeEventListener('resize', viewportResized)
  }
  return { fire, cleanup, schedulePrepare, viewportResized, runtime }
}

it('skips the initial no-op ResizeObserver prepare, but prepares on fractional, padding-only, or 0->sized changes (4B item 1 / REVIEW-16)', () => {
  const { fire, cleanup, schedulePrepare, viewportResized } = bindHost({
    width: 390.5,
    height: 844,
  })
  const hidden = bindHost({ width: 0, height: 0 })
  try {
    // 1. Initial observation with unchanged size: skips schedulePrepare, still notifies viewportResized.
    fire({ width: 390.5, height: 844 }, { width: 370.5, height: 844 })
    expect(viewportResized).toHaveBeenCalledTimes(1)
    expect(schedulePrepare).toHaveBeenCalledTimes(0)

    // 2. Duplicate callback with identical border & content rects: still skipped.
    fire({ width: 390.5, height: 844 }, { width: 370.5, height: 844 })
    expect(schedulePrepare).toHaveBeenCalledTimes(0)

    // 3. Fractional sub-pixel change (390.5 -> 391.0, both round to 391 in clientWidth): triggers prepare.
    fire({ width: 391.0, height: 844 }, { width: 371.0, height: 844 })
    expect(schedulePrepare).toHaveBeenCalledTimes(1)

    // 4. Padding-only change (border box unchanged, contentRect shrinks): triggers prepare.
    fire({ width: 391.0, height: 844 }, { width: 363.0, height: 844 })
    expect(schedulePrepare).toHaveBeenCalledTimes(2)

    // 5. Host initially hidden (0x0 at bind) becoming visible before the first callback: triggers prepare.
    hidden.fire({ width: 390, height: 844 })
    expect(hidden.schedulePrepare).toHaveBeenCalledTimes(1)
  } finally {
    cleanup()
    hidden.cleanup()
  }
})
