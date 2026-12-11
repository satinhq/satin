// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getGlassErrors, glassFallbackRequired } from '../errors.ts'
import type { MirrorNode } from '../lens/Scene.tsx'

vi.mock('../../../../glass/dist/webgpu/decodedImage.js', () => ({
  decodedGlassImage: async () => ({ naturalWidth: 100, naturalHeight: 100 }),
}))
const { captureReaders, photoMissing, photoProbes, rasterProductionSourceTiles } =
  await import('./capture.ts')
const { SupersededImage, imageCapture, paintedImage, registerImageCapture } =
  await import('../../image/resource.ts')
const { measureMirrorLayout } = await import('../lens/Scene.tsx')
const { tileFingerprints, tileSpan } = await import('./captureTiles.ts')

const fill = [242, 242, 247, 255]
const photo: MirrorNode = {
  kind: 'image',
  id: 'photo',
  imageSource: 'photo.png',
  imageFit: 'cover',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  color: 'transparent',
}
const card: MirrorNode = {
  kind: 'rect',
  id: 'card',
  color: '#fff',
  x: 40,
  y: 40,
  width: 20,
  height: 20,
}
const measured = (nodes: MirrorNode[]) =>
  ({ top: 0, left: 0, layout: { width: 100, height: 100, contentHeight: 100, nodes } }) as never

describe('photo verification (review P1): judged from the image, not the fill', () => {
  it('a photo whose own pixels match the page (white on white, transparent) counts as drawn', () => {
    expect(
      photoMissing(
        [
          { canvas: fill, image: fill },
          { canvas: fill, image: fill },
        ],
        fill,
      ),
    ).toBe(false)
    expect(photoMissing([{ canvas: fill, image: [0, 0, 0, 0] }], fill)).toBe(false)
  })
  it('a photo that should show its own colour but shows the fill is missing', () => {
    expect(
      photoMissing(
        [
          { canvas: fill, image: [30, 90, 40, 255] },
          { canvas: fill, image: [200, 180, 150, 255] },
        ],
        fill,
      ),
    ).toBe(true)
    expect(photoMissing([{ canvas: [30, 90, 40, 255], image: [30, 90, 40, 255] }], fill)).toBe(
      false,
    )
  })
  it('probe points a later node paints over give no verdict', () => {
    const probes = photoProbes(
      measured([photo, { ...card, x: 0, y: 0, width: 100, height: 100 }]),
      () => [100, 100],
      1,
      100,
      100,
    )
    expect(probes).toEqual([])
    expect(
      photoProbes(measured([photo, card]), () => [100, 100], 1, 100, 100).map(p => [p.px, p.py]),
    ).toEqual([
      [30, 30],
      [70, 70],
    ])
  })
})

