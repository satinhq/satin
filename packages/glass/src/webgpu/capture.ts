import type { GlassCanvas } from '../rendererContract.ts'
import { releaseCaptureCanvas } from './captureRelease.ts'
import { CAPTURE_CONTEXT } from './captureContext.ts'
import { captureRegionForeground } from './foreground.ts'
import { tabInkBand } from './tabGlyphInk.ts'
import type { MirrorNode } from '../lens/mirrorTypes.ts'
import type { MeasuredSource } from './measuredSource.ts'
import { captureArtwork } from './captureArtwork.ts'
import type { SurfaceRenderSpec } from '../renderSpecs.ts'
import { SupersededImage } from '../supersededImage.ts'
import { decodedGlassImage } from './decodedImage.ts'
import { glassNow, glassTiming } from './profile.ts'
import { drawBackgroundLayers } from './backgroundLayers.ts'
import { reportGlassError } from '../errors.ts'
import { texelCount } from '../captureWindow.ts'
import type { SourceBand } from './preparedSourcePixels.ts'
export type { MeasuredSource } from './measuredSource.ts'
/** Every input of `rasterProductionSourceTiles`. Equal keys produce identical pixels. */
export function productionSourceKey(
  { layout, top, left }: MeasuredSource,
  width: number,
  height: number,
  resolution: number,
  dark: boolean,
) {
  return JSON.stringify([
    width,
    height,
    resolution,
    dark,
    top,
    left,
    layout.contentHeight,
    layout.nodes,
  ])
}
export const productionSourceHeight = ({ layout, top }: MeasuredSource, height: number) =>
  Math.max(height, layout.contentHeight + top)
type ImageKey = string | Promise<HTMLImageElement | undefined>
const imageUrl = (node: MirrorNode) =>
  node.kind === 'icon' && node.icon
    ? 'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(captureArtwork().icon(node.icon).replace('<svg ', '<svg fill="#ffffff" '))
    : node.kind === 'image'
      ? (node.imageReady ?? node.imageSource)
      : undefined
