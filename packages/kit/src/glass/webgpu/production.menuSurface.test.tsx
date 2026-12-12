// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GlassPresentation, type GlassPresentationConsumer } from '../GlassPresentation.tsx'
import { subscribeGlassErrors, type GlassError } from '../errors.ts'
import { ProductionGlassRuntime } from './production.ts'
import { openModal } from '../../modal/lifecycle.ts'
import type { WebGPUClient } from './client.ts'
import { TAB_CONTEXT_RADIUS } from './productionPlanes.ts'
import { prepareSources } from './productionPrepare.ts'
import { glassProfile } from './profile.ts'
import { Glass } from '../../../../glass/dist/regions.js'
import { GlassRegionRegistry } from '../../../../glass/dist/regionRegistry.js'

// The real GlassPresentation and ProductionGlassRuntime: creation, scheduling (schedulePrepare,
// requestAnimationFrame, scroll idling), the serial preparation and its installs all run as in
// the app, on fake timers. Only the boundaries are replaced: the worker client (acknowledgements
// can be withheld) and DOM rasterization (a capture can be made to hang).
const boundary = vi.hoisted(() => ({
  measurements: [] as HTMLElement[],
  transportFailed: false,
  initialized: 0,
  closed: 0,
  documentOwned: false,
  visible: true,
  pixelAcks: [] as (() => void)[],
  /** The arguments of every source staging call: the retained snapshot and what the worker's bitmap is taken from. */
  pixelStagings: [] as unknown[][],
  holdRaster: false,
  onRaster: undefined as (() => void) | undefined,
  rasterAcks: [] as (() => void)[],
  photoSource: 'photo.png',
  pendingHost: undefined as HTMLElement | undefined,
  rasters: [] as {
    canvas: HTMLCanvasElement
    host: HTMLElement
    unavailable: boolean
    /** The rows a tiled raster draws (captureTiles.ts); null draws the whole capture. */
    paint?: readonly { row: number; rows: number }[] | null
  }[],
  /** More nodes in the content plane's measurement. */
  contentNodes: [] as Record<string, unknown>[],
  /** Photo sources the raster leaves out (captureOmittedImages). */
  omitted: [] as string[],
  incompletePhoto: false,
  /** Photos the raster drew but its blank probe could not judge. */
  unjudged: [] as string[],
  hangCapture: false,
  requests: [] as { type: string; layerId?: string; request?: { type: string } }[],
}))
vi.mock('../../../../glass/dist/webgpu/sourcePixels.js', () => ({
  SourcePixels: class {
    prepare(...staging: unknown[]) {
      boundary.pixelStagings.push(staging)
      return new Promise<void>(resolve => boundary.pixelAcks.push(resolve))
    }
  },
}))
vi.mock('./client.ts', () => ({
  prepareGlassPresenter: vi.fn(),
  WebGPUClient: class {
    deferResume = false
    backend = 'webgpu'
    get documentOwned() {
      return boundary.documentOwned
    }
    async init() {
      boundary.initialized++
      // Each newly constructed renderer starts visible; parking belongs to its predecessor.
      boundary.visible = true
      boundary.transportFailed = false
    }
    status(): ReturnType<WebGPUClient['status']> {
      return {
        execution: boundary.documentOwned ? 'document' : 'worker',
        presentationAllowed: boundary.visible,
        failed: boundary.transportFailed ? 'Worker transport failed' : undefined,
        pending: [],
      }
    }
    close() {
      boundary.closed++
    }
    async attachLayer() {}
    resume() {}
    async park() {
      boundary.visible = false
    }
    onEvent() {
      return () => {}
    }
    request(request: {
      type: string
      layerId?: string
      visible?: boolean
      request?: { type: string }
    }) {
      if (request.type === 'visible') boundary.visible = Boolean(request.visible)
      boundary.requests.push(request)
      if (request.type === 'canonical' && request.request?.type === 'scene')
        return Promise.resolve({ navigation: 'navigation:1', presented: [] })
      return Promise.resolve({})
    }
  },
}))
vi.mock('./capture.ts', async original => {
  const actual = await original<typeof import('./capture.ts')>()
  const canvas = () => document.createElement('canvas')
  return {
    ...actual,
    measureProductionSource: async (host: HTMLElement) => {
      boundary.measurements.push(host)
      return {
        testHost: host,
        layout: {
          contentHeight: host.scrollHeight || 800,
          nodes:
            host === content
              ? [
                  {
                    kind: 'image',
                    id: 'photo',
                    imageSource: boundary.photoSource,
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 100,
                    color: 'transparent',
                  },
                  ...boundary.contentNodes,
                ]
              : [],
        },
        top: 0,
        left: 0,
      }
    },
    productionSourceHeight: (
      measured: { layout: { contentHeight: number }; top: number },
      height: number,
    ) => Math.max(height, measured.layout.contentHeight + measured.top),
    rasterProductionSourceTiles: (options: {
      scratch: HTMLCanvasElement
      measured: { testHost: HTMLElement; layout: { contentHeight: number }; top: number }
      width: number
      height: number
      resolution: number
      unavailable?: ReadonlySet<string>
      paint?: readonly { row: number; rows: number }[]
      readback?: boolean
    }) => {
      const w = Math.ceil(options.width * options.resolution)
      const h = Math.ceil(
        Math.max(options.height, options.measured.layout.contentHeight + options.measured.top) *
          options.resolution,
      )
      const unavailable = options.unavailable?.has(boundary.photoSource) ?? false
      const secondPhoto = 'https://example.invalid/photo-b.jpg'
      const unavailableB = options.unavailable?.has(secondPhoto) ?? false
      const matchesHost =
        !boundary.pendingHost || options.measured.testHost === boundary.pendingHost
      const missing: string[] = []
      if (boundary.incompletePhoto && !unavailable && matchesHost)
        missing.push(boundary.photoSource)
      if (
        (boundary as { secondIncompletePhoto?: boolean }).secondIncompletePhoto &&
        unavailable &&
        !unavailableB &&
        matchesHost
      )
        missing.push(secondPhoto)
      const incomplete = missing.length > 0
      const paintSpans = options.paint ?? [{ row: 0, rows: h }]
      boundary.rasters.push({
        canvas: options.scratch,
        host: options.measured.testHost,
        unavailable,
        paint: options.paint ?? null,
      })
      boundary.onRaster?.()
      if (boundary.hangCapture) return new Promise(() => {})
      const result = {
        width: w,
        height: h,
        bands:
          options.readback !== false
            ? paintSpans.map(span => ({
                row: span.row,
                rows: span.rows,
                bytes: new Uint8ClampedArray(w * span.rows * 4),
              }))
            : [],
        incomplete,
        missingPhotos: missing,
        omittedImages: new Set([...boundary.omitted, ...missing]),
        unjudgedImages: new Set(boundary.unjudged),
      }
      if (boundary.holdRaster)
        return new Promise(resolve => {
          boundary.rasterAcks.push(() => resolve(result))
        })
      return Promise.resolve(result)
    },
    captureProductionGlyphs: async () => canvas(),
  }
})
// The menu surface's own capture (its trigger ink) is the preparation step a newly enabled menu runs.
vi.mock('../../../../glass/dist/webgpu/foreground.js', () => ({
  captureRegionForeground: () =>
    boundary.hangCapture
      ? new Promise(() => {})
      : Promise.resolve(document.createElement('canvas')),
}))

