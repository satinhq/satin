import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MirrorNode } from '../lens/Scene.tsx'
import { measureProductionSource } from './capture.ts'
import {
  backdropLayers,
  type PlaneEntry,
  type PlaneWindowHint,
  composeMaterialContext,
  materialContextAreas,
  measurePlane,
  uncoveredCapturePlane,
  TAB_CONTEXT_RADIUS,
  type Plane,
} from './productionPlanes.ts'
import type { RuntimeGeometry, SurfaceRenderSpec } from '../../../../glass/dist/renderSpecs.js'
import { uncoveredRows } from '../../../../glass/dist/webgpu/captureBands.js'
import { planeCompositeUniforms } from '../../../../glass/dist/webgpu/rasterUniforms.js'
import type { PinnedTop } from './productionPinnedTop.ts'

vi.mock('./capture.ts', () => ({ measureProductionSource: vi.fn() }))
vi.mock('./backdropLayers.ts', () => ({
  backdropOwner: () => undefined,
  backdropClip: () => [0, 0, 400, 800],
  effectiveBackground: () => [0, 0, 0, 1],
  cssColor: vi.fn(),
}))

const host = {
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 800 }),
} as HTMLElement
const backdrop: MirrorNode = {
  id: 'backdrop',
  kind: 'text',
  text: 'Behind glass',
  color: '#fff',
  x: 10,
  y: 10,
  width: 100,
  height: 20,
}
const foreground: MirrorNode = { ...backdrop, id: 'label', regionId: 'glass' }

async function signature(
  nodes: readonly MirrorNode[],
  contentHeight = 800,
  windowHint?: () => PlaneWindowHint,
) {
  vi.mocked(measureProductionSource).mockResolvedValue({
    top: 0,
    left: 0,
    layout: { nodes, contentHeight, width: 400, measuredAt: 0, screen: 'root' },
  })
  return (
    await measurePlane(
      host,
      { page: [0, 0, 0], resolution: 2, appearance: 'dark' },
      () => 'plane',
      false,
      windowHint,
    )
  )?.signature
}

beforeEach(() => vi.clearAllMocks())

describe('backdrop capture identity', () => {
  it('reuses the backdrop when excluded glass foreground moves or changes content', async () => {
    const original = await signature([backdrop, foreground])
    const moved = await signature([
      backdrop,
      { ...foreground, x: 180, width: 150, text: 'New label' },
    ])
    expect(moved).toBe(original)
    expect(await signature([backdrop])).toBe(original)
  })

  it('reuses the backdrop when excluded nodes renumber generated IDs', async () => {
    const original = await signature([foreground, { ...backdrop, id: 'background-1' }])
    expect(await signature([{ ...backdrop, id: 'background-0' }])).toBe(original)
  })

  it('invalidates when an ordinary sibling moves or changes paint', async () => {
    const original = await signature([backdrop, foreground])
    expect(await signature([{ ...backdrop, x: 30 }, foreground])).not.toBe(original)
    expect(await signature([{ ...backdrop, color: '#f00' }, foreground])).not.toBe(original)
    expect(await signature([backdrop, foreground], 900)).not.toBe(original)
  })

  it('invalidates when foreground becomes part of the backdrop', async () => {
    const original = await signature([backdrop, foreground])
    expect(await signature([backdrop, { ...foreground, regionId: undefined }])).not.toBe(original)
  })
})

describe('planned capture window identity', () => {
  const entryWindow = () => ({ grow: false, velocity: 0 })
  const windowSignature = (nodes: readonly MirrorNode[]) => signature(nodes, 10000, entryWindow)
  beforeEach(() => {
    Object.assign(host, { scrollTop: 0, scrollHeight: 10000, clientHeight: 800 })
  })

  it('ignores off-window paint changes but invalidates visible paint', async () => {
    const distant = { ...backdrop, id: 'distant', y: 3000 }
    const original = await windowSignature([backdrop, distant])
    expect(await windowSignature([backdrop, { ...distant, color: '#f00' }])).toBe(original)
    expect(await windowSignature([{ ...backdrop, color: '#f00' }, distant])).not.toBe(original)
  })

  it('keeps the measured window when scrolling changes during asynchronous measurement', async () => {
    vi.mocked(measureProductionSource).mockImplementationOnce(async () => {
      Object.assign(host, { scrollTop: 3000 })
      return {
        top: 0,
        left: 0,
        layout: {
          nodes: [backdrop],
          contentHeight: 10000,
          width: 400,
          measuredAt: 0,
          screen: 'root',
        },
      }
    })
    const plane = await measurePlane(
      host,
      { page: [0, 0, 0], resolution: 2, appearance: 'dark' },
      () => 'plane',
      false,
      entryWindow,
    )
    expect(plane?.window?.top).toBe(0)
    // The entry extent (1296 pt) in whole tiles of 256 pt at resolution 2 (captureTiles.ts).
    expect(plane?.window?.bottom).toBe(1280)
    expect(vi.mocked(measureProductionSource).mock.calls[0]?.[3]).toEqual(plane?.window)
  })

  it('invalidates when the capture window moves', async () => {
    const original = await windowSignature([backdrop])
    Object.assign(host, { scrollTop: 2000 })
    expect(await windowSignature([backdrop])).not.toBe(original)
  })
})