/** Keep capture diagnostics attached to the DOM element even after measurement. */
function captureFailure(node: MirrorNode, reason: string, cause: unknown, fallback = false) {
  const detail = cause instanceof Error ? cause.message : String(cause)
  const url = node.imageSource?.split(/[?#]/, 1)[0]
  const source = url
    ? ` src=${(url.startsWith('data:') ? url.split(',', 1)[0] : url).slice(0, 200)}`
    : ''
  const element = node.sourceElement ? `${node.sourceElement} (${node.id})` : node.id
  const error = new Error(`${element}${source}: ${detail}`)
  reportGlassError('presentation', error, 'backdrop capture', reason, { fallback })
  return error
}
/** How long a capture waits for page artwork that is still loading. Bundled artwork decodes well
 * inside it; an image that has not arrived by then is captured as its box (its backdrop material),
 * and its load or error event recaptures the source. An image server that never answers must not
 * hold a capture, and with it a tab switch or the first glass frame, until the network gives up. */
export const PENDING_IMAGE_WAIT_MS = 100
const pendingImage = Symbol('pending image')
/** Decode every icon and image first (shared decode cache), so each raster is one synchronous pass. */
const reportedPhotoFailures = new Set<ImageKey>()
async function decodeIcons(
  measured: readonly MeasuredSource[],
  unavailable: ReadonlySet<string> = new Set(),
  visibleRows?: readonly { top: number; bottom: number }[],
) {
  const icons = new Map<ImageKey, HTMLImageElement>()
  const urls = new Map<ImageKey, MirrorNode[]>()
  for (const { layout, top } of measured) {
    for (const node of layout.nodes) {
      if (node.regionId || (node.kind === 'image' && unavailable.has(node.imageSource ?? '')))
        continue
      if (
        visibleRows &&
        visibleRows.every(
          band => node.y + top + node.height < band.top - 64 || node.y + top > band.bottom + 64,
        )
      )
        continue
      const url = imageUrl(node)
      if (!url) continue
      const instances = urls.get(url) ?? []
      instances.push(node)
      urls.set(url, instances)
    }
  }
  await Promise.all(
    [...urls].map(async ([url, nodes]) => {
      try {
        const ready = typeof url === 'string' ? decodedGlassImage(url) : url
        // Page artwork can fail offline or be corrupt. Its CSS background has
        // already been measured in paint order; omit only the unavailable pixels.
        let wait: ReturnType<typeof setTimeout> | undefined
        const image = nodes.every(node => node.kind === 'image')
          ? await Promise.race([
              ready,
              new Promise<typeof pendingImage>(resolve => {
                wait = setTimeout(() => resolve(pendingImage), PENDING_IMAGE_WAIT_MS)
              }),
            ]).finally(() => clearTimeout(wait))
          : await ready
        if (image === pendingImage) {
          // Still loading: its box now, its pixels when it lands. A late outcome is not this
          // capture's failure.
          void Promise.resolve(ready).catch(() => {})
          return
        }
        if (image) icons.set(url, image)
        else if (nodes.every(node => node.kind === 'image') && nodes.some(node => node.imageSource))
          throw Error('Image could not decode; using its backdrop material')
      } catch (cause) {
        if (!(cause instanceof SupersededImage) && nodes.every(node => node.kind === 'image')) {
          const key = nodes[0].imageSource ?? url
          if (!reportedPhotoFailures.has(key)) {
            reportedPhotoFailures.add(key)
            captureFailure(nodes[0], 'image-decode-failed', cause, true)
          }
          return
        }
        // A superseded image is not a failure: the caller measures the page again.
        if (!(cause instanceof SupersededImage))
          for (const node of nodes) captureFailure(node, 'image-decode-failed', cause)
        throw cause
      }
    }),
  )
  return icons
}
function context2d(canvas: GlassCanvas, width: number, height: number) {
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext('2d', CAPTURE_CONTEXT) as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) throw Error(`Glass capture canvas ${width}x${height} has no 2D context`)
  // Every node draws inside save/restore; only the transform persists between revisions.
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  return ctx
}
type NodeClips = NonNullable<MirrorNode['clips']>
const NO_CLIPS: NodeClips = []
/** Whether two nodes are clipped by the same ancestor clips, in the same order. */
export function sameClipChain(first: NodeClips, second: NodeClips) {
  if (first === second) return true
  if (first.length !== second.length) return false
  return first.every((clip, index) => {
    const other = second[index]
    return (
      clip.x === other.x &&
      clip.y === other.y &&
      clip.width === other.width &&
      clip.height === other.height &&
      clip.radii.length === other.radii.length &&
      clip.radii.every((radius, corner) => radius === other.radii[corner])
    )
  })
}
/** Draws measured nodes in capture space (the transform maps capture points to pixels).
 *
 * Consecutive nodes under the same ancestor clips share ONE clip: the clip is set once for the
 * run, and each node still draws inside its own save/restore. Every node is clipped by exactly
 * the same paths as before, so the pixels are identical. Clipping per node made a long grouped
 * list quadratic: a canvas taller than 8,192 px is rasterized on the CPU in WebKit, where every
 * clip() of the list's rounded container builds a mask of the whole container (measured: 246
 * nodes in a 15,018 px capture, 1,259 ms per-node against 44 ms shared). */
function drawSourceNodes(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  { layout, top, left }: MeasuredSource,
  icons: ReadonlyMap<ImageKey, HTMLImageElement>,
  resolution: number,
  visible?: { top: number; bottom: number },
  referenceBackgrounds?: Map<string, HTMLCanvasElement>,
) {
  ctx.translate(left, top)
  let runClips: NodeClips | undefined
  try {
    for (const node of layout.nodes) {
      // Region foreground stays above its own material; never bake it into that backdrop.
      if (node.regionId) continue
      // Culling margin far exceeds any node's paint overflow; the clip bounds the result.
      if (
        visible &&
        (node.y + top + node.height < visible.top - 64 || node.y + top > visible.bottom + 64)
      )
        continue
      const clips = node.clips ?? NO_CLIPS
      if (!runClips || !sameClipChain(runClips, clips)) {
        if (runClips) ctx.restore()
        ctx.save()
        for (const clip of clips) {
          ctx.beginPath()
          if (clip.width <= 0 || clip.height <= 0) ctx.rect(0, 0, 0, 0)
          else ctx.roundRect(clip.x, clip.y, clip.width, clip.height, [...clip.radii])
          ctx.clip()
        }
        runClips = clips
      }
      ctx.save()
      try {
        ctx.translate(node.x, node.y)
        ctx.fillStyle = node.color
        if (node.kind === 'rect') {
          ctx.beginPath()
          ctx.roundRect(0, 0, node.width, node.height, node.radius ?? 0)
          ctx.fill()
        } else if (node.kind === 'chevron') {
          ctx.beginPath()
          ctx.moveTo(1.2, 1.2)
          ctx.lineTo(Math.max(2, node.width - 1.2), node.height / 2)
          ctx.lineTo(1.2, Math.max(2, node.height - 1.2))
          ctx.strokeStyle = node.color
          ctx.lineWidth = 1.87
          ctx.lineCap = 'round'
          ctx.lineJoin = 'round'
          ctx.stroke()
        } else if (node.kind === 'icon' && node.icon) {
          ctx.drawImage(icons.get(imageUrl(node)!)!, 0, 0, node.width, node.height)
        } else if (node.kind === 'image' && node.imageSource && icons.has(imageUrl(node)!)) {
          const image = icons.get(imageUrl(node)!)!,
            natural = [image.naturalWidth, image.naturalHeight],
            cover = node.imageFit === 'cover',
            contain = node.imageFit === 'contain',
            scale = (cover ? Math.max : Math.min)(node.width / natural[0], node.height / natural[1])
          ctx.beginPath()
          ctx.rect(0, 0, node.width, node.height)
          ctx.clip()
          if (cover || contain) {
            const w = natural[0] * scale,
              h = natural[1] * scale
            ctx.drawImage(image, (node.width - w) / 2, (node.height - h) / 2, w, h)
          } else ctx.drawImage(image, 0, 0, node.width, node.height)
        } else if (node.kind === 'reference-background' && node.referenceBackground) {
          const key = `${node.referenceBackground}:${node.sourceOffsetY ?? 0}:${node.width}:${node.height}:${resolution}`
          let bg = referenceBackgrounds?.get(key)
          if (!bg) {
            bg = captureArtwork().background(
              node.referenceBackground,
              node.sourceOffsetY ?? 0,
              node.width,
              node.height,
              resolution,
            )
            referenceBackgrounds?.set(key, bg)
          }
          ctx.drawImage(bg, 0, 0, node.width, node.height)
        } else if (node.kind === 'background' && node.background)
          drawBackgroundLayers(
            ctx,
            node.background,
            node.width,
            node.height,
            node.radius ?? 0,
            error => captureFailure(node, 'background-raster-failed', error),
          )
        else if (node.kind === 'text') {
          ctx.font = `${node.fontWeight ?? '400'} ${node.fontSize ?? 17}px ${node.fontFamily ?? 'system-ui'}`
          ctx.textBaseline = 'middle'
          ctx.letterSpacing = `${node.letterSpacing ?? 0}px`
          const lineHeight = node.lineHeight ?? node.height,
            words = (node.text ?? '').split(/\s+/),
            lines: string[] = []
          let line = ''
          for (const word of words) {
            const next = line ? line + ' ' + word : word
            if (
              line &&
              node.height > lineHeight * 1.4 &&
              ctx.measureText(next).width > node.width
            ) {
              lines.push(line)
              line = word
            } else line = next
          }
          lines.push(line)
          lines.forEach((value, i) => ctx.fillText(value, 0, (i + 0.5) * lineHeight))
        }
      } catch (cause) {
        throw captureFailure(node, 'node-raster-failed', cause)
      } finally {
        ctx.restore()
      }
    }
  } finally {
    if (runClips) ctx.restore()
  }
}
const background = (dark: boolean) => (dark ? '#000' : '#f2f2f7')

/** WebKit's accelerated 2D canvas can silently draw nothing for a large photo under memory
 * pressure (measured: a 1320x5700 photo into a 1320x4800 capture left the page fill; 6-10 of
 * 10-12 loaded harness arrivals, 0 of 12 idle). The capture key cannot see that, so the glass
 * over it stayed flat until an unrelated recapture.
 *
 * A photo counts as missing only when the capture shows the fill where the photo's OWN pixel
 * (sampled off-screen from the decoded image) is opaque and clearly different from the fill, at
 * points no later node paints over. A photo that matches the fill there (a white product shot on
 * a white page, a transparent PNG, a logo) cannot be judged and counts as drawn. A missing photo
 * redraws the whole composition in its original order (a frame apart); one still missing after
 * that marks the capture incomplete, and the caller recaptures it. */
export type PhotoProbe = {
  url: ImageKey
  node: number
  px: number
  py: number
  ix: number
  iy: number
}
/** Up to three probe points per photo (or per photo-tile intersection when `rowRange` is given),
 * in device pixels in the capture and source pixels in the image. */
export function photoProbes(
  measured: MeasuredSource,
  natural: (url: ImageKey) => readonly [number, number] | undefined,
  resolution: number,
  canvasWidth: number,
  canvasHeight: number,
  rowRange?: CaptureRows,
): PhotoProbe[] {
  const out: PhotoProbe[] = [],
    nodes = measured.layout.nodes,
    W = canvasWidth / resolution,
    H = canvasHeight / resolution,
    rangeTop = rowRange ? rowRange.row / resolution : 0,
    rangeBottom = rowRange ? (rowRange.row + rowRange.rows) / resolution : H
  nodes.forEach((node, index) => {
    if (node.kind !== 'image' || node.regionId || !node.imageSource) return
    const size = natural(imageUrl(node)!)
    if (!size || !size[0] || !size[1]) return
    const nx = measured.left + node.x,
      ny = measured.top + node.y
    let x0 = nx,
      y0 = ny,
      x1 = nx + node.width,
      y1 = ny + node.height
    for (const clip of node.clips ?? []) {
      x0 = Math.max(x0, measured.left + clip.x)
      y0 = Math.max(y0, measured.top + clip.y)
      x1 = Math.min(x1, measured.left + clip.x + clip.width)
      y1 = Math.min(y1, measured.top + clip.y + clip.height)
    }
    x0 = Math.max(x0, 0)
    y0 = Math.max(y0, 0)
    x1 = Math.min(x1, W)
    y1 = Math.min(y1, H)
    if (x1 - x0 < 4 || y1 - y0 < 4) return
    if (rowRange) {
      y0 = Math.max(y0, rangeTop)
      y1 = Math.min(y1, rangeBottom)
      if (y1 <= y0) return
    }
    const cover = node.imageFit === 'cover',
      contain = node.imageFit === 'contain',
      scale = (cover ? Math.max : Math.min)(node.width / size[0], node.height / size[1])
    const later = nodes.slice(index + 1).filter(other => !other.regionId)
    for (const t of [0.3, 0.5, 0.7]) {
      const cx = x0 + (x1 - x0) * t,
        cy = y0 + (y1 - y0) * t
      // A later node painting over this point hides the photo there: no verdict from it.
      if (
        later.some(
          o =>
            cx >= measured.left + o.x &&
            cx <= measured.left + o.x + o.width &&
            cy >= measured.top + o.y &&
            cy <= measured.top + o.y + o.height,
        )
      )
        continue
      const ix =
        cover || contain
          ? (cx - nx - (node.width - size[0] * scale) / 2) / scale
          : ((cx - nx) / node.width) * size[0]
      const iy =
        cover || contain
          ? (cy - ny - (node.height - size[1] * scale) / 2) / scale
          : ((cy - ny) / node.height) * size[1]
      if (ix < 0 || iy < 0 || ix >= size[0] || iy >= size[1]) continue
      let py = Math.floor(cy * resolution)
      if (rowRange) py = Math.max(rowRange.row, Math.min(rowRange.row + rowRange.rows - 1, py))
      out.push({
        url: imageUrl(node)!,
        node: index,
        px: Math.floor(cx * resolution),
        py,
        ix: Math.floor(ix),
        iy: Math.floor(iy),
      })
    }
  })
  return out
}
const near = (a: ArrayLike<number>, b: ArrayLike<number>, tolerance: number) =>
  Math.abs(a[0] - b[0]) <= tolerance &&
  Math.abs(a[1] - b[1]) <= tolerance &&
  Math.abs(a[2] - b[2]) <= tolerance
/** A photo is missing when every usable probe shows the fill; a probe is usable when the
 * image's own pixel there is opaque and clearly not the fill. No usable probe: drawn. */
export function photoMissing(
  samples: readonly { canvas: ArrayLike<number>; image: ArrayLike<number> }[],
  fill: ArrayLike<number>,
) {
  const usable = samples.filter(({ image }) => photoJudgeable(image, fill))
  return usable.length > 0 && usable.every(({ canvas }) => near(canvas, fill, 2))
}
/** Whether the photo's own pixel can show a dropped draw: opaque and clearly not the fill. */
const photoJudgeable = (image: ArrayLike<number>, fill: ArrayLike<number>) =>
  image[3] >= 250 && !near(image, fill, 12)
/** Pixel readers (tests replace them). Image pixels come from a cached CPU canvas. */
export const captureReaders = {
  fill(fill: string) {
    let rgb = fills.get(fill)
    if (!rgb) {
      const c = document.createElement('canvas')
      c.width = c.height = 1
      const x = c.getContext('2d', { willReadFrequently: true })!
      x.fillStyle = fill
      x.fillRect(0, 0, 1, 1)
      rgb = [...x.getImageData(0, 0, 1, 1).data]
      fills.set(fill, rgb)
    }
    return rgb
  },
  image(image: HTMLImageElement, ix: number, iy: number): ArrayLike<number> {
    let cache = imagePixels.get(image)
    if (!cache) {
      cache = new Map()
      imagePixels.set(image, cache)
    }
    const key = ix + ',' + iy
    let rgba = cache.get(key)
    if (!rgba) {
      if (!sampler || !samplerCtx) {
        sampler = document.createElement('canvas')
        sampler.width = sampler.height = 1
        samplerCtx = sampler.getContext('2d', { willReadFrequently: true })!
      }
      samplerCtx.clearRect(0, 0, 1, 1)
      samplerCtx.drawImage(image, ix, iy, 1, 1, 0, 0, 1, 1)
      rgba = [...samplerCtx.getImageData(0, 0, 1, 1).data]
      cache.set(key, rgba)
    }
    return rgba
  },
  canvas(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    px: number,
    py: number,
  ): ArrayLike<number> {
    return ctx.getImageData(px, py, 1, 1).data
  },
  frame: () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())),
}
const fills = new Map<string, number[]>(),
  imagePixels = new WeakMap<HTMLImageElement, Map<string, number[]>>()
