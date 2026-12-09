// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { MirrorNode } from '../lens/Scene.tsx'
import {
  SCRATCH_TILE_TARGET_PIXELS,
  rasterProductionSourceTiles,
  scratchTileHeight,
  sliceCaptureRows,
} from './capture.ts'

// Unified tile-based scratch-canvas capture draws every painted span through one tile-sized
// scratch canvas (height capped at scratchTileHeight(resolution)) using exact device-pixel Y
// translation (`setTransform(resolution, 0, 0, resolution, 0, -tile.row)`).

type Call = {
  name: string
  args: unknown[]
  clip?: readonly number[]
  transform?: readonly number[]
}

/** A scratch canvas stand-in that records draw calls, clips, transforms, and readback rects. */
function recordingCanvas(withReadback = false) {
  const calls: Call[] = []
  const clips: (readonly number[] | undefined)[] = [undefined]
  let transform = [1, 0, 0, 1, 0, 0]
  let path: number[] | undefined
  const readbacks: { x: number; y: number; w: number; h: number }[] = []
  const context = new Proxy(
    {},
    {
      get(_, name: string) {
        if (name === 'canvas') return canvas
        if (name === 'measureText') return () => ({ width: 10, actualBoundingBoxAscent: 8 })
        if (name === 'getImageData') {
          if (!withReadback) return undefined
          return (x: number, y: number, w: number, h: number) => {
            readbacks.push({ x, y, w, h })
            return { data: new Uint8ClampedArray(w * h * 4) }
          }
        }
        return (...args: unknown[]) => {
          if (name === 'setTransform') transform = args as number[]
          if (name === 'save') clips.push(clips.at(-1))
          if (name === 'restore') clips.pop()
          if (name === 'rect') {
            const [x, y, width, height] = args as number[]
            path = [
              x * transform[0] + transform[4],
              y * transform[3] + transform[5],
              width * transform[0],
              height * transform[3],
            ]
          }
          if (name === 'clip') clips[clips.length - 1] = path
          calls.push({ name, args, clip: clips.at(-1), transform: [...transform] })
        }
      },
      set: () => true,
    },
  )
  const canvas = { width: 0, height: 0, getContext: () => context } as unknown as HTMLCanvasElement
  return { canvas, calls, readbacks }
}

const row = (index: number): MirrorNode => ({
  id: `row-${index}`,
  kind: 'rect',
  color: '#fff',
  x: 0,
  y: index * 40,
  width: 100,
  height: 39,
})
const measured = (nodes: MirrorNode[], height: number) =>
  ({
    top: 0,
    left: 0,
    layout: { width: 100, contentHeight: height, nodes, measuredAt: 0, screen: 'root' },
  }) as never

it('computes exact DPR-multiple tile heights at dpr 1, 2, 3, and 4 so tile boundaries are integer CSS points', () => {
  for (const dpr of [1, 2, 3, 4]) {
    const height = scratchTileHeight(dpr)
    expect(height).toBeGreaterThan(0)
    expect(height).toBeLessThanOrEqual(SCRATCH_TILE_TARGET_PIXELS)
    expect(height % dpr).toBe(0)
    expect(Number.isInteger(height / dpr)).toBe(true)
  }
  expect(scratchTileHeight(2)).toBe(1152)
  expect(scratchTileHeight(3)).toBe(1152)
  expect(scratchTileHeight(5)).toBe(1150)
  expect(sliceCaptureRows([{ row: 0, rows: 4530 }], scratchTileHeight(3))).toEqual([
    { row: 0, rows: 1152 },
    { row: 1152, rows: 1152 },
    { row: 2304, rows: 1152 },
    { row: 3456, rows: 1074 },
  ])
})