describe('bounded capture window identity', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a kept window that only records a new scrollport height is the same capture', async () => {
    vi.stubGlobal('document', {
      documentElement: { hasAttribute: () => false, getAttribute: () => null },
    })
    Object.assign(host, { scrollTop: 600, scrollHeight: 29000, clientHeight: 800 })
    const plane = (viewport: number) => {
      // The scrollport now (the keyboard came or went); the plane holds a window captured at 800.
      Object.assign(host, { clientHeight: viewport })
      return measurePlane(
        host,
        { page: [0, 0, 0], resolution: 2, appearance: 'dark' },
        () => 'plane',
        false,
        () => ({ current: { top: 0, bottom: 2730, viewport: 800 }, grow: false, velocity: 0 }),
      )
    }
    vi.mocked(measureProductionSource).mockResolvedValue({
      top: 0,
      left: 0,
      layout: {
        nodes: [backdrop],
        contentHeight: 29000,
        width: 400,
        measuredAt: 0,
        screen: 'root',
      },
    })
    const keyboardGone = await plane(800)
    const keyboardUp = await plane(400)
    expect(keyboardUp?.window).toEqual({ top: 0, bottom: 2730, viewport: 400 })
    expect(keyboardUp?.signature).toBe(keyboardGone?.signature)
  })
})

// Search-origin motion and scroll correction are exercised with real DOM hosts in
// search/searchBackdrop.test.ts; these plane tests cover its worker-layer wiring.
it('uses the captured logical search origin for a backdrop layer', () => {
  const scroller = {
    scrollLeft: 0,
    scrollTop: 140,
    hasAttribute: () => true,
  } as unknown as HTMLElement
  const plane = {
    id: 'chats',
    host: scroller,
    origin: { x: 0, y: 0 },
    width: 440,
    height: 956,
    clip: [0, 0, 440, 956],
    fill: [0, 0, 0, 1],
    measured: { searchAnchor: { offset: 54 } },
  } as unknown as Plane
  const installed = new Map([['chats', { key: 'capture' } as PlaneEntry]])
  expect(backdropLayers([plane], installed, 3)[0]!.scroll.y).toBe(194)
})

it.each([false, true])('fills real scroll-content edges during bounce, pinned=%s', pinned => {
  const plane = {
    id: 'album',
    host: { scrollLeft: 0, scrollTop: -160, hasAttribute: () => true },
    origin: { x: 0, y: pinned ? 8000 : 0 },
    width: 440,
    height: pinned ? 2000 : 1200,
    contentHeight: pinned ? 10000 : 1200,
    window: pinned ? { top: 8000, bottom: 10000, viewport: 956 } : undefined,
    clip: [0, 0, 440, 956],
    fill: [0, 0, 0, 1],
    measured: {},
  } as unknown as Plane
  const installed = new Map([['album', { key: 'copper-sun' } as PlaneEntry]])
  const tops = new Map<string, PinnedTop>([
    [
      'album',
      {
        key: 'copper-top',
        resolution: 3,
        width: 440,
        appearance: 'dark',
        text: '17px',
        stale: false,
        window: { top: 0, bottom: 1498, viewport: 956 },
      },
    ],
  ])
  const layers = backdropLayers([plane], installed, 3, pinned ? tops : undefined)
  // At -160 the toolbar lies above the orange first row. The shader must use the
  // scrollport's black background; clamp-to-edge would stretch that orange row.
  const top = planeCompositeUniforms([132, 132], 3, layers[0], [20, 60, 44, 44])
  expect(top[5] + top[14]).toBe(-100)
  expect(top[15] & 1).toBe(1)
  expect(top.slice(53, 56)).toEqual([0, 0, 0])
  // The same policy covers the real bottom, including a moving window over a pinned top.
  const bottom = planeCompositeUniforms([132, 132], 3, layers.at(-1)!, [20, 880, 44, 44])
  expect(bottom[15] & 2).toBe(2)
})