describe('photo redraw (review P2): the whole composition, in paint order', () => {
  const original = { ...captureReaders }
  afterEach(() => Object.assign(captureReaders, original))
  it('keeps the placeholder and other content when page artwork cannot decode', async () => {
    const calls: string[] = []
    const context = {
      setTransform() {},
      save() {},
      restore() {},
      translate() {},
      scale() {},
      beginPath() {},
      rect() {},
      roundRect() {},
      clip() {},
      fill() {
        calls.push('placeholder')
      },
      fillRect() {
        calls.push('page')
      },
      drawImage() {
        calls.push('image')
      },
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
    } as unknown as HTMLCanvasElement
    const before = getGlassErrors().length
    const unavailable = Promise.reject(new DOMException('Loading error', 'EncodingError'))
    void unavailable.catch(() => {})
    const result = await rasterProductionSourceTiles({
      scratch: canvas,
      measured: measured([
        { ...card, x: 0, y: 0, width: 100, height: 100 },
        { ...photo, imageReady: unavailable },
        { ...photo, id: 'empty', imageSource: undefined, imageReady: Promise.resolve(undefined) },
      ]),
      width: 100,
      height: 100,
      resolution: 1,
      dark: false,
      readback: false,
    })
    expect(calls).toEqual(['page', 'placeholder'])
    expect(result.incomplete).toBe(false)
    expect(getGlassErrors().slice(before)).toMatchObject([
      { reason: 'image-decode-failed', fallback: true },
    ])
  })
  it('captures artwork that never answers as its placeholder without waiting for the network', async () => {
    const calls: string[] = []
    const context = {
      setTransform() {},
      save() {},
      restore() {},
      translate() {},
      scale() {},
      beginPath() {},
      rect() {},
      roundRect() {},
      clip() {},
      fill() {
        calls.push('placeholder')
      },
      fillRect() {
        calls.push('page')
      },
      drawImage() {
        calls.push('image')
      },
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
    } as unknown as HTMLCanvasElement
    const before = getGlassErrors().length
    const started = performance.now()
    const result = await rasterProductionSourceTiles({
      scratch: canvas,
      measured: measured([
        { ...card, x: 0, y: 0, width: 100, height: 100 },
        // An unreachable image server: the request neither loads nor fails.
        { ...photo, imageReady: new Promise(() => {}) },
      ]),
      width: 100,
      height: 100,
      resolution: 1,
      dark: false,
      readback: false,
    })
    expect(performance.now() - started).toBeLessThan(1000)
    expect(calls).not.toContain('image')
    expect(result.incomplete).toBe(false)
    // Still loading is not a failure: no error, no fallback; its load or error event recaptures.
    expect(getGlassErrors().slice(before)).toEqual([])
  })
  it('a missing photo redraws fill, photo and the card above it again, in that order', async () => {
    const calls: string[] = []
    const drawn: HTMLImageElement[] = []
    const small = { naturalWidth: 100, naturalHeight: 100 } as HTMLImageElement
    const large = { naturalWidth: 600, naturalHeight: 600 } as HTMLImageElement
    let composed = 0
    const ctx = {
      setTransform() {},
      save() {},
      restore() {},
      translate() {},
      scale() {},
      beginPath() {},
      rect() {},
      roundRect() {},
      clip() {},
      fill() {
        calls.push('rect')
      },
      fillRect() {
        composed++
        calls.push('fill')
      },
      drawImage(image: HTMLImageElement) {
        drawn.push(image)
        calls.push('photo')
      },
      set fillStyle(_v: string) {},
      set globalAlpha(_v: number) {},
      set globalCompositeOperation(_v: string) {},
    }
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
    Object.assign(captureReaders, {
      fill: () => fill,
      image: () => [30, 90, 40, 255],
      // The first composition drops the photo; the redraw shows it.
      canvas: () => (composed > 1 ? [30, 90, 40, 255] : fill),
      frame: async () => {},
    })
    const result = await rasterProductionSourceTiles({
      scratch: canvas,
      measured: measured([
        { ...photo, imageReady: Promise.resolve(small) },
        { ...photo, id: 'hero', imageReady: Promise.resolve(large) },
        card,
      ]),
      width: 100,
      height: 100,
      resolution: 1,
      dark: false,
      readback: false,
    })
    expect(calls).toEqual(['fill', 'photo', 'photo', 'rect', 'fill', 'photo', 'photo', 'rect'])
    expect(drawn).toEqual([small, large, small, large])
    expect(result.incomplete).toBe(false)
  })
})

describe('photo verification per painted instance (review construction update, item 5)', () => {
  const original = { ...captureReaders }
  afterEach(() => Object.assign(captureReaders, original))
  it('a drawn card does not vouch for a second card with the same photo that was dropped', async () => {
    let composed = 0
    const ctx = {
      setTransform() {},
      save() {},
      restore() {},
      translate() {},
      scale() {},
      beginPath() {},
      rect() {},
      roundRect() {},
      clip() {},
      fill() {},
      fillRect() {
        composed++
      },
      drawImage() {},
      set fillStyle(_v: string) {},
      set globalAlpha(_v: number) {},
      set globalCompositeOperation(_v: string) {},
    }
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
    const second: MirrorNode = { ...photo, id: 'photo-2', y: 200 }
    // The first card always draws; the second is dropped on every composition.
    Object.assign(captureReaders, {
      fill: () => fill,
      image: () => [30, 90, 40, 255],
      canvas: (_c: unknown, _x: number, y: number) => (y < 150 ? [30, 90, 40, 255] : fill),
      frame: async () => {},
    })
    const result = await rasterProductionSourceTiles({
      scratch: canvas,
      measured: {
        top: 0,
        left: 0,
        layout: { width: 100, height: 300, contentHeight: 300, nodes: [photo, second] },
      } as never,
      width: 100,
      height: 300,
      resolution: 1,
      dark: false,
      readback: false,
    })
    expect(composed).toBe(4)
    expect(result.incomplete).toBe(true)
    expect(getGlassErrors().filter(error => error.reason === 'image-raster-missing')).toEqual([])
  })
})