it('slices full captures into DPR-aligned scratch tiles with exact device-pixel transforms and capped scratch height', async () => {
  const { canvas, calls, readbacks } = recordingCanvas(true)
  // 1510 pt at dpr 3 = 4530 device rows -> 4 tiles of [1152, 1152, 1152, 1074].
  const nodes = Array.from({ length: 40 }, (_, index) => row(index))
  const seenTiles: { row: number; rows: number }[] = []
  const result = await rasterProductionSourceTiles({
    scratch: canvas,
    measured: measured(nodes, 1510),
    width: 100,
    height: 1510,
    resolution: 3,
    dark: false,
    fill: '#000',
    readback: true,
    onTile(tile) {
      seenTiles.push({ row: tile.row, rows: tile.rows })
    },
  })
  // Scratch canvas stays capped at one tile + 2*halo (1152 + 12 = 1164 rows at dpr 3), never 4530.
  expect(canvas.width).toBe(300)
  expect(canvas.height).toBe(1164)
  expect(seenTiles).toEqual([
    { row: 0, rows: 1152 },
    { row: 1152, rows: 1152 },
    { row: 2304, rows: 1152 },
    { row: 3456, rows: 1074 },
  ])
  expect(result.bands.map(b => ({ row: b.row, rows: b.rows, len: b.bytes.byteLength }))).toEqual([
    { row: 0, rows: 1152, len: 300 * 1152 * 4 },
    { row: 1152, rows: 1152, len: 300 * 1152 * 4 },
    { row: 2304, rows: 1152, len: 300 * 1152 * 4 },
    { row: 3456, rows: 1074, len: 300 * 1074 * 4 },
  ])
  // Readback discards the 2-pt (6 px) top halo on interior tiles.
  expect(readbacks).toEqual([
    { x: 0, y: 0, w: 300, h: 1152 },
    { x: 0, y: 6, w: 300, h: 1152 },
    { x: 0, y: 6, w: 300, h: 1152 },
    { x: 0, y: 6, w: 300, h: 1074 },
  ])
  // Exact whole-CSS-point device-pixel translation (with 6 px top halo on interior tiles).
  const nodeTransforms = calls
    .filter(call => call.name === 'setTransform' && call.args[0] === 3)
    .map(call => call.args)
  expect(nodeTransforms).toEqual([
    [3, 0, 0, 3, 0, 0],
    [3, 0, 0, 3, 0, -1146],
    [3, 0, 0, 3, 0, -2298],
    [3, 0, 0, 3, 0, -3450],
  ])
})

it('draws only the painted rows when incremental tiles are requested', async () => {
  const { canvas, calls, readbacks } = recordingCanvas(true)
  const nodes = Array.from({ length: 52 }, (_, index) => row(index))
  const result = await rasterProductionSourceTiles({
    scratch: canvas,
    measured: measured(nodes, 2048),
    width: 100,
    height: 2048,
    resolution: 1,
    dark: false,
    fill: '#000',
    paint: [{ row: 1536, rows: 512 }],
    readback: true,
  })
  // Row 1536 at dpr 1 has 2-px top halo (drawRow = 1534, padTop = 2, drawRows = 514, bottom at end).
  expect(canvas.height).toBe(514)
  expect(result.bands.map(b => [b.row, b.rows])).toEqual([[1536, 512]])
  expect(readbacks).toEqual([{ x: 0, y: 2, w: 100, h: 512 }])
  const draws = calls.filter(call => ['fillRect', 'fill', 'roundRect'].includes(call.name))
  expect(draws.length).toBeGreaterThan(0)
  for (const call of draws) expect(call.clip).toEqual([0, 0, 100, 514])
  // Only the rows that reach the painted tile (with the 64 pt paint margin) are drawn.
  const drawnRows = calls.filter(call => call.name === 'roundRect').length
  expect(drawnRows).toBeLessThan(nodes.length / 2)
})

it('a node across a tile boundary is drawn into both tiles, each clipped to its own rows', async () => {
  const { canvas, calls } = recordingCanvas()
  // Resolution 1, two tiles of 512 rows. One card spans 480..560: its pixels lie in both tiles.
  const card: MirrorNode = { ...row(0), id: 'card', y: 480, height: 80, color: '#123' }
  await rasterProductionSourceTiles({
    scratch: canvas,
    measured: measured([card], 1024),
    width: 100,
    height: 1024,
    resolution: 1,
    dark: false,
    fill: '#000',
    paint: [
      { row: 0, rows: 512 },
      { row: 512, rows: 512 },
    ],
    readback: false,
  })
  const drawn = calls
    .filter(call => call.name === 'roundRect')
    .map(call => ({ clip: call.clip, dy: call.transform?.[5] }))
  // Tile 0 (0..512) includes 2-px bottom halo (514); tile 1 (512..1024) includes 2-px top halo (-510).
  expect(drawn).toEqual([
    { clip: [0, 0, 100, 514], dy: 0 },
    { clip: [0, 0, 100, 514], dy: -510 },
  ])
})

