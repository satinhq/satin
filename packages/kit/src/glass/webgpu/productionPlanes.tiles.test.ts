// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MirrorNode } from '../lens/Scene.tsx'
import { measureProductionSource } from './capture.ts'
import { forgetCaptureStamps, markProvisionalTiles } from './captureTiles.ts'
import { forgetCaptureScope } from './captureScope.ts'
import { scanMirrorTree } from '../lens/mirrorExtents.ts'
import { measurePlane, type Plane, type PlaneWindowHint } from './productionPlanes.ts'

// A scrolling plane's capture is kept tile by tile (captureTiles.ts): a scroll measures only the
// tiles it adds, a window that does not move measures nothing, and a change measures the window
// and keeps every tile whose fingerprint it did not change.

vi.mock('./capture.ts', () => ({ measureProductionSource: vi.fn() }))
vi.mock('./backdropLayers.ts', () => ({
  backdropOwner: () => undefined,
  backdropClip: () => [0, 0, 400, 800],
  effectiveBackground: () => [0, 0, 0, 1],
  cssColor: vi.fn(),
  // The fill is opaque black: only that colour paints it.
  paintsFill: (color: string) => color === 'rgb(0, 0, 0)',
}))

const ROW = 40
const CONTENT = 10000
const TILE = 256 // points at resolution 2
let rows: MirrorNode[] = []
/** What the host paints for its own box, scrollport-sized. Rows are plain `div`s too: only the
 * measurer's `hostBox` flag says which nodes are the host's. */
let hostPaint: MirrorNode[] = []
let host: HTMLElement

/** A measurement of the rows that reach the range asked for (each band with the 64 pt margin). */
function measureRows(range?: {
  top: number
  bottom: number
  bands?: readonly { top: number; bottom: number }[]
}) {
  const bands = range ? (range.bands ?? [range]) : [{ top: 0, bottom: CONTENT }]
  // The host's own box is measured where the scrollport is now (CSS: fixed to the scrollport).
  const own = hostPaint.map(node => ({ ...node, y: host.scrollTop }))
  const nodes = [...own, ...rows].filter(row =>
    bands.some(band => row.y + row.height >= band.top - 64 && row.y <= band.bottom + 64),
  )
  return {
    top: 0,
    left: 0,
    layout: { nodes, contentHeight: CONTENT, width: 400, measuredAt: 0, screen: 'root' as const },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  hostPaint = []
  rows = Array.from({ length: CONTENT / ROW }, (_, index) => ({
    id: `row-${index}`,
    sourceElement: 'div',
    kind: 'rect',
    color: '#fff',
    x: 0,
    y: index * ROW,
    width: 400,
    height: ROW - 1,
  }))
  host = document.createElement('div')
  document.body.append(host)
  let scrollTop = 0
  Object.defineProperties(host, {
    scrollHeight: { get: () => CONTENT },
    clientHeight: { get: () => 800 },
    scrollTop: { get: () => scrollTop, set: value => (scrollTop = value) },
    getBoundingClientRect: {
      value: () => ({
        left: 0,
        top: 0,
        right: 400,
        bottom: 800,
        width: 400,
        height: 800,
        x: 0,
        y: 0,
      }),
    },
  })
  vi.mocked(measureProductionSource).mockImplementation(async (_host, _moving, _capture, range) =>
    measureRows(range),
  )
})
afterEach(() => {
  forgetCaptureStamps()
  host.remove()
})

const frame = { page: [0, 0, 0] as const, resolution: 2, appearance: 'light' as const }
const capture = (hint: PlaneWindowHint) =>
  measurePlane(
    host,
    frame,
    () => 'list',
    false,
    () => hint,
  ) as Promise<Plane>
/** What the runtime's window hint holds once `plane` is installed (production.ts windowHint). */
const installed = (plane: Plane, velocity: number): PlaneWindowHint => ({
  current: plane.window,
  grow: false,
  velocity,
  tiles: plane.tiles,
})