describe('reference: a capture never waits on a superseded image', () => {
  it('observes superseded artwork even when its measured node is omitted from rasterization', async () => {
    const element = {} as HTMLImageElement
    const unregister = registerImageCapture(element, {
      source: 'album.jpg',
      ready: new Promise(() => {}),
    })
    const unhandled: unknown[] = []
    const onUnhandled = (error: unknown) => unhandled.push(error)
    process.on('unhandledRejection', onUnhandled)
    const imageReady = paintedImage(element)
    const errors = getGlassErrors().length
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        setTransform() {},
        fillRect() {},
        translate() {},
      }),
    } as unknown as HTMLCanvasElement
    try {
      // Region-owned artwork is measured eagerly but painted by its foreground,
      // so the backdrop never awaits this node's stored image promise.
      await rasterProductionSourceTiles({
        scratch: canvas,
        measured: measured([{ ...photo, regionId: 'accessory', imageReady }]),
        width: 100,
        height: 100,
        resolution: 1,
        dark: false,
        readback: false,
      })
      unregister()
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
      expect(getGlassErrors()).toHaveLength(errors)
    } finally {
      process.off('unhandledRejection', onUnhandled)
      unregister()
      // Observation must retain cancellation for any later capture consumer.
      await expect(imageReady).rejects.toBeInstanceOf(SupersededImage)
    }
  })

  it('replacing a still-decoding image releases the capture at once, without a glass error', async () => {
    const element = {} as HTMLImageElement
    const unregister = registerImageCapture(element, {
      source: 'album.jpg',
      ready: new Promise(() => {}),
    })
    const errors = getGlassErrors().length
    const capture = rasterProductionSourceTiles({
      scratch: {} as HTMLCanvasElement,
      measured: measured([{ ...photo, imageReady: imageCapture(element)!.ready }]),
      width: 100,
      height: 100,
      resolution: 1,
      dark: false,
      readback: false,
    })
    unregister()
    await expect(capture).rejects.toBeInstanceOf(SupersededImage)
    expect(getGlassErrors()).toHaveLength(errors)
  })
})

it('settles a failed content decode once with material pixels and no retry or strict panel', async () => {
  const { installGlassErrorAlert } = await import('../errorAlert.ts')
  installGlassErrorAlert()
  const before = getGlassErrors().length
  const failed = {
    ...photo,
    imageSource: 'permanently-broken-photo.png',
    imageReady: Promise.reject(Error('corrupt image bytes')),
  }
  const fillRect = vi.fn()
  const context = new Proxy(
    { fillRect },
    { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => {}) },
  )
  const canvas = { width: 0, height: 0, getContext: () => context } as unknown as HTMLCanvasElement
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await rasterProductionSourceTiles({
      scratch: canvas,
      measured: measured([failed]),
      width: 100,
      height: 100,
      resolution: 1,
      dark: false,
      readback: false,
    })
    expect(result.incomplete).toBe(false)
  }
  expect(fillRect).toHaveBeenCalled()
  expect(getGlassErrors().slice(before)).toMatchObject([
    {
      reason: 'image-decode-failed',
      fallback: true,
      message: expect.stringContaining('corrupt image bytes'),
    },
  ])
  expect(glassFallbackRequired()).toBe(false)
  expect(document.querySelector('[data-satin-glass-error]')).toBeNull()
})