it('skips decoding images outside painted tile rows without marking them omitted', async () => {
  const { canvas } = recordingCanvas()
  let subscribedOffBand = false
  const offBandPhoto: MirrorNode = {
    ...row(0),
    id: 'off-band-photo',
    kind: 'image',
    y: 50,
    height: 100,
    imageSource: 'https://example.invalid/off-band.jpg',
    // Custom thenable so we directly assert decodeIcons never awaits or subscribes to off-band images.
    imageReady: {
      then() {
        subscribedOffBand = true
      },
    } as unknown as MirrorNode['imageReady'],
  }
  const result = await rasterProductionSourceTiles({
    scratch: canvas,
    measured: measured([offBandPhoto], 1024),
    width: 100,
    height: 1024,
    resolution: 1,
    dark: false,
    fill: '#000',
    paint: [{ row: 512, rows: 512 }],
    readback: false,
  })
  // Off-band photo lies in kept rows (50..150) well above paint band (512..1024): decodeIcons
  // must neither subscribe to its readiness nor add it to omittedImages.
  expect(subscribedOffBand).toBe(false)
  expect(result.omittedImages.size).toBe(0)
})

it('aligns unaligned kept-tile (512 at dpr 3) and banded origins to whole CSS points with 2-pt halo and discards pad rows', async () => {
  const { canvas, calls, readbacks } = recordingCanvas(true)
  const nodes = Array.from({ length: 40 }, (_, index) => row(index))
  // Kept-tile paint at row 512 (aligned 510 - 6 halo = 504, padTop 8, padBottom 6 -> drawRows 526)
  // and unaligned band at row 1001 (aligned 999 - 6 halo = 993, padTop 8, padBottom 6 -> drawRows 114).
  const result = await rasterProductionSourceTiles({
    scratch: canvas,
    measured: measured(nodes, 1000),
    width: 100,
    height: 1000,
    resolution: 3,
    dark: false,
    fill: '#000',
    paint: [
      { row: 512, rows: 512 },
      { row: 1001, rows: 100 },
    ],
    readback: true,
  })
  expect(canvas.height).toBe(526)
  const nodeTransforms = calls
    .filter(call => call.name === 'setTransform' && call.args[0] === 3)
    .map(call => call.args)
  expect(nodeTransforms).toEqual([
    [3, 0, 0, 3, 0, -504],
    [3, 0, 0, 3, 0, -993],
  ])
  // Readback starts at y = padTop (8) and returns exactly the requested rows.
  expect(readbacks).toEqual([
    { x: 0, y: 8, w: 300, h: 512 },
    { x: 0, y: 8, w: 300, h: 100 },
  ])
  expect(result.bands.map(b => [b.row, b.rows, b.bytes.byteLength])).toEqual([
    [512, 512, 300 * 512 * 4],
    [1001, 100, 300 * 100 * 4],
  ])
})

it('only grows scratch width across narrower planes instead of reallocating', async () => {
  const { canvas, readbacks } = recordingCanvas(true)
  let widthWrites = 0
  let backingWidth = 0
  Object.defineProperty(canvas, 'width', {
    get: () => backingWidth,
    set: (v: number) => {
      widthWrites++
      backingWidth = v
    },
  })
  await rasterProductionSourceTiles({
    scratch: canvas,
    measured: measured([row(0)], 100),
    width: 200,
    height: 100,
    resolution: 2,
    dark: false,
    readback: true,
  })
  expect(canvas.width).toBe(400)
  expect(widthWrites).toBe(1)
  // Narrower sidebar plane (120 pt -> 240 px) reuses the 400 px scratch without reallocating width.
  await rasterProductionSourceTiles({
    scratch: canvas,
    measured: measured([row(0)], 100),
    width: 120,
    height: 100,
    resolution: 2,
    dark: false,
    readback: true,
  })
  expect(canvas.width).toBe(400)
  expect(widthWrites).toBe(1)
  expect(readbacks.at(-1)).toEqual({ x: 0, y: 0, w: 240, h: 200 })
})

