// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { ProductionGlassRuntime } from './production.ts'
import { beginPendingContentInstall, commitPreparedContent, prepareSources } from './productionPrepare.ts'
import { RegionBridge } from './regionBridge.ts'
import { TabMotion } from '../../../../glass/dist/lens/tabMotion.js'
import { WebGPUClient } from './client.ts'

// The real shared ProductionGlassRuntime.create(): ownership across StrictMode's setup → cleanup → setup
// while initialization is pending (initialization, mount, bind and teardown stubbed).
type Runtime = Record<string, unknown> & {
  attached: boolean
  navigationActive: boolean
  lastScrollAt: number
  prepareProgress: number
  regionIds: Map<string, string>
  menuTracks: Map<string, unknown>
  schedulePrepare: () => void
  track: (id: string, specs: unknown[], duration: number) => void
  setMenuEnabled: (enabled: boolean) => void
  dispose: (owner?: unknown) => void
}
function options(onPresentationError = vi.fn()) {
  const div = () => document.createElement('div')
  const band = document.createElement('canvas')
  document.body.append(band)
  return {
    menuEnabled: true,
    appearance: 'light',
    geometry: {},
    onPresentationError,
    elements: {
      band: { canvas: band },
      menu: { items: div(), itemsClip: div(), shadow: div(), shadowPlate: div(), trigger: div() },
    },
  }
}
afterEach(() => {
  document.body.replaceChildren()
})

