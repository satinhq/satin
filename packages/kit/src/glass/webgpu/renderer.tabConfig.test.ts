import { workerMessageQueue, type WorkerReply as Reply } from '../../../test/workerMocks.ts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Exercise the real serialized message queue and frame loop. GPU and scene drawing are
// boundaries; request ordering, frame completion, and pose ownership stay in the worker.
const state = vi.hoisted(() => ({
  material: undefined as
    { wanted: string; cached: string; gpu: string; painted: string } | undefined,
  events: [] as string[],
  fail: '',
  installs: [] as Record<string, unknown>[],
  shares: [] as unknown[][],
  copies: [] as unknown[],
  settle: undefined as Promise<void> | undefined,
  compilation: undefined as Promise<void> | undefined,
  kernelCompilation: undefined as Promise<void> | undefined,
  realization: undefined as Promise<void> | undefined,
  prewarmCalls: [] as (readonly string[] | undefined)[],
  edgePrewarmCalls: [] as (readonly string[] | undefined)[],
  realizedOps: [] as { label: string }[],
  layerOwner: undefined as { liveDevice: unknown } | undefined,
  /** Regions whose press the scene holds (its `interactNow` applies their releases). */
  livePresses: new Set<string>(),
  /** Holds the scene's `scene` requests, as a menu's preparation holds the queue. */
  sceneHold: undefined as Promise<void> | undefined,
  interactions: [] as string[],
}))
vi.mock('../../../../glass/dist/webgpu/passes.js', () => ({
  prewarmKernels: async (
    _device: unknown,
    names?: readonly string[],
    collectRealize?: { label: string }[],
  ) => {
    state.prewarmCalls.push(names)
    collectRealize?.push({ label: 'kernel-ok' })
    return state.kernelCompilation ?? state.compilation
  },
}))
vi.mock('../../../../glass/dist/webgpu/edgePass.js', () => ({
  prewarmScrollEdges: async (
    _device: unknown,
    names?: readonly string[],
    collectRealize?: { label: string }[],
  ) => {
    state.edgePrewarmCalls.push(names)
    collectRealize?.push({ label: 'edge-ok' })
    return state.compilation
  },
}))
vi.mock('../../../../glass/dist/webgpu/rasterShaders.js', () => ({
  prewarmRasterPipelines: async () => state.compilation,
}))
vi.mock('../../../../glass/dist/webgpu/areaMips.js', () => ({
  prewarmAreaMips: async () => state.compilation,
}))
vi.mock('../../../../glass/dist/webgpu/pipelineWarmup.js', () => ({
  realizePipelines: async (_device: unknown, ops: readonly { label: string }[]) => {
    state.realizedOps.push(...ops)
    return state.realization
  },
}))
vi.mock('../../../../glass/dist/webgpu/layers.js', () => ({
  LayerDevice: class {
    liveDevice: unknown = {
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createCommandEncoder: () => {
        const commands: Array<() => void> = []
        return { commands, finish: () => commands, beginRenderPass: () => ({ end() {} }) }
      },
      queue: {
        submit(buffers: Array<Array<() => void>>) {
          for (const commands of buffers) for (const command of commands) command()
        },
        copyExternalImageToTexture(source: unknown) {
          state.copies.push(source)
        },
      },
    }
    constructor() {
      state.layerOwner = this
    }
    subscribe() {}
    report() {
      return {}
    }
    async ready() {
      return this.liveDevice
    }
  },
}))
vi.mock('../../../../glass/dist/webgpu/errors.js', async () => {
  const { gpuScopeMock } = await import('../../../test/workerMocks.ts')
  return gpuScopeMock()
})
vi.mock('../../../../glass/dist/webgpu/frameProbe.js', async () => {
  const { frameProbeMock } = await import('../../../test/workerMocks.ts')
  return frameProbeMock(state)
})
vi.mock('../../../../glass/dist/webgpu/backdrop.js', async () => {
  const { backdropMock } = await import('../../../test/workerMocks.ts')
  return backdropMock()
})
vi.mock('../../../../glass/dist/webgpu/regionScene.js', () => ({
  RegionScene: class {
    navigationRasters() {
      return []
    }
    active = false
    pressing = false
    navigationActive = false
    sharedRevision: number | undefined
    async shareSource(descriptor: { revision: number }, ...args: unknown[]) {
      state.shares.push([descriptor, ...args])
      this.sharedRevision = descriptor.revision
      this.navigationActive = false
    }
    setNavigation() {
      state.events.push('region-pose')
      if (state.fail === 'pose') throw Error('pose draw failed')
    }
    sample() {
      if (state.fail === 'sample') throw Error('sample draw failed')
    }
    async navigationSource(value: Record<string, unknown>) {
      state.events.push('install')
      state.installs.push(value)
      this.navigationActive = true
    }
    present() {}
    interactNow(input: { regionId: string; phase: string }) {
      if (input.phase === 'pressed' || !state.livePresses.has(input.regionId)) return false
      state.interactions.push(`now ${input.phase}`)
      return true
    }
    async request(request: { type: string; interaction?: { phase: string } }) {
      if (request.type === 'scene') await state.sceneHold
      if (request.interaction) state.interactions.push(`queued ${request.interaction.phase}`)
    }
    diagnostics() {
      return {}
    }
  },
}))
vi.mock('../../../../glass/dist/webgpu/raster.js', () => ({
  WebGPURaster: class {
    async init() {}
    navigationRoutes = 2
    spec = {}
    appearance: string | undefined
    install(setup: { appearance?: string; spec: Record<string, unknown> }) {
      this.appearance = setup.appearance
      this.spec = setup.spec
    }
    updateSpec(spec: Record<string, unknown>) {
      this.spec = spec
    }
    setAppearance(appearance: string) {
      this.appearance = appearance
      if (state.material) state.material.wanted = appearance
    }
    encodeResult(encoder: { commands?: Array<() => void> }) {
      const material = state.material
      if (material && material.cached !== material.wanted) {
        const appearance = material.wanted
        // Model the raster's cache publication during encoding, before GPU submission.
        material.cached = appearance
        encoder.commands!.push(() => {
          material.gpu = appearance
        })
      }
      return true
    }
    submitted() {}
    static presentLayer(encoder: { commands?: Array<() => void> }) {
      if (state.material)
        encoder.commands!.push(() => {
          state.material!.painted = state.material!.gpu
        })
      state.events.push('dock-present')
    }
    stats = {}
    setNavigation() {
      state.events.push('dock-pose')
    }
    setVisible() {}
    setSubmissionGate() {}
    async settled() {
      state.events.push('gpu-settle')
      await state.settle
    }
    report() {
      return {}
    }
    presentation() {}
  },
}))

