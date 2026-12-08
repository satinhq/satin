import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GLASS_RENDERER_PROTOCOL } from '../../../../glass/dist/rendererContract.js'
import { Glass } from '../../../../glass/dist/regions.js'

// Drives the real worker (entry.worker.ts -> renderer.ts -> RegionScene) with GPU-facing raster
// methods instrumented so install order, GPU completion fences (`settled()`), and error propagation
// are verified end-to-end when `layer-source` defers its fence into `canonical:transaction`.

const trace: string[] = []
let failNextSettled: Error | undefined
let rasterId = 0

vi.mock('../../../../glass/dist/webgpu/layers.js', () => ({
  LayerDevice: class {
    liveDevice = {
      pushErrorScope() {},
      popErrorScope: async () => null,
      createCommandEncoder: () => ({ finish: () => ({}) }),
      queue: {
        submit: () => trace.push('queue:submit'),
        onSubmittedWorkDone: async () => {},
      },
    }
    faults: string[] = []
    subscribe() {
      return () => {}
    }
    report() {
      return {}
    }
    detach() {}
    async ready() {
      return this.liveDevice
    }
  },
}))
vi.mock('../../../../glass/dist/webgpu/passes.js', () => ({ prewarmKernels: async () => {} }))
vi.mock('../../../../glass/dist/webgpu/edgePass.js', () => ({
  prewarmScrollEdges: async () => {},
}))
vi.mock('../../../../glass/dist/webgpu/rasterShaders.js', () => ({
  prewarmRasterPipelines: async () => {},
}))
vi.mock('../../../../glass/dist/webgpu/areaMips.js', () => ({
  prewarmAreaMips: async () => {},
}))
vi.mock('../../../../glass/dist/webgpu/pipelineWarmup.js', () => ({
  realizePipelines: async () => {},
}))
vi.mock('../../../../glass/dist/webgpu/errors.js', () => ({
  gpuScope: (_device: unknown, _stage: string, work: () => unknown) => work(),
  drainGPUErrors: async () => {},
}))
vi.mock('../../../../glass/dist/webgpu/backdrop.js', () => ({
  Backdrop: {
    for: () => ({
      suspend() {},
      report() {
        return []
      },
      setEdges() {},
      setLayers() {},
      setScroll() {},
      setNavigation() {},
      clearNavigation() {},
    }),
  },
}))
let nextInstallSwapped = false
vi.mock('../../../../glass/dist/webgpu/raster.js', () => ({
  drawableCosts: () => ({ pixels: 0, waitMs: 0, count: 0 }),
  WebGPURaster: class {
    id: string
    setup: { spec: unknown; lift?: unknown } | undefined
    stats = { presentPixels: 0, presentAttachmentPixels: 0, draws: 0 }
    constructor() {
      this.id = `raster-${++rasterId}`
    }
    get spec() {
      return this.setup?.spec
    }
    async init(_canvas: unknown, _owner: unknown, layer?: { id: string }) {
      if (layer?.id) this.id = layer.id
      trace.push(`init:${this.id}`)
    }
    install(setup: { spec: unknown }) {
      this.setup = setup
      trace.push(`install:${this.id}`)
      return nextInstallSwapped
    }
    installRetained(setup: { spec: unknown }) {
      this.setup = setup
      trace.push(`installRetained:${this.id}`)
      return false
    }
    async settled() {
      trace.push(`settled:${this.id}`)
      if (failNextSettled) {
        const error = failNextSettled
        failNextSettled = undefined
        throw error
      }
    }
    setSubmissionGate() {}
    leavePresentation() {}
    withSharedPresentation(draw: () => void) {
      draw()
    }
    setCovered() {}
    setVisible() {}
    setAppearance() {}
    setLift() {}
    setScroll() {}
    setTrigger() {}
    setSourceOrigin() {}
    setViewportOrigin() {}
    setViewport() {}
    updateSpec() {}
    backdropStale() {
      return false
    }
    park() {
      this.setup = undefined
    }
    dispose() {}
    clear() {}
    encodeResult() {
      trace.push(`draw:${this.id}`)
      return true
    }
    static presentLayer() {
      trace.push('presentLayer')
    }
    submitted() {}
    draw() {
      trace.push(`draw:${this.id}`)
    }
    forkRegion() {
      return new (this.constructor as new () => unknown)()
    }
    report() {
      return {}
    }
    presentation() {
      return undefined
    }
  },
}))