let sampler: HTMLCanvasElement | undefined
let samplerCtx: CanvasRenderingContext2D | undefined
export function reportUnavailablePhotos(measured: MeasuredSource, sources: ReadonlySet<string>) {
  for (const node of measured.layout.nodes) {
    if (
      node.kind !== 'image' ||
      !node.imageSource ||
      !sources.has(node.imageSource) ||
      reportedPhotoFailures.has(node.imageSource)
    )
      continue
    reportedPhotoFailures.add(node.imageSource)
    captureFailure(
      node,
      'image-raster-unavailable',
      'Photo pixels unavailable after 20 raster attempts; using backdrop material',
      true,
    )
  }
}

/** Target height (device pixels) of one scratch-canvas raster tile: 1152 is divisible by 1, 2, 3,
 * 4, 6, 8, 9 and 12, so at every standard DPR a tile's height is an exact integer number of CSS
 * points (576 pt at 2x, 384 pt at 3x) and fits in ~5.4 MB at 1170 px wide. */
export const SCRATCH_TILE_TARGET_PIXELS = 1152

/** Extra CSS points drawn above and below interior tile seams and discarded on readback/blit so
 * CoreGraphics image interpolation filters never clamp against a tile's clip edge (measured on
 * WebKit: up to 9/255 diff on the single seam row of scaled JPEG artwork without a halo). */