it('a scroll measures only the tiles the window adds, and keeps the others unmeasured', async () => {
  const first = await capture({ grow: true, velocity: 0 })
  expect(first.window).toMatchObject({ top: 0, bottom: 16 * TILE })
  expect(first.tiles?.kept).toEqual([])

  // Within the window's lead: the same capture, and nothing is measured again.
  host.scrollTop = 1800
  vi.mocked(measureProductionSource).mockClear()
  const kept = await capture(installed(first, 1000))
  expect(measureProductionSource).not.toHaveBeenCalled()
  expect(kept.signature).toBe(first.signature)

  // Past it at 3,000 pt/s (still covered, inside the lead): the window moves TILES_PER_CAPTURE
  // tiles towards its target, and only they are measured.
  host.scrollTop = 3000
  const moved = await capture(installed(first, 3000))
  expect(moved.window).toMatchObject({ top: 3 * TILE, bottom: 19 * TILE })
  expect(vi.mocked(measureProductionSource).mock.calls.at(-1)?.[3]).toEqual({
    top: 16 * TILE,
    bottom: 19 * TILE,
    bands: [{ top: 16 * TILE, bottom: 19 * TILE }],
  })
  expect(moved.tiles?.kept).toEqual(Array.from({ length: 13 }, (_, index) => 3 + index))
  expect(moved.tiles?.measured).toBe(false)
  // The kept tiles carry the fingerprints they were measured with.
  expect(moved.tiles?.fingerprints.slice(0, 13)).toEqual(first.tiles?.fingerprints.slice(3))
})

it('a change measures the window and draws again only the tiles it changed', async () => {
  const first = await capture({ grow: true, velocity: 0 })
  // A row's paint changes (a streamed message, a row expanding): the subtree's revision moves.
  rows[29] = { ...rows[29], color: '#f00' }
  host.append(document.createElement('span'))
  await Promise.resolve()
  const changed = await capture(installed(first, 0))
  expect(vi.mocked(measureProductionSource).mock.calls.at(-1)?.[3]).toEqual(first.window)
  // Row 29 spans 1160..1199 pt: tile 4 (1024..1280), and no other tile within the paint margin.
  const all = Array.from({ length: 16 }, (_, index) => index)
  expect(changed.tiles?.kept).toEqual(all.filter(index => index !== 4))
  expect(changed.signature).not.toBe(first.signature)
})

it('a damaged plane whose fingerprints did not change draws every tile again', async () => {
  // Damage no measured node shows (decoded image pixels): nothing tells which tile changed.
  const first = await capture({ grow: true, velocity: 0 })
  const damaged = await capture({ ...installed(first, 0), damaged: true })
  expect(damaged.tiles?.kept).toEqual([])
})

it('the audit hook measures kept tiles again and reports one that changed unmeasured', async () => {
  const hook = { scans: 0, mismatches: [] as string[] }
  ;(globalThis as { __SATIN_MIRROR_AUDIT__?: unknown }).__SATIN_MIRROR_AUDIT__ = hook
  try {
    const first = await capture({ grow: true, velocity: 0 })
    // A change the stamp cannot see (a CSSOM rule edit): the audit catches the stale tile.
    rows[2] = { ...rows[2], color: '#0f0' }
    host.scrollTop = 1800
    await capture(installed(first, 1000))
    expect(hook.mismatches).toEqual(['DIV: kept tile 0 changed unmeasured'])
  } finally {
    delete (globalThis as { __SATIN_MIRROR_AUDIT__?: unknown }).__SATIN_MIRROR_AUDIT__
  }
})

const scrollportBox = {
  sourceElement: 'div',
  hostBox: true,
  x: 0,
  y: 0,
  width: 400,
  height: 800,
  clips: [],
}

it('a scroll host that paints only the fill for its own box keeps its tiles unmeasured', async () => {
  hostPaint = [{ ...scrollportBox, id: 'background-0', kind: 'rect', color: 'rgb(0, 0, 0)' }]
  const first = await capture({ grow: true, velocity: 0 })
  host.scrollTop = 1800
  vi.mocked(measureProductionSource).mockClear()
  await capture(installed(first, 1000))
  expect(measureProductionSource).not.toHaveBeenCalled()
})