let root: Root,
  mount: HTMLDivElement,
  scroller: HTMLDivElement,
  content: HTMLDivElement,
  visibility: DocumentVisibilityState = 'visible'
const consumer = (): GlassPresentationConsumer => ({
  scroller,
  content,
  onReady() {},
})
let errors: GlassError[] = [],
  unsubscribe = () => {}
const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(async () => {
  // A fresh app-lifetime runtime per test (it is shared across creates by design).
  ;(ProductionGlassRuntime as unknown as { shared?: unknown }).shared = undefined
  // happy-dom rejects an animation's `finished` promise on cancel even when nothing reads it
  // (browsers do not report that); mark it handled so disposal does not look like an app error.
  const cancel = Animation.prototype.cancel
  vi.spyOn(Animation.prototype, 'cancel').mockImplementation(function (this: Animation) {
    this.finished.catch(() => {})
    cancel.call(this)
  })
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
      'Date',
    ],
  })
  Object.assign(boundary, {
    transportFailed: false,
    initialized: 0,
    closed: 0,
    documentOwned: false,
    visible: true,
    pixelAcks: [],
    pixelStagings: [],
    onRaster: undefined,
    photoSource: 'photo.png',
    pendingHost: undefined,
    rasters: [],
    contentNodes: [],
    omitted: [],
    incompletePhoto: false,
    unjudged: [],
    hangCapture: false,
    requests: [],
  })
  errors = []
  unsubscribe = subscribeGlassErrors(error => {
    errors.push(error)
  })
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => visibility !== 'visible',
  })
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve(), addEventListener() {}, removeEventListener() {} },
  })
  const context = new Proxy(
    {},
    {
      get: (_t, key) =>
        key === 'getImageData'
          ? (_x: number, _y: number, w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(Math.max(4, w * h * 4)),
            })
          : key === 'canvas'
            ? undefined
            : () => {},
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as never)
  // Navigation atlas cells are rastered into fresh OffscreenCanvases and transferred.
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      width: number
      height: number
      constructor(width: number, height: number) {
        this.width = width
        this.height = height
      }
      getContext() {
        return context
      }
      transferToImageBitmap() {
        return { width: this.width, height: this.height, close() {} }
      }
    },
  )
  vi.stubGlobal('createImageBitmap', async (source: { width?: number; height?: number }) => ({
    width: source.width ?? 1,
    height: source.height ?? 1,
    close() {},
  }))
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  mount = document.createElement('div')
  scroller = document.createElement('div')
  content = document.createElement('div')
  scroller.append(content)
  document.body.append(mount, scroller)
  root = createRoot(mount)
  // Created without a menu (the split layout's sidebar menu registers later); the first
  // preparation completes before the menu arrives.
  await act(async () => {
    root.render(<GlassPresentation consumer={consumer()} />)
  })
  await flush(100)
})
afterEach(async () => {
  unsubscribe()
  await act(async () => {
    root.unmount()
  })
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('prepares and publishes a navigation atlas for app regions without a dock', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as {
      shared: Promise<{
        specs: Map<string, unknown>
        appRegions: {
          needsBackdrop: boolean
          bind: (registry: GlassRegionRegistry, source: HTMLElement) => void
        }
        contentPlane?: string
        navigation: (state: unknown) => Promise<void>
      }>
    }
  ).shared
  expect(runtime.specs.has('dock')).toBe(false)
  // Bind a real (empty) app registry so navigation must receive its current-atlas scene receipt.
  runtime.appRegions.bind(new GlassRegionRegistry(), scroller)
  // Declare the scene needs a backdrop; exercise the real navigation preparation and transport.
  Object.defineProperty(runtime.appRegions, 'needsBackdrop', { configurable: true, value: true })
  expect(runtime.contentPlane).toBeTruthy()
  const route = (key: string) => {
    const screen = document.createElement('div'),
      motion = document.createElement('div'),
      dim = document.createElement('div')
    screen.append(motion, dim)
    document.body.append(screen)
    for (const element of [screen, motion]) element.getAnimations = () => []
    return { key, screen, motion, dim, source: motion }
  }
  const start = boundary.requests.length
  await runtime.navigation({
    active: true,
    width: 400,
    top: 'two',
    routes: [route('one'), route('two')],
  })
  const sent = boundary.requests.slice(start).map(r => r.type)
  expect(sent).toContain('navigation-atlas')
  expect(sent).toContain('navigation-regions')
  expect(boundary.requests.slice(start).some(r => r.request?.type === 'scene')).toBe(true)
  expect(sent.indexOf('navigation-pose')).toBeLessThan(sent.indexOf('navigation-regions'))
})