export const TILE_HALO_POINTS = 2

/** Exact positive integer DPR for whole-CSS-point scratch alignment, or 1 for fractional DPR.
 * Fractional DPR uses 1-px device alignment (pixel-bounded memory; possible ±1-level seam diffs). */
function integerResolution(resolution: number): number {
  return Number.isFinite(resolution) &&
    resolution >= 1 &&
    Math.abs(resolution - Math.round(resolution)) < 1e-6
    ? Math.round(resolution)
    : 1
}

/** Device-pixel height of one scratch raster tile at `resolution`, guaranteed to be an exact
 * positive multiple of integer DPRs (1, 2, 3, 4, …) so tile boundaries fall on whole CSS points. */
export function scratchTileHeight(resolution: number): number {
  const integerDpr = integerResolution(resolution)
  return Math.max(integerDpr, Math.floor(SCRATCH_TILE_TARGET_PIXELS / integerDpr) * integerDpr)
}

/** Rows of a capture, in device pixels from its top. */
export type CaptureRows = { readonly row: number; readonly rows: number }

/** Slice painted device-row spans into contiguous scratch-canvas tiles of height <= maxTileRows. */
export function sliceCaptureRows(
  spans: readonly CaptureRows[],
  maxTileRows: number,
): CaptureRows[] {
  const limit = Math.max(1, Math.floor(maxTileRows))
  const out: CaptureRows[] = []
  for (const span of spans) {
    let row = span.row
    let remaining = span.rows
    while (remaining > 0) {
      const rows = Math.min(limit, remaining)
      out.push({ row, rows })
      row += rows
      remaining -= rows
    }
  }
  return out
}