let renderer: ReturnType<
  typeof import('../../../../glass/dist/webgpu/renderer.js').createWebGPURenderer
>
let posted: Reply[],
  frame: ((at?: number) => void) | undefined,
  id = 0
const { flush, enqueue, reply, send } = workerMessageQueue(
  () => posted,
  () => ++id,
)
async function atlas(key = 'navigation:1') {
  await send({
    type: 'source-images',
    revision: ++id,
    images: [
      { slot: 'navigation', key: key + ':front', image: { width: 200, height: 100, close() {} } },
    ],
  })
}
beforeEach(async () => {
  // Module-cache reset models a fresh realm; reset the package-copy sentinel with it.
  Reflect.deleteProperty(globalThis, Symbol.for('@satinhq/glass/identity/v1'))
  vi.resetModules()
  posted = []
  frame = undefined
  state.events = []
  state.installs = []
  state.shares = []
  state.copies = []
  state.settle = undefined
  state.compilation = undefined
  state.kernelCompilation = undefined
  state.realization = undefined
  state.prewarmCalls = []
  state.edgePrewarmCalls = []
  state.realizedOps = []
  state.fail = ''
  state.livePresses = new Set()
  state.sceneHold = undefined
  state.interactions = []
  vi.stubGlobal('GPUTextureUsage', {
    TEXTURE_BINDING: 1,
    RENDER_ATTACHMENT: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    STORAGE_BINDING: 16,
  })
  vi.stubGlobal('postMessage', (value: Reply) => posted.push(value))
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('requestAnimationFrame', (callback: (at: number) => void) => {
    frame = (at = performance.now()) => callback(at)
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => {
    frame = undefined
  })
  const { createWebGPURenderer } = await import('../../../../glass/dist/webgpu/renderer.js')
  renderer = createWebGPURenderer(value => posted.push(value as Reply))
  globalThis.onmessage = renderer.receive
  await atlas()
})
afterEach(() => {
  state.material = undefined
  vi.unstubAllGlobals()
})

it('holds canonical startup readiness until material compilation succeeds', async () => {
  let rejectCompilation!: (error: Error) => void
  state.compilation = new Promise<void>((_resolve, reject) => {
    rejectCompilation = reject
  })
  const request = enqueue({ type: 'canonical', request: { type: 'diagnostics' } })
  await flush()
  expect(reply(request)).toBeUndefined()
  rejectCompilation(new Error('material compilation failed'))
  await flush()
  expect(reply(request)?.error).toContain('material compilation failed')
})

it('prewarms all glass kernels and edges behind startup readiness (default full sets)', async () => {
  await send({ type: 'canonical', request: { type: 'diagnostics' } })
  // Passing undefined delegates to ALL_EXACT_KERNELS / ALL_EDGE_PIPELINES derived from shaders.
  expect(state.prewarmCalls).toEqual([undefined])
  expect(state.edgePrewarmCalls).toEqual([undefined])
  expect(state.realizedOps.map(op => op.label)).toEqual(['kernel-ok', 'edge-ok'])
})

it('prewarms all launch pipelines on first source install even without any canonical request (REVIEW-5 S2)', async () => {
  await send({
    type: 'source',
    setup: {
      appearance: 'light',
      spec: { tabSelection: {} },
      width: 400,
      height: 100,
      resolution: 1,
    },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  })
  expect(state.prewarmCalls).toEqual([undefined])
  expect(state.edgePrewarmCalls).toEqual([undefined])
  expect(state.realizedOps.map(op => op.label)).toEqual(['kernel-ok', 'edge-ok'])
})

it('keeps the launch budget alive during the initial raster compile only', async () => {
  vi.useFakeTimers()
  const { setGlassTimingSink } = await import('../../../../glass/dist/webgpu/profile.js')
  const stages: string[] = []
  setGlassTimingSink(event => stages.push(event.stage))
  try {
    let finish!: () => void
    state.compilation = new Promise<void>(resolve => { finish = resolve })
    const request = enqueue({ type: 'init', canvas: {}, resolution: 1, appearance: 'light' })
    await vi.advanceTimersByTimeAsync(3000)
    expect(reply(request)).toBeUndefined()
    const pulses = () => stages.filter(stage => stage === 'prewarm-pipeline-pending').length
    expect(pulses()).toBeGreaterThanOrEqual(5)
    finish()
    await vi.advanceTimersByTimeAsync(1)
    expect(reply(request)?.value).toMatchObject({ ready: true })
    const count = pulses()
    await vi.advanceTimersByTimeAsync(1500)
    expect(pulses()).toBe(count)
  } finally {
    setGlassTimingSink(undefined)
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('emits pending-compile heartbeats while compiling, stops before realize, and caps wedged compiles at 6 s (REVIEW-5 M1, REVIEW-6 SF1)', async () => {
  vi.useFakeTimers()
  const { setGlassTimingSink } = await import('../../../../glass/dist/webgpu/profile.js')
  const stages: string[] = []
  setGlassTimingSink(event => stages.push(event.stage))
  try {
    let resolveCompile!: () => void
    let resolveRealize!: () => void
    state.compilation = new Promise<void>(resolve => {
      resolveCompile = resolve
    })
    state.realization = new Promise<void>(resolve => {
      resolveRealize = resolve
    })
    const request = enqueue({ type: 'canonical', request: { type: 'diagnostics' } })
    await vi.advanceTimersByTimeAsync(1600)
    expect(reply(request)).toBeUndefined()
    const pendingBefore = stages.filter(s => s === 'prewarm-pipeline-pending').length
    expect(pendingBefore).toBeGreaterThanOrEqual(3)

    // Once compile settles, heartbeat must stop immediately even while realize is still pending.
    resolveCompile()
    await vi.advanceTimersByTimeAsync(100)
    const pendingAtRealizeStart = stages.filter(s => s === 'prewarm-pipeline-pending').length
    await vi.advanceTimersByTimeAsync(1500)
    expect(stages.filter(s => s === 'prewarm-pipeline-pending').length).toBe(pendingAtRealizeStart)

    resolveRealize()
    await vi.advanceTimersByTimeAsync(100)
    expect(reply(request)?.error).toBeUndefined()
  } finally {
    setGlassTimingSink(undefined)
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('stops emitting compile heartbeats after the 12 s ceiling on a wedged compile', async () => {
  vi.useFakeTimers()
  const { setGlassTimingSink } = await import('../../../../glass/dist/webgpu/profile.js')
  const stages: string[] = []
  setGlassTimingSink(event => stages.push(event.stage))
  try {
    // Compile promise that never settles.
    state.compilation = new Promise<void>(() => {})
    enqueue({ type: 'canonical', request: { type: 'diagnostics' } })
    // An uncached compile took 8 s on an iPhone 16e, so heartbeats must still arrive then.
    await vi.advanceTimersByTimeAsync(8200)
    const countDuringCompile = stages.filter(s => s === 'prewarm-pipeline-pending').length
    expect(countDuringCompile).toBeGreaterThanOrEqual(15)
    await vi.advanceTimersByTimeAsync(4000)
    const countAtCeiling = stages.filter(s => s === 'prewarm-pipeline-pending').length
    expect(countAtCeiling).toBeGreaterThan(countDuringCompile)
    await vi.advanceTimersByTimeAsync(3000)
    expect(stages.filter(s => s === 'prewarm-pipeline-pending').length).toBe(countAtCeiling)
  } finally {
    setGlassTimingSink(undefined)
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('suppresses stale realize rejections when the GPU device is lost mid-realize (REVIEW-6 SF2)', async () => {
  let rejectRealize!: (error: Error) => void
  state.realization = new Promise<void>((_resolve, reject) => {
    rejectRealize = reject
  })
  const request = enqueue({ type: 'canonical', request: { type: 'diagnostics' } })
  await flush()
  // Simulate GPU device loss during realize (e.g. popErrorScope / onSubmittedWorkDone rejection).
  state.layerOwner!.liveDevice = undefined
  rejectRealize(new Error('popErrorScope rejected on GPU-process teardown'))
  await flush()
  expect(reply(request)?.error).toBeUndefined()
})

it('surfaces live realize failures loudly and does not loop preparation on later requests (REVIEW-6 MF1/SF2)', async () => {
  state.realization = Promise.reject(
    new Error('Glass pipeline realization failed: broken-op: binding mismatch'),
  )
  void state.realization.catch(() => {})
  const first = await send({ type: 'canonical', request: { type: 'diagnostics' } })
  expect(first.error).toContain('Glass pipeline realization failed: broken-op: binding mismatch')

  state.prewarmCalls = []
  state.edgePrewarmCalls = []
  state.realization = undefined
  const second = await send({ type: 'canonical', request: { type: 'diagnostics' } })
  expect(second.error).toBeUndefined()
  expect(state.prewarmCalls).toEqual([])
  expect(state.edgePrewarmCalls).toEqual([])
})

it('realizes compiled sibling pipelines on partial failure and never loops preparation on later requests (REVIEW-5 M2)', async () => {
  state.kernelCompilation = Promise.reject(new Error('sheetDiffusion failed'))
  // Prevent unhandled rejection before the renderer awaits it.
  void state.kernelCompilation.catch(() => {})
  const first = await send({ type: 'canonical', request: { type: 'diagnostics' } })
  expect(first.error).toContain('sheetDiffusion failed')
  // Compiled sibling ops were still realized despite the rejecting family.
  expect(state.realizedOps.map(op => op.label)).toEqual(['kernel-ok', 'edge-ok'])

  // Later requests on the same device must NOT loop re-running launch preparation.
  state.prewarmCalls = []
  state.edgePrewarmCalls = []
  state.kernelCompilation = undefined
  const second = await send({ type: 'canonical', request: { type: 'diagnostics' } })
  expect(second.error).toBeUndefined()
  expect(state.prewarmCalls).toEqual([])
  expect(state.edgePrewarmCalls).toEqual([])
})

it('suppresses stale compile rejections when the GPU device is lost mid-compile (REVIEW-5 M2)', async () => {
  let rejectKernel!: (error: Error) => void
  state.kernelCompilation = new Promise<void>((_resolve, reject) => {
    rejectKernel = reject
  })
  const request = enqueue({ type: 'canonical', request: { type: 'diagnostics' } })
  await flush()
  // Simulate GPU device loss while compilation is still pending.
  state.layerOwner!.liveDevice = undefined
  rejectKernel(new Error('device lost during compile'))
  await flush()
  expect(reply(request)?.error).toBeUndefined()
})

const tabConfig = (selected: number, centres = [50, 150, 250]) => ({
  type: 'tab-config',
  selected,
  centres,
  width: 80,
  height: 52,
  dockWidth: 400,
})
async function capsuleCentre() {
  const response = await send({ type: 'report' })
  return (response.value as unknown as { interactive: { tab: { capsule: { centerX: number } } } })
    .interactive.tab.capsule.centerX
}

it('snaps the first config and an unrelated selection while idle', async () => {
  await send(tabConfig(2))
  expect(await capsuleCentre()).toBe(250)
  await send(tabConfig(1))
  expect(await capsuleCentre()).toBe(150)
})

it.each([false, true])(
  'keeps travel alive through config with changed geometry=%s',
  async changed => {
    await send({
      type: 'source',
      setup: {
        appearance: 'light',
        spec: { tabSelection: {} },
        width: 400,
        height: 100,
        resolution: 1,
      },
      front: {},
      rear: {},
      glyphs: {},
      settle: false,
      sentAt: 0,
    })
    await send(tabConfig(0))
    const at = performance.timeOrigin + performance.now()
    await send({ type: 'tab-input', event: 'select', index: 2, at })
    vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 100)
    frame!()
    const beforeConfig = await capsuleCentre()
    expect(beforeConfig).toBeGreaterThan(50)
    expect(beforeConfig).toBeLessThan(250)
    await send(tabConfig(2, changed ? [60, 180, 320] : [50, 150, 250]))
    expect(await capsuleCentre()).toBe(beforeConfig)
    for (const elapsed of [120, 140, 160]) {
      vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + elapsed)
      frame!()
      expect(await capsuleCentre()).toBeGreaterThan(50)
      expect(await capsuleCentre()).toBeLessThan(changed ? 320 : 250)
    }
    vi.restoreAllMocks()
    const response = await send({ type: 'report' })
    expect(
      (response.value as unknown as { interactive: { tab: { active: boolean } } }).interactive.tab
        .active,
    ).toBe(true)
  },
)

it('keeps the resting pill hidden when the source is refreshed during a held drag', async () => {
  const source = {
    type: 'source',
    setup: {
      appearance: 'light',
      spec: { tabSelection: { capsule: { centerX: 250 } } },
      width: 400,
      height: 100,
      resolution: 1,
    },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  }
  await send(source)
  await send(tabConfig(2))
  const at = performance.timeOrigin + performance.now()
  await send({ type: 'tab-input', event: 'down', index: 2, x: 250, at })
  await send({ type: 'tab-input', event: 'move', x: 50, at })
  vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 1000)
  frame!()
  await send(source)
  const report = await send({ type: 'report' })
  const tab = (
    report.value as unknown as {
      interactive: {
        tab: { spec: { tabSelection: { lensMix: number; capsule: { centerX: number } } } }
      }
    }
  ).interactive.tab
  expect(tab.spec.tabSelection.lensMix).toBe(1)
  expect(tab.spec.tabSelection.capsule.centerX).toBe(50)
  vi.restoreAllMocks()
})

it('lets the dragged lens own selection while the dock expansion track owns its shape', async () => {
  const spec = { tabSelection: { capsule: { centerX: 250 } } }
  await send({
    type: 'source',
    setup: { spec, width: 400, height: 100, resolution: 1 },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  })
  await send(tabConfig(2))
  const at = performance.timeOrigin + performance.now()
  await send({
    type: 'region-track',
    track: { id: 'chrome', epoch: at, duration: 2000, specs: [spec, spec] },
  })
  await send({ type: 'tab-input', event: 'down', index: 2, x: 250, at })
  await send({ type: 'tab-input', event: 'move', x: 50, at })
  vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 1000)
  frame!()
  const report = await send({ type: 'report' })
  const selection = (
    report.value as unknown as {
      interactive: {
        tab: { spec: { tabSelection: { lensMix: number; capsule: { centerX: number } } } }
      }
    }
  ).interactive.tab.spec.tabSelection
  expect(selection.capsule.centerX).toBe(50)
  expect(selection.lensMix).toBe(1)
  vi.restoreAllMocks()
})

it('settles a region track at its end when the page hides mid-track', async () => {
  // The page ends its minimize transaction at the committed layout when it hides; the renderer's
  // copy of that track must end there too, not keep the pose its last frame sampled.
  await send({
    type: 'source',
    setup: { spec: { width: 0 }, width: 400, height: 100, resolution: 1 },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  })
  const at = performance.timeOrigin + performance.now()
  await send({
    type: 'region-track',
    track: { id: 'chrome', epoch: at, duration: 1000, specs: [{ width: 0 }, { width: 100 }] },
  })
  vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 250)
  frame!()
  const spec = async () =>
    (
      (await send({ type: 'report' })).value as unknown as {
        interactive: { tab: { spec: { width: number } } }
      }
    ).interactive.tab.spec.width
  expect(await spec()).toBe(25)
  await send({ type: 'visible', visible: false })
  expect(await spec()).toBe(100)
  vi.restoreAllMocks()
})

it('presents the new appearance after a gated material refresh', async () => {
  state.material = { wanted: 'light', cached: 'light', gpu: 'light', painted: 'light' }
  await send({ type: 'appearance-begin', revision: 7 })
  await send({ type: 'canonical', request: { type: 'appearance', value: 'dark' } })
  expect(state.material.painted).toBe('light')
  expect((await send({ type: 'appearance-commit', revision: 7 })).error).toBeUndefined()
  expect(state.material.painted).toBe('dark')
})

it('holds all presenters through a tab source install and rejects superseded commits', async () => {
  state.material = { wanted: 'light', cached: 'light', gpu: 'light', painted: 'light' }
  await send({ type: 'content-begin', revision: 11 } as never)
  await send({ type: 'canonical', request: { type: 'appearance', value: 'dark' } })
  expect(state.material.painted).toBe('light')
  await send({ type: 'content-begin', revision: 12 } as never)
  expect((await send({ type: 'content-commit', revision: 11 } as never)).value).toEqual({
    accepted: false,
    revision: 11,
  })
  expect(state.material.painted).toBe('light')
  expect((await send({ type: 'content-commit', revision: 12 } as never)).value).toEqual({
    accepted: true,
    revision: 12,
  })
  expect(state.material.painted).toBe('dark')
})

it('does not release a tab source across hide until a resumed installation commits', async () => {
  state.material = { wanted: 'light', cached: 'light', gpu: 'light', painted: 'light' }
  await send({ type: 'content-begin', revision: 11 })
  await send({ type: 'visible', visible: false })
  await send({ type: 'visible', visible: true })
  expect((await send({ type: 'content-commit', revision: 11 })).value).toEqual({
    accepted: false,
    revision: 11,
  })
  await send({ type: 'content-begin', revision: 12 })
  expect((await send({ type: 'content-commit', revision: 12 })).value).toEqual({
    accepted: true,
    revision: 12,
  })
})

it.each([false, true])(
  'poses collapse/expand from page time at 60 Hz on a 120 Hz page, expand=%s',
  async expand => {
    const spec = (width: number) => ({ width })
    await send({
      type: 'source',
      setup: { spec: spec(0), width: 400, height: 100, resolution: 1 },
      front: {},
      rear: {},
      glyphs: {},
      settle: false,
      sentAt: 0,
    })
    const start = 1000
    await send({
      type: 'region-track',
      track: {
        id: 'chrome',
        epoch: performance.timeOrigin + start,
        duration: 1000,
        specs: expand ? [spec(0), spec(100)] : [spec(100), spec(0)],
      },
    })
    // Callback delivery runs 7 ms late. The pose must still use the page frame timestamp.
    for (let i = 0; i <= 120; i++) {
      const at = start + (i * 1000) / 120
      vi.spyOn(performance, 'now').mockReturnValue(at + 7)
      frame!(at)
      const report = (await send({ type: 'report' })).value as unknown as {
        interactive: { tab: { spec: { width: number } } }
      }
      const progress = Math.floor(i / 2) / 60
      expect(report.interactive.tab.spec.width).toBeCloseTo(
        (expand ? progress : 1 - progress) * 100,
      )
    }
    vi.restoreAllMocks()
  },
)

const interaction = (phase: string) => ({
  type: 'canonical',
  request: { type: 'interaction', interaction: { regionId: 'more', phase, epoch: 1 } },
})
it('a live press’s release does not wait behind queued requests (a menu’s preparation)', async () => {
  await send({ type: 'canonical', request: { type: 'diagnostics' } })
  state.livePresses.add('more')
  let release!: () => void
  state.sceneHold = new Promise<void>(resolve => (release = resolve))
  const scene = enqueue({ type: 'canonical', request: { type: 'scene' } })
  await flush()
  const up = enqueue(interaction('releasing'))
  await flush()
  expect(reply(scene)).toBeUndefined()
  expect(reply(up)).toBeDefined()
  expect(state.interactions).toEqual(['now releasing'])
  release()
  await flush()
  expect(reply(scene)).toBeDefined()
})
it('a release keeps its order behind an interaction of the same region still queued', async () => {
  await send({ type: 'canonical', request: { type: 'diagnostics' } })
  let release!: () => void
  state.sceneHold = new Promise<void>(resolve => (release = resolve))
  enqueue({ type: 'canonical', request: { type: 'scene' } })
  await flush()
  // The press waits its turn (the scene does not hold it yet), so its release must too.
  enqueue(interaction('pressed'))
  state.livePresses.add('more')
  const up = enqueue(interaction('releasing'))
  await flush()
  expect(reply(up)).toBeUndefined()
  release()
  await flush()
  expect(reply(up)).toBeDefined()
  expect(state.interactions).toEqual(['queued pressed', 'queued releasing'])
  // Once nothing of that region is queued, the next release goes ahead again.
  state.sceneHold = new Promise<void>(() => {})
  enqueue({ type: 'canonical', request: { type: 'scene' } })
  await flush()
  const next = enqueue(interaction('releasing'))
  await flush()
  expect(reply(next)).toBeDefined()
  expect(state.interactions.at(-1)).toBe('now releasing')
})

it('refreshes resting dock shape and tint when a chrome region track ends', async () => {
  const before = {
    shape: { first: { centerX: 174, centerY: 31, halfWidth: 174, halfHeight: 31, radius: 31 } },
    tint: [0.1, 0.2, 0.3, 0.2] as const,
    tabSelection: { capsule: { centerX: 50 } },
  }
  const settled = {
    shape: { first: { centerX: 174, centerY: 31, halfWidth: 174, halfHeight: 28, radius: 28 } },
    tint: [0.2, 0.4, 0.9, 0.25] as const,
    tabSelection: { capsule: { centerX: 50 } },
  }
  await send({
    type: 'source',
    setup: { appearance: 'dark', spec: before, width: 348, height: 62, resolution: 1 },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  })
  await send({
    type: 'tab-config',
    selected: 0,
    centres: [49.5, 132.5, 215.5, 298.5],
    width: 91.7,
    height: 53.5,
    dockWidth: 348,
    phone: true,
    dockHeight: 62,
    sharedLift: true,
  })
  const at = performance.timeOrigin + performance.now()
  await send({
    type: 'region-track',
    track: { id: 'chrome', epoch: at, duration: 100, specs: [before, settled] },
  })
  vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 120)
  frame!()
  // Pressing after the track ends must scale from the post-track settled halfHeight (28), not 31,
  // and compose the press glow over the post-track blue tint rather than replacing it.
  await send({ type: 'tab-input', event: 'down', index: 0, x: 49.5, at: at + 120 })
  vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 420)
  frame!()
  const report = (await send({ type: 'report' })).value as unknown as {
    interactive: {
      tab: {
        spec: {
          shape: { first: { halfHeight: number } }
          tint: readonly [number, number, number, number]
        }
      }
    }
  }
  // Scales up from the post-track settled halfHeight (28), never snapping back to the pre-track 31.
  expect(report.interactive.tab.spec.shape.first.halfHeight).toBeGreaterThan(28)
  expect(report.interactive.tab.spec.shape.first.halfHeight).toBeLessThan(31)
  expect(report.interactive.tab.spec.tint[2]).toBeGreaterThan(report.interactive.tab.spec.tint[0])
  expect(report.interactive.tab.spec.tint[3]).toBeGreaterThan(0.25)
  vi.restoreAllMocks()
})

it('uses live appearance for press glow after an appearance change without reinstall and emits tab-lens-lifted edges', async () => {
  const baseSpec = {
    shape: { first: { centerX: 174, centerY: 31, halfWidth: 174, halfHeight: 31, radius: 31 } },
    tabSelection: { capsule: { centerX: 50 } },
  }
  await send({
    type: 'source',
    setup: { appearance: 'light', spec: baseSpec, width: 348, height: 62, resolution: 1 },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  })
  await send({
    type: 'tab-config',
    selected: 0,
    centres: [49.5, 132.5, 215.5, 298.5],
    width: 91.7,
    height: 53.5,
    dockWidth: 348,
    phone: true,
    dockHeight: 62,
    sharedLift: true,
  })
  const readTintAlpha = async () =>
    (
      (await send({ type: 'report' })).value as unknown as {
        interactive: { tab: { spec: { tint?: readonly [number, number, number, number] } } }
      }
    ).interactive.tab.spec.tint?.[3] ?? 0
  const liftedEvents = () =>
    posted
      .map(m => (m as unknown as { glassEvent?: { type: string; lifted?: boolean } }).glassEvent)
      .filter(e => e?.type === 'tab-lens-lifted')
      .map(e => e!.lifted)

  // Measure press glow in light appearance first.
  const t0 = performance.timeOrigin + performance.now()
  await send({ type: 'tab-input', event: 'down', index: 0, x: 49.5, at: t0 })
  // Right at down (t=0), lens has not lifted yet: no tab-lens-lifted:true event yet.
  vi.spyOn(performance, 'now').mockReturnValue(t0 - performance.timeOrigin)
  frame!()
  expect(liftedEvents()).toEqual([])
  vi.spyOn(performance, 'now').mockReturnValue(t0 - performance.timeOrigin + 300)
  frame!()
  const lightGlowAlpha = await readTintAlpha()
  expect(lightGlowAlpha).toBeGreaterThan(0)
  expect(liftedEvents()).toEqual([true])
  // Subsequent held frames do not re-emit tab-lens-lifted.
  vi.spyOn(performance, 'now').mockReturnValue(t0 - performance.timeOrigin + 350)
  frame!()
  expect(liftedEvents()).toEqual([true])
  // Release and settle emits lifted:false once.
  await send({ type: 'tab-input', event: 'up', index: 0, x: 49.5, at: t0 + 350 })
  vi.spyOn(performance, 'now').mockReturnValue(t0 - performance.timeOrigin + 1200)
  frame!()
  expect(liftedEvents()).toEqual([true, false])

  // Switch to dark without reinstalling source (as delayed glass appearance does):
  // the press glow follows the new appearance. A light bar is already near white, so native lifts
  // it most of the way there; a dark bar takes a much smaller white veil.
  await send({
    type: 'canonical',
    request: { type: 'appearance', value: 'dark', reducedMotion: false },
  })
  await send({ type: 'tab-input', event: 'down', index: 0, x: 49.5, at: t0 + 1300 })
  vi.spyOn(performance, 'now').mockReturnValue(t0 - performance.timeOrigin + 1600)
  frame!()
  const darkGlowAlpha = await readTintAlpha()
  expect(darkGlowAlpha).toBeGreaterThan(0)
  expect(darkGlowAlpha).toBeLessThan(lightGlowAlpha)
  vi.restoreAllMocks()
})

it('does not overwrite a minimized dock circle when presentTabSelection runs', async () => {
  const miniSpec = {
    shape: {
      first: { centerX: 27, centerY: 31, halfWidth: 27, halfHeight: 27, radius: 27 },
      members: [
        { centerX: 27, centerY: 31, halfWidth: 27, halfHeight: 27, radius: 27 },
        { centerX: 321, centerY: 31, halfWidth: 27, halfHeight: 27, radius: 27 },
      ],
    },
    tint: [1, 1, 1, 0.12] as const,
    tabSelection: { capsule: { centerX: 50 } },
  }
  await send({
    type: 'source',
    setup: { appearance: 'dark', spec: miniSpec, width: 348, height: 62, resolution: 1 },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  })
  await send({
    type: 'tab-config',
    selected: 0,
    centres: [49.5, 132.5, 215.5, 298.5],
    width: 91.7,
    height: 53.5,
    dockWidth: 348,
    phone: true,
    dockHeight: 62,
    sharedLift: true,
  })
  const at = performance.timeOrigin + performance.now()
  await send({ type: 'tab-input', event: 'down', index: 0, x: 49.5, at })
  vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 300)
  frame!()
  const report = (await send({ type: 'report' })).value as unknown as {
    interactive: {
      tab: {
        spec: {
          shape: { first: { halfWidth: number; halfHeight: number } }
          tint: readonly [number, number, number, number]
        }
      }
    }
  }
  expect(report.interactive.tab.spec.shape.first.halfWidth).toBe(27)
  expect(report.interactive.tab.spec.shape.first.halfHeight).toBe(27)
  expect(report.interactive.tab.spec.tint).toEqual([1, 1, 1, 0.12])
  vi.restoreAllMocks()
})

it('composes press glow over existing dock tint without replacing the tint hue', async () => {
  const { composePressGlowTint } = await import('../../../../glass/dist/webgpu/interactionProfiles.js')
  expect(composePressGlowTint(undefined, 0)).toBeUndefined()
  expect(composePressGlowTint(undefined, 0.068)).toEqual([1, 1, 1, 0.068])
  const blue = [0, 0.48, 1, 0.25] as const
  const composed = composePressGlowTint(blue, 0.068)!
  expect(composed[3]).toBeCloseTo(0.068 + 0.25 * (1 - 0.068), 6)
  expect(composed[2]).toBeGreaterThan(composed[1])
  expect(composed[1]).toBeGreaterThan(composed[0])
  expect(composed[0]).toBeGreaterThan(0)
})

it.each([
  [true, 50],
  [false, 250],
])(
  'a reset during travel moves the lens to the committed tab only when it follows the app selection (follow=%s)',
  async (follow, settledCentre) => {
    await send({
      type: 'source',
      setup: {
        appearance: 'light',
        spec: { tabSelection: {} },
        width: 400,
        height: 100,
        resolution: 1,
      },
      front: {},
      rear: {},
      glyphs: {},
      settle: false,
      sentAt: 0,
    })
    await send(tabConfig(0))
    const at = performance.timeOrigin + performance.now()
    await send({ type: 'tab-input', event: 'select', index: 2, at })
    vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 100)
    frame!()
    // The app kept tab 0 (follow) or has not committed yet (no follow) while the lens travels.
    await send({ type: 'tab-input', event: 'reset', index: 0, x: 0, at: at + 100, follow })
    for (let elapsed = 116; elapsed <= 2500; elapsed += 16) {
      vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + elapsed)
      frame?.()
    }
    vi.restoreAllMocks()
    expect(await capsuleCentre()).toBeCloseTo(settledCentre, 0)
  },
)

