// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LENS_REACH_POINTS } from '@satinhq/glass/internal'
import {
  MAX_YIELD_TOUCH_ABORTS,
  MAX_YIELD_WATCHDOG_ABORTS,
  PREPARE_POLICY,
  VISIBLE_GLASS_REACH_POINTS,
  YIELD_WATCHDOG_MS,
  isBelowVisibleGlassReach,
  type PrepareReason,
} from './preparePolicy.ts'
import { PhotoRecovery } from './photoRecovery.ts'
import { ProductionGlassRuntime } from './production.ts'
import { prepareSources } from './productionPrepare.ts'
import { ResidentPlanes } from './residentPlanes.ts'
import { KeptGlyphs } from './keptGlyphs.ts'
import type { Plane, PlaneCanvasEntry } from './productionPlanes.ts'

const hoisted = vi.hoisted(() => ({
  tileCalls: [] as { row: number; rows: number }[],
  rasterCalls: 0,
  yieldsPerRaster: [] as number[],
  rasterDestinations: [] as (HTMLCanvasElement | undefined)[],
  measuredNodes: [] as {
    id: string
    kind: 'rect' | 'image'
    x: number
    y: number
    width: number
    height: number
    color: string
    imageSource?: string
  }[],
  planeHeight: 2400,
  windowTop: 0,
  onGlyphCapture: undefined as (() => void) | undefined,
  preparePinnedTopsImpl: undefined as
    | ((yieldTile?: () => Promise<boolean>) => Promise<{
        images: unknown[]
        release: unknown[]
        next: Map<string, unknown>
        generations: Map<string, number>
        aborted?: boolean
      }>)
    | undefined,
}))

vi.mock('./capture.ts', async () => {
  const actual = await vi.importActual<typeof import('./capture.ts')>('./capture.ts')
  return {
    ...actual,
    rasterProductionSourceTiles: vi.fn(async options => {
      hoisted.rasterCalls++
      hoisted.rasterDestinations.push(options.destination)
      const pixelWidth = Math.max(1, Math.round(options.width * options.resolution))
      const pixelHeight = Math.max(1, Math.round(options.height * options.resolution))
      const tileRows = 1152
      const bands: { row: number; rows: number; bytes: Uint8ClampedArray }[] = []
      let yields = 0
      for (let row = 0; row < pixelHeight; row += tileRows) {
        if (options.yieldTile) {
          yields++
          const ok = await options.yieldTile()
          if (!ok) {
            hoisted.yieldsPerRaster.push(yields)
            return {
              width: pixelWidth,
              height: pixelHeight,
              bands: [],
              incomplete: false,
              missingPhotos: [],
              omittedImages: new Set<string>(),
              unjudgedImages: new Set<string>(),
              aborted: true,
            }
          }
        }
        const rows = Math.min(tileRows, pixelHeight - row)
        if (options.destination) {
          options.destination.dataset.writtenRows = String(row + rows)
        }
        hoisted.tileCalls.push({ row, rows })
        bands.push({
          row,
          rows,
          bytes: new Uint8ClampedArray(pixelWidth * rows * 4).fill(42),
        })
      }
      hoisted.yieldsPerRaster.push(yields)
      return {
        width: pixelWidth,
        height: pixelHeight,
        bands,
        incomplete: false,
        missingPhotos: [],
        omittedImages: new Set<string>(),
        unjudgedImages: new Set<string>(),
      }
    }),
    captureProductionGlyphs: vi.fn(async (_dock, _spec, _res, canvas) => {
      hoisted.onGlyphCapture?.()
      return canvas
    }),
  }
})

vi.mock('./backdropLayers.ts', async () => {
  const actual = await vi.importActual<typeof import('./backdropLayers.ts')>('./backdropLayers.ts')
  return {
    ...actual,
    discoverBackdropHosts: (_scene: Element, contentHost: HTMLElement) => [contentHost],
  }
})

vi.mock('./productionPlanes.ts', async () => {
  const actual =
    await vi.importActual<typeof import('./productionPlanes.ts')>('./productionPlanes.ts')
  let sigSeq = 0
  return {
    ...actual,
    measurePlane: vi.fn(async (host: HTMLElement, _frame, planeId: (el: HTMLElement) => string) => {
      const id = planeId(host)
      const height = hoisted.planeHeight
      const plane: Plane = {
        id,
        host,
        measured: {
          top: -hoisted.windowTop,
          left: 0,
          layout: {
            width: 390,
            height,
            nodes: hoisted.measuredNodes.map(n => ({ ...n })),
          },
          images: [],
        } as unknown as Plane['measured'],
        origin: { x: 0, y: hoisted.windowTop },
        clip: [0, 0, 390, 844],
        fill: [0, 0, 0, 1],
        width: 390,
        height,
        contentHeight: height,
        signature: `sig:${++sigSeq}`,
      }
      return plane
    }),
    composeMaterialContext: vi.fn(() => ({
      context: { sample: () => ({ rgb: [0, 0, 0], luminance: 0, deviation: 0 }) },
      bytes: 0,
    })),
    commitMaterialContext: vi.fn(),
    flushMaterialRowTiming: vi.fn(),
  }
})