type Posted = {
  id?: number
  value?: unknown
  error?: string
  glassError?: { stage: string; message: string }
  glassProfile?: { stage: string; realm: string; at: number; ms: number; detail?: string }
}
let posted: Posted[] = []
let nextId = 1

async function loadWorker() {
  Reflect.deleteProperty(globalThis, Symbol.for('@satinhq/glass/identity/v1'))
  vi.resetModules()
  posted = []
  trace.length = 0
  failNextSettled = undefined
  rasterId = 0
  vi.stubGlobal('postMessage', (message: Posted) => {
    posted.push(message)
  })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal(
    'ImageData',
    class {
      data: Uint8ClampedArray
      width: number
      height: number
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data
        this.width = width
        this.height = height
      }
    },
  )
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }))
  await import('../../../../glass/dist/webgpu/entry.worker.js')
}

async function send(request: Record<string, unknown>) {
  const id = nextId++
  ;(globalThis as unknown as { onmessage: (event: { data: unknown }) => void }).onmessage({
    data: { id, request },
  })
  for (let i = 0; i < 400 && !posted.some(message => message.id === id); i++)
    await Promise.resolve()
  const reply = posted.find(message => message.id === id)
  if (!reply) throw Error('no worker reply for ' + String(request.type))
  return reply
}

const dummySetup = (key: string) => ({
  spec: { id: 'dock', sampleWidth: 100, sampleHeight: 44 },
  appearance: 'dark',
  sourceKey: key,
  glyphKey: 'glyphs:1',
  width: 390,
  height: 844,
  resolution: 3,
})

async function bootWithLiftAndRegion(attachPresenter: boolean) {
  await loadWorker()
  const initReply = await send({
    type: 'init',
    appearance: 'dark',
    canvas: { width: 390, height: 844 },
    layer: { id: 'chrome', depth: 0, attachment: { kind: 'fixed' } },
  })
  expect(initReply.error).toBeUndefined()
  const liftReply = await send({
    type: 'attach-layer',
    canvas: { width: 390, height: 844 },
    layer: { id: 'chrome-lift', depth: 50, attachment: { kind: 'fixed' } },
  })
  expect(liftReply.error).toBeUndefined()
  await send({
    type: 'canonical',
    request: {
      type: 'initialize',
      protocol: GLASS_RENDERER_PROTOCOL,
      appearance: 'dark',
      reducedMotion: false,
    },
  })
  if (attachPresenter) {
    await send({
      type: 'canonical',
      request: {
        type: 'attach-presenter',
        presenter: {
          id: 'p1',
          role: 'material',
          regionIds: ['btn'],
          layerId: 'fixed',
          origin: { x: 10, y: 50 },
          width: 44,
          height: 44,
          resolution: 3,
        },
        canvas: { width: 132, height: 132 },
      },
    })
  }
  await send({
    type: 'source-images',
    revision: 1,
    images: [
      { slot: 'front:root', key: 'root:1:front', image: { width: 390, height: 844, close() {} } },
      { slot: 'rear:root', key: 'root:1:rear', image: { width: 390, height: 844, close() {} } },
      { slot: 'glyph:dock', key: 'glyphs:1', image: { width: 100, height: 44, close() {} } },
    ],
    release: [],
    keep: [],
    unkeep: [],
    layers: [],
    suspendedRegions: [],
    edges: [],
    retain: [],
    restore: [],
    unretain: [],
    backdrop: {
      regions: true,
      key: 'root:1:front',
      revision: 1,
      appearance: 'dark',
      reducedMotion: false,
      resolution: 3,
    },
  })
  trace.length = 0
}