it('does not defer a held tab source behind destination layout scroll events', () => {
  vi.useFakeTimers()
  const frame = vi.fn(() => 1)
  vi.stubGlobal('requestAnimationFrame', frame)
  const runtime = Object.create(ProductionGlassRuntime.prototype)
  Object.assign(runtime, {
    attached: true,
    contentInstall: 11,
    lastScrollAt: performance.now(),
    options: { elements: { scroller: document.createElement('div') } },
  })
  try {
    runtime.schedulePrepare('dom-damage')
    expect(frame).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('StrictMode setup → cleanup → setup while initialization is pending leaves the second caller a live runtime', async () => {
  const proto = ProductionGlassRuntime.prototype as unknown as Record<string, unknown>
  const saved = Object.fromEntries(
    ['initialize', 'prepare', 'mount', 'bind', 'teardown'].map(k => [k, proto[k]]),
  )
  const savedResume = WebGPUClient.prototype.resume,
    savedPark = WebGPUClient.prototype.park
  let open!: () => void
  const initialized = new Promise<void>(resolve => {
    open = resolve
  })
  Object.assign(proto, {
    async initialize(this: Runtime) {
      await initialized
      this.attached = true
    },
    async prepare() {},
    mount() {},
    bind() {},
    teardown(this: Runtime) {
      this.attached = false
    },
  })
  WebGPUClient.prototype.resume = () => {}
  WebGPUClient.prototype.park = async () => {}
  ;(ProductionGlassRuntime as unknown as { shared?: unknown }).shared = undefined
  try {
    // GlassPresentation's effect: the cancelled call releases for its own options.
    const first = options(),
      second = options()
    let cancelled = false,
      bound: Runtime | undefined
    const one = ProductionGlassRuntime.create(first as never).then(r => {
      if (cancelled) (r as unknown as Runtime).dispose(first)
    })
    cancelled = true
    const two = ProductionGlassRuntime.create(second as never).then(r => {
      bound = r as unknown as Runtime
    })
    open()
    await Promise.all([one, two])
    expect(bound).toBeDefined()
    expect(bound!.attached).toBe(true)
  } finally {
    Object.assign(proto, saved)
    WebGPUClient.prototype.resume = savedResume
    WebGPUClient.prototype.park = savedPark
    ;(ProductionGlassRuntime as unknown as { shared?: unknown }).shared = undefined
  }
})

it('subscribes to current appearance and dispatches glass before preparing captures', () => {
  let current = 'light'
  let listener: (() => void) | undefined
  const calls: string[] = []
  const unsubscribe = vi.fn()
  const runtime = Object.create(ProductionGlassRuntime.prototype)
  Object.assign(runtime, {
    revision: 7,
    options: {
      appearance: 'light',
      currentAppearance: () => current,
      subscribeAppearance: (callback: () => void) => {
        listener = callback
        return unsubscribe
      },
    },
    appRegions: { setAppearance: (value: string) => calls.push(value) },
    fire: (request: { type: string }) => calls.push(request.type),
    dropRetained: () => calls.push('drop'),
    schedulePrepare: () => calls.push('prepare'),
  })
  runtime.bindAppearance()
  current = 'dark'
  listener?.()
  expect(runtime.options.appearance).toBe('dark')
  expect(runtime.revision).toBe(8)
  expect(calls).toEqual(['appearance-begin', 'dark', 'drop', 'prepare'])
  runtime.unbindAppearance()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it.each([
  { previous: 'dark', current: 'dark' },
  { previous: 'light', current: 'dark' },
  { previous: 'dark', current: 'light' },
])(
  'resumes retained $previous chrome immediately in $current without concealment',
  ({ previous, current }) => {
    const canvases = Array.from({ length: 4 }, () => document.createElement('canvas'))
    const setAppearance = vi.fn()
    const fire = vi.fn()
    const planes = new Map([['retained-plane', {}]])
    const glyphs = new Map([['retained-glyph', {}]])
    const source = {}
    const runtime = Object.create(ProductionGlassRuntime.prototype)
    Object.assign(runtime, {
      canvas: canvases[0],
      liftCanvas: canvases[1],
      menuLiftCanvas: canvases[2],
      menuCanvas: canvases[3],
      revision: 0,
      resumeFrame: 0,
      lifecycleCounts: { hidden: 0, visible: 0 },
      options: { appearance: previous, currentAppearance: () => current },
      appRegions: { invalidateSources: vi.fn(), setAppearance },
      glyphs,
      planes,
      installedSource: source,
      dropRetained: vi.fn(),
      schedulePrepare: vi.fn(),
      fire,
    })
    const refreshFrames: FrameRequestCallback[] = []
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      refreshFrames.push(callback)
      return refreshFrames.length
    })
    const expectRetained = () => {
      expect(canvases.map(canvas => canvas.style.visibility)).toEqual(Array(4).fill(''))
      expect(runtime.planes).toBe(planes)
      expect(runtime.glyphs).toBe(glyphs)
      expect(planes.size).toBe(1)
      expect(glyphs.size).toBe(1)
      expect(runtime.installedSource).toBe(source)
    }
    runtime.handleVisibility(new Event('pagehide'))
    expectRetained()
    runtime.setAppearance(current)
    expect(setAppearance).not.toHaveBeenCalled()
    runtime.handleVisibility(new Event('pageshow'))
    expect(fire).toHaveBeenCalledExactlyOnceWith({ type: 'visible', visible: true })
    expect(runtime.schedulePrepare).toHaveBeenCalledTimes(previous === current ? 0 : 1)
    expectRetained()
    // A deferred or failed background refresh cannot hide retained chrome.
    runtime.schedulePrepare.mockImplementation(() => {
      throw Error('background capture failed')
    })
    refreshFrames.shift()!(0)
    expect(() => refreshFrames.shift()!(0)).toThrow('background capture failed')
    expectRetained()
  },
)

it('re-arms an unchanged appearance capture after hide invalidates its worker epoch', () => {
  const fire = vi.fn()
  const runtime = Object.create(ProductionGlassRuntime.prototype)
  Object.assign(runtime, {
    revision: 7,
    resumeFrame: 0,
    lifecycleCounts: { hidden: 0, visible: 0 },
    appearanceInstall: { revision: 7, value: 'dark' },
    options: { appearance: 'dark', currentAppearance: () => 'dark' },
    appRegions: { invalidateSources: vi.fn(), setAppearance: vi.fn() },
    dropRetained: vi.fn(),
    schedulePrepare: vi.fn(),
    fire,
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  )
  runtime.handleVisibility(new Event('pagehide'))
  runtime.handleVisibility(new Event('pageshow'))
  expect(runtime.appearanceInstall).toEqual({ revision: 8, value: 'dark' })
  expect(fire.mock.calls.map(([request]) => request)).toEqual([
    { type: 'appearance-begin', revision: 8 },
    { type: 'visible', visible: true },
  ])
  expect(runtime.appRegions.setAppearance).toHaveBeenCalledExactlyOnceWith('dark')
  vi.unstubAllGlobals()
})

it('starts the first switch from a selection restored while the renderer was initializing', () => {
  const motion = new TabMotion()
  motion.configure([70, 200, 330], 120, 54, 400, { selected: 0 })
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    options: { geometry: { tabBarSelectedIndex: 0 } },
    fire(request: { event: string; index: number; x: number; at: number }) {
      if (request.event === 'reset') motion.reset(request.index)
      if (request.event === 'down') motion.down(request.x, request.index, request.at)
    },
  })
  // The async renderer became ready after the scene restored Library. Its geometry is unchanged.
  runtime.updateGeometry({ tabBarSelectedIndex: 1 })
  runtime.tabPointerDown(330, 2)
  expect(motion.frame.centre).toBe(200)
})

it('restores the committed tab without carrying an earlier selection lens into expansion', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 94, 54, 274, { selected: 2 })
  const at = performance.timeOrigin + performance.now()
  motion.select(0, at)
  motion.sample(at + 100, false)
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    pointer: false,
    options: { geometry: { tabBarSelectedIndex: 2 } },
    currentSpecs: () => [{ id: 'dock' }],
    minimizeDom: {
      start: () => ({ specs: [], duration: 0, at: 0, finished: new Promise(() => {}) }),
    },
    track: () => {},
    tabInput(event: string, index: number, cancelled: boolean) {
      if (event === 'reset' && cancelled) motion.reset(index)
    },
  })
  runtime['minimizeTrack']('restore')
  expect(motion.capsule().centerX).toBe(250)
  expect(motion.lensMix).toBe(0)
})