describe('capture bounded by the glass over a screen', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** A screen that does not scroll, with glass at rows 100..160 and a tab bar from row 700. */
  const glassOver = (nodes: readonly MirrorNode[]) => {
    vi.stubGlobal('document', {
      documentElement: { hasAttribute: () => false, getAttribute: () => null },
    })
    Object.assign(host, { scrollTop: 0, scrollHeight: 800, clientHeight: 800 })
    vi.mocked(measureProductionSource).mockResolvedValue({
      top: 0,
      left: 0,
      layout: { nodes, contentHeight: 800, width: 400, measuredAt: 0, screen: 'root' },
    })
    return measurePlane(
      host,
      { page: [0, 0, 0], resolution: 2, appearance: 'dark' },
      () => 'plane',
      false,
      () => ({
        grow: false,
        velocity: 0,
        demand: {
          rects: [
            [10, 100, 60, 60],
            [0, 700, 400, 100],
          ],
          covered: false,
          damaged: true,
        },
      }),
    )
  }
  const away: MirrorNode = { ...backdrop, id: 'away', y: 400 }

  it('measures and captures only the rows under glass; content away from it is no change', async () => {
    const plane = await glassOver([backdrop, away])
    expect(plane?.bands).toEqual([
      { top: 76, bottom: 184 },
      { top: 676, bottom: 800 },
    ])
    expect(vi.mocked(measureProductionSource).mock.calls.at(-1)?.[3]).toMatchObject({
      bands: plane?.bands,
    })
    expect(plane?.measured.layout.nodes.map(node => node.id)).toEqual(['backdrop'])
    const changed = await glassOver([backdrop, { ...away, text: 'Changed away from glass' }])
    expect(changed?.signature).toBe(plane?.signature)
  })

  it('ignores retained landscape samples outside a portrait plane with an open clip', async () => {
    const captured = (await glassOver([backdrop]))!
    const portrait: Plane = {
      ...captured,
      origin: { x: 0, y: 0 },
      width: 390,
      clip: [-100000, -100000, 200000, 200000],
    }
    expect(uncoveredCapturePlane([portrait], [[568, 380, 272, 196]], 2)).toBeUndefined()
    expect(uncoveredCapturePlane([portrait], [[389, 380, 272, 196]], 2)).toBe(portrait.id)
  })

  it('captures held sheet content in its resting frame before revealing it', async () => {
    vi.stubGlobal('document', {
      documentElement: { hasAttribute: () => false, getAttribute: () => null },
    })
    const surface = {}
    const layer = {
      contains: () => true,
      closest: () => ({ getAttribute: () => 'sheet' }),
    }
    const sheetContent = {
      scrollTop: 0,
      scrollHeight: 800,
      clientHeight: 800,
      closest: () => layer,
      parentElement: { closest: () => surface },
      getBoundingClientRect: () => ({
        x: 0,
        y: 957,
        left: 0,
        top: 957,
        right: 400,
        bottom: 1757,
        width: 400,
        height: 800,
      }),
    } as unknown as HTMLElement
    vi.stubGlobal('getComputedStyle', () => ({ transform: 'matrix(1, 0, 0, 1, 0, 900)' }))
    vi.stubGlobal(
      'DOMMatrixReadOnly',
      class {
        e = 0
        f = 900
      },
    )
    vi.mocked(measureProductionSource).mockResolvedValue({
      top: 0,
      left: 0,
      layout: { nodes: [backdrop], contentHeight: 800, width: 400, measuredAt: 0, screen: 'root' },
    })
    // One resting toolbar and an unrelated offscreen region. Sampling the
    // offscreen host chooses only the latter's rows and cannot reveal the sheet.
    const samples = [
      [10, 157, 60, 60],
      [10, 1357, 60, 60],
    ] as const
    const plane = await measurePlane(
      sheetContent,
      { page: [0, 0, 0], resolution: 2, appearance: 'dark' },
      () => 'developer-menu',
      false,
      () => ({
        grow: false,
        velocity: 0,
        demand: { rects: samples, covered: false, damaged: true },
      }),
    )
    expect(uncoveredCapturePlane([plane!], samples, 2)).toBeUndefined()
  })

  it('refuses a sample outside the captured rows, but not beyond the end of the content', () => {
    const layer = {
      origin: { y: 0 },
      scroll: { y: 0 },
      height: 800,
      clip: [0, 0, 400, 800] as const,
      rows: [
        { top: 76, bottom: 184 },
        { top: 676, bottom: 800 },
      ],
    }
    expect(uncoveredRows([0, 100, 60, 60], layer)).toBeUndefined()
    expect(uncoveredRows([0, 700, 400, 300], layer)).toBeUndefined()
    expect(uncoveredRows([0, 300, 60, 60], layer)).toEqual({ top: 300, bottom: 360 })
  })
})