it('a scroll host with a background image fixed to its scrollport is measured at every scroll', async () => {
  // Its colour paints the fill, but its gradient lies wherever the list has scrolled to: kept
  // tiles would scroll the gradient away with the rows, or leave a stripe of it behind.
  hostPaint = [
    { ...scrollportBox, id: 'background-0', kind: 'rect', color: 'rgb(0, 0, 0)' },
    {
      ...scrollportBox,
      id: 'background-image-1',
      kind: 'background',
      color: 'transparent',
      background: {
        image: 'linear-gradient(red, blue)',
        size: 'auto',
        position: '0% 0%',
        repeat: 'repeat',
      },
    } as MirrorNode,
  ]
  const first = await capture({ grow: true, velocity: 0 })
  host.scrollTop = 1800
  vi.mocked(measureProductionSource).mockClear()
  const scrolled = await capture(installed(first, 1000))
  expect(vi.mocked(measureProductionSource).mock.calls.at(-1)?.[3]).toEqual(first.window)
  // The gradient left tiles 0..3 (0..800 pt) and reached tiles 6..10 (1,800..2,600 pt), each
  // with the 64 pt margin.
  const redrawn = Array.from({ length: 16 }, (_, index) => index).filter(
    index => !scrolled.tiles!.kept.includes(index),
  )
  expect(redrawn).toEqual([0, 1, 2, 3, 6, 7, 8, 9, 10])
})

it('a photo drawn without its pixels is drawn again beside an edit in another tile', async () => {
  rows[20] = { ...rows[20], kind: 'image', imageSource: 'photo.jpg' }
  const first = await capture({ grow: true, velocity: 0 })
  // The raster left the photo out (row 20, 800..839 pt: tile 3, and tile 2 within the margin).
  const tiles = {
    ...first.tiles!,
    fingerprints: markProvisionalTiles(
      first.tiles!,
      first.measured.layout.nodes,
      new Set(['photo.jpg']),
      first.tiles!.rows.map((_, index) => index),
      2,
    ),
  }
  // A message in row 60 (2,400..2,439 pt: tile 9) is edited in the same preparation.
  rows[60] = { ...rows[60], color: '#f00' }
  host.append(document.createElement('span'))
  await Promise.resolve()
  const next = await capture({ ...installed(first, 0), tiles, damaged: true })
  const redrawn = Array.from({ length: 16 }, (_, index) => index).filter(
    index => !next.tiles!.kept.includes(index),
  )
  expect(redrawn).toEqual([2, 3, 9])
})

it('a font load draws every tile again, even beside an edit in another tile', async () => {
  const first = await capture({ grow: true, velocity: 0, fonts: 0 })
  rows[60] = { ...rows[60], color: '#f00' }
  host.append(document.createElement('span'))
  await Promise.resolve()
  // Glyphs change without moving a box: which tiles they touch is not known.
  const next = await capture({ ...installed(first, 0), fonts: 1, damaged: true })
  expect(next.tiles!.kept).toEqual([])
  expect(next.signature).not.toBe(first.signature)
})

it('a photo the plane gives up on draws its tile again, and only that tile', async () => {
  rows[20] = { ...rows[20], kind: 'image', imageSource: 'photo.jpg' }
  const first = await capture({ grow: true, velocity: 0 })
  host.append(document.createElement('span'))
  await Promise.resolve()
  const next = await capture({ ...installed(first, 0), unavailable: new Set(['photo.jpg']) })
  const redrawn = Array.from({ length: 16 }, (_, index) => index).filter(
    index => !next.tiles!.kept.includes(index),
  )
  expect(redrawn).toEqual([2, 3])
})

it('a row inserted above a tile draws every tile from the insertion down, and keeps those above', async () => {
  const first = await capture({ grow: true, velocity: 0 })
  // A 44 pt row inserted at 600 pt (tile 2): every row below it moves down.
  rows = [
    ...rows.filter(row => row.y < 600),
    { ...rows[0], id: 'inserted', y: 600, height: 43 },
    ...rows.filter(row => row.y >= 600).map(row => ({ ...row, y: row.y + 44 })),
  ]
  host.append(document.createElement('span'))
  await Promise.resolve()
  const next = await capture(installed(first, 0))
  expect(next.tiles!.kept).toEqual([0, 1])
})