it('defers content-begin until atomic commit during a tab switch, suppresses hidden postScroll, and preserves region foregrounds', () => {
  vi.useFakeTimers()
  const frame = vi.fn(() => 1)
  vi.stubGlobal('requestAnimationFrame', frame)
  const panelA = document.createElement('div')
  panelA.dataset.satinTabPanel = 'a'
  const scrollerA = document.createElement('div')
  panelA.append(scrollerA)
  const panelB = document.createElement('div')
  panelB.dataset.satinTabPanel = 'b'
  const scrollerB = document.createElement('div')
  panelB.append(scrollerB)
  document.body.append(panelA, panelB)

  const fired: unknown[] = []
  const bindCalls: unknown[][] = []
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    contentSwitchPending: false,
    contentInstall: undefined,
    lastScrollAt: performance.now(),
    minimize: { compact: false },
    minimizeDom: undefined,
    options: { elements: { scroller: scrollerA, contentHost: scrollerA } },
    fire: (req: unknown) => fired.push(req),
    teardown: vi.fn(),
    bind: (...args: unknown[]) => bindCalls.push(args),
    schedulePrepare: vi.fn(),
  })
  try {
    runtime.retargetContent(scrollerB, scrollerB)
    // Tab bar spring must NOT freeze with an early content-begin before prepareRevision commits.
    expect(runtime.contentSwitchPending).toBe(true)
    expect(runtime.contentInstall).toBeUndefined()
    expect(fired).toEqual([])
    expect(bindCalls).toEqual([[undefined, { deferRefresh: true, preserveForegrounds: true }]])

    // Hidden incoming scroller restoration must not post source-scroll over the outgoing tab.
    ;(runtime as unknown as { postScroll: (top: number, left: number) => void }).postScroll(120, 0)
    expect(fired).toEqual([])

    // Pending tab switch still bypasses SCROLL_IDLE_MS so preparation starts immediately.
    const realSchedule = ProductionGlassRuntime.prototype.schedulePrepare
    realSchedule.call(runtime, 'content-retarget')
    expect(frame).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    // Atomic commit opens content-begin, clears contentSwitchPending, and commits content-commit.
    let nextRev = 40
    const posted: unknown[] = []
    Object.assign(runtime, {
      nextTransport: () => ++nextRev,
      post: async (req: { type: string; revision?: number }) => {
        posted.push(req)
        return { accepted: true, revision: req.revision }
      },
    })
    expect(beginPendingContentInstall(runtime)).toBe(true)
    expect(runtime.contentSwitchPending).toBe(false)
    expect(runtime.contentInstall).toBe(41)
    expect(fired).toEqual([{ type: 'content-begin', revision: 41 }])
    return commitPreparedContent(runtime, () => true).then(committed => {
      expect(committed).toBe(true)
      expect(runtime.contentInstall).toBeUndefined()
      expect(posted).toEqual([{ type: 'content-commit', revision: 41 }])
    })
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('clears contentSwitchPending and contentHold on prepare failure, detach, and dispose (S1)', async () => {
  const scroller = document.createElement('div')
  scroller.scrollTop = 90
  const fired: unknown[] = []
  const client = {
    post: vi.fn(),
    fire: vi.fn(),
    park: vi.fn(() => Promise.resolve()),
  } as unknown as WebGPUClient
  const bridge = new RegionBridge(client, 'light')
  ;(bridge as unknown as { contentHold: boolean }).contentHold = true

  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    revision: 0,
    navigationRevision: 0,
    navigationActive: false,
    lifecycleHidden: false,
    serial: Promise.resolve(),
    preparingPlaneHosts: new Set(),
    contentSwitchPending: true,
    appRegions: bridge,
    scrollerPlane: 'content',
    triggerValues: () => undefined,
    fire: (req: unknown) => fired.push(req),
    fail: vi.fn(),
    replaceFailedSourcePixels: vi.fn(),
    options: {
      // Missing canvas/specs forces both prepareRevision attempts to throw before commit.
      elements: { scroller, contentHost: scroller },
    },
  })

  await expect(prepareSources(runtime)).rejects.toThrow()
  expect(runtime.contentSwitchPending).toBe(false)
  expect((bridge as unknown as { contentHold: boolean }).contentHold).toBe(false)
  // Live offset was flushed on recovery, and subsequent scrolls continue posting.
  expect(fired).toContainEqual(expect.objectContaining({ type: 'source-scroll', y: 90 }))
  fired.length = 0
  ;(runtime as unknown as { postScroll: (top: number, left: number) => void }).postScroll(140, 0)
  expect(fired).toContainEqual(expect.objectContaining({ type: 'source-scroll', y: 140 }))

  // Also verify sourceInstalled clears contentHold when the batch rejects.
  ;(bridge as unknown as { contentHold: boolean }).contentHold = true
  await expect(bridge.sourceInstalled(Promise.reject(new Error('rejected')), 'light')).rejects.toThrow(
    'rejected',
  )
  expect((bridge as unknown as { contentHold: boolean }).contentHold).toBe(false)

  // Verify detach() and dispose() clear contentSwitchPending via teardown().
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
  })
  try {
    Object.assign(runtime, {
      owner: runtime.options,
      client,
      photoRecovery: { dispose: vi.fn() },
      minimize: { unbind: vi.fn() },
      menuCancel: vi.fn(),
      coverageInstalled: vi.fn(),
      releasePinnedTops: vi.fn(),
      menuSurface: { cancel: vi.fn() },
      scrollScopes: [],
    })
    runtime.contentSwitchPending = true
    ;(bridge as unknown as { contentHold: boolean }).contentHold = true
    runtime.detach(runtime.options)
    expect(runtime.contentSwitchPending).toBe(false)
    expect((bridge as unknown as { contentHold: boolean }).contentHold).toBe(false)

    runtime.contentSwitchPending = true
    ;(bridge as unknown as { contentHold: boolean }).contentHold = true
    runtime.dispose(runtime.options)
    expect(runtime.contentSwitchPending).toBe(false)
    expect((bridge as unknown as { contentHold: boolean }).contentHold).toBe(false)
  } finally {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else delete (document as unknown as { fonts?: unknown }).fonts
  }
})

