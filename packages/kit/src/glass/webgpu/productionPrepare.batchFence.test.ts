// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { GlassRegionRegistry } from '../../../../glass/dist/regionRegistry.js'
import { Glass } from '../../../../glass/dist/regions.js'
import type { WebGPUClient } from './client.ts'
import type { ProductionGlassRuntime } from './production.ts'
import { RegionBridge } from './regionBridge.ts'

const hoisted = vi.hoisted(() => ({
  holdCapture: undefined as undefined | (() => void),
  holdingCapture: false,
}))

vi.mock('../../../../glass/dist/webgpu/foreground.js', () => ({
  captureRegionForeground: vi.fn(async () => {
    const canvas = document.createElement('canvas')
    if (hoisted.holdingCapture)
      await new Promise<void>(resolve => (hoisted.holdCapture = resolve))
    return canvas
  }),
}))

vi.mock('../../../../glass/dist/webgpu/captureRelease.js', () => ({
  CAPTURE_RELEASE_FALLBACK_MS: 5000,
  releaseCaptureCanvas: vi.fn(),
  releaseCaptureCanvases: vi.fn(),
  releaseCaptureCanvasesAfter: vi.fn(),
}))

vi.mock('./backdropLayers.ts', () => ({
  backdropExclusions: () => undefined,
  backdropOwner: () => 'root',
  cssColor: () => '#000',
  discoverBackdropHosts: (scene: HTMLElement) => [scene],
}))

vi.mock('./productionPlanes.ts', () => ({
  TAB_CONTEXT_RADIUS: 24,
  backdropLayers: () => [],
  composeMaterialContext: () => ({ context: { sample: () => undefined }, bytes: 0 }),
  findVisibleContentPlane: (planes: unknown[]) => planes[0],
  materialContextAreas: () => [],
  measurePlane: async (host: HTMLElement) => ({
    id: 'plane-1',
    host,
    signature: 'sig-1',
    width: 390,
    height: 844,
    hidden: false,
    origin: { x: 0, y: 0 },
    clip: [0, 0, 390, 844],
    fill: [0, 0, 0, 1],
    measured: { layout: { nodes: [] }, top: 0, left: 0 },
  }),
  planeDiagnostics: () => ({}),
  planeSetContextKey: () => 'ctx-1',
  textKey: () => '16',
  uncoveredCapturePlane: () => undefined,
  visiblePlaneSetKey: () => 'vis-1',
}))

vi.mock('./productionPinnedTopPrepare.ts', () => ({
  discardChangedPinnedTops: vi.fn(),
  preparePinnedTops: async () => ({ next: new Map(), images: [], release: [] }),
}))

vi.mock('./productionInstalls.ts', () => ({
  clearVerifiedDamage: vi.fn(),
  commitPlaneSet: (runtime: ProductionGlassRuntime) => {
    runtime.installedSource = { signature: 'sig-1', key: 'src-1', revision: 1 }
    return { removed: [], retain: [], restore: [], unretain: [], droppedCanvases: [] }
  },
  sourceImages: () => [],
  surfaceInstalls: () => [
    { type: 'source', revision: 1, setup: { spec: { id: 'dock' } }, sentAt: 0 },
    {
      type: 'layer-source',
      revision: 1,
      layerId: 'chrome-lift',
      setup: { spec: { id: 'dock' }, liftOverlay: true },
    },
  ],
  syncPlaneScrolls: vi.fn(),
}))

vi.mock('./productionViewport.ts', () => ({
  placeSurfaceCanvases: () => [
    { type: 'layer-viewport', layerId: 'chrome', viewport: [0, 0, 390, 844] },
  ],
}))

vi.mock('./capture.ts', () => ({
  reportUnavailablePhotos: vi.fn(),
  captureProductionGlyphs: async () => document.createElement('canvas'),
  productionSourceHeight: (_measured: unknown, height: number) => height,
  rasterProductionSourceTiles: async (options: { width: number; height: number; resolution: number }) => {
    const w = Math.ceil(options.width * options.resolution)
    const h = Math.ceil(options.height * options.resolution)
    return {
      width: w,
      height: h,
      bands: [{ row: 0, rows: h, bytes: new Uint8ClampedArray(w * h * 4) }],
      incomplete: false,
      missingPhotos: [],
      omittedImages: new Set<string>(),
      unjudgedImages: new Set<string>(),
    }
  },
}))

vi.mock('./scrollEdgeBackdrop.ts', () => ({
  readScrollEdges: () => [],
}))

