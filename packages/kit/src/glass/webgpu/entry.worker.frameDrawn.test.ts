import { PageFrameHost } from '../../../../glass/dist/webgpu/frameClock.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../../../glass/dist/webgpu/passes.js', () => ({ prewarmKernels: async () => {} }))
vi.mock('../../../../glass/dist/webgpu/edgePass.js', () => ({ prewarmScrollEdges: async () => {} }))
vi.mock('../../../../glass/dist/webgpu/rasterShaders.js', () => ({ prewarmRasterPipelines: async () => {} }))
vi.mock('../../../../glass/dist/webgpu/areaMips.js', () => ({ prewarmAreaMips: async () => {} }))
vi.mock('../../../../glass/dist/webgpu/pipelineWarmup.js', () => ({ realizePipelines: async () => {} }))

// `frame-drawn` (production.ts, whenScrollDrawn): answered only once a submitted frame has drawn
// the offset asked for. Exercises the actual serialized worker handler; only GPU storage and
// presentation are replaced.
const frames = vi.hoisted(() => ({
  adapterRecovery: undefined as ((pending: boolean) => void) | undefined,
  recoveryEvents: [] as boolean[],
  appearance: 'dark',
  presented: [] as string[],
  submissions: 0,
  chromeAppearance: 'light',
  chromePresented: [] as string[],
  deviceListeners: [] as ((device: object | undefined) => void)[],
  appearanceRevision: 0,
  appearanceRefreshReceived: undefined as (() => void) | undefined,
  readyGate: undefined as Promise<void> | undefined,
  duringEncode: undefined as (() => void) | undefined,
  animationFrame: undefined as (() => void) | undefined,
}))
vi.mock('../../../../glass/dist/webgpu/layers.js', () => ({
  LayerDevice: class {
    constructor(_onError: unknown, onAdapterRecovery: (pending: boolean) => void) {
      frames.adapterRecovery = onAdapterRecovery
    }
    liveDevice = {
      features: new Set(),
      createCommandEncoder: () => ({ finish: () => ({}) }),
      queue: {
        submit: () => frames.submissions++,
        onSubmittedWorkDone: () => Promise.resolve(),
      },
    }
    subscribe(listener: (device: object | undefined) => void) {
      frames.deviceListeners.push(device => {
        this.liveDevice = device as typeof this.liveDevice
        listener(device)
      })
    }
    async ready() {
      await frames.readyGate
      return this.liveDevice
    }
  },
}))
vi.mock('../../../../glass/dist/webgpu/errors.js', () => ({
  gpuScope: (_device: unknown, _stage: string, work: () => unknown) => work(),
}))
vi.mock('../../../../glass/dist/webgpu/backdrop.js', () => ({
  Backdrop: { for: () => ({ suspend() {} }) },
}))
vi.mock('../../../../glass/dist/webgpu/raster.js', () => ({
  WebGPURaster: class {
    setSubmissionGate() {}
    withSharedPresentation(draw: () => void) {
      draw()
    }
    spec: object | undefined
    async init() {}
    async settled() {}
    setVisible() {}
    setAppearance(value: string) {
      frames.chromeAppearance = value
    }
    setLift() {}
    setScroll() {}
    setTrigger() {}
    setCovered() {}
    install(setup: object) {
      this.spec = setup
    }
    report() {
      return {}
    }
    submitted() {}
    // A freshly attached or otherwise eligible surface must still obey worker visibility.
    setLensDebug() {
      this.spec = {}
    }
    encodeResult() {
      frames.duringEncode?.()
      return true
    }
    static presentLayer() {
      frames.presented.push(frames.appearance)
      frames.chromePresented.push(frames.chromeAppearance)
    }
  },
}))
vi.mock('../../../../glass/dist/webgpu/regionScene.js', () => ({
  RegionScene: class {
    private canPresent: () => boolean
    constructor(_owner: unknown, _event: unknown, canPresent: () => boolean) {
      this.canPresent = canPresent
    }
    visible = true
    async request(request: { type: string; value?: string; visible?: boolean }) {
      if (request.type === 'appearance') frames.appearance = request.value!
      if (request.type === 'visibility') this.visible = request.visible!
    }
    setLensDebug() {}
    sample() {}
    async prepareResume() {
      this.visible = true
    }
    present() {
      if (this.visible && this.canPresent()) frames.presented.push(frames.appearance)
    }
  },
}))