it.each([false, true])(
  'awaits tiled source raster before publication and discards a changed navigation epoch (%s)',
  async cancelled => {
    const runtime = await (
      ProductionGlassRuntime as unknown as {
        shared: Promise<{
          planes: Map<string, unknown>
          navigationRevision: number
          prepare: () => Promise<void>
        }>
      }
    ).shared
    runtime.planes.clear()
    boundary.documentOwned = true
    boundary.holdRaster = true
    const start = boundary.requests.length,
      job = runtime.prepare()
    try {
      await flush(30)
      expect(boundary.rasterAcks.length).toBeGreaterThan(0)
      expect(boundary.requests.slice(start).some(r => r.type === 'source-images')).toBe(false)
      if (cancelled) runtime.navigationRevision++
      boundary.rasterAcks.splice(0).forEach(resolve => resolve())
      await job
      expect(boundary.requests.slice(start).some(r => r.type === 'source-images')).toBe(!cancelled)
    } finally {
      boundary.holdRaster = false
      boundary.rasterAcks.splice(0).forEach(resolve => resolve())
    }
  },
)

it('stages a document-owned capture as per-tile bands with CPU material-context bands and no summary canvas', async () => {
  const { takeSourceBands } = await import('./preparedSourcePixels.ts')
  const runtime = await (
    ProductionGlassRuntime as unknown as {
      shared: Promise<{
        planes: Map<string, unknown>
        planeImages: Map<string, ImageBitmap>
        planeCanvases: Map<
          string,
          { canvas?: HTMLCanvasElement; scale?: number; bands?: readonly unknown[] }
        >
        prepare: () => Promise<void>
      }>
    }
  ).shared
  runtime.planes.clear()
  runtime.planeCanvases.clear()
  boundary.documentOwned = true
  boundary.pixelStagings.length = 0
  await runtime.prepare()
  expect(boundary.pixelStagings).toHaveLength(0)
  expect(runtime.planeImages.size).toBeGreaterThan(0)
  for (const [id, image] of runtime.planeImages) {
    const bands = takeSourceBands(image)
    expect(bands?.length).toBeGreaterThan(0)
    const entry = runtime.planeCanvases.get(id)
    expect(entry?.canvas).toBeUndefined()
    expect(entry?.bands?.length).toBeGreaterThan(0)
    expect(entry?.scale).toBe(devicePixelRatio)
  }
})

it('first capture whose second raster is still incomplete installs full-row bands with page fill and defers the second photo', async () => {
  const { takeSourceBands } = await import('./preparedSourcePixels.ts')
  const runtime = await (
    ProductionGlassRuntime as unknown as {
      shared: Promise<ProductionGlassRuntime>
    }
  ).shared
  runtime.planes.clear()
  runtime.planeCanvases.clear()
  runtime.planeImages.clear()
  boundary.documentOwned = true
  boundary.incompletePhoto = true
  ;(boundary as { secondIncompletePhoto?: boolean }).secondIncompletePhoto = true
  try {
    await (runtime as unknown as { prepare: () => Promise<void> }).prepare()
    const id = [...runtime.planes][0]![0]
    const image = runtime.planeImages.get(id)!
    const bands = takeSourceBands(image)!
    expect(bands.length).toBeGreaterThan(0)
    expect(bands.reduce((sum, b) => sum + b.rows, 0)).toBe(image.height)
    expect(runtime.planes.get(id)?.verifiable).toBeUndefined()
    expect(runtime.photoRecovery.pending(id, 'main')).toBe(true)
    expect(errors).toEqual([])
  } finally {
    boundary.incompletePhoto = false
    ;(boundary as { secondIncompletePhoto?: boolean }).secondIncompletePhoto = false
  }
})