import { prepareSources } from './productionPrepare.ts'

afterEach(() => {
  document.body.replaceChildren()
  hoisted.holdCapture = undefined
  hoisted.holdingCapture = false
  vi.unstubAllGlobals()
})

function stubGlobals() {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 390, height: 844, close() {} })),
  )
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
}

function makeRuntime(options: {
  needsBackdrop: boolean
  sourceInstalled: (ready: Promise<unknown>) => Promise<boolean>
}) {
  const host = document.createElement('div')
  document.body.append(host)
  const dock = document.createElement('div')
  const right = document.createElement('div')
  const posted: { type: string; settle?: unknown; layerId?: string }[] = []
  let transport = 0
  const runtime = {
    attached: true,
    revision: 0,
    navigationRevision: 0,
    navigationActive: false,
    lifecycleHidden: false,
    contentSwitchGeneration: 0,
    contentSwitchPending: false,
    pendingRecentre: false,
    serial: Promise.resolve(),
    preparing: undefined,
    prepareAgain: false,
    preparingPlaneHosts: new Map(),
    preparingPlaneWindows: new Map(),
    preparingPinnedWindows: new Map(),
    damageGenerations: new Map(),
    damaged: new Set(),
    unseenDamage: new Set(),
    planes: new Map(),
    planeCanvases: new Map([
      ['plane-1', { canvas: document.createElement('canvas'), signature: 'sig-1' }],
    ]),
    planeBytes: new Map(),
    planeImages: new Map(),
    pinnedTops: new Map(),
    pinnedOrphans: new Set(),
    glyphs: new Map(),
    glyphCanvases: new Map(),
    glyphRevision: 0,
    deferredInk: new Set(),
    keptGlyphs: {
      find: () => undefined,
      used: () => {},
      replace: () => ({ keep: [], unkeep: [] }),
    },
    resident: { usable: () => undefined, context: () => undefined, storeContext: () => {} },
    photoRecovery: {
      retain: () => {},
      pending: () => false,
      ready: () => true,
      unavailable: () => new Set(),
      complete: () => {},
      canvas: () => document.createElement('canvas'),
      swap: () => {},
    },
    client: { documentOwned: false },
    context: { sample: () => undefined },
    contextCanvas: document.createElement('canvas'),
    contextGeometry: '',
    preparedSignature: '',
    liftAttached: true,
    liftViewports: new Map(),
    canvas: document.createElement('canvas'),
    menuCanvas: document.createElement('canvas'),
    liftCanvas: document.createElement('canvas'),
    menuLiftCanvas: document.createElement('canvas'),
    menuGeneration: 0,
    menuStage: 'prepare',
    menuReady: false,
    menuSurface: { cancel: () => {} },
    resumePending: false,
    coverageWaiting: false,
    options: {
      appearance: 'dark' as const,
      menuEnabled: false,
      geometry: { width: 390, height: 844, tabBarPlacement: 'bottom' },
      elements: { contentHost: host, scroller: host, chrome: { dock, right } },
    },
    appRegions: {
      needsBackdrop: options.needsBackdrop,
      inactiveRegionIds: () => [],
      sourceWillChange: vi.fn(),
      sourceInstalled: vi.fn((ready: Promise<unknown>) => options.sourceInstalled(ready)),
      sampleRects: () => [],
    },
    flushSourceDamage: () => {},
    planeId: () => 'plane-1',
    windowHint: () => ({}),
    currentSpecs: () => [],
    nextTransport: () => ++transport,
    post: vi.fn(async (req: { type: string; settle?: unknown; layerId?: string }) => {
      posted.push(req)
      return {}
    }),
    fire: vi.fn(),
    triggerValues: () => undefined,
    menuTrackSince: () => undefined,
    searchGeometry: () => {},
    coverageInstalled: () => {},
    windowsCommitted: () => {},
    record: () => {},
    schedulePrepare: vi.fn(),
    releasePendingContentSwitch: () => {},
    fail: vi.fn(),
    replaceFailedSourcePixels: () => {},
  }
  return { runtime: runtime as unknown as ProductionGlassRuntime, posted }
}

it('defers only the last source install fence when appRegions commits a transaction', async () => {
  stubGlobals()
  const { runtime, posted } = makeRuntime({
    needsBackdrop: true,
    sourceInstalled: async ready => {
      await ready
      return true
    },
  })
  await prepareSources(runtime)

  const types = posted.map(req => req.type)
  expect(types).toContain('layer-viewport')
  expect(types).toContain('source')
  expect(types).toContain('layer-source')
  expect(types).not.toContain('settle-installs')
  expect(posted.find(req => req.type === 'source')?.settle).toBe(false)
  expect(posted.find(req => req.type === 'layer-source')?.settle).toBe('deferred')
  expect(runtime.preparedSignature).not.toBe('')
})

