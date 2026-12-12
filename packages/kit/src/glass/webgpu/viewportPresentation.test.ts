// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  forgetPresentation, presentationContext, recordPresentation, settleRevealedCanvases, settleViewportCanvases,
} from '../../../../glass/dist/webgpu/canvasPresentation.js'
import { submitCanvasCommands, trackCanvasWrite } from '../../../../glass/dist/webgpu/canvasSubmission.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('presents directly during input and fills all WebKit drawables at rest', async () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function (this: HTMLCanvasElement) { return { canvas: this } } as never)
  const dock = document.createElement('canvas')
  const merge = document.createElement('canvas')
  const dockContext = presentationContext(dock)!
  const mergeContext = presentationContext(merge)!
  const device = { queue: { submit: vi.fn() } } as unknown as GPUDevice
  const commands = {} as GPUCommandBuffer
  const presentDock = vi.fn(), presentMerge = vi.fn(), abandoned = vi.fn()
  function submit() {
    const encoder = {} as GPUCommandEncoder
    recordPresentation(encoder, dockContext, presentDock)
    recordPresentation(encoder, mergeContext, presentMerge)
    trackCanvasWrite(encoder, dockContext, dock.width * dock.height)
    trackCanvasWrite(encoder, mergeContext, merge.width * merge.height)
    submitCanvasCommands(device, encoder, commands)
  }
  for (let i = 0; i < 54; i++) {
    submit()
    await vi.advanceTimersByTimeAsync(16)
  }
  expect(presentDock).not.toHaveBeenCalled()
  expect(presentMerge).not.toHaveBeenCalled()
  expect(getContext.mock.calls).toEqual([['webgpu'], ['webgpu']])
  recordPresentation({} as GPUCommandEncoder, dockContext, abandoned)
  const settled = settleViewportCanvases([dock, merge])
  await vi.advanceTimersByTimeAsync(200)
  await settled
  expect(abandoned).not.toHaveBeenCalled()
  expect(presentDock).toHaveBeenCalledTimes(3)
  expect(presentMerge).toHaveBeenCalledTimes(3)
  const revealed = settleRevealedCanvases([dock, merge])
  await vi.advanceTimersByTimeAsync(1200)
  await expect(revealed).resolves.toBe(true)
  expect(presentDock).toHaveBeenCalledTimes(6)
  expect(presentMerge).toHaveBeenCalledTimes(6)
  submit()
  forgetPresentation(dockContext)
  await vi.advanceTimersByTimeAsync(200)
  expect(presentDock).toHaveBeenCalledTimes(6)
  expect(presentMerge).toHaveBeenCalledTimes(9)
  forgetPresentation(mergeContext)
})

it('leaves the latest picture in every drawable of each surface after an event-time write', async () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function (this: HTMLCanvasElement) { return { canvas: this } } as never)
  const device = { queue: { submit: vi.fn() } } as unknown as GPUDevice
  function surface() {
    const context = presentationContext(document.createElement('canvas'))!
    const pixels = ['old', 'old', 'old']
    let drawable = 0
    function write(picture: string) {
      const encoder = {} as GPUCommandEncoder
      // An event-time draw can land in the same drawable as the next rendering turn.
      pixels[drawable] = picture
      recordPresentation(encoder, context, () => {
        pixels[drawable] = picture
        drawable = (drawable + 1) % pixels.length
      })
      trackCanvasWrite(encoder, context, 1)
      submitCanvasCommands(device, encoder, {} as GPUCommandBuffer)
    }
    return { context, pixels, write }
  }
  const lens = surface(), field = surface()
  lens.write('right')
  field.write('joined')
  await vi.advanceTimersByTimeAsync(16)
  lens.write('left')
  await vi.advanceTimersByTimeAsync(150)
  expect(lens.pixels).toEqual(['left', 'left', 'left'])
  expect(field.pixels).toEqual(['joined', 'joined', 'joined'])
  forgetPresentation(lens.context)
  forgetPresentation(field.context)
})

it('retires lost-device redraws and settles a pending resize on the replacement device', async () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
  const { LayerDevice } = await import('../../../../glass/dist/webgpu/layers.js')
  const canvas = document.createElement('canvas')
  const context = { configure: vi.fn(), unconfigure: vi.fn() } as unknown as GPUCanvasContext
  vi.spyOn(canvas, 'getContext').mockReturnValue(context)
  const makeDevice = () => {
    let lose!: () => void
    const lost = new Promise(resolve => { lose = () => resolve({ reason: 'unknown' }) })
    return {
      lost, lose, addEventListener() {}, pushErrorScope() {}, popErrorScope: async () => null,
      queue: { submit() {} },
    }
  }
  const first = makeDevice(), next = makeDevice()
  const devices = [first, next]
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, COPY_SRC: 1 })
  Object.defineProperty(navigator, 'gpu', {
    configurable: true, value: { requestAdapter: async () => ({ requestDevice: async () => devices.shift() }) },
  })
  const owner = new LayerDevice()
  const write = (draw: () => void) => {
    const encoder = {} as GPUCommandEncoder
    recordPresentation(encoder, context, draw)
    trackCanvasWrite(encoder, context, 1)
    submitCanvasCommands(owner.liveDevice!, encoder, {} as GPUCommandBuffer)
  }
  try {
    await owner.attach({ id: 'dock', depth: 0, attachment: { kind: 'fixed' } }, canvas)
    const oldDraw = vi.fn(), freshDraw = vi.fn(), finished = vi.fn()
    write(oldDraw)
    const ready = settleViewportCanvases([canvas]).then(finished)
    first.lose()
    await vi.advanceTimersByTimeAsync(200)
    expect(owner.liveDevice).toBe(next)
    expect(oldDraw).not.toHaveBeenCalled()
    expect(finished).not.toHaveBeenCalled()
    write(freshDraw)
    await vi.advanceTimersByTimeAsync(200)
    await ready
    expect(freshDraw).toHaveBeenCalledTimes(3)
    expect(finished).toHaveBeenCalledWith(true)
  } finally {
    owner.detach('dock')
    Reflect.deleteProperty(navigator, 'gpu')
    vi.unstubAllGlobals()
  }
})