it('caches the background canvas once per raster call instead of regenerating per tile', async () => {
  const { configureCaptureArtwork } = await import('@satinhq/glass/internal')
  const { ICON_SVG } = await import('../lens/icons.ts')
  const { makeReferenceBackgroundCanvas } = await import('../lens/referenceBackground.ts')
  let created = 0
  const fakeBg = { width: 100, height: 1510 } as HTMLCanvasElement
  configureCaptureArtwork({
    icon: name => ICON_SVG[name as keyof typeof ICON_SVG],
    background: () => {
      created++
      return fakeBg
    },
  })
  try {
    const { canvas } = recordingCanvas(false)
    const bgNode: MirrorNode = {
      id: 'bg',
      kind: 'reference-background',
      referenceBackground: 'wallpaper',
      color: '#000',
      x: 0,
      y: 0,
      width: 100,
      height: 1510,
    }
    await rasterProductionSourceTiles({
      scratch: canvas,
      measured: measured([bgNode], 1510),
      width: 100,
      height: 1510,
      resolution: 3,
      dark: false,
      readback: false,
    })
    // 4 tiles at dpr 3, but the background is built once for the whole raster call.
    expect(created).toBe(1)
  } finally {
    configureCaptureArtwork({
      icon: name => ICON_SVG[name as keyof typeof ICON_SVG],
      background: (mode, ...geometry) => makeReferenceBackgroundCanvas(mode as never, ...geometry),
    })
  }
})

it('widens interior seam halo for upscaled images and uses ceil(2 * resolution) at fractional DPR', async () => {
  const { captureReaders } = await import('./capture.ts')
  const original = { ...captureReaders }
  Object.assign(captureReaders, {
    fill: () => [242, 242, 247, 255],
    image: () => [30, 90, 40, 255],
    frame: async () => {},
  })
  try {
    const { canvas } = recordingCanvas(true)
    const smallImage = {
      complete: true,
      naturalWidth: 20,
      naturalHeight: 20,
      decode: async () => {},
    } as HTMLImageElement
    // Upscaled 20px image stretched to 400pt (1200px at DPR 3 -> scaleY = 60, reach = 32 -> aligned 33px).
    const upscaledNode: MirrorNode = {
      id: 'hero',
      kind: 'image',
      color: '#000',
      x: 0,
      y: 200,
      width: 100,
      height: 400,
      imageSource: 'https://example.invalid/small.jpg',
      imageReady: Promise.resolve(smallImage),
    }
    const padTops: number[] = []
    await rasterProductionSourceTiles({
      scratch: canvas,
      measured: measured([upscaledNode], 700),
      width: 100,
      height: 700,
      resolution: 3,
      dark: false,
      readback: true,
      onTile: (_tile, _scratch, _bytes, padTop) => padTops.push(padTop),
    })
    // Tile 0 has padTop 0; tile 1 crosses the 60x-upscaled image at row 1152 -> halo widens to 33px.
    expect(padTops).toEqual([0, 33])

    // Fractional DPR (1.5): default 2-pt halo is ceil(2 * 1.5) = 3 device rows, not 2.
    const fracCanvas = recordingCanvas(true).canvas
    const fracPads: number[] = []
    await rasterProductionSourceTiles({
      scratch: fracCanvas,
      measured: measured([row(0)], 900),
      width: 100,
      height: 900,
      resolution: 1.5,
      dark: false,
      readback: true,
      onTile: (_tile, _scratch, _bytes, padTop) => fracPads.push(padTop),
    })
    expect(fracPads).toEqual([0, 3])

    // Extreme upscale (4px placeholder stretched to 400pt = 1200px at DPR 3 -> scaleY=300):
    // clamps halo at 63px (aligned <= 64) and emits a `capture-halo-capped` timing event.
    const { glassProfile } = await import('./profile.ts')
    const { setLagTrace } = await import('./lagTrace.ts')
    setLagTrace(true)
    const beforeCapEvents = glassProfile().events.length
    const tinyImage = {
      complete: true,
      naturalWidth: 4,
      naturalHeight: 4,
      decode: async () => {},
    } as HTMLImageElement
    const tinyNode: MirrorNode = {
      id: 'lqip',
      kind: 'image',
      color: '#000',
      x: 0,
      y: 200,
      width: 100,
      height: 400,
      imageSource: 'https://example.invalid/lqip.jpg',
      imageReady: Promise.resolve(tinyImage),
    }
    const cappedPads: number[] = []
    await rasterProductionSourceTiles({
      scratch: recordingCanvas(true).canvas,
      measured: measured([tinyNode], 700),
      width: 100,
      height: 700,
      resolution: 3,
      dark: false,
      readback: true,
      onTile: (_tile, _scratch, _bytes, padTop) => cappedPads.push(padTop),
    })
    setLagTrace(false)
    expect(cappedPads).toEqual([0, 63])
    const capEvent = glassProfile()
      .events.slice(beforeCapEvents)
      .find(e => e.stage === 'capture-halo-capped')
    expect(capEvent?.detail).toContain('"capped":63')
  } finally {
    Object.assign(captureReaders, original)
  }
})