// A menu can be the only glass on a screen. Closing it unmounts the presenter;
// opening another must make the retained worker drawable again.
it('restores drawing after the last glass presenter closes and another opens', async () => {
  expect(boundary.visible).toBe(true)
  await act(async () => root.render(null))
  expect(boundary.visible).toBe(false)
  await act(async () => root.render(<GlassPresentation consumer={consumer()} />))
  await flush(100)
  expect(errors).toEqual([])
  expect(boundary.visible).toBe(true)
})

it('replaces a failed retained transport before making a reopened presenter drawable', async () => {
  const original = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  await act(async () => root.render(null))
  boundary.transportFailed = true
  await act(async () => root.render(<GlassPresentation consumer={consumer()} />))
  await flush(100)
  const replacement = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  expect(errors).toEqual([])
  expect(replacement).not.toBe(original)
  expect(boundary.closed).toBe(1)
  expect(boundary.initialized).toBe(2)
  expect(boundary.visible).toBe(true)
})

// Readiness changes without load, mutation, or damage: the runtime must own the retry.
it('retains the last backdrop through late photo pixels and recovers on page callbacks', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  // Damage no node describes (a decoded image): the planes are drawn again, and the photo is late.
  for (const id of runtime.planes.keys()) {
    runtime.damaged.add(id)
    runtime.unseenDamage.add(id)
  }
  const installed = runtime.preparedSignature
  const start = boundary.requests.length
  boundary.incompletePhoto = true
  await (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  await flush(2200)
  expect(errors).toEqual([])
  expect(runtime.preparedSignature).toBe(installed)
  expect(boundary.requests.slice(start).some(request => request.type === 'source-images')).toBe(
    false,
  )
  boundary.incompletePhoto = false
  await flush(600)
  expect(boundary.requests.slice(start).some(request => request.type === 'source-images')).toBe(
    true,
  )
  expect(errors).toEqual([])
  const captured = boundary.rasters.length
  await flush(1000)
  expect(boundary.rasters.length).toBe(captured)
})

it('settles a decoded photo that never paints and stops raster work until one real source event', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const image = document.createElement('img')
  image.src = 'photo.png'
  boundary.photoSource = image.src
  content.append(image)
  for (const id of runtime.planes.keys()) runtime.damaged.add(id)
  boundary.incompletePhoto = true
  await prepare()
  await flush(12000)
  expect(errors).toMatchObject([{ reason: 'image-raster-unavailable', fallback: true }])
  const captures = boundary.rasters.length
  await flush(3000)
  expect(boundary.rasters.length).toBe(captures)
  expect(document.querySelector('[data-satin-glass-error]')).toBeNull()
  image.dispatchEvent(new Event('load'))
  await flush(12000)
  expect(boundary.rasters.length).toBeGreaterThan(captures)
  const rearmed = boundary.rasters.length
  await flush(3000)
  expect(boundary.rasters.length).toBe(rearmed)
  const photoRasters = boundary.rasters.filter(raster => !raster.unavailable).length
  image.dispatchEvent(new Event('load'))
  await flush(3000)
  expect(boundary.rasters.filter(raster => !raster.unavailable).length).toBe(photoRasters)
  expect(errors).toHaveLength(1)
})

it('recaptures the source when artwork captured as its placeholder fails late', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const image = document.createElement('img')
  image.src = 'late.png'
  boundary.photoSource = image.src
  content.append(image)
  for (const id of runtime.planes.keys()) runtime.damaged.add(id)
  boundary.incompletePhoto = true
  await prepare()
  await flush(12000)
  const captures = boundary.rasters.length
  await flush(3000)
  expect(boundary.rasters.length).toBe(captures)
  // The request finally fails (the server gave up): the page now paints the failed image.
  image.dispatchEvent(new Event('error'))
  await flush(12000)
  expect(boundary.rasters.length).toBeGreaterThan(captures)
})

it('installs another plane update while keeping only the incomplete plane on its last backdrop', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const scene = document.createElement('div')
  scene.dataset.satinScenePaintLayer = ''
  scroller.before(scene)
  scene.append(scroller)
  vi.spyOn(scene, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 800))
  vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 800))
  const other = document.createElement('div')
  other.dataset.satinScroll = ''
  other.style.backgroundColor = 'rgb(255, 255, 255)'
  vi.spyOn(other, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 200))
  Object.defineProperties(other, {
    clientWidth: { value: 200 },
    clientHeight: { value: 200 },
    scrollHeight: { value: 800 },
  })
  scene.append(other)
  await prepare()
  const photoId = [...runtime.planes].find(([, plane]) => plane.host === content)![0]
  const otherId = [...runtime.planes].find(([, plane]) => plane.host === other)![0]
  const photoKey = runtime.planes.get(photoId)!.key
  const otherKey = runtime.planes.get(otherId)!.key
  const canvas = runtime.planeCanvases.get(photoId)!.canvas
  boundary.pendingHost = content
  boundary.incompletePhoto = true
  other.style.backgroundColor = 'rgb(255, 0, 0)'
  runtime.damaged.add(photoId)
  runtime.damaged.add(otherId)
  await prepare()
  expect(runtime.planes.get(otherId)!.key).not.toBe(otherKey)
  expect(runtime.planes.get(photoId)!.key).toBe(photoKey)
  expect(runtime.planeCanvases.get(photoId)!.canvas).toBe(canvas)
  expect(errors).toEqual([])
})