export type TiledRasterOptions = {
  /** Single reusable tile-sized scratch canvas (capped at `scratchTileHeight(resolution) + dpr - 1`). */
  scratch: HTMLCanvasElement
  measured: MeasuredSource
  width: number
  height: number
  resolution: number
  dark: boolean
  fill?: string
  unavailable?: ReadonlySet<string>
  /** Device-row spans to paint. Omitted: the whole capture `[0, pixelHeight)`. */
  paint?: readonly CaptureRows[]
  /** Read back each tile's RGBA bytes (`true` for document-owned GPU upload, `false` for worker
   * mode / destination-canvas blitting). */
  readback: boolean
  /** Optional full-resolution destination canvas (worker mode / one-shot capture). Each tile is
   * blitted into `destination` before verification so photo probes verify the destination pixels. */
  destination?: HTMLCanvasElement
  /** Invoked once per tile after it is drawn and verified (`padTop` is the alignment offset inside
   * `scratch` where `tile.row` begins). */
  onTile?: (
    tile: CaptureRows,
    scratch: HTMLCanvasElement,
    bytes: Uint8ClampedArray | undefined,
    padTop: number,
  ) => void
  /** Optional inter-tile yield hook for background captures. Invoked before each tile (including
   * tile 0, separating measure/decode from raster) and returns `false` if the capture was aborted
   * or preempted while yielded. */
  yieldTile?: () => Promise<boolean>
}

export type TiledRasterResult = {
  width: number
  height: number
  bands: SourceBand[]
  incomplete: boolean
  missingPhotos: readonly string[]
  omittedImages: ReadonlySet<string>
  unjudgedImages: ReadonlySet<string>
  aborted?: boolean
}

function tileContext2d(
  canvas: GlassCanvas,
  width: number,
  neededHeight: number,
  maxHeight: number,
) {
  // Only grow scratch width: switching between a narrow sidebar/sheet and wide content keeps one
  // backing surface instead of reallocating and clearing ~5 MB twice per revision.
  if (canvas.width < width) canvas.width = width
  if (canvas.height < neededHeight || canvas.height > maxHeight) canvas.height = neededHeight
  const ctx = canvas.getContext('2d', CAPTURE_CONTEXT) as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) throw Error(`Glass capture canvas ${width}x${neededHeight} has no 2D context`)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  return ctx
}

type TileVerification = {
  bytes: Uint8ClampedArray | undefined
  absent: number[]
  judged: Set<number>
  failed: boolean
  passes: number
  verifyMs: number
  canvasReadMs: number
  imageReadMs: number
}

/** Verify every photo probe in one painted tile (retrying up to `maxAttempts - 1` frames on drop).
 * In document-owned mode (`canReadback`), always reads back the final tile bytes so callers receive
 * full row coverage even when a photo stays unavailable. */
async function verifyTile(options: {
  scratchCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
  verifyCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
  verifiesDestination: boolean
  tile: CaptureRows
  drawRow: number
  padTop: number
  pixelWidth: number
  probes: readonly PhotoProbe[]
  icons: ReadonlyMap<ImageKey, HTMLImageElement>
  fillPixel: readonly number[] | undefined
  canReadback: boolean
  maxAttempts: number
  redraw: () => void
}): Promise<TileVerification> {
  const {
    scratchCtx,
    verifyCtx,
    verifiesDestination,
    tile,
    drawRow,
    padTop,
    pixelWidth,
    probes,
    icons,
    fillPixel,
    canReadback,
    maxAttempts,
    redraw,
  } = options
  const judged = new Set<number>()
  let canvasReadMs = 0
  let imageReadMs = 0

  if (!probes.length) {
    let bytes: Uint8ClampedArray | undefined
    if (canReadback) {
      const readStart = glassNow()
      bytes = scratchCtx.getImageData(0, padTop, pixelWidth, tile.rows).data
      canvasReadMs += glassNow() - readStart
    }
    return {
      bytes,
      absent: [],
      judged,
      failed: false,
      passes: 0,
      verifyMs: 0,
      canvasReadMs,
      imageReadMs,
    }
  }

  const verifyStart = glassNow()
  let passes = 0
  for (let attempt = 0; ; attempt++) {
    passes++
    const batchRead = canReadback && !verifiesDestination && attempt === 0
    let sampledBytes: Uint8ClampedArray | undefined
    if (batchRead) {
      const readStart = glassNow()
      sampledBytes = scratchCtx.getImageData(0, padTop, pixelWidth, tile.rows).data
      canvasReadMs += glassNow() - readStart
    }
    const byNode = new Map<number, { canvas: ArrayLike<number>; image: ArrayLike<number> }[]>()
    for (const probe of probes) {
      const canvasAt = glassNow()
      const localY = probe.py - tile.row
      const canvasPixel = sampledBytes
        ? sampledBytes.subarray(
            (localY * pixelWidth + probe.px) * 4,
            (localY * pixelWidth + probe.px) * 4 + 4,
          )
        : captureReaders.canvas(
            verifyCtx,
            probe.px,
            verifiesDestination ? probe.py : probe.py - drawRow,
          )
      canvasReadMs += glassNow() - canvasAt
      const imageAt = glassNow()
      const imagePixel = captureReaders.image(icons.get(probe.url)!, probe.ix, probe.iy)
      imageReadMs += glassNow() - imageAt
      const list = byNode.get(probe.node) ?? []
      list.push({ canvas: canvasPixel, image: imagePixel })
      byNode.set(probe.node, list)
      if (photoJudgeable(imagePixel, fillPixel!)) judged.add(probe.node)
    }
    const absent = [...byNode]
      .filter(([, samples]) => photoMissing(samples, fillPixel!))
      .map(([index]) => index)
    if (!absent.length || attempt + 1 >= maxAttempts) {
      let bytes = sampledBytes
      if (!bytes && canReadback) {
        const readStart = glassNow()
        bytes = scratchCtx.getImageData(0, padTop, pixelWidth, tile.rows).data
        canvasReadMs += glassNow() - readStart
      }
      return {
        bytes,
        absent,
        judged,
        failed: absent.length > 0,
        passes,
        verifyMs: glassNow() - verifyStart,
        canvasReadMs,
        imageReadMs,
      }
    }
    glassTiming('capture-image-redraw', glassNow())
    await captureReaders.frame()
    redraw()
  }
}