vi.mock('./productionPinnedTopPrepare.ts', () => ({
  preparePinnedTops: vi.fn(async (...args: unknown[]) => {
    if (hoisted.preparePinnedTopsImpl) {
      return hoisted.preparePinnedTopsImpl(args[7] as (() => Promise<boolean>) | undefined)
    }
    return {
      images: [],
      release: [],
      next: new Map(),
      generations: new Map(),
    }
  }),
  discardChangedPinnedTops: vi.fn(),
}))

vi.mock('./scrollEdgeBackdrop.ts', () => ({
  readScrollEdges: () => [],
}))

describe('chunked background yielding', () => {
  let frames: { id: number; cb: FrameRequestCallback }[]
  let nextFrameId: number
  let origCreateImageBitmap: typeof globalThis.createImageBitmap | undefined

  beforeEach(() => {
    hoisted.tileCalls.length = 0
    hoisted.rasterCalls = 0
    hoisted.yieldsPerRaster.length = 0
    hoisted.measuredNodes = []
    hoisted.planeHeight = 2400 // 7200 device rows at DPR 3 -> 7 tiles of 1152
    hoisted.windowTop = 0
    hoisted.onGlyphCapture = undefined
    hoisted.preparePinnedTopsImpl = undefined
    frames = []
    nextFrameId = 1
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    vi.stubGlobal('devicePixelRatio', 3)
    vi.stubGlobal('innerWidth', 390)
    vi.stubGlobal('innerHeight', 844)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.push({ id, cb })
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      const idx = frames.findIndex(f => f.id === id)
      if (idx >= 0) frames.splice(idx, 1)
    })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    origCreateImageBitmap = globalThis.createImageBitmap
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (src: { width?: number; height?: number }) => ({
        width: src.width ?? 1170,
        height: src.height ?? 7200,
        close: vi.fn(),
      })),
    )
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.unstubAllGlobals()
    if (origCreateImageBitmap) globalThis.createImageBitmap = origCreateImageBitmap
  })

  function flushOneFrame() {
    const next = frames.shift()
    if (!next) return false
    next.cb(performance.now())
    return true
  }

  async function drainMicrotasks(turns = 6) {
    for (let i = 0; i < turns; i++) await Promise.resolve()
  }

  function makeRuntime(options: { documentOwned?: boolean } = {}) {
    const documentOwned = options.documentOwned ?? true
    const host = document.createElement('div')
    host.setAttribute('data-satin-scroll', 'songs')
    host.setAttribute('data-satin-list', 'plain')
    host.style.display = 'block'
    host.getBoundingClientRect = () => ({
      top: 0,
      bottom: 844,
      left: 0,
      right: 390,
      width: 390,
      height: 844,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    document.body.append(host)
    const dock = document.createElement('div')
    document.body.append(dock)
    const liveCanvas = document.createElement('canvas')
    liveCanvas.width = 1170
    liveCanvas.height = 7200
    const initialEntry: PlaneCanvasEntry = documentOwned
      ? {
          signature: 'installed-sig',
          scale: 3,
          bands: [{ row: 0, rows: 7200, bytes: new Uint8ClampedArray(16) }],
          width: 1170,
          height: 7200,
          fill: [0, 0, 0, 1],
        }
      : { canvas: liveCanvas, signature: 'installed-sig', scale: 3 }
    const posted: unknown[] = []
    const scheduled: PrepareReason[] = []
    const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
    Object.assign(runtime, {
      attached: true,
      revision: 0,
      captureRevision: 1,
      glyphRevision: 0,
      navigationRevision: 0,
      navigationActive: false,
      lifecycleHidden: false,
      contentSwitchGeneration: 0,
      contentSwitchPending: false,
      contentInstall: undefined,
      resumePending: false,
      liftAttached: false,
      serial: Promise.resolve(),
      client: { documentOwned },
      planes: new Map([
        [
          'plane-1',
          {
            signature: 'installed-sig',
            key: 'backdrop:plane-1:1',
            revision: 1,
            origin: { x: 0, y: 0 },
            width: 390,
            height: 2400,
            resolution: 3,
            host,
            appearance: 'dark',
            text: '16px',
          },
        ],
      ]),
      planeCanvases: new Map([['plane-1', initialEntry]]),
      planeImages: new Map(),
      planeBytes: new Map([['plane-1', 16]]),
      pinnedTops: new Map(),
      pinnedOrphans: new Set(),
      resident: new ResidentPlanes(64e6),
      damaged: new Set(),
      unseenDamage: new Set(),
      domDamaged: new Set(),
      damageGenerations: new Map([['plane-1', 0]]),
      pendingDamage: new Map(),
      pendingUnseenDamage: new Set(),
      preparingPlaneHosts: new Map(),
      preparingPlaneWindows: new Map(),
      preparingPinnedWindows: new Map(),
      growPlanes: new Set(),
      planeScrolls: new Map(),
      scrollScopes: [],
      glyphs: new Map(),
      glyphCanvases: new Map(),
      keptGlyphs: new KeptGlyphs(),
      deferredInk: new Set(),
      deferredContent: new Set(),
      photoRecovery: new PhotoRecovery(() => {}),
      contextCanvas: document.createElement('canvas'),
      context: { sample: () => ({ rgb: [0, 0, 0], luminance: 0, deviation: 0 }) },
      contextGeometry: '',
      preparedSignature: 'old-prepared',
      installedSource: { signature: 'installed-sig', key: 'backdrop:plane-1:1', revision: 1 },
      contentPlane: 'plane-1',
      fontGeneration: 0,
      lastScrollAt: -Infinity,
      lastContactAt: -Infinity,
      watchdogAborts: 0,
      stagedMemoryBytes: 0,
      sourceViewport: { width: 390, height: 844 },
      planeId: () => 'plane-1',
      windowHint: () => ({}),
      currentSpecs: () => [],
      nextTransport: () => 1,
      post: vi.fn(async req => {
        posted.push(req)
        return { accepted: true, revision: 1 }
      }),
      fire: vi.fn(),
      record: vi.fn(),
      searchGeometry: vi.fn(),
      windowsCommitted: vi.fn(),
      scheduleIdleGrow: vi.fn(),
      coverageInstalled: vi.fn(),
      dropRetained: vi.fn(),
      releasePendingContentSwitch: vi.fn(),
      flushSourceDamage: vi.fn(),
      flushPendingDamageForYield: vi.fn(() => false),
      schedulePrepare: vi.fn((reason: PrepareReason) => {
        scheduled.push(reason)
        if (PREPARE_POLICY[reason].urgency === 'urgent' || runtime.domDamaged.size > 0) {
          runtime.cancelBackgroundYield(reason)
        }
      }),
      sourcePixels: { failed: false },
      coverageWaiters: [],
      canvas: document.createElement('canvas'),
      liftCanvas: document.createElement('canvas'),
      liftViewports: new Map(),
      fail: vi.fn((_msg: string, err: unknown) => {
        throw err
      }),
      appRegions: {
        needsBackdrop: false,
        inactiveRegionIds: () => [],
        sampleRects: () => [],
        sourceWillChange: vi.fn(),
        sourceInstalled: vi.fn(async () => false),
        sourceChanged: vi.fn(async () => {}),
        releaseHeldRegions: vi.fn(),
      },
      options: {
        appearance: 'dark',
        geometry: { width: 390, height: 844, tabBarPlacement: 'bottom' },
        elements: { contentHost: host, scroller: host, chrome: { dock } },
      },
    })
    return { runtime, host, initialEntry, liveCanvas, posted, scheduled }
  }

  it('uses LENS_REACH_POINTS (128 pt) for below-viewport photo-recovery reach', () => {
    expect(VISIBLE_GLASS_REACH_POINTS).toBe(LENS_REACH_POINTS)
    expect(VISIBLE_GLASS_REACH_POINTS).toBe(128)
    const viewport = { width: 390, height: 844 }
    expect(isBelowVisibleGlassReach({ top: 971 }, viewport)).toBe(false)
    expect(isBelowVisibleGlassReach({ top: 972 }, viewport)).toBe(true)
    expect(isBelowVisibleGlassReach({ top: -150 }, viewport)).toBe(false)
  })

  it('yields 1 tile per rAF on background window-grow while keeping live planeCanvases invisible until commit', async () => {
    const { runtime, initialEntry, posted } = makeRuntime()
    const run = prepareSources(runtime, 'window-grow')
    await drainMicrotasks()

    // Turn 1 yielded before tile 0: zero tiles drawn yet, live installed entry untouched.
    expect(hoisted.tileCalls).toHaveLength(0)
    expect(frames).toHaveLength(1)
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(posted).toHaveLength(0)

    // Advance 3 tiles one rAF at a time: live entry and worker stay 100% untouched mid-chunk.
    for (let i = 1; i <= 3; i++) {
      expect(flushOneFrame()).toBe(true)
      await drainMicrotasks()
      expect(hoisted.tileCalls).toHaveLength(i)
      expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
      expect(posted).toHaveLength(0)
    }

    // Drain remaining 4 tiles (7 total for 7200 rows) + final pre-commit yield turn.
    for (let i = 4; i <= 7; i++) {
      expect(flushOneFrame()).toBe(true)
      await drainMicrotasks()
      expect(hoisted.tileCalls).toHaveLength(i)
    }
    // After tile 7, staged bytes exist and live planeCanvases STILL holds the old entry until Commit turn!
    expect(runtime.stagedMemoryBytes).toBeGreaterThan(0)
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(posted).toHaveLength(0)

    // Final rAF runs the Commit turn atomically.
    expect(flushOneFrame()).toBe(true)
    await run
    expect(runtime.planeCanvases.get('plane-1')).not.toBe(initialEntry)
    expect(runtime.stagedMemoryBytes).toBe(0)
    expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(true)
  })

  it('never yields for urgent reasons (including dom-damage, visibility-resume, font-loaded, covered-retry, menu-surface)', async () => {
    for (const reason of [
      'dom-damage',
      'visibility-resume',
      'font-loaded',
      'covered-retry',
      'menu-surface',
    ] as const) {
      hoisted.tileCalls.length = 0
      hoisted.yieldsPerRaster.length = 0
      frames.length = 0
      const { runtime } = makeRuntime()
      await prepareSources(runtime, reason)
      expect(hoisted.yieldsPerRaster).toEqual([0])
      expect(hoisted.tileCalls).toHaveLength(7)
      expect(frames).toHaveLength(0)
    }
  })

  it('repairs visible photo-recovery atomically and yields only when pending photos are outside glass reach', async () => {
    // 1. Omitted photo inside viewport + 128 pt -> atomic (0 yields).
    hoisted.measuredNodes = [
      { id: 'img-vis', kind: 'image', x: 16, y: 900, width: 48, height: 48, color: 'transparent', imageSource: 'vis.jpg' },
    ]
    const visibleCase = makeRuntime()
    visibleCase.runtime.photoRecovery.defer('plane-1', ['vis.jpg'], 'main')
    // Mark ready so prepareRevision proceeds to raster instead of keeping pending plane.
    ;(visibleCase.runtime.photoRecovery as unknown as { planes: Map<string, { ready: Set<string> }> })
      .planes.get('plane-1')!.ready.add('main')
    await prepareSources(visibleCase.runtime, 'photo-recovery')
    expect(hoisted.yieldsPerRaster).toEqual([0])
    expect(frames).toHaveLength(0)

    // 2. Omitted photo strictly outside viewport + 128 pt (y = 1200 > 844 + 128 = 972) -> yields!
    hoisted.yieldsPerRaster.length = 0
    hoisted.tileCalls.length = 0
    hoisted.measuredNodes = [
      { id: 'img-off', kind: 'image', x: 16, y: 1200, width: 48, height: 48, color: 'transparent', imageSource: 'off.jpg' },
    ]
    const offscreenCase = makeRuntime()
    offscreenCase.runtime.photoRecovery.defer('plane-1', ['off.jpg'], 'main')
    ;(offscreenCase.runtime.photoRecovery as unknown as { planes: Map<string, { ready: Set<string> }> })
      .planes.get('plane-1')!.ready.add('main')
    const run = prepareSources(offscreenCase.runtime, 'photo-recovery')
    await drainMicrotasks()
    expect(frames).toHaveLength(1)
    while (flushOneFrame()) await drainMicrotasks()
    await run
    expect(hoisted.yieldsPerRaster).toEqual([7])

    // 3. Scrolled windowed plane (window.top = 2000, scrollTop = 2500): photo at content y = 2600
    // is at viewport y = 100 (visible!), so photo-recovery must run atomically (0 yields).
    hoisted.yieldsPerRaster.length = 0
    hoisted.tileCalls.length = 0
    hoisted.windowTop = 2000
    hoisted.measuredNodes = [
      { id: 'img-scrolled-vis', kind: 'image', x: 16, y: 2600, width: 48, height: 48, color: 'transparent', imageSource: 'scrolled-vis.jpg' },
    ]
    const scrolledCase = makeRuntime()
    scrolledCase.host.scrollTop = 2500
    scrolledCase.runtime.photoRecovery.defer('plane-1', ['scrolled-vis.jpg'], 'main')
    ;(scrolledCase.runtime.photoRecovery as unknown as { planes: Map<string, { ready: Set<string> }> })
      .planes.get('plane-1')!.ready.add('main')
    await prepareSources(scrolledCase.runtime, 'photo-recovery')
    expect(hoisted.yieldsPerRaster).toEqual([0])
    expect(frames).toHaveLength(0)
  })

  it('preempts a yielding background run immediately (0 ms) on urgent arrival or visible damage', async () => {
    const { runtime, initialEntry, posted, scheduled } = makeRuntime()
    const run = prepareSources(runtime, 'window-grow')
    await drainMicrotasks()
    // Complete tile 0, then pause yielded before tile 1.
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(hoisted.tileCalls).toHaveLength(1)
    expect(frames).toHaveLength(1)

    // Urgent menu-surface arrives mid-chunk: cancels pending rAF immediately!
    void prepareSources(runtime, 'menu-surface')
    await run
    expect(frames).toHaveLength(0)
    expect(hoisted.tileCalls).toHaveLength(1) // did NOT draw tiles 1..6
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(runtime.stagedMemoryBytes).toBe(0)
    expect(posted).toHaveLength(0)
    expect(scheduled).toEqual(['menu-surface'])
  })

  it('preempts a yielding background run immediately on any DOM damage and repairs atomically', async () => {
    const { runtime, host, initialEntry, posted, scheduled } = makeRuntime()
    runtime.growPlanes.add('plane-1')
    const run = prepareSources(runtime, 'window-grow')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()

    // Even a below-fold Satin row DOM mutation cancels window-grow immediately and marks domDamaged.
    const belowRow = document.createElement('div')
    belowRow.setAttribute('data-satin-section-item', 'true')
    host.append(belowRow)
    belowRow.getBoundingClientRect = () => ({
      top: 1200,
      bottom: 1244,
      left: 0,
      right: 390,
      width: 390,
      height: 44,
      x: 0,
      y: 1200,
      toJSON: () => ({}),
    })
    ;(runtime as unknown as { damageSource: (target: Node) => boolean }).damageSource(belowRow)
    await run
    expect(runtime.domDamaged.has('plane-1')).toBe(true)
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(posted).toHaveLength(0)
    // Aborted window-grow clears growPlanes, defers growth, and immediately schedules an urgent dom-damage repair.
    expect(runtime.growPlanes.size).toBe(0)
    expect(runtime.scheduleIdleGrow).toHaveBeenCalledOnce()
    expect(scheduled).toEqual(['dom-damage'])

    // Follow-up dom-damage runs atomically (0 yields) and clears domDamaged on commit.
    hoisted.yieldsPerRaster.length = 0
    hoisted.tileCalls.length = 0
    await prepareSources(runtime, 'dom-damage')
    expect(hoisted.yieldsPerRaster).toEqual([0])
    expect(frames).toHaveLength(0)
    expect(runtime.domDamaged.size).toBe(0)
    expect(scheduled).toEqual(['dom-damage'])
  })

  it('aborts via watchdog when rAF stalls, reschedules atomically past the retry cap, and resets on commit', async () => {
    expect(MAX_YIELD_WATCHDOG_ABORTS).toBe(1)
    const { runtime, initialEntry, posted, scheduled } = makeRuntime()
    const run = prepareSources(runtime, 'window-grow')
    await drainMicrotasks()
    // Draw tile 0, then rAF stops firing (e.g. throttled background tab / system sheet).
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(frames).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(YIELD_WATCHDOG_MS + 10)
    await run
    expect(frames).toHaveLength(0)
    expect(runtime.activeYield).toBeUndefined()
    expect(runtime.stagedMemoryBytes).toBe(0)
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(posted).toHaveLength(0)
    expect(runtime.watchdogAborts).toBe(1)
    // Watchdog aborts cleanly and reschedules through schedulePrepare (rAF-gated so it waits
    // for frames to resume without spinning).
    expect(scheduled).toEqual(['window-grow'])

    // Past MAX_YIELD_WATCHDOG_ABORTS, the rescheduled repair runs atomically (0 yields) so
    // back-to-back >= 250 ms long tasks cannot abort and re-measure forever.
    hoisted.tileCalls.length = 0
    hoisted.yieldsPerRaster.length = 0
    await prepareSources(runtime, scheduled[0]!)
    expect(hoisted.yieldsPerRaster).toEqual([0])
    expect(frames).toHaveLength(0)
    expect(runtime.watchdogAborts).toBe(0)
    expect(runtime.planeCanvases.get('plane-1')).not.toBe(initialEntry)
    expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(true)

    // After committing and resetting watchdogAborts, subsequent background runs yield normally.
    hoisted.yieldsPerRaster.length = 0
    const nextRun = prepareSources(runtime, 'window-grow')
    await drainMicrotasks()
    expect(frames).toHaveLength(1)
    while (flushOneFrame()) await drainMicrotasks()
    await nextRun
    expect(hoisted.yieldsPerRaster).toEqual([7])
  })

  it('keeps a large-title recapture running through a touch or a scroll, unless what it captures depends on the scroll offset', async () => {
    const { runtime, initialEntry, posted } = makeRuntime()
    const run = prepareSources(runtime, 'large-title-idle')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(hoisted.tileCalls).toHaveLength(1)
    // A finger lands mid-capture: the capture keeps going and commits.
    runtime.lastContactAt = performance.now() + 1
    runtime.cancelBackgroundYield('touch')
    while (flushOneFrame()) await drainMicrotasks()
    await run
    expect(runtime.planeCanvases.get('plane-1')).not.toBe(initialEntry)
    expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(true)

    // A scroll starting mid-capture lets it finish across the first frames of the scroll, so the
    // bar's glass does not keep the old title for the whole scroll.
    hoisted.tileCalls.length = 0
    const second = makeRuntime()
    const scrolled = prepareSources(second.runtime, 'large-title-idle')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    second.runtime.lastScrollAt = performance.now() + 1
    second.runtime.cancelBackgroundYield('scroll')
    while (flushOneFrame()) await drainMicrotasks()
    await scrolled
    expect(second.runtime.planeCanvases.get('plane-1')).not.toBe(second.initialEntry)

    // With a pinned top (which follows the scroll offset) a scroll still cancels it.
    hoisted.tileCalls.length = 0
    const pinned = makeRuntime()
    pinned.runtime.pinnedTops.set('plane-1', { stale: false } as never)
    const pinnedRun = prepareSources(pinned.runtime, 'large-title-idle')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    pinned.runtime.lastScrollAt = performance.now() + 1
    pinned.runtime.cancelBackgroundYield('scroll')
    await pinnedRun
    expect(pinned.runtime.planeCanvases.get('plane-1')).toBe(pinned.initialEntry)

    // So does a window growth merged into it (the run keeps the large-title label).
    hoisted.tileCalls.length = 0
    const grown = makeRuntime()
    grown.runtime.growPlanes.add('plane-1')
    const grownRun = prepareSources(grown.runtime, 'large-title-idle')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    grown.runtime.lastScrollAt = performance.now() + 1
    grown.runtime.cancelBackgroundYield('scroll')
    await grownRun
    expect(grown.runtime.planeCanvases.get('plane-1')).toBe(grown.initialEntry)

    // A pinned top present by the next check revokes it too.
    hoisted.tileCalls.length = 0
    const late = makeRuntime()
    const lateRun = prepareSources(late.runtime, 'large-title-idle')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    late.runtime.pinnedTops.set('plane-1', { stale: false } as never)
    late.runtime.lastScrollAt = performance.now() + 1
    late.runtime.cancelBackgroundYield('scroll')
    while (flushOneFrame()) await drainMicrotasks()
    await lateRun
    expect(late.runtime.planeCanvases.get('plane-1')).toBe(late.initialEntry)

    // As does a window growth queued during the run (the growth timer), the realistic arrival.
    hoisted.tileCalls.length = 0
    const growing = makeRuntime()
    const growingRun = prepareSources(growing.runtime, 'large-title-idle')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    growing.runtime.growPlanes.add('plane-1')
    growing.runtime.lastScrollAt = performance.now() + 1
    growing.runtime.cancelBackgroundYield('scroll')
    while (flushOneFrame()) await drainMicrotasks()
    await growingRun
    expect(growing.runtime.planeCanvases.get('plane-1')).toBe(growing.initialEntry)

    // And content that follows the scroll: a short list's sticky section header.
    hoisted.tileCalls.length = 0
    const sticky = makeRuntime()
    const header = document.createElement('div')
    header.style.position = 'sticky'
    header.style.top = '0px'
    header.append(document.createElement('span'))
    sticky.host.append(header)
    const stickyRun = prepareSources(sticky.runtime, 'large-title-idle')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    sticky.runtime.lastScrollAt = performance.now() + 1
    sticky.runtime.cancelBackgroundYield('scroll')
    await stickyRun
    expect(sticky.runtime.planeCanvases.get('plane-1')).toBe(sticky.initialEntry)
  })

  it('aborts immediately on touch or hide without touching worker-mode live canvas', async () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      fillStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext
    try {
      hoisted.rasterDestinations.length = 0
      const { runtime, initialEntry, liveCanvas, posted } = makeRuntime({ documentOwned: false })
      const swapSpy = vi.spyOn(runtime.photoRecovery, 'swap')
      const run = prepareSources(runtime, 'window-grow')
      await drainMicrotasks()
      expect(flushOneFrame()).toBe(true)
      await drainMicrotasks()
      // Worker-mode yielding MUST write into a spare canvas, never into the live destination canvas.
      expect(hoisted.rasterDestinations).toHaveLength(1)
      expect(hoisted.rasterDestinations[0]).toBeDefined()
      expect(hoisted.rasterDestinations[0]).not.toBe(liveCanvas)
      expect(liveCanvas.dataset.writtenRows).toBeUndefined()
      // Hide cancels yield immediately; live worker canvas and photoRecovery.swap stay untouched.
      runtime.lifecycleHidden = true
      runtime.cancelBackgroundYield('hidden')
      await run
      expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
      expect(runtime.planeCanvases.get('plane-1')?.canvas).toBe(liveCanvas)
      expect(liveCanvas.dataset.writtenRows).toBeUndefined()
      expect(swapSpy).not.toHaveBeenCalled()
      expect(posted).toHaveLength(0)
      expect(frames).toHaveLength(0)
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext
    }
  })

  it('runs non-damage post-minimize and post-pad-search via background yield, and never yields when domDamaged is set', async () => {
    for (const reason of ['post-minimize', 'post-pad-search'] as const) {
      hoisted.yieldsPerRaster.length = 0
      hoisted.tileCalls.length = 0
      frames.length = 0
      const { runtime } = makeRuntime()
      const run = prepareSources(runtime, reason)
      await drainMicrotasks()
      expect(frames).toHaveLength(1)
      while (flushOneFrame()) await drainMicrotasks()
      await run
      expect(hoisted.yieldsPerRaster).toEqual([7])
    }

    // With pending domDamaged, even post-minimize runs atomically so DOM mutations never wait behind yields.
    hoisted.yieldsPerRaster.length = 0
    hoisted.tileCalls.length = 0
    frames.length = 0
    const blocked = makeRuntime()
    blocked.runtime.damaged.add('plane-1')
    blocked.runtime.domDamaged.add('plane-1')
    await prepareSources(blocked.runtime, 'post-minimize')
    expect(hoisted.yieldsPerRaster).toEqual([0])
    expect(frames).toHaveLength(0)
    expect(blocked.runtime.domDamaged.size).toBe(0)
  })

  it('clears growPlanes and re-arms idle grow when touch aborts window-grow, while non-grow reasons reschedule', async () => {
    const touchCase = makeRuntime()
    touchCase.runtime.growPlanes.add('plane-1')
    const touchRun = prepareSources(touchCase.runtime, 'window-grow')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(frames).toHaveLength(1)
    touchCase.runtime.lastContactAt = performance.now() + 1
    touchCase.runtime.cancelBackgroundYield('touch')
    await touchRun
    expect(frames).toHaveLength(0)
    expect(touchCase.runtime.planeCanvases.get('plane-1')).toBe(touchCase.initialEntry)
    expect(touchCase.posted).toHaveLength(0)
    expect(touchCase.runtime.growPlanes.size).toBe(0)
    expect(touchCase.runtime.scheduleIdleGrow).toHaveBeenCalledOnce()
    // Does not eagerly reschedule window-grow while finger is down.
    expect(touchCase.scheduled).toEqual([])

    // Scroll detected at the next tile boundary even without an explicit cancel hook.
    hoisted.tileCalls.length = 0
    const scrollCase = makeRuntime()
    const scrollRun = prepareSources(scrollCase.runtime, 'window-grow')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(frames).toHaveLength(1)
    scrollCase.host.scrollTop = 48
    expect(flushOneFrame()).toBe(true)
    await scrollRun
    expect(frames).toHaveLength(0)
    expect(scrollCase.runtime.planeCanvases.get('plane-1')).toBe(scrollCase.initialEntry)
    expect(scrollCase.posted).toHaveLength(0)
    expect(scrollCase.scheduled).toEqual(['window-grow'])

    hoisted.tileCalls.length = 0
    const navCase = makeRuntime()
    const navRun = prepareSources(navCase.runtime, 'window-grow')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(frames).toHaveLength(1)
    navCase.runtime.cancelBackgroundYield('navigation')
    await navRun
    expect(frames).toHaveLength(0)
    expect(navCase.runtime.planeCanvases.get('plane-1')).toBe(navCase.initialEntry)
    expect(navCase.posted).toHaveLength(0)
    // Navigation abort does not loop-reschedule itself (navigation owns the next capture).
    expect(navCase.scheduled).toEqual([])
  })

  it('reschedules and repairs DOM damage within one frame when flushed at a yield boundary for every yielding reason', async () => {
    const yieldingReasons = (Object.keys(PREPARE_POLICY) as PrepareReason[]).filter(
      reason => PREPARE_POLICY[reason].urgency === 'background',
    )
    expect(yieldingReasons).toEqual([
      'large-title-idle',
      'window-grow',
      'post-minimize',
      'post-pad-search',
      'photo-recovery',
      'coalesced-followup',
    ])
    for (const reason of yieldingReasons) {
      hoisted.tileCalls.length = 0
      hoisted.yieldsPerRaster.length = 0
      hoisted.measuredNodes = []
      frames.length = 0
      const { runtime, host, scheduled, posted } = makeRuntime()
      // Use the real production flushPendingDamageForYield (which cancels the queued damage rAF).
      delete (runtime as unknown as Record<string, unknown>).flushPendingDamageForYield
      runtime.growPlanes.add('plane-1')
      const run = prepareSources(runtime, reason)
      await drainMicrotasks()
      expect(flushOneFrame()).toBe(true) // tile 0; now waiting on the next yield rAF
      await drainMicrotasks()
      expect(frames).toHaveLength(1)

      // A visible DOM mutation lands while the capture is yielded.
      const row = document.createElement('div')
      host.append(row)
      ;(runtime as unknown as { queueSourceDamage: (n: Node) => void }).queueSourceDamage(row)
      expect(frames).toHaveLength(2) // yield rAF first, damage rAF second

      // The yield rAF runs first, flushes and cancels the damage rAF, aborts, and schedules dom-damage immediately.
      expect(flushOneFrame()).toBe(true)
      await run
      await drainMicrotasks()
      expect(runtime.domDamaged.has('plane-1')).toBe(true)
      expect(frames).toHaveLength(0)
      expect(scheduled).toEqual(['dom-damage'])
      if (reason === 'window-grow') {
        expect(runtime.growPlanes.size).toBe(0)
        expect(runtime.scheduleIdleGrow).toHaveBeenCalledOnce()
      }

      // The scheduled repair lands atomically in one turn without waiting for idle timers.
      hoisted.yieldsPerRaster.length = 0
      await prepareSources(runtime, scheduled[0]!)
      expect(hoisted.yieldsPerRaster).toEqual([0])
      expect(frames).toHaveLength(0)
      expect(runtime.domDamaged.size).toBe(0)
      expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(true)
    }
  })

  it('treats unmatched pending photos conservatively as visible (atomic) while below-viewport matched photos yield', async () => {
    hoisted.yieldsPerRaster.length = 0
    hoisted.measuredNodes = [
      {
        id: 'other-img',
        kind: 'image',
        x: 0,
        y: 1400,
        width: 100,
        height: 100,
        color: '#000',
        imageSource: 'https://example.com/other.jpg',
      },
    ]
    const unmatched = makeRuntime()
    // Pending photo URL is absent from measured nodes (e.g. pinned-top or unmeasured): must repair atomically.
    unmatched.runtime.photoRecovery.defer('plane-1', ['https://example.com/unmeasured.jpg'], 'top')
    ;(unmatched.runtime.photoRecovery as unknown as { planes: Map<string, { ready: Set<string> }> })
      .planes.get('plane-1')!.ready.add('top')
    await prepareSources(unmatched.runtime, 'photo-recovery')
    expect(hoisted.yieldsPerRaster).toEqual([0])
    expect(frames).toHaveLength(0)

    // Matched pending photo wholly below viewport + VISIBLE_GLASS_REACH_POINTS may yield.
    hoisted.yieldsPerRaster.length = 0
    hoisted.measuredNodes = [
      {
        id: 'below-img',
        kind: 'image',
        x: 0,
        y: 1400,
        width: 100,
        height: 100,
        color: '#000',
        imageSource: 'https://example.com/below.jpg',
      },
    ]
    const matchedBelow = makeRuntime()
    matchedBelow.runtime.photoRecovery.defer('plane-1', ['https://example.com/below.jpg'], 'main')
    ;(matchedBelow.runtime.photoRecovery as unknown as { planes: Map<string, { ready: Set<string> }> })
      .planes.get('plane-1')!.ready.add('main')
    frames.length = 0
    const run = prepareSources(matchedBelow.runtime, 'photo-recovery')
    await drainMicrotasks()
    expect(frames).toHaveLength(1)
    while (flushOneFrame()) await drainMicrotasks()
    await run
    expect(hoisted.yieldsPerRaster).toEqual([7])
  })

  it('cancels an active yield immediately from urgent schedulePrepare', async () => {
    const { runtime, initialEntry, posted } = makeRuntime()
    const run = prepareSources(runtime, 'window-grow')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(frames).toHaveLength(1)

    // Call the real schedulePrepare prototype method with an urgent reason.
    const cancelSpy = vi.spyOn(runtime, 'cancelBackgroundYield')
    ProductionGlassRuntime.prototype.schedulePrepare.call(runtime, 'menu-surface')
    expect(cancelSpy).toHaveBeenCalledWith('menu-surface')
    await run
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(posted).toHaveLength(0)
  })

  it('caps consecutive touch aborts on non-grow repairs so rapid tapping cannot starve a commit', async () => {
    expect(MAX_YIELD_TOUCH_ABORTS).toBe(2)
    const { runtime, posted, scheduled } = makeRuntime()

    for (let i = 0; i < MAX_YIELD_TOUCH_ABORTS; i++) {
      hoisted.yieldsPerRaster.length = 0
      vi.advanceTimersByTime(5)
      const run = prepareSources(runtime, 'post-minimize')
      await drainMicrotasks()
      expect(flushOneFrame()).toBe(true)
      await drainMicrotasks()
      expect(frames).toHaveLength(1)
      runtime.lastContactAt = performance.now() + 1
      runtime.cancelBackgroundYield('touch')
      await run
      expect(runtime.touchYieldAborts).toBe(i + 1)
      expect(posted).toHaveLength(0)
    }
    expect(scheduled).toEqual(['post-minimize', 'post-minimize'])

    // Next retry past MAX_YIELD_TOUCH_ABORTS runs atomically (0 yields) and resets touchYieldAborts to 0.
    hoisted.yieldsPerRaster.length = 0
    await prepareSources(runtime, 'post-minimize')
    expect(hoisted.yieldsPerRaster).toEqual([0])
    expect(runtime.touchYieldAborts).toBe(0)
    expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(true)
  })

  it('does not abort a yielding window-grow as dom-damage when only damageGenerations bumps (pinned-top settle)', async () => {
    const { runtime, posted } = makeRuntime()
    runtime.growPlanes.add('plane-1')
    const run = prepareSources(runtime, 'window-grow')
    await drainMicrotasks()
    expect(flushOneFrame()).toBe(true)
    await drainMicrotasks()
    expect(frames).toHaveLength(1)

    // Simulate deferTopMissing bumping damageGenerations without setting domDamaged.
    runtime.damageGenerations.set('plane-1', (runtime.damageGenerations.get('plane-1') ?? 0) + 1)
    while (flushOneFrame()) await drainMicrotasks()
    await run
    expect(runtime.scheduleIdleGrow).not.toHaveBeenCalled()
    expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(true)
  })

  it('aborts before commit when DOM damage arrives during glyph capture (after the first pre-commit check)', async () => {
    const { runtime, initialEntry, posted, scheduled } = makeRuntime()
    runtime.currentSpecs = () =>
      [
        {
          id: 'dock',
          x: 20,
          y: 760,
          width: 350,
          height: 60,
          sampleWidth: 350,
          sampleHeight: 60,
          sampleInsetX: 0,
          sampleInsetY: 0,
          shape: { first: { centerX: 195, centerY: 790, halfWidth: 175, halfHeight: 30 } },
          kind: 'bar',
        },
      ] as unknown as ReturnType<ProductionGlassRuntime['currentSpecs']>
    let injectedDuringGlyphs = false
    hoisted.onGlyphCapture = () => {
      if (!injectedDuringGlyphs) {
        injectedDuringGlyphs = true
        runtime.domDamaged.add('plane-1')
      }
    }

    const run = prepareSources(runtime, 'post-minimize')
    await drainMicrotasks()
    while (flushOneFrame()) await drainMicrotasks()
    await run

    expect(injectedDuringGlyphs).toBe(true)
    expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(false)
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(scheduled).toEqual(['dom-damage'])
  })

  it('aborts immediately when preparePinnedTops reports aborted after a yield-watchdog fire', async () => {
    const { runtime, initialEntry, posted, scheduled } = makeRuntime()
    hoisted.preparePinnedTopsImpl = async yieldTile => {
      const pending = yieldTile?.()
      vi.advanceTimersByTime(YIELD_WATCHDOG_MS + 10)
      const ok = await pending
      expect(ok).toBe(false)
      return {
        images: [],
        release: [],
        next: new Map(),
        generations: new Map(),
        aborted: true,
      }
    }

    const run = prepareSources(runtime, 'post-minimize')
    await drainMicrotasks()
    // Drain the 7 main-plane tile yields; after preparePinnedTops trips the watchdog,
    // any stray follow-up rAF (if pinned.aborted were ignored) would commit a partial set.
    for (let i = 0; i < 12; i++) {
      if (!flushOneFrame()) break
      await drainMicrotasks()
    }
    await run

    expect(runtime.watchdogAborts).toBe(1)
    expect(posted.some(r => (r as { type?: string }).type === 'source-images')).toBe(false)
    expect(runtime.planeCanvases.get('plane-1')).toBe(initialEntry)
    expect(scheduled).toEqual(['post-minimize'])
  })
})