/** The shared runtime's content plane at a real size (800 pt of content in a 600 pt scrollport). */
function sizedContent(runtime: ProductionGlassRuntime, scrollHeight = 800) {
  vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 600))
  Object.defineProperties(content, {
    clientWidth: { value: 440 },
    clientHeight: { value: 600 },
    scrollHeight: { value: scrollHeight },
  })
  return [...runtime.planes].find(([, plane]) => plane.host === content)![0]
}

it('keeps the capture of a plane whose damage changed no node, and draws it again for a decoded image', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const id = sizedContent(runtime)
  runtime.damaged.add(id)
  await prepare()
  const key = runtime.planes.get(id)!.key
  const start = boundary.rasters.length
  // DOM damage whose nodes draw as before (a style written on body when a sheet opens).
  runtime.damaged.add(id)
  await prepare()
  expect(boundary.rasters.slice(start).some(entry => entry.host === content)).toBe(false)
  expect(runtime.planes.get(id)!.key).toBe(key)
  expect(runtime.damaged.has(id)).toBe(false)
  // An image that decoded: no node says which pixels changed, so the plane is drawn again.
  runtime.damaged.add(id)
  runtime.unseenDamage.add(id)
  await prepare()
  expect(boundary.rasters.slice(start).some(entry => entry.host === content)).toBe(true)
  // A colour that changes with every box in place is in the signature: drawn again.
  const row = { kind: 'rect', id: 'row', color: '#fff', x: 0, y: 700, width: 440, height: 40 }
  boundary.contentNodes = [row]
  runtime.damaged.add(id)
  await prepare()
  const recoloured = boundary.rasters.length
  boundary.contentNodes = [{ ...row, color: '#f00' }]
  runtime.damaged.add(id)
  await prepare()
  expect(boundary.rasters.slice(recoloured).some(entry => entry.host === content)).toBe(true)
  expect(errors).toEqual([])
})

it('draws a plane again on any damage while its capture holds a photo the probe could not judge', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const id = sizedContent(runtime)
  // The photo matches the fill where the probe looks: whether it drew is unknown.
  boundary.unjudged = [boundary.photoSource]
  runtime.damaged.add(id)
  await prepare()
  boundary.unjudged = []
  const start = boundary.rasters.length
  // DOM damage that changes no node: the capture may still lack the photo, so it is drawn again.
  runtime.damaged.add(id)
  await prepare()
  expect(boundary.rasters.slice(start).some(entry => entry.host === content)).toBe(true)
  // Drawn and judged now: the next such damage keeps it.
  const judged = boundary.rasters.length
  runtime.damaged.add(id)
  await prepare()
  expect(boundary.rasters.slice(judged).some(entry => entry.host === content)).toBe(false)
  expect(errors).toEqual([])
})

/** A plane that does not scroll, beside the shared runtime's content, with glass over its top
 * only: it is captured in bands, without tiles (captureDemand.ts). */
function bandedPlane(runtime: ProductionGlassRuntime) {
  const scene = document.createElement('div')
  scene.dataset.satinScenePaintLayer = ''
  scroller.before(scene)
  scene.append(scroller)
  vi.spyOn(scene, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 800))
  vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 800))
  const panel = document.createElement('div')
  panel.dataset.satinScroll = ''
  panel.style.backgroundColor = 'rgb(255, 255, 255)'
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 800))
  Object.defineProperties(panel, {
    clientWidth: { value: 440 },
    clientHeight: { value: 800 },
    scrollHeight: { value: 800 },
  })
  scene.append(panel)
  vi.spyOn(runtime.appRegions, 'sampleRects').mockReturnValue([[0, 0, 440, 60]])
  return panel
}

it('draws a banded plane again when a font loads, though none of its nodes changed', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const panel = bandedPlane(runtime)
  await prepare()
  const id = [...runtime.planes].find(([, plane]) => plane.host === panel)![0]
  expect(runtime.planes.get(id)!.bands).toBeDefined()
  expect(runtime.planes.get(id)!.tiles).toBeUndefined()
  const start = boundary.rasters.length
  ;(runtime as unknown as { damageFontSources: () => void }).damageFontSources()
  await prepare()
  expect(boundary.rasters.slice(start).some(entry => entry.host === panel)).toBe(true)
  expect(errors).toEqual([])
})

it('installs nothing while a menu closes over a tab bar, and does that work once it has closed', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  vi.spyOn(runtime, 'chromeSurfaces').mockReturnValue(true)
  const id = sizedContent(runtime)
  const row = { kind: 'rect', id: 'row', color: '#fff', x: 0, y: 700, width: 440, height: 40 }
  boundary.contentNodes = [row]
  runtime.damaged.add(id)
  await prepare()
  const key = runtime.planes.get(id)!.key
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'closing'
  document.body.append(menu)
  // The page changes under the closing menu, and a capture is asked for coverage.
  boundary.contentNodes = [{ ...row, color: '#f00' }]
  runtime.damaged.add(id)
  const start = boundary.requests.length
  runtime.schedulePrepare('coverage-demand')
  await flush(200)
  await prepare()
  expect(boundary.requests.slice(start).some(request => request.type === 'source-images')).toBe(
    false,
  )
  expect(runtime.planes.get(id)!.key).toBe(key)
  // The close ends: the first preparation after it installs the change.
  menu.remove()
  runtime.schedulePrepare('dom-damage')
  await flush(200)
  expect(runtime.planes.get(id)!.key).not.toBe(key)
  expect(boundary.requests.slice(start).some(request => request.type === 'source-images')).toBe(
    true,
  )
  expect(errors).toEqual([])
})