describe('a concealed image is not a failed image (cold launch, Music Recently Added)', () => {
  const original = { ...captureReaders }
  afterEach(() => {
    Object.assign(captureReaders, original)
    document.body.replaceChildren()
  })
  const artColour = [30, 90, 40, 255]
  const placeholderGrey = 'rgb(229, 229, 234)'
  /** A scroll host 390 x 800 points with 2,000 points of content, all inside the capture window. */
  function grid() {
    const host = document.createElement('div')
    host.style.overflowY = 'auto'
    host.getBoundingClientRect = () => new DOMRect(0, 0, 390, 800)
    Object.defineProperty(host, 'scrollHeight', { value: 2000 })
    document.body.append(host)
    return host
  }
  /** A tile as Image renders it on a first load: the URL requested, the content concealed until
   * the node's own decode reveals it, the grey box showing meanwhile. */
  function artwork(host: HTMLElement, source: string, top: number) {
    const image = document.createElement('img')
    image.src = source
    image.setAttribute('data-satin-image-concealed', '')
    image.style.backgroundColor = placeholderGrey
    image.style.objectFit = 'cover'
    image.getBoundingClientRect = () => new DOMRect(20, top - host.scrollTop, 170, 170)
    host.append(image)
    return image
  }
  /** Image's reveal: the node stops being concealed and its decoded pixels become its capture. */
  function reveal(image: HTMLImageElement) {
    image.removeAttribute('data-satin-image-concealed')
    const decoded = { naturalWidth: 300, naturalHeight: 300 } as HTMLImageElement
    registerImageCapture(image, { source: image.src, ready: Promise.resolve(decoded) })
    return decoded
  }
  function recordingCanvas() {
    const drawn: unknown[] = []
    const fills: string[] = []
    let fillStyle = ''
    const context = new Proxy(
      {
        drawImage: (image: unknown) => drawn.push(image),
        fill: () => fills.push(fillStyle),
        set fillStyle(value: string) {
          fillStyle = value
        },
      },
      { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => {}) },
    )
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
    } as unknown as HTMLCanvasElement
    return { canvas, drawn, fills }
  }
  const capture = async (host: HTMLElement) => {
    const layout = measureMirrorLayout(host, 'root', true, 'plane', { top: 0, bottom: 2000 })!
    const raster = recordingCanvas()
    const result = await rasterProductionSourceTiles({
      scratch: raster.canvas,
      measured: { top: 0, left: 0, layout },
      width: 390,
      height: 2000,
      resolution: 1,
      dark: false,
      readback: false,
    })
    return { layout, result, ...raster }
  }

  it('raises no glass error while concealed and draws the artwork once the page reveals it', async () => {
    Object.assign(captureReaders, {
      fill: () => fill,
      image: () => artColour,
      canvas: () => artColour,
      frame: async () => {},
    })
    const host = grid()
    // One tile on screen at launch, one below the fold (beyond the 64 pt tile paint overflow).
    const onScreen = artwork(host, 'https://example.test/art/tidewater-thumb.jpg', 100)
    const belowFold = artwork(host, 'https://example.test/art/harbour-thumb.jpg', 1300)
    const before = getGlassErrors().length

    const concealed = await capture(host)
    expect(getGlassErrors().slice(before)).toEqual([])
    // The glass shows what the page shows: each tile's grey box, no artwork.
    expect(concealed.drawn).toEqual([])
    expect(concealed.fills.filter(colour => colour === placeholderGrey)).toHaveLength(2)

    const pixels = [reveal(onScreen), reveal(belowFold)]
    const revealed = await capture(host)
    expect(getGlassErrors().slice(before)).toEqual([])
    expect(revealed.drawn).toEqual(pixels)
    expect(revealed.result.incomplete).toBe(false)
    // Every tile holding a revealed artwork measures differently than it did while concealed, so a
    // tiled capture redraws it rather than keeping the concealed pixels.
    const span = tileSpan(0, 2000, 1)
    const tiles = (layout: typeof concealed.layout) =>
      tileFingerprints(layout.nodes, span.first, span.count, 1)
    expect(tiles(revealed.layout)).not.toEqual(tiles(concealed.layout))
  })

  it('still reports an image the page could not decode, once, and draws its box instead', async () => {
    const host = grid()
    const broken = document.createElement('img')
    broken.src = 'https://example.test/art/corrupt-thumb.jpg'
    broken.style.backgroundColor = placeholderGrey
    broken.getBoundingClientRect = () => new DOMRect(20, 100, 170, 170)
    Object.defineProperties(broken, { complete: { value: true }, naturalWidth: { value: 0 } })
    host.append(broken)
    const before = getGlassErrors().length
    for (let attempt = 0; attempt < 2; attempt++) {
      const { drawn, fills } = await capture(host)
      expect(drawn).toEqual([])
      expect(fills).toContain(placeholderGrey)
    }
    expect(getGlassErrors().slice(before)).toMatchObject([
      {
        reason: 'image-decode-failed',
        fallback: true,
        message: expect.stringContaining('corrupt-thumb.jpg: Image could not decode'),
      },
    ])
  })
})