describe('material context readback', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads back only where the tab glyphs and the trigger sample a screen that does not scroll', () => {
    const reads: number[][] = []
    const context = {
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      drawImage: vi.fn(),
      getImageData: (x: number, y: number, width: number, height: number) => {
        reads.push([x, y, width, height])
        return { data: new Uint8ClampedArray(width * height * 4), width, height }
      },
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
    } as unknown as HTMLCanvasElement
    Object.assign(context, { canvas })
    const spec = (id: string, frameX: number, frameY: number, frameWidth: number) =>
      ({ id, frameX, frameY, frameWidth, frameHeight: 50 }) as SurfaceRenderSpec
    const specs = [spec('dock', 20, 700, 360), spec('right', 0, 40, 44)]
    const plane = { id: 'plane', host, origin: { x: 0, y: 0 }, height: 800 } as Plane
    const { context: material } = composeMaterialContext(
      canvas,
      [plane],
      new Map(),
      plane,
      { width: 400, height: 800 } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 2 },
      materialContextAreas(specs, { scrollHeight: 800, clientHeight: 800 }, 800),
    )
    const pixels = reads.reduce((sum, [, , width, height]) => sum + width * height, 0)
    expect(pixels).toBeLessThan(400 * 800 * 0.25)
    expect(material.sample(200, 725, TAB_CONTEXT_RADIUS)).toBeDefined()
    expect(reads).toHaveLength(2)
    // A sample nowhere it was expected reads its own disc, never answers from nothing.
    expect(material.sample(200, 400, 10)).toBeDefined()
    expect(reads).toHaveLength(3)
  })

  it('composes CPU material context directly from full-res bands at DPR 2 and DPR 3 without touching contextCanvas', async () => {
    const { composeBandsArea } = await import('./productionPlanes.ts')
    const { peekSourcePixels, prepared, pixelImage } =
      await import('../../../../glass/dist/webgpu/preparedSourcePixels.js')
    // Verify peekSourcePixels does not consume one-use prepared bytes.
    const probeImg = pixelImage(1, 1)
    const staged = new Uint8Array([10, 20, 30, 255])
    prepared.set(probeImg, staged)
    expect(peekSourcePixels(probeImg)).toBe(staged)
    expect(prepared.get(probeImg)).toBe(staged)

    // DPR 3 exact 3x3 box-filter across kept-tile seam (512 rows, 512 % 3 = 2):
    // Tile 0 holds rows [0..512), Tile 1 holds rows [512..600). Row 170 spans device rows 510, 511, 512!
    const w = 10
    const res = 3
    const pw = w * res
    const b0 = new Uint8ClampedArray(pw * 512 * 4)
    const b1 = new Uint8ClampedArray(pw * 88 * 4)
    // Fill rows 510 and 511 with (30, 60, 90, 255) and row 512 with (120, 150, 180, 255).
    for (let r = 510; r < 512; r++) {
      for (let x = 0; x < pw; x++) {
        const at = (r * pw + x) * 4
        b0[at] = 30
        b0[at + 1] = 60
        b0[at + 2] = 90
        b0[at + 3] = 255
      }
    }
    for (let x = 0; x < pw; x++) {
      const at = x * 4
      b1[at] = 120
      b1[at + 1] = 150
      b1[at + 2] = 180
      b1[at + 3] = 255
    }
    // Exact average of 2 rows of (30,60,90) + 1 row of (120,150,180) = (60, 90, 120).
    const composed = composeBandsArea(
      [0, 170, 10, 1],
      10,
      200,
      0,
      [0, 0, 0],
      [
        {
          bands: [
            { row: 0, rows: 512, bytes: b0 },
            { row: 512, rows: 88, bytes: b1 },
          ],
          pixelWidth: pw,
          pixelHeight: 600,
          resolution: res,
          ox: 0,
          oy: 0,
          fill: [0, 0, 0, 1],
        },
      ],
      0.5,
    )!
    // With overlayAlpha = 0.5, (60, 90, 120) * 0.5 = (30, 45, 60).
    expect([composed.data[0], composed.data[1], composed.data[2], composed.data[3]]).toEqual([
      30, 45, 60, 255,
    ])

    // Full composeMaterialContext with CPU bands is row-lazy (0 eager bytes/rows) and never touches contextCanvas.
    const { activeCpuCompositionOwner, commitMaterialContext, releaseCpuMaterialComposition } =
      await import('./productionPlanes.ts')
    const { glassProfile } = await import('./profile.ts')
    const getContext = vi.fn()
    const cpuCanvas = { width: 0, height: 0, getContext } as unknown as HTMLCanvasElement
    const cpuPlane = {
      id: 'cpu-plane',
      host,
      origin: { x: 0, y: 0 },
      clip: [0, 0, 10, 200] as const,
      fill: [0, 0, 0, 1] as const,
      width: 10,
      height: 200,
    } as Plane
    const cpuMap = new Map([
      [
        'cpu-plane',
        {
          scale: 3,
          bands: [
            { row: 0, rows: 512, bytes: b0 },
            { row: 512, rows: 88, bytes: b1 },
          ],
          width: pw,
          height: 600,
          fill: [0, 0, 0, 1] as const,
        },
      ],
    ])
    const firstComposed = composeMaterialContext(
      cpuCanvas,
      [cpuPlane],
      cpuMap,
      cpuPlane,
      { width: 10, height: 200 } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 3 },
      [[0, 0, 10, 200]],
    )
    expect(getContext).not.toHaveBeenCalled()
    expect(firstComposed.bytes).toBe(0)
    const lazyMeta = firstComposed.context as unknown as { composedRows: number }
    expect(lazyMeta.composedRows).toBe(0)
    // Before commit, the context uses its local pending backing and has not replaced the active slot.
    expect(activeCpuCompositionOwner()).toBeUndefined()
    expect(firstComposed.context.sample(5, 170.5, 0.5)?.rgb.map(c => Math.round(c * 255))).toEqual([
      60, 90, 120,
    ])
    // Only the single sampled row (170) was composed out of the 200-row plane.
    expect(lazyMeta.composedRows).toBe(1)
    commitMaterialContext(firstComposed.context)
    const firstOwner = activeCpuCompositionOwner()
    expect(firstOwner?.owner).toBe(cpuCanvas)

    // An uncommitted prepare that is later dropped never disturbs the committed slot: the
    // committed context can still sample brand-new rows cleanly.
    const droppedComposed = composeMaterialContext(
      cpuCanvas,
      [cpuPlane],
      cpuMap,
      cpuPlane,
      { width: 10, height: 200 } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 3 },
      [[0, 0, 10, 200]],
    )
    expect(
      droppedComposed.context.sample(5, 170.5, 0.5)?.rgb.map(c => Math.round(c * 255)),
    ).toEqual([60, 90, 120])
    expect(activeCpuCompositionOwner()?.composition).toBe(firstOwner!.composition)
    expect(firstComposed.context.sample(5, 171.5, 0.5)?.rgb).toEqual([0, 0, 0])
    expect(lazyMeta.composedRows).toBe(2)

    // Once a newer composition commits, it replaces the active slot (releasing the first layers).
    // Already-cached rows of the superseded context remain readable; unsampled rows return
    // undefined and trace `material-context-stale` instead of throwing.
    const secondComposed = composeMaterialContext(
      cpuCanvas,
      [cpuPlane],
      cpuMap,
      cpuPlane,
      { width: 10, height: 200 } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 3 },
      [[0, 0, 10, 200]],
    )
    commitMaterialContext(secondComposed.context)
    expect(activeCpuCompositionOwner()?.composition).toBeGreaterThan(firstOwner!.composition)
    expect(firstComposed.context.sample(5, 170.5, 0.5)?.rgb.map(c => Math.round(c * 255))).toEqual([
      60, 90, 120,
    ])
    const profileBefore = glassProfile().events.length
    expect(firstComposed.context.sample(5, 10.5, 0.5)).toBeUndefined()
    expect(
      glassProfile()
        .events.slice(profileBefore)
        .some(event => event.stage === 'material-context-stale'),
    ).toBe(true)
    expect(secondComposed.context.sample(5, 170.5, 0.5)?.rgb.map(c => Math.round(c * 255))).toEqual(
      [60, 90, 120],
    )
    releaseCpuMaterialComposition(cpuCanvas)
    expect(activeCpuCompositionOwner()).toBeUndefined()
    // After teardown releases the slot, unsampled rows on the released context also return undefined.
    expect(secondComposed.context.sample(5, 10.5, 0.5)).toBeUndefined()
  })

  it('handles a last band ending partway through a DPR output row and fractional box-filter coordinates', async () => {
    const { composeBandsArea } = await import('./productionPlanes.ts')
    // Band covers [0, 512) at DPR 3 (width 4 pt -> 12 px). Output row 170 needs device rows
    // 510, 511 (in band: 90, 120, 150) and 512 (past last band -> layer fill 0, 30, 60).
    // Exact box average: (2 * [90,120,150] + 1 * [0,30,60]) / 3 = [60, 90, 120].
    const pw = 12
    const band = new Uint8ClampedArray(pw * 512 * 4)
    for (let r = 510; r < 512; r++) {
      for (let x = 0; x < pw; x++) {
        const at = (r * pw + x) * 4
        band[at] = 90
        band[at + 1] = 120
        band[at + 2] = 150
        band[at + 3] = 255
      }
    }
    const partial = composeBandsArea(
      [0, 170, 4, 1],
      4,
      172,
      0,
      [0, 0, 0],
      [
        {
          bands: [{ row: 0, rows: 512, bytes: band }],
          pixelWidth: pw,
          pixelHeight: 516,
          resolution: 3,
          ox: 0,
          oy: 0,
          fill: [0, 30 / 255, 60 / 255, 1],
        },
      ],
    )!
    expect([partial.data[0], partial.data[1], partial.data[2], partial.data[3]]).toEqual([
      60, 90, 120, 255,
    ])

    // Fractional origin (ox = 0.5, oy = 0.5) over page fill (0, 0, 0): pixel (0, 0) overlaps
    // 1/4 of a solid (200, 100, 40) layer -> (50, 25, 10).
    const solid = new Uint8ClampedArray(4 * 4 * 4)
    for (let i = 0; i < solid.length; i += 4) {
      solid[i] = 200
      solid[i + 1] = 100
      solid[i + 2] = 40
      solid[i + 3] = 255
    }
    const frac = composeBandsArea(
      [0, 0, 2, 2],
      2,
      2,
      0,
      [0, 0, 0],
      [
        {
          bands: [{ row: 0, rows: 4, bytes: solid }],
          pixelWidth: 4,
          pixelHeight: 4,
          resolution: 2,
          ox: 0.5,
          oy: 0.5,
          fill: [0, 0, 0, 1],
        },
      ],
    )!
    expect([frac.data[0], frac.data[1], frac.data[2], frac.data[3]]).toEqual([50, 25, 10, 255])
  })

  it('composes narrow per-area trigger rows, tracks memoryBytes, and emits material-rows timing', async () => {
    const { commitMaterialContext, flushMaterialRowTiming, releaseCpuMaterialComposition } =
      await import('./productionPlanes.ts')
    const { glassProfile } = await import('./profile.ts')
    const { setLagTrace } = await import('./lagTrace.ts')
    const host = { scrollTop: 0, scrollLeft: 0 } as HTMLElement
    const canvas = { width: 0, height: 0, getContext: vi.fn() } as unknown as HTMLCanvasElement
    const res = 2
    const w = 440
    const h = 400
    const pw = w * res
    const ph = h * res
    const bytes = new Uint8ClampedArray(pw * ph * 4)
    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        const at = (y * pw + x) * 4
        bytes[at] = (x + y) & 255
        bytes[at + 1] = (x * 3 + y) & 255
        bytes[at + 2] = (y * 5) & 255
        bytes[at + 3] = 255
      }
    }
    const plane = {
      id: 'screen',
      host,
      origin: { x: 0, y: 0 },
      clip: [0, 0, w, h] as const,
      fill: [0, 0, 0, 1] as const,
      width: w,
      height: h,
    } as Plane
    const planeCanvases = new Map([
      [
        'screen',
        {
          scale: res,
          bands: [{ row: 0, rows: ph, bytes }],
          width: pw,
          height: ph,
          fill: [0, 0, 0, 1] as const,
        },
      ],
    ])
    // Dock area (width 402) listed before narrow trigger area (width 104), matching materialContextAreas().
    const dockArea = [19, 0, 402, h] as const
    const triggerArea = [308, 0, 104, h] as const
    const composed = composeMaterialContext(
      canvas,
      [plane],
      planeCanvases,
      plane,
      { width: w, height: h } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: res },
      [dockArea, triggerArea],
    )
    commitMaterialContext(composed.context)
    const meta = composed.context as unknown as {
      composedRows: number
      composedPixels: number
      memoryBytes: number
    }
    setLagTrace(true)
    try {
      const before = glassProfile().events.length
      // Sample inside the trigger disc (centerX = 360, radius = 52 -> [308, 412]).
      const sample = composed.context.sample(360, 120, 52, 0, h)
      expect(sample).toBeDefined()
      flushMaterialRowTiming(composed.context, 'scroll-trigger')
      // Must pick the narrow 104-col trigger part, not the 402-col dock part.
      expect(meta.composedRows).toBeGreaterThan(0)
      expect(meta.composedPixels).toBe(meta.composedRows * 104)
      expect(meta.memoryBytes).toBe(meta.composedRows * (104 + 1) * 4 * 8)
      const rowEvent = glassProfile()
        .events.slice(before)
        .find(event => event.stage === 'material-rows')
      expect(rowEvent).toBeDefined()
      expect(JSON.parse(rowEvent!.detail!)).toMatchObject({
        cause: 'scroll-trigger',
        rows: meta.composedRows,
        pixels: meta.composedPixels,
        memoryBytes: meta.memoryBytes,
      })
    } finally {
      setLagTrace(false)
      releaseCpuMaterialComposition(canvas)
    }
  })

  it('matches eager composeBandsArea + RegularMaterialContext bit-for-bit across random multi-layer scenes', async () => {
    const { composeBandsArea, commitMaterialContext, releaseCpuMaterialComposition } =
      await import('./productionPlanes.ts')
    const { RegularMaterialContext } = await import('../regularMaterialContext.ts')
    let seed = 0x51a7f319
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const randInt = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1))

    for (const resolution of [1, 2, 3]) {
      const width = 48
      const height = 40
      const hostA = { scrollTop: 0, scrollLeft: 0 } as HTMLElement
      const hostB = { scrollTop: 0, scrollLeft: 0 } as HTMLElement
      const pwA = width * resolution
      const phA = height * resolution
      const makeBands = (pw: number, ph: number, splitAt: number) => {
        const makeBuf = (rows: number) => {
          const buf = new Uint8ClampedArray(pw * rows * 4)
          for (let i = 0; i < buf.length; i += 4) {
            buf[i] = randInt(0, 255)
            buf[i + 1] = randInt(0, 255)
            buf[i + 2] = randInt(0, 255)
            buf[i + 3] = rand() < 0.2 ? randInt(40, 220) : 255
          }
          return buf
        }
        return [
          { row: 0, rows: splitAt, bytes: makeBuf(splitAt) },
          { row: splitAt, rows: ph - splitAt, bytes: makeBuf(ph - splitAt) },
        ]
      }
      const bandsA = makeBands(pwA, phA, Math.floor(phA / 2) + 1)
      const wB = 24
      const hB = 20
      const pwB = wB * resolution
      const phB = hB * resolution
      const bandsB = makeBands(pwB, phB, Math.floor(phB / 2))

      const planeA = {
        id: 'base',
        host: hostA,
        origin: { x: 0, y: 0 },
        clip: [0, 0, width, height] as const,
        fill: [0.1, 0.2, 0.3, 1] as const,
        width,
        height,
      } as Plane
      const planeB = {
        id: 'card',
        host: hostB,
        origin: { x: 7.25, y: 5.75 },
        clip: [9, 7, 20, 16] as const,
        fill: [0.8, 0.4, 0.2, 1] as const,
        width: wB,
        height: hB,
      } as Plane
      const page = [0.12, 0.24, 0.36] as const
      const overlayAlpha = resolution === 2 ? 0.35 : 0
      const areas = [[2, 2, 42, 34] as const, [12, 4, 24, 30] as const]
      const canvas = { width: 0, height: 0, getContext: vi.fn() } as unknown as HTMLCanvasElement
      const planeCanvases = new Map([
        ['base', { scale: resolution, bands: bandsA, width: pwA, height: phA, fill: planeA.fill }],
        ['card', { scale: resolution, bands: bandsB, width: pwB, height: phB, fill: planeB.fill }],
      ])
      const lazy = composeMaterialContext(
        canvas,
        [planeA, planeB],
        planeCanvases,
        planeA,
        { width, height } as RuntimeGeometry,
        { page, resolution },
        areas,
        overlayAlpha,
      )
      commitMaterialContext(lazy.context)
      const eagerImage = composeBandsArea(
        [0, 0, width, height],
        width,
        height,
        0,
        page,
        [
          {
            bands: bandsA,
            pixelWidth: pwA,
            pixelHeight: phA,
            resolution,
            ox: planeA.origin.x,
            oy: planeA.origin.y,
            fill: planeA.fill,
          },
          {
            bands: bandsB,
            pixelWidth: pwB,
            pixelHeight: phB,
            resolution,
            ox: planeB.origin.x,
            oy: planeB.origin.y,
            clip: planeB.clip,
            fill: planeB.fill,
          },
        ],
        overlayAlpha,
      )!
      const eager = new RegularMaterialContext(eagerImage)
      // Full-frame area matches eager RegularMaterialContext bit-for-bit; narrow offset parts
      // match within floating-point prefix-sum associativity (~1e-15).
      const fullLazy = composeMaterialContext(
        canvas,
        [planeA, planeB],
        planeCanvases,
        planeA,
        { width, height } as RuntimeGeometry,
        { page, resolution },
        [[0, 0, width, height]],
        overlayAlpha,
      )
      for (let i = 0; i < 20; i++) {
        const cx = 14 + rand() * 18
        const cy = 8 + rand() * 22
        const r = 2 + rand() * 6
        const gotFull = fullLazy.context.sample(cx, cy, r, 0, height)
        const gotNarrow = lazy.context.sample(cx, cy, r, 0, height)
        const expected = eager.sample(cx, cy, r, 0, height)
        expect(gotFull).toEqual(expected)
        expect(gotNarrow?.count).toBe(expected?.count)
        expect(gotNarrow?.luminance).toBeCloseTo(expected!.luminance, 12)
        expect(gotNarrow?.deviation).toBeCloseTo(expected!.deviation, 12)
        for (let c = 0; c < 3; c++) expect(gotNarrow?.rgb[c]).toBeCloseTo(expected!.rgb[c], 12)
      }
      releaseCpuMaterialComposition(canvas)
    }
  })

  it('clears the lazy CPU slot only when a non-CPU area context commits, never on compose', async () => {
    const { activeCpuCompositionOwner, commitMaterialContext, releaseCpuMaterialComposition } =
      await import('./productionPlanes.ts')
    const host = { scrollTop: 0, scrollLeft: 0 } as HTMLElement
    const ctx2d = {
      fillStyle: '',
      fillRect: vi.fn(),
      save: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      drawImage: vi.fn(),
      restore: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx2d,
    } as unknown as HTMLCanvasElement
    const plane = {
      id: 'p',
      host,
      origin: { x: 0, y: 0 },
      clip: [0, 0, 20, 40] as const,
      fill: [0, 0, 0, 1] as const,
      width: 20,
      height: 40,
    } as Plane
    const bandBytes = new Uint8ClampedArray(20 * 40 * 4).fill(128)
    const lazy = composeMaterialContext(
      canvas,
      [plane],
      new Map([
        ['p', { scale: 1, bands: [{ row: 0, rows: 40, bytes: bandBytes }], width: 20, height: 40 }],
      ]),
      plane,
      { width: 20, height: 40 } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 1 },
      [[0, 0, 20, 40]],
    )
    commitMaterialContext(lazy.context, canvas)
    const committedOwner = activeCpuCompositionOwner()
    expect(committedOwner?.owner).toBe(canvas)

    // Composing a non-CPU area context (e.g. empty/canvas planeCanvases) and dropping it must NOT
    // clear the committed lazy slot.
    const area = composeMaterialContext(
      canvas,
      [plane],
      new Map(),
      plane,
      { width: 20, height: 40 } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 1 },
      [[0, 0, 20, 40]],
    )
    expect(activeCpuCompositionOwner()?.composition).toBe(committedOwner!.composition)
    expect(lazy.context.sample(10, 20, 2)).toBeDefined()

    // Once that area context actually commits, it clears the prior lazy slot for `canvas`.
    commitMaterialContext(area.context, canvas)
    expect(activeCpuCompositionOwner()).toBeUndefined()
    releaseCpuMaterialComposition(canvas)
  })

  it('bounds ad-hoc outside-area parts across scrolling and horizontal drift, and narrows per-tab dock areas', async () => {
    const { commitMaterialContext, releaseCpuMaterialComposition } =
      await import('./productionPlanes.ts')
    const host = { scrollTop: 0, scrollLeft: 0 } as HTMLElement
    const canvas = { width: 0, height: 0, getContext: vi.fn() } as unknown as HTMLCanvasElement
    const w = 440
    const h = 600
    const bytes = new Uint8ClampedArray(w * h * 4).fill(90)
    const plane = {
      id: 'screen',
      host,
      origin: { x: 0, y: 0 },
      clip: [0, 0, w, h] as const,
      fill: [0, 0, 0, 1] as const,
      width: w,
      height: h,
    } as Plane
    const planeCanvases = new Map([
      ['screen', { scale: 1, bands: [{ row: 0, rows: h, bytes }], width: w, height: h }],
    ])
    // Start with a single narrow declared area covering [0..40) so x >= 100 misses all declared areas.
    const lazy = composeMaterialContext(
      canvas,
      [plane],
      planeCanvases,
      plane,
      { width: w, height: h } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 1 },
      [[0, 0, 40, 100]],
    )
    commitMaterialContext(lazy.context, canvas)
    const parts = (lazy.context as unknown as { parts: unknown[] }).parts
    expect(parts).toHaveLength(1)

    // Scrolling through 20 distinct vertical offsets outside declared areas reuses ONE full-height ad-hoc part.
    for (let y = 50; y <= 525; y += 25) {
      expect(lazy.context.sample(200, y, 20, 0, h)).toBeDefined()
    }
    expect(parts).toHaveLength(2)

    // Horizontal drift across 12 distinct X positions is capped at 1 declared + 8 ad-hoc parts.
    for (let i = 0; i < 12; i++) {
      expect(lazy.context.sample(80 + i * 25, 200, 10, 0, h)).toBeDefined()
    }
    expect(parts.length).toBeLessThanOrEqual(9)
    releaseCpuMaterialComposition(canvas)

    // Per-tab dock areas: 4 tabs on a 354-pt dock produce 4 narrow 48-pt strips (192 cols total
    // vs 402 cols full dock width -> >50% fewer composed pixels).
    const dockSpec = {
      id: 'dock',
      frameX: 24,
      frameY: 500,
      frameWidth: 354,
      frameHeight: 62,
    } as SurfaceRenderSpec
    const perTabAreas = materialContextAreas([dockSpec], { scrollHeight: h, clientHeight: h }, h, 4)
    expect(perTabAreas).toHaveLength(4)
    const fullDockAreas = materialContextAreas([dockSpec], { scrollHeight: h, clientHeight: h }, h)
    expect(fullDockAreas).toHaveLength(1)
    const perTabCtx = composeMaterialContext(
      canvas,
      [plane],
      planeCanvases,
      plane,
      { width: w, height: h } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 1 },
      perTabAreas,
    )
    const fullDockCtx = composeMaterialContext(
      canvas,
      [plane],
      planeCanvases,
      plane,
      { width: w, height: h } as RuntimeGeometry,
      { page: [0, 0, 0], resolution: 1 },
      fullDockAreas,
    )
    for (let i = 0; i < 4; i++) {
      const cx = dockSpec.frameX + 10.5 + ((dockSpec.frameWidth - 20) / 4) * (i + 0.5)
      const cy = dockSpec.frameY + dockSpec.frameHeight / 2
      expect(perTabCtx.context.sample(cx, cy, TAB_CONTEXT_RADIUS, 0, h)).toBeDefined()
      expect(fullDockCtx.context.sample(cx, cy, TAB_CONTEXT_RADIUS, 0, h)).toBeDefined()
    }
    const perTabMeta = perTabCtx.context as unknown as {
      composedPixels: number
      memoryBytes: number
    }
    const fullMeta = fullDockCtx.context as unknown as {
      composedPixels: number
      memoryBytes: number
    }
    expect(perTabMeta.composedPixels).toBeLessThan(fullMeta.composedPixels * 0.55)
    expect(perTabMeta.memoryBytes).toBeLessThan(fullMeta.memoryBytes * 0.55)
    releaseCpuMaterialComposition(canvas)
  })
})