it('draws a tile again whose photo the raster left out, when another tile changes in the same preparation', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  // A list of two tiles (512 + 288 rows at resolution 1): the photo in tile 0, a message in tile 1.
  vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 600))
  Object.defineProperties(content, {
    clientWidth: { value: 440 },
    clientHeight: { value: 600 },
    scrollHeight: { value: 800 },
  })
  const message = {
    kind: 'rect',
    id: 'message',
    color: '#fff',
    x: 0,
    y: 700,
    width: 440,
    height: 40,
  }
  boundary.contentNodes = [message]
  // The photo drew blank (its decode failed this time): its pixels are not in the capture.
  boundary.omitted = [boundary.photoSource]
  for (const id of runtime.planes.keys()) runtime.damaged.add(id)
  await prepare()
  const id = [...runtime.planes].find(([, plane]) => plane.host === content)![0]
  expect(runtime.planes.get(id)!.tiles?.rows).toEqual([512, 288])
  // Next preparation: the photo decodes, and the message in the other tile is edited.
  boundary.omitted = []
  boundary.contentNodes = [{ ...message, color: '#f00' }]
  runtime.damaged.add(id)
  const start = boundary.rasters.length
  await prepare()
  const raster = boundary.rasters.slice(start).find(entry => entry.host === content)!
  // Both tiles are drawn: the edited one and the one that holds the photo's missing pixels.
  expect(raster.paint ?? [{ row: 0, rows: 800 }]).toEqual(
    expect.arrayContaining([expect.objectContaining({ row: 0 })]),
  )
  // Control: with the photo drawn, a second edit of the message draws its tile alone.
  boundary.contentNodes = [{ ...message, color: '#0f0' }]
  runtime.damaged.add(id)
  const next = boundary.rasters.length
  await prepare()
  expect(boundary.rasters.slice(next).find(entry => entry.host === content)!.paint).toEqual([
    { row: 512, rows: 288 },
  ])
  expect(errors).toEqual([])
})

it("leaves a menu item sheet's content out under the closing menu, and captures it after", async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  vi.spyOn(runtime, 'chromeSurfaces').mockReturnValue(true)
  sizedContent(runtime)
  await prepare()
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'closing'
  // The sheet the menu item opened, held for its first glass. No glass samples its content.
  const sheet = document.createElement('dialog')
  const sheetContent = document.createElement('div')
  sheetContent.setAttribute('data-satin-presentation-content', '')
  vi.spyOn(sheetContent, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 400, 374, 400))
  sheet.append(sheetContent)
  sheet.setAttribute('data-satin-glass-hold', '1')
  document.body.append(menu, sheet)
  vi.spyOn(sheet, 'matches').mockImplementation(selector => selector === ':modal')
  openModal(sheet)
  const start = boundary.requests.length
  await prepare()
  const sheetPlane = () => [...runtime.planes.values()].some(plane => plane.host === sheetContent)
  // Released from the installed page: nothing was sent, and the sheet's content is not a plane yet.
  expect(sheet.getAttribute('data-satin-glass-source')).toBe('1')
  expect(boundary.requests.slice(start).some(request => request.type === 'source-images')).toBe(
    false,
  )
  expect(sheetPlane()).toBe(false)
  // The close ends: the next preparation captures the sheet's content.
  menu.remove()
  await prepare()
  expect(sheetPlane()).toBe(true)
  expect(errors).toEqual([])
})

const dockConsumer = (): GlassPresentationConsumer => ({
  ...consumer(),
  tabs: {
    items: [{ id: 'library', label: 'Library' }, { id: 'settings', label: 'Settings' }],
    selected: 'library',
    onSelect() {},
  },
})

async function mountWithDock() {
  await act(async () => {
    root.render(<GlassPresentation consumer={dockConsumer()} />)
  })
}

function sampleDock(runtime: ProductionGlassRuntime, scroll: number) {
  const { dockX, dockY, dockWidth, dockHeight, height } = runtime.options.geometry
  return runtime.context?.sample(
    dockX + 10.5 + (dockWidth - 20) / 4,
    dockY + dockHeight / 2 + scroll,
    TAB_CONTEXT_RADIUS,
    scroll,
    scroll + height,
  )
}