it('yields before every tile in rasterProductionSourceTiles, aborts cleanly without touching scratch, and matches unyielded output', async () => {
  const nodes = Array.from({ length: 40 }, (_, index) => row(index))

  // 1. Pre-tile-0 abort: scratch is never resized, drawn to, or read back, and bands stay empty.
  const preAbort = recordingCanvas(true)
  let preOnTile = 0
  let preYields = 0
  const abortedAtZero = await rasterProductionSourceTiles({
    scratch: preAbort.canvas,
    measured: measured(nodes, 1510),
    width: 100,
    height: 1510,
    resolution: 3,
    dark: false,
    fill: '#000',
    readback: true,
    onTile: () => preOnTile++,
    yieldTile: async () => {
      preYields++
      return false
    },
  })
  expect(abortedAtZero.aborted).toBe(true)
  expect(abortedAtZero.bands).toEqual([])
  expect(preYields).toBe(1)
  expect(preOnTile).toBe(0)
  expect(preAbort.canvas.width).toBe(0)
  expect(preAbort.canvas.height).toBe(0)
  expect(preAbort.calls).toHaveLength(0)
  expect(preAbort.readbacks).toHaveLength(0)

  // 2. Mid-plane abort after tile 0: stops before tile 1 and discards partial bands.
  const midAbort = recordingCanvas(true)
  const midSeen: number[] = []
  let midYields = 0
  const abortedMid = await rasterProductionSourceTiles({
    scratch: midAbort.canvas,
    measured: measured(nodes, 1510),
    width: 100,
    height: 1510,
    resolution: 3,
    dark: false,
    fill: '#000',
    readback: true,
    onTile: tile => midSeen.push(tile.row),
    yieldTile: async () => {
      midYields++
      return midYields === 1
    },
  })
  expect(abortedMid.aborted).toBe(true)
  expect(abortedMid.bands).toEqual([])
  expect(midYields).toBe(2)
  expect(midSeen).toEqual([0])
  expect(midAbort.readbacks).toHaveLength(1)

  // 3. Full yielded run matches unyielded capture tile-for-tile and byte-for-byte.
  const unyieldedCanvas = recordingCanvas(true)
  const yieldedCanvas = recordingCanvas(true)
  let fullYields = 0
  const unyielded = await rasterProductionSourceTiles({
    scratch: unyieldedCanvas.canvas,
    measured: measured(nodes, 1510),
    width: 100,
    height: 1510,
    resolution: 3,
    dark: false,
    fill: '#000',
    readback: true,
  })
  const yielded = await rasterProductionSourceTiles({
    scratch: yieldedCanvas.canvas,
    measured: measured(nodes, 1510),
    width: 100,
    height: 1510,
    resolution: 3,
    dark: false,
    fill: '#000',
    readback: true,
    yieldTile: async () => {
      fullYields++
      return true
    },
  })
  expect(fullYields).toBe(4)
  expect(yielded.aborted).toBeFalsy()
  expect(yielded.bands.map(b => ({ row: b.row, rows: b.rows, len: b.bytes.byteLength }))).toEqual(
    unyielded.bands.map(b => ({ row: b.row, rows: b.rows, len: b.bytes.byteLength })),
  )
  for (let i = 0; i < unyielded.bands.length; i++) {
    const a = yielded.bands[i]!.bytes
    const b = unyielded.bands[i]!.bytes
    expect(a.byteLength).toBe(b.byteLength)
    let mismatch = -1
    for (let j = 0; j < a.length; j++) {
      if (a[j] !== b[j]) {
        mismatch = j
        break
      }
    }
    expect(mismatch).toBe(-1)
  }
  expect(yieldedCanvas.readbacks).toEqual(unyieldedCanvas.readbacks)
})