let nextId = 0
let replies: Map<number, { error?: string; value?: unknown }>
let completions: Map<number, () => void>
beforeEach(async () => {
  // Module-cache reset models a fresh realm; reset the package-copy sentinel with it.
  Reflect.deleteProperty(globalThis, Symbol.for('@satinhq/glass/identity/v1'))
  vi.resetModules()
  frames.appearance = 'dark'
  frames.presented = []
  frames.submissions = 0
  frames.chromeAppearance = 'light'
  frames.chromePresented = []
  frames.readyGate = undefined
  frames.duringEncode = undefined
  frames.animationFrame = undefined
  frames.deviceListeners = []
  frames.recoveryEvents = []
  frames.appearanceRevision = 0
  frames.appearanceRefreshReceived = undefined
  replies = new Map()
  completions = new Map()
  vi.stubGlobal('self', globalThis)
  const pageFrames = new PageFrameHost()
  vi.stubGlobal(
    'postMessage',
    (reply: {
      id?: number
      error?: string
      adapterRecovery?: boolean
      appearanceRevision?: number
      glassFrame?: { token: number; cancel?: boolean }
    }) => {
      if (
        pageFrames.receive(reply, data => {
          const handler = globalThis.onmessage as (event: MessageEvent) => void
          handler({ data } as MessageEvent)
        })
      )
        return
      if (typeof reply.adapterRecovery === 'boolean')
        frames.recoveryEvents.push(reply.adapterRecovery)
      if (reply.appearanceRevision) {
        frames.appearanceRevision = reply.appearanceRevision
        frames.appearanceRefreshReceived?.()
      }
      if (reply.id === undefined) return
      replies.set(reply.id, reply)
      completions.get(reply.id)?.()
    },
  )
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('requestAnimationFrame', (callback: (at: number) => void) => {
    frames.animationFrame = () => callback(performance.now())
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  await import('../../../../glass/dist/webgpu/entry.worker.js')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
async function send(request: Record<string, unknown>) {
  const id = ++nextId
  await new Promise<void>(resolve => {
    completions.set(id, resolve)
    const handler = globalThis.onmessage as (event: MessageEvent) => void
    handler({ data: { id, request } } as MessageEvent)
  })
  const reply = replies.get(id)!
  if (reply.error) throw Error(reply.error)
  return reply.value
}
async function initialize() {
  await send({ type: 'init', canvas: {}, resolution: 1, appearance: 'dark' })
}
it('does not answer drawn when nothing has drawn the offset, even with no frame scheduled', async () => {
  await initialize()
  await send({ type: 'source-scroll', y: 100 })
  // An install or a cover cancels the frame loop: no frame is scheduled, none has drawn 100.
  await send({ type: 'cover-layer', layerId: 'chrome', covered: true })
  expect(await send({ type: 'frame-drawn', y: 100 })).toEqual({ drawn: false })
  // Uncovered, the chrome is drawn at the offset it was given.
  await send({ type: 'cover-layer', layerId: 'chrome', covered: false })
  frames.animationFrame?.()
  expect(await send({ type: 'frame-drawn', y: 100 })).toEqual({ drawn: true })
})

it('waits for the frame that draws the offset, and only that offset', async () => {
  await initialize()
  await send({ type: 'source-scroll', y: 200 })
  let answered: unknown
  const id = ++nextId
  completions.set(id, () => (answered = replies.get(id)?.value))
  const handler = globalThis.onmessage as (event: MessageEvent) => void
  handler({ data: { id, request: { type: 'frame-drawn', y: 200 } } } as MessageEvent)
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(answered).toBeUndefined()
  await new Promise(resolve => setTimeout(resolve, 20))
  frames.animationFrame?.()
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(answered).toEqual({ drawn: true })
  // An offset the renderer was never given is never reported drawn, however many frames pass.
  const never = send({ type: 'frame-drawn', y: 260 })
  for (let frame = 0; frame < 4; frame++) {
    await new Promise(resolve => setTimeout(resolve, 20))
    frames.animationFrame?.()
  }
  expect(await never).toEqual({ drawn: false })
})

it('does not hold the requests behind it while it waits for its frame', async () => {
  await initialize()
  await send({ type: 'source-scroll', y: 300 })
  let answered: unknown
  const id = ++nextId
  completions.set(id, () => (answered = replies.get(id)?.value))
  const handler = globalThis.onmessage as (event: MessageEvent) => void
  handler({ data: { id, request: { type: 'frame-drawn', y: 300 } } } as MessageEvent)
  // A later scroll offset is applied at once, before the frame the wait is for.
  await send({ type: 'source-scroll', y: 340 })
  expect(answered).toBeUndefined()
  await new Promise(resolve => setTimeout(resolve, 20))
  frames.animationFrame?.()
  await new Promise(resolve => setTimeout(resolve, 5))
  // That frame drew 340, not 300: 300 is reported not drawn after it, without waiting further.
  expect(answered).toEqual({ drawn: false })
  expect(await send({ type: 'frame-drawn', y: 340 })).toEqual({ drawn: true })
})