/** Maximum vertical halo around an interior tile seam (device rows) for upscaled images.
 * Aligned to `integerDpr` (63 rows at DPR 3, 64 at DPR 2), this covers upscale factors up to
 * ~122-124x for bilinear smoothing. Beyond that (e.g. a tiny LQIP/blurhash stretched across a
 * tall hero), clamping is traced via `capture-halo-capped` and is a known byte-exactness limit
 * visually hidden under glass blur. */
const MAX_SEAM_HALO_ROWS = 64

/** Minimum vertical halo (in whole CSS-point multiples of `integerDpr`) around an interior tile
 * seam at `seamRow`. Covers the default 2-pt filter kernel (`ceil(2 * resolution)` at fractional
 * DPR) plus `ceil(scaleY / 2) + 2` device rows for any upscaled image crossing the seam. */
function seamHaloRows(
  measured: MeasuredSource,
  icons: ReadonlyMap<ImageKey, HTMLImageElement>,
  resolution: number,
  integerDpr: number,
  seamRow: number,
): number {
  let needed = Math.ceil(TILE_HALO_POINTS * resolution)
  for (const node of measured.layout.nodes) {
    if (node.regionId) continue
    const url = imageUrl(node)
    if (!url) continue
    const image = icons.get(url)
    if (!image || !image.naturalWidth || !image.naturalHeight) continue
    const top = (measured.top + node.y) * resolution
    const bottom = top + node.height * resolution
    if (bottom <= seamRow - MAX_SEAM_HALO_ROWS || top >= seamRow + MAX_SEAM_HALO_ROWS) continue
    const cover = node.imageFit === 'cover'
    const contain = node.imageFit === 'contain'
    const destW = node.width * resolution
    const destH = node.height * resolution
    const scaleY =
      cover || contain
        ? (cover ? Math.max : Math.min)(destW / image.naturalWidth, destH / image.naturalHeight)
        : destH / image.naturalHeight
    if (scaleY <= 1) continue
    const reach = Math.ceil(scaleY / 2) + 2
    if (reach > needed && bottom > seamRow - reach && top < seamRow + reach) {
      needed = reach
    }
  }
  const maxAligned = Math.max(integerDpr, Math.floor(MAX_SEAM_HALO_ROWS / integerDpr) * integerDpr)
  const alignedNeeded = Math.ceil(needed / integerDpr) * integerDpr
  if (alignedNeeded > maxAligned) {
    glassTiming('capture-halo-capped', glassNow(), () =>
      JSON.stringify({ seamRow, needed: alignedNeeded, capped: maxAligned }),
    )
    return maxAligned
  }
  return alignedNeeded
}

/** Unified tile-based scratch-canvas rasterizer for backdrop planes and pinned tops (navigation
 * atlases draw viewport strips directly via `rasterNavigationAtlas`). Every painted span is sliced
 * into tiles of height <= `scratchTileHeight(resolution)` and drawn through one reusable tile-sized
 * scratch canvas aligned to whole CSS points (`drawRow = floor(row / dpr) * dpr - topHalo`),
 * discarding padding rows on readback or destination blit. */