it('batches per-tile photo verification into one getImageData, keeps readback=false & retry passes probe-only, and never leaks bytes on incomplete', async () => {
  const original = { ...captureReaders }
  try {
    captureReaders.fill = () => fill
    captureReaders.image = () => [30, 90, 40, 255]
    captureReaders.frame = async () => {}
    const w = 100
    const h = 200
    const photoBytes = (rows: number) => {
      const buf = new Uint8ClampedArray(w * rows * 4)
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 30
        buf[i + 1] = 90
        buf[i + 2] = 40
        buf[i + 3] = 255
      }
      return buf
    }
    const fillBytes = (rows: number) => {
      const buf = new Uint8ClampedArray(w * rows * 4)
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = fill[0]!
        buf[i + 1] = fill[1]!
        buf[i + 2] = fill[2]!
        buf[i + 3] = fill[3]!
      }
      return buf
    }
    const fullBytes = photoBytes(h)
    const getImageData = vi.fn((_x: number, _y: number, rw: number, rh: number) => ({
      data: rw === w && rh === h ? fullBytes : photoBytes(rh),
    }))
    const makeCanvas = () => {
      const context = {
        setTransform() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        fill() {},
        fillRect() {},
        drawImage() {},
        getImageData,
      }
      return {
        width: 0,
        height: 0,
        getContext: () => context,
      } as unknown as HTMLCanvasElement
    }
    const twoPhotos: MirrorNode[] = [
      { ...photo, id: 'p1', y: 0, height: 80 },
      { ...photo, id: 'p2', y: 100, height: 80 },
    ]
    const scene = {
      top: 0,
      left: 0,
      layout: { width: w, height: h, contentHeight: h, nodes: twoPhotos },
    } as never

    // 1. Document-owned readback: 1 getImageData(0, 0, w, h) verifies and returns bands directly.
    const canvas = makeCanvas()
    const fullResult = await rasterProductionSourceTiles({
      scratch: canvas,
      measured: scene,
      width: w,
      height: h,
      resolution: 1,
      dark: false,
      readback: true,
    })
    expect(getImageData).toHaveBeenCalledTimes(1)
    expect(getImageData).toHaveBeenCalledWith(0, 0, w, h)
    expect(fullResult.incomplete).toBe(false)
    expect(fullResult.bands).toEqual([{ row: 0, rows: h, bytes: fullBytes }])

    // 2. Non-consuming caller (readback: false, e.g. summary-only refresh / worker path):
    // uses 1x1 probes only and returns no pixel bands.
    getImageData.mockClear()
    const nonConsuming = makeCanvas()
    const noReadbackResult = await rasterProductionSourceTiles({
      scratch: nonConsuming,
      measured: scene,
      width: w,
      height: h,
      resolution: 1,
      dark: false,
      readback: false,
    })
    expect(getImageData.mock.calls.every(([, , rw, rh]) => rw === 1 && rh === 1)).toBe(true)
    expect(noReadbackResult.bands).toEqual([])

    // 3. Banded readback: reads each painted band once from scratch (discarding 2-px top halo on
    // interior band 2) and tags its plane row.
    getImageData.mockClear()
    const banded = makeCanvas()
    const bandedResult = await rasterProductionSourceTiles({
      scratch: banded,
      measured: scene,
      width: w,
      height: h,
      resolution: 1,
      dark: false,
      readback: true,
      paint: [
        { row: 0, rows: 80 },
        { row: 100, rows: 80 },
      ],
    })
    expect(getImageData).toHaveBeenCalledTimes(2)
    expect(getImageData).toHaveBeenNthCalledWith(1, 0, 0, w, 80)
    expect(getImageData).toHaveBeenNthCalledWith(2, 0, 2, w, 80)
    expect(bandedResult.bands.map(b => [b.row, b.rows])).toEqual([
      [0, 80],
      [100, 80],
    ])

    // 4. Retry path (dropped photo on attempt 0 -> succeeds on attempt 1):
    // attempt 0 batches once and drops stale bytes; attempt 1 probes 1x1, then batches once on success.
    let draws = 0
    const retryGetImageData = vi.fn((_x: number, _y: number, _rw: number, rh: number) => ({
      data: draws <= 1 ? fillBytes(rh) : photoBytes(rh),
    }))
    const retryCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        setTransform() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        fill() {},
        fillRect() {
          draws++
        },
        drawImage() {},
        getImageData: retryGetImageData,
      }),
    } as unknown as HTMLCanvasElement
    const retryResult = await rasterProductionSourceTiles({
      scratch: retryCanvas,
      measured: scene,
      width: w,
      height: h,
      resolution: 1,
      dark: false,
      readback: true,
    })
    expect(retryResult.incomplete).toBe(false)
    const fullCalls = retryGetImageData.mock.calls.filter(([, , rw, rh]) => rw === w && rh === h)
    const probeCalls = retryGetImageData.mock.calls.filter(([, , rw, rh]) => rw === 1 && rh === 1)
    expect(fullCalls).toHaveLength(2) // attempt 0 + final reuse read after attempt 1 succeeds
    expect(probeCalls.length).toBeGreaterThan(0) // attempt 1 probed 1x1
    expect(retryResult.bands).toHaveLength(1)

    // 5. Incomplete failure (all 4 attempts miss): still returns full-row bytes (with missing
    // photo as page fill) so a first capture never uploads empty bands or crashes gpu-upload.
    const failGetImageData = vi.fn((_x: number, _y: number, _rw: number, rh: number) => ({
      data: fillBytes(rh),
    }))
    const failCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        setTransform() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        fill() {},
        fillRect() {},
        drawImage() {},
        getImageData: failGetImageData,
      }),
    } as unknown as HTMLCanvasElement
    const failResult = await rasterProductionSourceTiles({
      scratch: failCanvas,
      measured: scene,
      width: w,
      height: h,
      resolution: 1,
      dark: false,
      readback: true,
    })
    expect(failResult.incomplete).toBe(true)
    expect(failResult.bands.map(b => [b.row, b.rows])).toEqual([[0, h]])

    // 6. Fractional plane height at 3x: tile rows derive from ceil(height * resolution).
    const fractionalH = 100.1
    const res = 3
    const expectedPixelH = Math.ceil(fractionalH * res) // 301
    const expectedPixelW = Math.ceil(w * res)
    const fracGetImageData = vi.fn((_x: number, _y: number, rw: number, rh: number) => {
      const buf = new Uint8ClampedArray(rw * rh * 4)
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 30
        buf[i + 1] = 90
        buf[i + 2] = 40
        buf[i + 3] = 255
      }
      return { data: buf }
    })
    const fracCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        setTransform() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        fill() {},
        fillRect() {},
        drawImage() {},
        getImageData: fracGetImageData,
      }),
    } as unknown as HTMLCanvasElement
    const fracScene = {
      top: 0,
      left: 0,
      layout: {
        width: w,
        height: fractionalH,
        contentHeight: fractionalH,
        nodes: [{ ...photo, id: 'p-frac', y: 10, height: 80 }],
      },
    } as never
    const fracResult = await rasterProductionSourceTiles({
      scratch: fracCanvas,
      measured: fracScene,
      width: w,
      height: fractionalH,
      resolution: res,
      dark: false,
      readback: true,
      paint: [{ row: 0, rows: expectedPixelH }],
    })
    expect(fracCanvas.height).toBe(expectedPixelH)
    expect(fracGetImageData).toHaveBeenCalledTimes(1)
    expect(fracGetImageData).toHaveBeenCalledWith(0, 0, expectedPixelW, expectedPixelH)
    expect(fracResult.bands.map(b => [b.row, b.rows])).toEqual([[0, expectedPixelH]])

    // 7. Photo spanning two scratch tiles at DPR 3 where the old whole-photo probes all fell in
    // tile 0 (y = 100..500 pt -> rows 300..1500; old 0.3/0.5/0.7 probes at 660, 900, 1140 all < 1152):
    // per-(photo, tile) probes now catch a drop that occurs ONLY in tile 1.
    const spanH = 600 // 1800 px at dpr 3 -> tiles [0..1152) and [1152..1800)
    let tile0Draws = 0
    let tile1Draws = 0
    let currentTileDy = 0
    const spanGetImageData = vi.fn((_x: number, _y: number, rw: number, rh: number) => {
      const inTile1 = currentTileDy < 0
      const dropped = inTile1 && tile1Draws <= 1
      const buf = new Uint8ClampedArray(rw * rh * 4)
      const px = dropped ? fill : [30, 90, 40, 255]
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = px[0]!
        buf[i + 1] = px[1]!
        buf[i + 2] = px[2]!
        buf[i + 3] = px[3]!
      }
      return { data: buf }
    })
    const spanCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        setTransform(a: number, _b: number, _c: number, d: number, _e: number, f: number) {
          if (a !== 3 || d !== 3) return
          currentTileDy = f
          if (f === 0) tile0Draws++
          else tile1Draws++
        },
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        fill() {},
        fillRect() {},
        drawImage() {},
        getImageData: spanGetImageData,
      }),
    } as unknown as HTMLCanvasElement
    const spanScene = {
      top: 0,
      left: 0,
      layout: {
        width: w,
        height: spanH,
        contentHeight: spanH,
        nodes: [{ ...photo, id: 'p-span', y: 100, height: 400 }], // 300..1500 px; 29% in tile 1
      },
    } as never
    const spanResult = await rasterProductionSourceTiles({
      scratch: spanCanvas,
      measured: spanScene,
      width: w,
      height: spanH,
      resolution: 3,
      dark: false,
      readback: true,
    })
    expect(spanResult.incomplete).toBe(false)
    expect(tile0Draws).toBe(1) // Tile 0 passed immediately and was not redrawn.
    expect(tile1Draws).toBe(2) // Tile 1 detected the drop in rows 1152..1500 and retried once.
    expect(spanResult.bands.map(b => [b.row, b.rows])).toEqual([
      [0, 1152],
      [1152, 648],
    ])

    // 8. Total retry frame waits are capped at 3 across a multi-tile plane once any tile fails.
    let frameWaits = 0
    captureReaders.frame = async () => {
      frameWaits++
    }
    const multiFailScene = {
      top: 0,
      left: 0,
      layout: {
        width: w,
        height: 1510,
        contentHeight: 1510,
        nodes: [
          { ...photo, id: 'f0', y: 10, height: 80, imageSource: 'https://example.invalid/f0.jpg' },
          { ...photo, id: 'f1', y: 400, height: 80, imageSource: 'https://example.invalid/f1.jpg' },
          { ...photo, id: 'f2', y: 800, height: 80, imageSource: 'https://example.invalid/f2.jpg' },
        ],
      },
    } as never
    const multiFail = await rasterProductionSourceTiles({
      scratch: failCanvas,
      measured: multiFailScene,
      width: w,
      height: 1510,
      resolution: 3,
      dark: false,
      readback: true,
    })
    expect(multiFail.incomplete).toBe(true)
    expect(frameWaits).toBe(3)
    expect(multiFail.missingPhotos).toEqual([
      'https://example.invalid/f0.jpg',
      'https://example.invalid/f1.jpg',
      'https://example.invalid/f2.jpg',
    ])
    expect(multiFail.bands.reduce((sum, b) => sum + b.rows, 0)).toBe(4530)

    // 9. Worker-mode destination blit verification: probes read from destination, not scratch.
    let destDraws = 0
    const destProbes: [number, number][] = []
    const destCanvas = {
      width: w,
      height: h,
      getContext: () => ({
        drawImage() {
          destDraws++
        },
        getImageData(x: number, y: number) {
          destProbes.push([x, y])
          // Destination dropped the blit on attempt 0, succeeded on attempt 1.
          return { data: new Uint8ClampedArray(destDraws <= 1 ? fill : [30, 90, 40, 255]) }
        },
      }),
    } as unknown as HTMLCanvasElement
    const destScratch = makeCanvas()
    const workerResult = await rasterProductionSourceTiles({
      scratch: destScratch,
      measured: scene,
      width: w,
      height: h,
      resolution: 1,
      dark: false,
      readback: false,
      destination: destCanvas,
    })
    expect(workerResult.incomplete).toBe(false)
    expect(destDraws).toBe(2) // Attempt 0 dropped blit -> retried -> attempt 1 verified on destination.
    expect(destProbes.length).toBeGreaterThan(0)

    // 10. Clipped-out or occluded photo slice in tile 1 stays verifiable; visible-but-unjudgeable stays unjudged.
    const clippedAndOccludedScene = {
      top: 0,
      left: 0,
      layout: {
        width: w,
        height: 600,
        contentHeight: 600,
        nodes: [
          // Photo raw box crosses tile 1 (y 300..500 -> rows 900..1500), but clip stops at y=360 (row 1080 < 1152).
          {
            ...photo,
            id: 'clipped-tile1',
            y: 300,
            height: 200,
            clips: [{ x: 0, y: 0, width: 100, height: 360, radii: [0, 0, 0, 0] }],
            imageSource: 'https://example.invalid/clipped.jpg',
          },
          // Photo raw box crosses tile 1, and a later opaque scrim covers all of tile 1 (y 384..520).
          {
            ...photo,
            id: 'occluded-tile1',
            y: 320,
            height: 180,
            imageSource: 'https://example.invalid/occluded.jpg',
          },
          {
            id: 'scrim',
            kind: 'box',
            color: '#000',
            x: 0,
            y: 384,
            width: 100,
            height: 140,
          },
        ],
      },
    } as never
    const okCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        setTransform() {},
        translate() {},
        fill() {},
        fillRect() {},
        drawImage() {},
        getImageData(_x: number, _y: number, gw: number, gh: number) {
          const data = new Uint8ClampedArray(gw * gh * 4)
          for (let i = 0; i < data.length; i += 4) {
            data[i] = 30
            data[i + 1] = 90
            data[i + 2] = 40
            data[i + 3] = 255
          }
          return { data }
        },
      }),
    } as unknown as HTMLCanvasElement
    const clippedResult = await rasterProductionSourceTiles({
      scratch: okCanvas,
      measured: clippedAndOccludedScene,
      width: w,
      height: 600,
      resolution: 3,
      dark: false,
      readback: true,
    })
    expect(clippedResult.incomplete).toBe(false)
    expect(clippedResult.unjudgedImages.size).toBe(0)

    // Visible in tile 1, but image pixels in tile 1 match page fill (not judgeable) -> stays unjudged!
    captureReaders.image = (_img, _ix, iy) => (iy > 50 ? fill : [30, 90, 40, 255])
    const unjudgeableScene = {
      top: 0,
      left: 0,
      layout: {
        width: w,
        height: 600,
        contentHeight: 600,
        nodes: [
          {
            ...photo,
            id: 'unjudgeable-tile1',
            y: 300,
            height: 200,
            imageSource: 'https://example.invalid/unjudgeable.jpg',
          },
        ],
      },
    } as never
    const unjudgeableResult = await rasterProductionSourceTiles({
      scratch: okCanvas,
      measured: unjudgeableScene,
      width: w,
      height: 600,
      resolution: 3,
      dark: false,
      readback: true,
    })
    expect(unjudgeableResult.unjudgedImages.has('https://example.invalid/unjudgeable.jpg')).toBe(
      true,
    )
    captureReaders.image = () => [30, 90, 40, 255]

    // 11. Shared 3-frame retry budget across transient drops with a leading probe-less text tile
    // (probe-less tiles report passes=0 and must never grow retryFramesLeft above 3).
    let transientWaits = 0
    captureReaders.frame = async () => {
      transientWaits++
    }
    const perTileDraws = [0, 0, 0, 0]
    let activeTile = 0
    const probeLessThenPhotosScene = {
      top: 0,
      left: 0,
      layout: {
        width: w,
        height: 1510,
        contentHeight: 1510,
        nodes: [
          // Tile 0 (rows 0..1152 -> y 0..384) has text/box only (0 probes!).
          { id: 'hdr', kind: 'box', color: '#111', x: 0, y: 10, width: 100, height: 40 },
          // Tiles 1, 2, 3 each hold one photo.
          { ...photo, id: 'f0', y: 420, height: 80, imageSource: 'https://example.invalid/f0.jpg' },
          { ...photo, id: 'f1', y: 800, height: 80, imageSource: 'https://example.invalid/f1.jpg' },
          {
            ...photo,
            id: 'f2',
            y: 1200,
            height: 80,
            imageSource: 'https://example.invalid/f2.jpg',
          },
        ],
      },
    } as never
    const transientCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        roundRect() {},
        clip() {},
        setTransform(_a: number, _b: number, _c: number, _d: number, _e: number, f: number) {
          if (_a === 3) {
            const absF = Math.abs(f)
            activeTile = absF < 500 ? 0 : absF < 1600 ? 1 : absF < 2800 ? 2 : 3
          }
        },
        translate() {},
        fill() {},
        fillRect() {
          perTileDraws[activeTile] = (perTileDraws[activeTile] ?? 0) + 1
        },
        drawImage() {},
        getImageData(_x: number, _y: number, gw: number, gh: number) {
          // Each photo tile drops on its first 2 draws and would only recover on draw 3 (2 waits each).
          const drawCount = perTileDraws[activeTile] ?? 0
          const px = drawCount >= 3 ? [30, 90, 40, 255] : fill
          const data = new Uint8ClampedArray(gw * gh * 4)
          for (let i = 0; i < data.length; i += 4) {
            data[i] = px[0]!
            data[i + 1] = px[1]!
            data[i + 2] = px[2]!
            data[i + 3] = px[3]!
          }
          return { data }
        },
      }),
    } as unknown as HTMLCanvasElement
    const transientResult = await rasterProductionSourceTiles({
      scratch: transientCanvas,
      measured: probeLessThenPhotosScene,
      width: w,
      height: 1510,
      resolution: 3,
      dark: false,
      readback: true,
    })
    // Tile 0 has 0 probes (0 waits, budget stays 3); tile 1 uses 2 waits (recovers), tile 2 gets 1 wait (fails), tile 3 gets 0 waits!
    expect(transientWaits).toBe(3)
    expect(transientResult.incomplete).toBe(true)
    expect(transientResult.missingPhotos).toEqual([
      'https://example.invalid/f1.jpg',
      'https://example.invalid/f2.jpg',
    ])
  } finally {
    Object.assign(captureReaders, original)
  }
})

it('preserves earlier pending photos when a second defer settles another photo', async () => {
  const { PhotoRecovery } = await import('./photoRecovery.ts')
  const wake = vi.fn()
  const recovery = new PhotoRecovery(wake)
  try {
    // Photo B fails 19 times first; photo A fails once (pending).
    for (let i = 0; i < 19; i++) recovery.defer('p1', ['photo-b'])
    recovery.defer('p1', ['photo-a'])
    expect(recovery.pending('p1', 'main')).toBe(true)

    // Second defer during re-raster with preservePending=true: photo B hits 20 and settles,
    // while photo A remains pending so recovery keeps scheduling.
    const settled = recovery.defer('p1', ['photo-b'], 'main', true)
    expect(settled.has('photo-b')).toBe(true)
    expect(recovery.unavailable('p1').has('photo-b')).toBe(true)
    expect(recovery.pending('p1', 'main')).toBe(true)
  } finally {
    recovery.dispose()
  }
})