beforeEach(() => {
  trace.length = 0
  failNextSettled = undefined
  nextInstallSwapped = false
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const regionSceneRequest = (revision = 1, sourceRevision = 1) => ({
  type: 'scene',
  snapshot: {
    revision,
    sourceRevision,
    layers: [{ id: 'fixed', depth: 0, attachment: { kind: 'fixed' } }],
    regions: [
      {
        id: 'btn',
        layer: { id: 'fixed', depth: 0, attachment: { kind: 'fixed' } },
        frame: { x: 10, y: 50, width: 44, height: 44 },
        shape: { kind: 'roundedRectangle', cornerRadius: 12 },
        material: Glass.regular.material,
      },
    ],
    scrolls: [],
  },
})

it('presents chrome and lift layers immediately, fencing once at transaction', async () => {
  await bootWithLiftAndRegion(true)

  const srcReply = await send({
    type: 'source',
    revision: 1,
    settle: false,
    setup: dummySetup('root:1'),
    sentAt: 0,
  })
  expect(srcReply.error).toBeUndefined()

  const layerReply = await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(layerReply.error).toBeUndefined()
  // Chrome and lift layers presented immediately, before canonical:transaction, with no fence yet.
  expect(trace).toContain('draw:chrome')
  expect(trace).toContain('draw:chrome-lift')
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  const txReply = await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(1, 1)] },
  })
  expect(txReply.error).toBeUndefined()

  const settledCalls = trace.filter(entry => entry.startsWith('settled:'))
  expect(settledCalls).toHaveLength(1)
  const chromeInstall = trace.indexOf('install:chrome')
  const liftInstall = trace.indexOf('install:chrome-lift')
  const chromeDraw = trace.indexOf('draw:chrome')
  const liftDraw = trace.indexOf('draw:chrome-lift')
  const regionInstall = trace.findIndex(entry => entry.startsWith('installRetained:'))
  const fence = trace.findIndex(entry => entry.startsWith('settled:'))
  expect(chromeInstall).toBeGreaterThanOrEqual(0)
  expect(liftInstall).toBeGreaterThan(chromeInstall)
  expect(chromeDraw).toBeGreaterThan(liftInstall)
  expect(liftDraw).toBeGreaterThan(liftInstall)
  expect(regionInstall).toBeGreaterThan(chromeDraw)
  expect(regionInstall).toBeGreaterThan(liftDraw)
  expect(fence).toBeGreaterThan(regionInstall)
})