it('does not let a failing older prepare clear a newer tab switch contentSwitchPending or contentHold (S2 REVIEW-8)', async () => {
  const panelB = document.createElement('div')
  panelB.dataset.satinTabPanel = 'b'
  const scrollerB = document.createElement('div')
  panelB.append(scrollerB)
  const panelC = document.createElement('div')
  panelC.dataset.satinTabPanel = 'c'
  const scrollerC = document.createElement('div')
  panelC.append(scrollerC)
  document.body.append(panelB, panelC)

  const client = {
    post: vi.fn(),
    fire: vi.fn(),
    park: vi.fn(() => Promise.resolve()),
  } as unknown as WebGPUClient
  const bridge = new RegionBridge(client, 'light')
  ;(bridge as unknown as { contentHold: boolean }).contentHold = true

  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    revision: 0,
    navigationRevision: 0,
    navigationActive: false,
    lifecycleHidden: false,
    serial: Promise.resolve(),
    preparingPlaneHosts: new Set(),
    contentSwitchPending: true,
    contentSwitchGeneration: 1,
    appRegions: bridge,
    scrollerPlane: 'content',
    minimize: { compact: false },
    minimizeDom: undefined,
    triggerValues: () => undefined,
    fire: vi.fn(),
    teardown: vi.fn(),
    bind: vi.fn(() => {
      ;(bridge as unknown as { contentHold: boolean }).contentHold = true
    }),
    schedulePrepare: vi.fn(),
    replaceFailedSourcePixels: vi.fn(),
    fail: vi.fn(() => {
      // Simulate user retargeting to tab C between attempt 0 and attempt 1 of B's failing prepare.
      runtime.retargetContent(scrollerC, scrollerC)
    }),
    options: {
      elements: { scroller: scrollerB, contentHost: scrollerB },
    },
  })

  await expect(prepareSources(runtime)).rejects.toThrow()
  // C bumped contentSwitchGeneration from 1 -> 2, so B's failed attempt 1 must NOT clear C's flags.
  expect(runtime.contentSwitchGeneration).toBe(2)
  expect(runtime.contentSwitchPending).toBe(true)
  expect((bridge as unknown as { contentHold: boolean }).contentHold).toBe(true)
})

it('skips whenScrollDrawn for windowRecentre while a tab switch is pending (N4)', () => {
  const callbacks: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    callbacks.push(cb)
    return callbacks.length
  })
  const whenScrollDrawn = vi.fn()
  const prepare = vi.fn(() => Promise.resolve())
  const scroller = document.createElement('div')
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    contentSwitchPending: true,
    contentInstall: undefined,
    lastScrollAt: 0,
    scrollWaiting: false,
    prepareFrame: 0,
    options: { elements: { scroller, contentHost: scroller } },
    whenScrollDrawn,
    prepare,
  })
  try {
    ProductionGlassRuntime.prototype.schedulePrepare.call(runtime, 'coverage-demand')
    expect(callbacks).toHaveLength(1)
    callbacks[0]!(0)
    expect(whenScrollDrawn).not.toHaveBeenCalled()
    expect(prepare).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})