describe('a window move after a pointer press', () => {
  /** Where the pressed row's box is now (content y); a transform can move it. */
  let pressedTop = 1000
  /** A row element at content y 1000 (tiles 3 and 4) whose :active a style reads, as measured. */
  const pressable = () => {
    pressedTop = 1000
    const style = document.createElement('style')
    style.textContent = '.pressable:active { background: red }'
    document.head.append(style)
    const row = document.createElement('div')
    row.className = 'pressable'
    Object.defineProperty(row, 'getBoundingClientRect', {
      value: () => {
        const top = pressedTop - host.scrollTop
        return { x: 0, y: top, left: 0, top, right: 400, bottom: top + 39, width: 400, height: 39 }
      },
    })
    host.append(row)
    return row
  }
  afterEach(() => {
    for (const style of document.head.querySelectorAll('style')) style.remove()
    forgetCaptureScope()
  })

  it("measures the new tiles and the pressed row's, and keeps the others unmeasured", async () => {
    const row = pressable()
    const first = await capture({ grow: true, velocity: 0 })
    // The extents the real measurer records as it walks the window.
    scanMirrorTree(host, { top: -1e6, bottom: 1e6 }, false, () => {})
    row.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    row.dispatchEvent(new Event('pointercancel', { bubbles: true }))
    host.scrollTop = 3000
    vi.mocked(measureProductionSource).mockClear()
    const next = await capture(installed(first, 1000))
    expect(measureProductionSource).toHaveBeenCalledTimes(1)
    const range = vi.mocked(measureProductionSource).mock.calls[0][3]!
    // The pressed row's tiles (3, 4) and the three the window adds (16 to 18).
    expect(range.bands).toEqual([
      { top: 3 * TILE, bottom: 5 * TILE },
      { top: 16 * TILE, bottom: 19 * TILE },
    ])
    // Its style did not change what it draws: its tiles are kept too.
    expect(next.tiles!.kept).toEqual(Array.from({ length: 13 }, (_, index) => 3 + index))
  })

  it("draws the pressed row's tiles again when its style changed what they show", async () => {
    const row = pressable()
    const first = await capture({ grow: true, velocity: 0 })
    scanMirrorTree(host, { top: -1e6, bottom: 1e6 }, false, () => {})
    row.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    // `:active` paints the row (y 1000) red.
    rows[25] = { ...rows[25], color: '#f00' }
    host.scrollTop = 3000
    const next = await capture(installed(first, 1000))
    expect(next.tiles!.kept).toEqual(Array.from({ length: 11 }, (_, index) => 5 + index))
  })

  it("measures the whole window when the pressed row's change moves the rows below it", async () => {
    const row = pressable()
    const first = await capture({ grow: true, velocity: 0 })
    scanMirrorTree(host, { top: -1e6, bottom: 1e6 }, false, () => {})
    row.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    // `:active` adds a margin below the row: it keeps its size, the rows below move 10 pt.
    rows = rows.map((node, index) => (index > 25 ? { ...node, y: node.y + 10 } : node))
    host.scrollTop = 3000
    vi.mocked(measureProductionSource).mockClear()
    const next = await capture(installed(first, 1000))
    const ranges = vi.mocked(measureProductionSource).mock.calls.map(call => call[3]!)
    // The damaged tiles first, then, seeing other rows moved, the whole window.
    expect(ranges).toHaveLength(2)
    expect(ranges[1].bands).toBeUndefined()
    expect(ranges[1]).toMatchObject({ top: 3 * TILE, bottom: 19 * TILE })
    // Every tile from the moved rows down is drawn again (tile 3's margin reaches the first one).
    expect(next.tiles!.kept).toEqual([])
  })

  it('measures where a pressed row was and where a transform moved it', async () => {
    const row = pressable()
    const first = await capture({ grow: true, velocity: 0 })
    scanMirrorTree(host, { top: -1e6, bottom: 1e6 }, false, () => {})
    row.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    // `:active` translates the row 300 pt down (its box keeps its size).
    pressedTop = 1300
    rows[25] = { ...rows[25], y: 1300 }
    host.scrollTop = 3000
    vi.mocked(measureProductionSource).mockClear()
    await capture(installed(first, 1000))
    const range = vi.mocked(measureProductionSource).mock.calls[0][3]!
    // Tiles 3 and 4 (where it was) and 4 and 5 (where it is), and the three new ones.
    expect(range.bands).toEqual([
      { top: 3 * TILE, bottom: 6 * TILE },
      { top: 16 * TILE, bottom: 19 * TILE },
    ])
  })
})