it('drains deferred layer faults when transaction throws so next revision is clean', async () => {
  await bootWithLiftAndRegion(true)

  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  // Queue a GPU fault on the deferred layer install AND make the transaction throw before fencing.
  failNextSettled = Error('GPU fault from failed batch 1')
  const txReply = await send({
    type: 'canonical',
    request: {
      type: 'transaction',
      requests: [
        {
          type: 'update-presenter',
          presenter: {
            id: 'missing-presenter',
            role: 'material',
            regionIds: ['btn'],
            layerId: 'fixed',
            origin: { x: 10, y: 50 },
            width: 44,
            height: 44,
            resolution: 3,
          },
        },
      ],
    },
  })
  expect(txReply.error).toContain('Missing glass presenter')
  // The catch path drained settled() so failNextSettled was consumed on batch 1, not batch 2.
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)

  trace.length = 0
  const nextReply = await send({
    type: 'source',
    revision: 2,
    setup: dummySetup('root:1'),
    sentAt: 1,
  })
  expect(nextReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('fences deferred layer installs when canonical:transaction has zero presenters', async () => {
  await bootWithLiftAndRegion(false)

  await send({
    type: 'source',
    revision: 1,
    settle: false,
    setup: dummySetup('root:1'),
    sentAt: 0,
  })
  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  const txReply = await send({
    type: 'canonical',
    request: {
      type: 'transaction',
      requests: [
        {
          type: 'scene',
          snapshot: { revision: 1, sourceRevision: 1, layers: [], regions: [], scrolls: [] },
        },
      ],
    },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace).toContain('draw:chrome')
  expect(trace).toContain('draw:chrome-lift')
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('fences deferred installs when transaction region install is geometry-only', async () => {
  await bootWithLiftAndRegion(true)

  // First transaction installs the presenter and clears RegionScene.sourcesChanged.
  await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(1, 1)] },
  })
  trace.length = 0

  // Second batch defers a layer install; the following transaction has no source change (!fence).
  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  const txReply = await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(2, 1)] },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('keeps one fence when source-scroll arrives between install and transaction', async () => {
  await bootWithLiftAndRegion(true)

  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  const scrollReply = await send({ type: 'source-scroll', y: 42 })
  expect(scrollReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  const txReply = await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(1, 1)] },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('draws without fencing on a swap-only deferred batch', async () => {
  await bootWithLiftAndRegion(false)
  nextInstallSwapped = true

  await send({
    type: 'source',
    revision: 1,
    settle: false,
    setup: dummySetup('root:1'),
    sentAt: 0,
  })
  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(trace).toContain('draw:chrome')
  expect(trace).toContain('draw:chrome-lift')
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  const txReply = await send({
    type: 'canonical',
    request: {
      type: 'transaction',
      requests: [
        {
          type: 'scene',
          snapshot: { revision: 1, sourceRevision: 1, layers: [], regions: [], scrolls: [] },
        },
      ],
    },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])
})

it('ignores superseded layer-source and returns settled:false on settle-installs', async () => {
  await bootWithLiftAndRegion(false)

  const stale = await send({
    type: 'layer-source',
    revision: 0,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(stale.value).toEqual({ superseded: true })
  const settleReply = await send({ type: 'settle-installs' })
  expect(settleReply.value).toEqual({ settled: false })
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])
})

it('does not fence a deliberately unfenced navigation install on a later transaction', async () => {
  await bootWithLiftAndRegion(false)

  await send({
    type: 'source',
    revision: 1,
    settle: false,
    setup: dummySetup('root:1'),
    sentAt: 0,
  })
  const txReply = await send({
    type: 'canonical',
    request: {
      type: 'transaction',
      requests: [
        {
          type: 'scene',
          snapshot: { revision: 1, sourceRevision: 1, layers: [], regions: [], scrolls: [] },
        },
      ],
    },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])
})

it('fences via settle-installs without canonical transaction and surfaces GPU faults', async () => {
  await bootWithLiftAndRegion(false)

  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  failNextSettled = Error('GPU validation fault in layer upload')
  const settleReply = await send({ type: 'settle-installs' })
  expect(settleReply.error).toContain('GPU validation fault in layer upload')
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('propagates GPU fence errors loudly through the coalesced canonical:transaction', async () => {
  await bootWithLiftAndRegion(true)

  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  failNextSettled = Error('GPU validation fault on shared queue')
  const txReply = await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(1, 1)] },
  })
  expect(txReply.error).toContain('GPU validation fault on shared queue')
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('defers fence on a plain source request to canonical:transaction and fences once', async () => {
  await bootWithLiftAndRegion(true)

  const srcReply = await send({
    type: 'source',
    revision: 1,
    settle: 'deferred',
    setup: dummySetup('root:1'),
    sentAt: 0,
  })
  expect(srcReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])
  expect(trace.filter(entry => entry.startsWith('draw:'))).toContain('draw:chrome')

  const txReply = await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(1, 1)] },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('coalesces an unsettled deferred batch with the next batch into one fence', async () => {
  await bootWithLiftAndRegion(true)

  // Batch 1 posts a deferred install whose transaction never arrives (superseded).
  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  // Batch 2 installs and commits its transaction: both batches share a single GPU fence.
  await send({
    type: 'layer-source',
    revision: 2,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:2'), liftOverlay: true },
  })
  const txReply = await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(2, 2)] },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
})

it('marks first-present-complete only after the batch fence in a multi-install launch batch', async () => {
  await bootWithLiftAndRegion(true)

  const hasFirstPresent = () =>
    posted.some(message => message.glassProfile?.stage === 'first-present-complete')

  // First install in a multi-install batch uses settle: false -> must not mark first-present yet.
  await send({
    type: 'source',
    revision: 1,
    settle: false,
    setup: dummySetup('root:1'),
    sentAt: 0,
  })
  expect(hasFirstPresent()).toBe(false)

  // Last source install defers the GPU fence to canonical:transaction -> still not marked yet.
  await send({
    type: 'layer-source',
    revision: 1,
    settle: 'deferred',
    layerId: 'chrome-lift',
    setup: { ...dummySetup('root:1'), liftOverlay: true },
  })
  expect(hasFirstPresent()).toBe(false)
  expect(trace.filter(entry => entry.startsWith('settled:'))).toEqual([])

  // Canonical transaction runs the GPU fence and then marks first-present-complete.
  const txReply = await send({
    type: 'canonical',
    request: { type: 'transaction', requests: [regionSceneRequest(1, 1)] },
  })
  expect(txReply.error).toBeUndefined()
  expect(trace.filter(entry => entry.startsWith('settled:'))).toHaveLength(1)
  expect(hasFirstPresent()).toBe(true)
})