export async function rasterProductionSourceTiles(
  options: TiledRasterOptions,
): Promise<TiledRasterResult> {
  const {
    scratch,
    measured,
    width,
    height,
    resolution,
    dark,
    fill = background(dark),
    unavailable = new Set<string>(),
    readback,
    destination,
    onTile,
    yieldTile,
  } = options
  const started = glassNow()
  const pixelWidth = texelCount(width, resolution)
  const pixelHeight = texelCount(productionSourceHeight(measured, height), resolution)
  const paintedSpans = (options.paint ?? [{ row: 0, rows: pixelHeight }])
    .map(span => ({
      row: Math.max(0, span.row),
      rows: Math.min(span.rows, pixelHeight - Math.max(0, span.row)),
    }))
    .filter(span => span.rows > 0 && span.row < pixelHeight)
  const integerDpr = integerResolution(resolution)
  const maxTileRows = scratchTileHeight(resolution)
  const maxScratchHeight = maxTileRows + (integerDpr - 1) + 2 * MAX_SEAM_HALO_ROWS
  const tiles = sliceCaptureRows(paintedSpans, maxTileRows)
  const visibleRows = paintedSpans.map(({ row, rows }) => ({
    top: row / resolution,
    bottom: (row + rows) / resolution,
  }))
  const icons = await decodeIcons([measured], unavailable, visibleRows)
  glassTiming('capture-decode', started)

  const tileGeometries = tiles.map(tile => {
    const alignedRow = Math.floor(tile.row / integerDpr) * integerDpr
    const topHalo =
      tile.row > 0 ? seamHaloRows(measured, icons, resolution, integerDpr, tile.row) : 0
    const drawRow = tile.row > 0 ? Math.max(0, alignedRow - topHalo) : 0
    const padTop = tile.row - drawRow
    const seamBottom = tile.row + tile.rows
    const bottomHalo =
      seamBottom < pixelHeight
        ? seamHaloRows(measured, icons, resolution, integerDpr, seamBottom)
        : 0
    const padBottom = seamBottom < pixelHeight ? Math.min(bottomHalo, pixelHeight - seamBottom) : 0
    return { drawRow, padTop, padBottom, drawRows: padTop + tile.rows + padBottom }
  })

  const natural = (url: ImageKey) => {
    const image = icons.get(url)
    return image ? ([image.naturalWidth, image.naturalHeight] as const) : undefined
  }
  const tileProbesList = tiles.map(tile =>
    photoProbes(measured, natural, resolution, pixelWidth, pixelHeight, tile),
  )
  const totalProbes = tileProbesList.reduce((sum, list) => sum + list.length, 0)
  const fillPixel = totalProbes ? captureReaders.fill(fill) : undefined

  const bands: SourceBand[] = []
  const missingNodeSet = new Set<number>()
  const unjudgedNodeSet = new Set<number>()
  const referenceBackgrounds = new Map<string, HTMLCanvasElement>()
  let drawMs = 0
  let verifyMs = 0
  let canvasReadMs = 0
  let imageReadMs = 0
  let verificationPasses = 0
  let retryFramesLeft = 3
  const tileMs: number[] = []

  let aborted = false
  try {
    if (tiles.length && pixelWidth > 0 && pixelHeight > 0) {
      const neededHeight = Math.max(...tileGeometries.map(g => g.drawRows))
      let lazyScratchCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | undefined
      const destCtx = destination
        ? (destination.getContext('2d', CAPTURE_CONTEXT) as CanvasRenderingContext2D | null)
        : null
      const verifiesDestination = !!destCtx

      for (let tileIndex = 0; tileIndex < tiles.length; tileIndex++) {
        if (yieldTile && !(await yieldTile())) {
          aborted = true
          break
        }
        const scratchCtx = (lazyScratchCtx ??= tileContext2d(
          scratch,
          pixelWidth,
          neededHeight,
          maxScratchHeight,
        ))
        const verifyCtx = destCtx ?? scratchCtx
        const canReadback = readback && typeof scratchCtx.getImageData === 'function'
        const tileStarted = glassNow()
        const tile = tiles[tileIndex]!
        const { drawRow, padTop, drawRows } = tileGeometries[tileIndex]!

        const drawAndBlit = () => {
          const tileDrawStart = glassNow()
          scratchCtx.save()
          scratchCtx.setTransform(1, 0, 0, 1, 0, 0)
          scratchCtx.beginPath()
          scratchCtx.rect(0, 0, pixelWidth, drawRows)
          scratchCtx.clip()
          scratchCtx.fillStyle = fill
          scratchCtx.fillRect(0, 0, pixelWidth, drawRows)
          // Exact integer whole-CSS-point offset avoids float drift and sub-point phase shifts.
          scratchCtx.setTransform(resolution, 0, 0, resolution, 0, drawRow ? -drawRow : 0)
          drawSourceNodes(
            scratchCtx,
            measured,
            icons,
            resolution,
            { top: drawRow / resolution, bottom: (drawRow + drawRows) / resolution },
            referenceBackgrounds,
          )
          scratchCtx.restore()
          if (destCtx) {
            destCtx.drawImage(
              scratch,
              0,
              padTop,
              pixelWidth,
              tile.rows,
              0,
              tile.row,
              pixelWidth,
              tile.rows,
            )
          }
          drawMs += glassNow() - tileDrawStart
        }

        drawAndBlit()
        const tileProbes = tileProbesList[tileIndex]!
        const verified = await verifyTile({
          scratchCtx,
          verifyCtx,
          verifiesDestination,
          tile,
          drawRow,
          padTop,
          pixelWidth,
          probes: tileProbes,
          icons,
          fillPixel,
          canReadback,
          // Cap worst-case retry stall to <= 3 frame waits across the whole plane.
          maxAttempts: 1 + retryFramesLeft,
          redraw: drawAndBlit,
        })
        retryFramesLeft = Math.max(0, retryFramesLeft - Math.max(0, verified.passes - 1))
        verificationPasses += verified.passes
        verifyMs += verified.verifyMs
        canvasReadMs += verified.canvasReadMs
        imageReadMs += verified.imageReadMs
        if (verified.failed) {
          for (const index of verified.absent) missingNodeSet.add(index)
        }
        // Per-(photo, tile) verdict using the same clipped, unoccluded visibility as `photoProbes`:
        // any photo with visible probes in this tile that could not be judged marks the plane
        // non-verifiable; photos clipped out, occluded, or letterboxed in this tile do not.
        for (const probe of tileProbes) {
          if (!verified.judged.has(probe.node)) unjudgedNodeSet.add(probe.node)
        }
        if (verified.bytes) bands.push({ row: tile.row, rows: tile.rows, bytes: verified.bytes })
        onTile?.(tile, scratch, verified.bytes, padTop)
        tileMs.push(Math.round((glassNow() - tileStarted) * 100) / 100)
      }
    }
  } finally {
    for (const bg of referenceBackgrounds.values()) releaseCaptureCanvas(bg)
  }

  if (aborted) {
    return {
      width: pixelWidth,
      height: pixelHeight,
      bands: [],
      incomplete: false,
      missingPhotos: [],
      omittedImages: new Set(),
      unjudgedImages: new Set(),
      aborted: true,
    }
  }

  glassTiming('capture-draw', glassNow() - drawMs)

  const painted = (node: MirrorNode) => {
    const top = (measured.top + node.y) * resolution
    const bottom = top + node.height * resolution
    if (bottom <= 0 || top >= pixelHeight) return false
    return paintedSpans.some(({ row, rows }) => bottom > row && top < row + rows)
  }
  const missingNodes = [...missingNodeSet].map(index => measured.layout.nodes[index]!)
  const missingPhotoSources = missingNodes.map(node => node.imageSource!).filter(Boolean)
  const unjudged = new Set(
    measured.layout.nodes
      .filter(
        (node, index) =>
          !node.regionId &&
          painted(node) &&
          (node.kind === 'image' && !!node.imageSource
            ? icons.has(imageUrl(node)!) && unjudgedNodeSet.has(index)
            : !!imageUrl(node) && !icons.has(imageUrl(node)!)),
      )
      .map(node => node.imageSource ?? String(imageUrl(node))),
  )
  const omitted = new Set(
    measured.layout.nodes
      .filter(
        node =>
          node.kind === 'image' &&
          !node.regionId &&
          painted(node) &&
          !!node.imageSource &&
          (!icons.has(imageUrl(node)!) || missingNodes.includes(node)),
      )
      .map(node => node.imageSource!),
  )
  const isIncomplete = missingNodeSet.size > 0
  glassTiming('capture-verify', glassNow() - verifyMs, () =>
    JSON.stringify({
      probes: totalProbes,
      verificationPasses,
      canvasReadMs,
      imageReadMs,
      incomplete: isIncomplete,
    }),
  )
  glassTiming('capture-raster', started, () =>
    JSON.stringify({
      width: pixelWidth,
      height: pixelHeight,
      bytes: pixelWidth * pixelHeight * 4,
      tiles: tiles.length,
      tileMs,
      drawMs: Math.round(drawMs * 100) / 100,
      verifyMs: Math.round(verifyMs * 100) / 100,
      canvasReadMs: Math.round(canvasReadMs * 100) / 100,
      imageReadMs: Math.round(imageReadMs * 100) / 100,
      paintedRows: paintedSpans.reduce((sum, run) => sum + run.rows, 0),
      measuredNodes: measured.layout.nodes.length,
      imageNodes: measured.layout.nodes.filter(node => node.kind === 'image' && !node.regionId)
        .length,
      excludedRegionNodes: measured.layout.nodes.filter(node => node.regionId).length,
    }),
  )
  return {
    width: pixelWidth,
    height: pixelHeight,
    bands,
    incomplete: isIncomplete,
    missingPhotos: missingPhotoSources,
    omittedImages: omitted,
    unjudgedImages: unjudged,
  }
}
/** Navigation composite: each route's visible viewport, side by side. Draws only
 * the viewport rows of each route (never its full scroll height) directly into its cell. */