it('a late commit of the released tab cancels a redirect the lens was holding', async () => {
  await send({
    type: 'source',
    setup: {
      appearance: 'light',
      spec: { tabSelection: {} },
      width: 400,
      height: 100,
      resolution: 1,
    },
    front: {},
    rear: {},
    glyphs: {},
    settle: false,
    sentAt: 0,
  })
  await send(tabConfig(0))
  const at = performance.timeOrigin + performance.now()
  await send({ type: 'tab-input', event: 'select', index: 2, at })
  vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + 100)
  frame!()
  // Looks refused at first (a slow parent), then the parent commits tab 2 after all.
  await send({ type: 'tab-input', event: 'reset', index: 0, x: 0, at: at + 100, follow: true })
  let lowest = Infinity
  for (let elapsed = 116; elapsed <= 2500; elapsed += 16) {
    if (elapsed === 308)
      await send({ type: 'tab-input', event: 'reset', index: 2, x: 0, at: at + 300, follow: true })
    vi.spyOn(performance, 'now').mockReturnValue(at - performance.timeOrigin + elapsed)
    frame?.()
    if (elapsed > 308) lowest = Math.min(lowest, await capsuleCentre())
  }
  vi.restoreAllMocks()
  expect(await capsuleCentre()).toBeCloseTo(250, 0)
  // It never turned back toward tab 0.
  expect(lowest).toBeGreaterThan(150)
})