it('posts settle-installs when appRegions posts no transaction for a deferred batch', async () => {
  stubGlobals()
  const { runtime, posted } = makeRuntime({
    needsBackdrop: true,
    sourceInstalled: async ready => {
      await ready
      return false
    },
  })
  await prepareSources(runtime)

  const types = posted.map(req => req.type)
  expect(posted.find(req => req.type === 'layer-source')?.settle).toBe('deferred')
  expect(types).toContain('settle-installs')
  expect(types.indexOf('source')).toBeLessThan(types.indexOf('layer-source'))
  expect(types.indexOf('layer-source')).toBeLessThan(types.indexOf('source-scroll'))
  expect(types.indexOf('source-scroll')).toBeLessThan(types.indexOf('settle-installs'))
  expect(runtime.preparedSignature).not.toBe('')
})

it('skips settle-installs and commit when superseded before regions finish', async () => {
  stubGlobals()
  let resolveRegions!: (committed: boolean) => void
  const { runtime, posted } = makeRuntime({
    needsBackdrop: true,
    sourceInstalled: () =>
      new Promise<boolean>(resolve => {
        resolveRegions = resolve
      }),
  })
  const run = prepareSources(runtime)
  await vi.waitFor(() => expect(resolveRegions).toBeTypeOf('function'))
  // Supersede the revision while regionsInstalled is still pending.
  runtime.revision++
  resolveRegions(false)
  await run

  expect(posted.map(req => req.type)).not.toContain('settle-installs')
  expect(runtime.preparedSignature).toBe('')
})

it('keeps immediate settle on last install when appRegions skips backdrop', async () => {
  stubGlobals()
  const { runtime, posted } = makeRuntime({
    needsBackdrop: false,
    sourceInstalled: async ready => {
      await ready
      return false
    },
  })
  await prepareSources(runtime)

  expect(posted.find(req => req.type === 'source')?.settle).toBe(false)
  expect(posted.find(req => req.type === 'layer-source')?.settle).toBeUndefined()
  expect(posted.map(req => req.type)).not.toContain('settle-installs')
})

it('RegionBridge.sourceChanged returns true on transaction and false when empty/stale', async () => {
  stubGlobals()
  const sent: string[] = []
  const client = {
    request: vi.fn(async (msg: { request: { type: string } }) => {
      sent.push(msg.request.type)
      return {}
    }),
    onEvent: () => () => {},
  } as unknown as WebGPUClient
  const registry = new GlassRegionRegistry()
  const host = document.createElement('div')
  document.body.append(host)

  const bridge = new RegionBridge(client, 'dark')

  // Unbound bridge posts no transaction -> false.
  expect(await bridge.sourceChanged('dark')).toBe(false)
  expect(sent.filter(type => type === 'transaction')).toEqual([])

  bridge.bind(registry, host)

  // Register an interactive visible region -> posts a transaction -> true.
  const element = document.createElement('div')
  const canvas = document.createElement('canvas')
  const lift = document.createElement('canvas')
  for (const presenter of [canvas, lift])
    Object.defineProperty(presenter, 'transferControlToOffscreen', { value: () => ({}) })
  element.append(canvas, lift)
  host.append(element)
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    x: 10,
    y: 40,
    width: 80,
    height: 44,
    top: 40,
    left: 10,
    right: 90,
    bottom: 84,
    toJSON: () => ({}),
  } as DOMRect)
  registry.register({
    id: 'btn',
    element,
    canvas,
    overlay: lift,
    descriptor: {
      id: 'btn',
      shape: 'capsule',
      material: Glass.regular.interactive().material,
    },
  })
  expect(await bridge.sourceChanged('dark')).toBe(true)
  expect(sent).toContain('transaction')

  // Supersede sourceRevision while foreground capture is in flight -> false, no transaction.
  sent.length = 0
  element.textContent = 'Updated label'
  hoisted.holdingCapture = true
  const supersededRun = bridge.sourceChanged('light')
  await vi.waitFor(() => expect(hoisted.holdCapture).toBeTypeOf('function'))
  bridge.sourceWillChange(99)
  hoisted.holdCapture!()
  expect(await supersededRun).toBe(false)
  expect(sent).not.toContain('transaction')
  bridge.unbind()
})