export async function rasterNavigationAtlas(
  atlas: GlassCanvas,
  routes: readonly { measured: MeasuredSource; scrollTop: number }[],
  width: number,
  height: number,
  resolution: number,
  dark: boolean,
  viewportTop = 0,
) {
  const icons = await decodeIcons(routes.map(route => route.measured))
  const cell = width * resolution,
    ctx = context2d(atlas, Math.round(cell * routes.length), Math.round(height * resolution))
  ctx.clearRect(0, 0, atlas.width, atlas.height)
  routes.forEach(({ measured, scrollTop }, i) => {
    // Only the route's own column is opaque (its nodes are placed at the column by drawSourceNodes):
    // beside a split column the cell stays transparent, so a route moving across the viewport never
    // paints the page background over the routes it passes.
    const left = Math.max(0, measured.left)
    ctx.fillStyle = background(dark)
    ctx.fillRect(
      i * cell + left * resolution,
      0,
      Math.min(cell - left * resolution, measured.layout.width * resolution),
      height * resolution,
    )
    ctx.save()
    ctx.beginPath()
    ctx.rect(i * cell, 0, cell, height * resolution)
    ctx.clip()
    ctx.setTransform(
      resolution,
      0,
      0,
      resolution,
      i * cell,
      -(scrollTop + viewportTop) * resolution,
    )
    drawSourceNodes(ctx, measured, icons, resolution, {
      top: scrollTop + viewportTop,
      bottom: scrollTop + viewportTop + height,
    })
    ctx.restore()
  })
  return atlas
}
export async function captureProductionGlyphs(
  dock: HTMLElement,
  spec: SurfaceRenderSpec,
  resolution: number,
  canvas = document.createElement('canvas'),
) {
  const layers = spec.tabSelection?.glyphLayers ? 2 : 1,
    band = layers === 2 ? tabInkBand(spec, resolution) : undefined,
    w = Math.ceil(spec.sampleWidth * resolution),
    planeHeight = band?.pixels ?? Math.ceil(spec.sampleHeight * resolution),
    h = planeHeight * layers
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d', CAPTURE_CONTEXT) as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) throw Error(`Glass glyph canvas ${w}x${h} has no 2D context`)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.clearRect(0, 0, w, h)
  ctx.scale(resolution, resolution)
  const rect = dock.getBoundingClientRect()
  for (const tab of dock.querySelectorAll<HTMLElement>('[role="tab"]')) {
    const style = getComputedStyle(tab),
      box = tab.getBoundingClientRect()
    const foreground = await captureRegionForeground(
      tab,
      resolution,
      0,
      {
        icon: style.getPropertyValue('--tab-selected-icon').trim() || style.color,
        label: style.getPropertyValue('--tab-selected-label').trim() || style.color,
      },
      { tabLayers: layers === 2 },
    )
    try {
      for (let layer = 0; layer < layers; layer++) {
        const sourceHeight = foreground.height / layers
        ctx.drawImage(
          foreground,
          0,
          layer * sourceHeight,
          foreground.width,
          sourceHeight,
          spec.sampleInsetX + box.left - rect.left,
          spec.sampleInsetY -
            (band?.top ?? 0) +
            box.top -
            rect.top +
            (layer * planeHeight) / resolution,
          box.width,
          box.height,
        )
      }
    } finally {
      releaseCaptureCanvas(foreground)
    }
  }
  return canvas
}