it('keeps the committed tab material sample available after a post-composition dropped prepare in document-owned mode', async () => {
  const { activeCpuCompositionOwner } = await import('./productionPlanes.ts')
  const { glassNow, glassProfile } = await import('./profile.ts')
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const postScroll = (top: number, left: number) =>
    (runtime as unknown as { postScroll: (t: number, l: number) => void }).postScroll(top, left)
  boundary.documentOwned = true
  await mountWithDock()
  const id = sizedContent(runtime, Math.ceil(runtime.options.geometry.height) + 500)
  const row = { kind: 'rect', id: 'row', color: '#fff', x: 0, y: 700, width: 440, height: 40 }
  boundary.contentNodes = [row]
  runtime.planes.clear()
  runtime.planeCanvases.clear()
  runtime.damaged.add(id)
  await prepare()
  const committedOwner = activeCpuCompositionOwner()
  expect(committedOwner).toBeDefined()
  expect(sampleDock(runtime, 0)).toBeDefined()

  // Start a closing menu from inside the raster hook so the prepare completes rastering AND runs
  // composeMaterialContext(), then drops on menu morph right before commit (productionPrepare:676).
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'closing'
  boundary.onRaster = () => {
    document.body.append(menu)
    boundary.onRaster = undefined
  }
  await flush(10)
  const dropStartedAt = glassNow()
  const requestsBeforeDrop = boundary.requests.length
  boundary.contentNodes = [{ ...row, color: '#0f0' }]
  runtime.damaged.add(id)
  await prepare()
  menu.remove()

  // Verify the dropped prepare actually composed a fresh context and dropped without committing.
  expect(
    glassProfile().events.some(
      event => event.stage === 'source-context' && event.at >= dropStartedAt,
    ),
  ).toBe(true)
  expect(
    boundary.requests.slice(requestsBeforeDrop).some(req => req.type === 'source-images'),
  ).toBe(false)

  // The active CPU composition slot must still belong to the committed context, and scrolling to
  // an unsampled offset must still reach the renderer and keep the dock context available.
  expect(activeCpuCompositionOwner()?.composition).toBe(committedOwner!.composition)
  const before = boundary.requests.length
  expect(() => postScroll(240, 0)).not.toThrow()
  const scrollReq = boundary.requests.slice(before).find(req => req.type === 'source-scroll') as
    { y?: number } | undefined
  expect(scrollReq?.y).toBe(240)
  expect(sampleDock(runtime, 240)).toBeDefined()
  expect(errors).toEqual([])
})

it('clears material context on teardown so scroll never throws and rebind rebuilds without re-rastering', async () => {
  const { activeCpuCompositionOwner } = await import('./productionPlanes.ts')
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  const postScroll = (top: number, left: number) =>
    (runtime as unknown as { postScroll: (t: number, l: number) => void }).postScroll(top, left)
  boundary.documentOwned = true
  await mountWithDock()
  const id = sizedContent(runtime, Math.ceil(runtime.options.geometry.height) + 500)
  runtime.planes.clear()
  runtime.planeCanvases.clear()
  runtime.damaged.add(id)
  await prepare()
  expect(activeCpuCompositionOwner()).toBeDefined()
  expect(sampleDock(runtime, 0)).toBeDefined()

  // Remounting GlassPresentation runs teardown() + rebind() on the shared runtime. First unmount
  // so we can verify both teardown state and scrolling before the rebind's prepare runs.
  await act(async () => {
    root.render(null)
  })
  expect(activeCpuCompositionOwner()).toBeUndefined()
  expect(runtime.context).toBeUndefined()
  expect(() => postScroll(220, 0)).not.toThrow()
  expect(sampleDock(runtime, 220)).toBeUndefined()

  // Remount rebinds the shared runtime (which calls teardown + attach + schedulePrepare) and
  // rebuilds runtime.context from existing planeCanvases with zero re-rasters.
  const rastersBeforeRemount = boundary.rasters.length
  await mountWithDock()
  // Scroll immediately after rebind before the new prepare finishes: must never throw.
  expect(() => postScroll(220, 0)).not.toThrow()
  await flush(100)
  await prepare()
  expect(boundary.rasters.slice(rastersBeforeRemount)).toHaveLength(0)
  expect(runtime.context).toBeDefined()
  expect(activeCpuCompositionOwner()).toBeDefined()
  expect(sampleDock(runtime, 220)).toBeDefined()
  expect(errors).toEqual([])
})

it('restores retained document-owned plane bands without re-rastering when returning to a plane', async () => {
  const { takeSourceBands } = await import('./preparedSourcePixels.ts')
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const prepare = () => (runtime as unknown as { prepare: () => Promise<void> }).prepare()
  boundary.documentOwned = true
  const panel = bandedPlane(runtime)
  runtime.planes.clear()
  runtime.planeCanvases.clear()
  await prepare()
  const panelEntry = [...runtime.planes].find(([, plane]) => plane.host === panel)
  expect(panelEntry).toBeDefined()
  const panelId = panelEntry![0]
  expect(runtime.planeCanvases.get(panelId)?.bands?.length).toBeGreaterThan(0)

  // Hide the panel so it moves out of the active plane set into resident retention, leaving its
  // ImageBitmap (with attached SourceBands) retained while planeCanvases drops it.
  panel.style.display = 'none'
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 0, 0))
  await prepare()
  expect(runtime.planes.has(panelId)).toBe(false)
  const retained = runtime.resident.get(panelId)
  expect(retained?.image).toBeDefined()
  expect(takeSourceBands(retained!.image!)).toBeDefined()
  expect(runtime.planeCanvases.has(panelId)).toBe(false)

  // Return to the panel: prepareSources must restore planeCanvases from the retained ImageBitmap's
  // bands and compose the material context with zero new raster calls for the panel.
  panel.style.display = ''
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 800))
  const rastersBefore = boundary.rasters.length
  await prepare()
  expect(boundary.rasters.slice(rastersBefore).some(entry => entry.host === panel)).toBe(false)
  expect(runtime.planes.has(panelId)).toBe(true)
  expect(runtime.planeCanvases.get(panelId)?.bands?.length).toBeGreaterThan(0)
  expect(runtime.context).toBeDefined()
  expect(errors).toEqual([])
})

it.each([300, 1000])('counts a context menu open over %i unchanged rows', async rows => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const registry = new GlassRegionRegistry()
  runtime.appRegions.bind(registry, scroller)
  boundary.documentOwned = true
  const id = sizedContent(runtime, rows * 44)
  for (let i = 0; i < rows; i++) content.append(document.createElement('div'))
  runtime.damaged.add(id)
  await flush(100)
  await prepareSources(runtime, 'attach')
  await flush(100)
  const count = () => glassProfile().totals['main:region-refresh']?.count ?? 0
  const start = count()
  const revision = runtime.revision
  const requests = boundary.requests.length
  boundary.measurements.length = 0
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinContextBackdropActive = 'true'
  const canvas = document.createElement('canvas')
  menu.append(canvas)
  const menuBox = vi
    .spyOn(menu, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(10, 10, 180, 200))
  const contentBox = vi.mocked(content.getBoundingClientRect)
  contentBox.mockClear()
  const reads = vi.spyOn(Element.prototype, 'getBoundingClientRect')
  const styles = vi.spyOn(window, 'getComputedStyle')
  const reused = () => glassProfile().totals['main:presentation-plane-reused']?.count ?? 0
  const previous = reused()
  document.body.append(menu)
  const emerge = {
    from: { x: 20, y: 20, width: 40, height: 40, radius: 20 },
    recognitionEpoch: 100,
  }
  registry.register({
    id: 'menu',
    element: menu,
    canvas,
    descriptor: {
      id: 'menu',
      material: Glass.regular.material,
      shape: 'capsule',
      emerge,
    },
  })
  await Promise.resolve()
  registry.updateEmerge('menu', { ...emerge, ready: false })
  await Promise.resolve()
  registry.updateEmerge('menu', { ...emerge, ready: true })
  await flush(200)
  const messages = boundary.requests.slice(requests)
  expect(runtime.revision - revision).toBe(1)
  expect(count() - start).toBe(2)
  expect(reused() - previous).toBe(1)
  expect(boundary.measurements).not.toContain(content)
  expect(messages.map(m => m.request?.type ?? m.type)).toEqual([
    'attach-presenter',
    'scene',
    'source-images',
    'source-scroll',
    'transaction',
  ])
  expect(
    reads.mock.calls.length + contentBox.mock.calls.length + menuBox.mock.calls.length,
  ).toBeLessThanOrEqual(19)
  expect(styles.mock.calls.length).toBeLessThanOrEqual(21)
  expect(errors).toEqual([])
})

it.each(['content', 'appearance', 'window'])(
  'refreshes the presentation source after a %s change',
  async change => {
    const runtime = await (
      ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
    ).shared
    const id = sizedContent(runtime, 44000)
    runtime.damaged.add(id)
    await prepareSources(runtime, 'attach')
    const before = runtime.planes.get(id)!
    const key = before.key
    boundary.measurements.length = 0
    if (change === 'content') {
      boundary.contentNodes = [
        { kind: 'rect', id: 'new', x: 0, y: 40, width: 100, height: 40, color: '#f00' },
      ]
      content.append(document.createElement('span'))
    } else if (change === 'appearance') {
      runtime.options = {
        ...runtime.options,
        appearance: runtime.options.appearance === 'dark' ? 'light' : 'dark',
      }
    } else {
      content.scrollTop = 22000
    }
    await prepareSources(runtime, 'presentation-backdrop')
    expect(boundary.measurements).toContain(content)
    expect(runtime.planes.get(id)?.key).not.toBe(key)
    if (change === 'window') expect(runtime.planes.get(id)!.window!.top).toBeGreaterThan(0)
    expect(errors).toEqual([])
  },
)

it('installs and removes the dim even when the region set and list pixels stay unchanged', async () => {
  const runtime = await (
    ProductionGlassRuntime as unknown as { shared: Promise<ProductionGlassRuntime> }
  ).shared
  const id = sizedContent(runtime, 44000)
  runtime.damaged.add(id)
  await prepareSources(runtime, 'attach')
  const key = runtime.planes.get(id)!.key
  const menu = document.createElement('div')
  menu.dataset.satinContextBackdropActive = 'true'
  for (const opening of [true, false]) {
    const start = boundary.requests.length
    if (opening) document.body.append(menu)
    else menu.remove()
    await flush(200)
    const sent = boundary.requests.slice(start).find(m => m.type === 'source-images')
    expect(sent).toMatchObject(
      opening
        ? {
            images: expect.arrayContaining([expect.objectContaining({ slot: 'context-backdrop' })]),
          }
        : { release: expect.arrayContaining(['context-backdrop']) },
    )
    expect(runtime.planes.get(id)!.key).toBe(key)
  }
})
