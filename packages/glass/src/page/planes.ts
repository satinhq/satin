import { admitStaticImages } from './staticImages.ts'
import { traceStage, traceStageStart } from '../webgpu/profile.ts'
import {
  ACCELERATED_CANVAS_PIXELS,
  LENS_REACH_POINTS,
  planCaptureWindow,
  windowCoversScrollport,
  type CaptureWindow,
} from '../captureWindow.ts'
import { bandsCover } from '../webgpu/captureBands.ts'
import { keepSourcePixels, pixelImage } from '../webgpu/preparedSourcePixels.ts'
import { captureInStrips } from './captureStrips.ts'
import type { BackdropLayer } from '../worker/protocol.ts'
import { captureDemand, capturePage, paintInkBounds, UnsupportedPaint, type PageRect } from './capture.ts'

/** Browser discovery feeds the same content-window and backdrop-layer protocol as Satin. */
export type PagePlane = {
  id: string
  host: HTMLElement
  document: boolean
  window: CaptureWindow
  origin: { x: number; y: number }
  width: number
  height: number
  resolution: number
  key: string
  demand: readonly PageRect[]
  /** What glass samples beyond the captured window (straight RGB, alpha): the document canvas's
   * colour for the document plane, as the browser paints it during overscroll; nothing for a
   * nested scroller's transparent plane. */
  fill: readonly [number, number, number, number]
}
const viewport = (host: HTMLElement): PageRect => ({
  x: 0,
  y: 0,
  width: host.ownerDocument.defaultView!.innerWidth,
  height: host.ownerDocument.defaultView!.innerHeight,
})
const offset = (host: HTMLElement, root: boolean) =>
  root
    ? {
        x:
          host.ownerDocument.scrollingElement?.scrollLeft ??
          host.ownerDocument.defaultView!.scrollX,
        y:
          host.ownerDocument.scrollingElement?.scrollTop ?? host.ownerDocument.defaultView!.scrollY,
      }
    : { x: host.scrollLeft, y: host.scrollTop }

/** Content above and below the viewport is real: a lens entering from the bottom edge samples
 * the page beneath it, not an empty clip. Only the viewport's sides bound the document plane.
 * This also keeps a co-scrolling surface's backdrop unchanged while it crosses the viewport
 * edge, so scrolling does not redraw it. */
const UNBOUNDED_CLIP_POINTS = 1e6
function clipFor(host: HTMLElement, root: boolean): BackdropLayer['clip'] {
  // A nested scroller keeps the viewport clip: its client box can extend past the viewport,
  // and that part is not on screen.
  let clip = root
    ? {
        x: 0,
        y: -UNBOUNDED_CLIP_POINTS,
        width: host.ownerDocument.defaultView!.innerWidth,
        height: 2 * UNBOUNDED_CLIP_POINTS,
      }
    : viewport(host)
  for (let node: HTMLElement | null = root ? null : host; node; node = node.parentElement) {
    const style = host.ownerDocument.defaultView!.getComputedStyle(node)
    const rect = node.getBoundingClientRect()
    const left = style.overflowX === 'visible' ? clip.x : Math.max(clip.x, rect.x + node.clientLeft)
    const top = style.overflowY === 'visible' ? clip.y : Math.max(clip.y, rect.y + node.clientTop)
    const right =
      style.overflowX === 'visible'
        ? clip.x + clip.width
        : Math.min(clip.x + clip.width, rect.x + node.clientLeft + node.clientWidth)
    const bottom =
      style.overflowY === 'visible'
        ? clip.y + clip.height
        : Math.min(clip.y + clip.height, rect.y + node.clientTop + node.clientHeight)
    clip = { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  }
  return [clip.x, clip.y, clip.width, clip.height]
}

/** The fewest device pixels per point a whole-content capture keeps. Glass never shows its
 * backdrop at full sharpness: clear glass blurs it by a 1.6 pt sigma and regular glass by more,
 * so 2 px/pt holds everything the material passes through. */
export const WHOLE_CAPTURE_MIN_RESOLUTION = 2

/** Device pixels per point for a plane's capture. Content that fits one accelerated canvas at
 * the display's resolution keeps it. Taller content that still fits at 2 px/pt or more is
 * captured whole at the largest resolution that fits, so scrolling it never recaptures: at
 * DPR 3, a moving window recaptured several megapixels whenever it neared its edge, which
 * stalled the main thread for hundreds of milliseconds on a phone. Longer content keeps the
 * moving window, at no more than 2 px/pt. */
export function planeResolution(devicePixelRatio: number, contentHeight: number) {
  if (contentHeight * devicePixelRatio <= ACCELERATED_CANVAS_PIXELS) return devicePixelRatio
  // Sixteenths keep the resolution stable while content height changes by a few points.
  const whole = Math.floor((ACCELERATED_CANVAS_PIXELS / contentHeight) * 16) / 16
  if (whole >= WHOLE_CAPTURE_MIN_RESOLUTION) return whole
  return Math.min(devicePixelRatio, WHOLE_CAPTURE_MIN_RESOLUTION)
}

/** Demand rectangles (viewport points) limited to the viewport's horizontal extent. */
function withinViewportSides(parts: readonly PageRect[], width: number) {
  const clipped = parts.flatMap(part => {
    const left = Math.max(0, part.x)
    const right = Math.min(width, part.x + part.width)
    return right > left ? [{ ...part, x: left, width: right - left }] : []
  })
  return clipped.length ? clipped : [...parts]
}

export function pageLayers(planes: readonly PagePlane[]): BackdropLayer[] {
  return planes.map(plane => {
    const rect = plane.host.getBoundingClientRect()
    return {
      id: plane.id,
      key: plane.key,
      width: plane.width,
      height: plane.height,
      resolution: plane.resolution,
      origin: {
        x: plane.origin.x + (plane.document ? 0 : rect.x),
        y: plane.origin.y + (plane.document ? 0 : rect.y),
      },
      scroll: offset(plane.host, plane.document),
      clip: clipFor(plane.host, plane.document),
      fill: plane.fill,
      openEdges: 3,
      rows: [{ top: 0, bottom: plane.height }],
    }
  })
}

export function pageWindowsCurrent(
  planes: readonly PagePlane[],
  devicePixelRatio: number,
  velocity: number,
) {
  return (
    planes.length > 0 &&
    planes.every(plane => {
      const scroll = offset(plane.host, plane.document)
      const height = plane.document
        ? plane.host.ownerDocument.defaultView!.innerHeight
        : plane.host.clientHeight
      const contentHeight = plane.document
        ? plane.host.ownerDocument.scrollingElement!.scrollHeight
        : plane.host.scrollHeight
      const resolution = planeResolution(devicePixelRatio, contentHeight)
      const next = planCaptureWindow({
        scrollTop: scroll.y,
        viewport: height,
        contentHeight,
        resolution,
        current: plane.window,
        grow: true,
        velocity,
      })
      const wanted = next ?? { top: 0, bottom: contentHeight }
      return resolution === plane.resolution && bandsCover([plane.window], [wanted], resolution)
    })
  )
}

function presenterCoverage(plane: PagePlane, presenters: readonly PageRect[]) {
  const scroll = offset(plane.host, plane.document)
  const origin = plane.document ? 0 : plane.host.getBoundingClientRect().y
  const contentHeight = plane.document
    ? plane.host.ownerDocument.scrollingElement!.scrollHeight : plane.host.scrollHeight
  const view = viewport(plane.host)
  return captureDemand(presenters).every(rect => {
    if (rect.y >= view.height || rect.y + rect.height <= 0) return true
    const top = Math.max(0, rect.y - origin + scroll.y)
    const bottom = Math.min(contentHeight, rect.y + rect.height - origin + scroll.y)
    return plane.window.top <= top && plane.window.bottom >= bottom
  })
}

/** Relative motion cancels for glass attached to the same scrolling content. */
export function otherGlassSupport(
  effect: HTMLElement,
  other: HTMLElement,
  planes: readonly PagePlane[],
  positionOf = (element: HTMLElement) => element.ownerDocument.defaultView!.getComputedStyle(element).position,
) {
  const support = captureDemand([effect.getBoundingClientRect()])[0]
  let minimum = 0
  let maximum = 0
  const attachment = (element: HTMLElement, plane: PagePlane): number | undefined => {
    let sticky = false
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const position = positionOf(node)
      if (position === 'fixed') return 0
      if (position === 'sticky') sticky = true
      if (!plane.document && node === plane.host) return sticky ? undefined : 1
    }
    return plane.document ? (sticky ? undefined : 1) : 0
  }
  for (const plane of planes) {
    const first = attachment(effect, plane)
    const second = attachment(other, plane)
    if (first !== undefined && first === second) continue
    const scroll = offset(plane.host, plane.document).y
    const height = plane.document ? viewport(plane.host).height : plane.host.clientHeight
    const contentHeight = plane.document
      ? plane.host.ownerDocument.scrollingElement!.scrollHeight : plane.host.scrollHeight
    const start = plane.window.top === 0 ? 0 : plane.window.top + LENS_REACH_POINTS
    const end = plane.window.bottom === contentHeight
      ? Math.max(0, contentHeight - height) : plane.window.bottom - height - LENS_REACH_POINTS
    const coefficients = first === undefined || second === undefined ? [-1, 1] : [second - first]
    const shifts = coefficients.flatMap(value => [value * (start - scroll), value * (end - scroll)])
    minimum += Math.min(0, ...shifts)
    maximum += Math.max(0, ...shifts)
  }
  return { ...support, y: support.y + minimum, height: support.height + maximum - minimum }
}

export function pageWindowsCover(planes: readonly PagePlane[], presenters: readonly PageRect[] = []) {
  return planes.every(plane =>
    presenterCoverage(plane, presenters) && windowCoversScrollport(
      plane.window,
      offset(plane.host, plane.document).y,
      plane.document ? plane.host.ownerDocument.defaultView!.innerHeight : plane.host.clientHeight,
      plane.document
        ? plane.host.ownerDocument.scrollingElement!.scrollHeight
        : plane.host.scrollHeight,
    ),
  )
}

/** A texture's bounding box can contain gaps that capturePage never painted. */
export function pagePaintCovers(planes: readonly PagePlane[], frames: readonly PageRect[]) {
  return (
    planes.length > 0 &&
    planes.every(plane => {
      const scroll = offset(plane.host, plane.document)
      const rect = plane.host.getBoundingClientRect()
      const demand = captureDemand(frames)
      return (plane.document ? withinViewportSides(demand, viewport(plane.host).width) : demand).every(frame => {
        const left = frame.x + scroll.x - (plane.document ? 0 : rect.x)
        const right = left + frame.width
        const bands = plane.demand
          .map(part => [part.x, part.x + part.width])
          .sort((a, b) => a[0] - b[0])
        let covered = left
        for (const [start, end] of bands) {
          if (start > covered) break
          covered = Math.max(covered, end)
          if (covered >= right) return true
        }
        return false
      })
    }) &&
    pageWindowsCover(planes, frames)
  )
}

/** The image a capture canvas is uploaded from. */
async function planeImage(canvas: HTMLCanvasElement, inBytes: boolean, webkit: boolean) {
  const context = canvas.getContext('2d')!
  if (inBytes) {
    // The page's renderer runs in this document, so an image can be just its bytes, as Satin's
    // captures are (pixelImage): the renderer writes them to its texture. A bitmap of them and
    // its external-image copy cost a theme switch about 100 ms per provider at the Duo geometry.
    // The plane is opaque, so its straight readback is also premultiplied.
    const image = pixelImage(canvas.width, canvas.height)
    keepSourcePixels(image, context.getImageData(0, 0, canvas.width, canvas.height).data)
    return image
  }
  // WebKit defers backing-store materialization into canvas release and upload.
  // Stage one CPU snapshot before creating its bitmap; Chromium's readback is
  // substantially slower and keeps the direct canvas path. This is a cost policy,
  // not an admission bypass: both paths use the same admitted capture and pixels.
  const source = webkit ? context.getImageData(0, 0, canvas.width, canvas.height) : canvas
  return createImageBitmap(source, webkit
    ? { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' }
    : undefined)
}

export async function capturePagePlanes(
  scope: HTMLElement,
  frames: readonly PageRect[],
  devicePixelRatio: number,
  revision: number,
  previous: readonly PagePlane[],
  velocity: number,
  admit?: (planes: readonly PagePlane[]) => void,
  presenters: readonly PageRect[] = frames,
  options: {
    /** Spread the document plane's raster over animation frames (captureStrips.ts), while its
     * glass is hidden anyway. Stops once `stale()` is true. */
    spread?: { stale: () => boolean }
  } = {},
) {
  const document = scope.ownerDocument
  const view = document.defaultView!
  const userAgent = view.navigator.userAgent
  const webkit = /AppleWebKit/.test(userAgent) && !/Chrome|Chromium|Edg\//.test(userAgent)
  const getComputedStyle = view.getComputedStyle.bind(view)
  if (document.scrollingElement!.scrollWidth > view.innerWidth)
    throw new UnsupportedPaint(scope, 'horizontal document scrolling')
  const hosts = [scope, ...scope.querySelectorAll<HTMLElement>('*')].filter(element => {
    if (element === scope || element.closest('[data-glass-effect], [data-glass-container]'))
      return false
    const style = getComputedStyle(element)
    return (
      /(auto|scroll)/.test(style.overflowY) &&
      element.scrollHeight > element.clientHeight &&
      element.clientHeight > 0
    )
  })
  const excluded = new Set<Element>(hosts)
  const planes: PagePlane[] = []
  const images: { slot: string; key: string; image: ImageBitmap }[] = []
  try {
    for (const [index, host] of [scope, ...hosts].entries()) {
      const root = index === 0
      const scroll = offset(host, root)
      const rect = host.getBoundingClientRect()
      const height = root ? view.innerHeight : host.clientHeight
      const contentHeight = root ? document.scrollingElement!.scrollHeight : host.scrollHeight
      const resolution = planeResolution(devicePixelRatio, contentHeight)
      const held = previous.find(plane => plane.host === host)
      const planned = planCaptureWindow({
        scrollTop: scroll.y,
        viewport: height,
        contentHeight,
        resolution,
        current: held?.window,
        grow: true,
        velocity,
      }) ?? { top: 0, bottom: contentHeight, viewport: height }
      const support = captureDemand(presenters).filter(part =>
        part.y < view.innerHeight && part.y + part.height > 0,
      )
      const originY = root ? 0 : rect.y
      const requiredTop = Math.min(contentHeight, ...support.map(part =>
        Math.max(0, part.y - originY + scroll.y),
      ))
      const requiredBottom = Math.max(0, ...support.map(part =>
        Math.min(contentHeight, part.y + part.height - originY + scroll.y),
      ))
      const extent = planned.bottom - planned.top
      const top = requiredBottom > planned.bottom
        ? Math.min(requiredTop, requiredBottom - extent)
        : Math.min(planned.top, requiredTop)
      // The canvas holds whole texels, so the window records the texel edges it actually holds.
      // At a fractional resolution an unsnapped edge never covers its own snapped band.
      const window = {
        ...planned,
        top: Math.floor(top * resolution + 1e-7) / resolution,
        bottom:
          Math.ceil(
            Math.max(requiredBottom, Math.min(contentHeight, top + extent)) * resolution - 1e-7,
          ) / resolution,
      }
      const padded = captureDemand([...frames, ...presenters]).map(part => ({
        // Cache padding is separate from the optical reach and presenter sample inset.
        x: part.x - 32,
        y: (root ? 0 : rect.y) + window.top - scroll.y,
        width: part.width + 64,
        height: window.bottom - window.top,
      }))
      // The document plane is clipped to the viewport's sides (clipFor): paint beyond them is
      // never composed, so it is not rasterized either.
      const sides = (parts: PageRect[]) => (root ? withinViewportSides(parts, view.innerWidth) : parts)
      let demand = sides(padded)
      if (!root) {
        for (let ancestor: HTMLElement | null = host; ancestor; ancestor = ancestor.parentElement) {
          const style = getComputedStyle(ancestor)
          if (
            [
              'borderTopLeftRadius',
              'borderTopRightRadius',
              'borderBottomLeftRadius',
              'borderBottomRightRadius',
            ].some(
              property =>
                Number.parseFloat(style[property as keyof CSSStyleDeclaration] as string) > 0,
            )
          )
            throw new UnsupportedPaint(ancestor, 'rounded scrolling clip')
        }
      }
      // An opaque document plane in WebKit is uploaded from its readback bytes (planeImage).
      const inBytes = webkit && root
      const captureSupported = async () => {
        if (inBytes && options.spread) {
          const strips = await captureInStrips(host, frames, resolution, {
            demand,
            excluded,
            stale: options.spread.stale,
            // The other providers of this page capture the same rows of the same document.
            share: `${resolution}:${window.top}:${window.bottom}`,
          })
          await admitStaticImages(strips.sampledImages)
          const image = pixelImage(strips.columns, strips.rows)
          keepSourcePixels(image, strips.bytes)
          return {
            origin: strips.origin,
            width: strips.width,
            height: strips.height,
            canvasColor: strips.canvasColor,
            image,
          }
        }
        const capture = capturePage(host, frames, resolution, {
          demand,
          plane: host,
          excluded,
          transparent: !root,
        })
        try {
          await admitStaticImages(capture.sampledImages)
          const bitmapStarted = traceStageStart()
          const image = await planeImage(capture.canvas, inBytes, webkit)
          traceStage('page-capture-bitmap', bitmapStarted)
          return {
            origin: capture.origin,
            width: capture.width,
            height: capture.height,
            canvasColor: capture.canvasColor,
            image,
          }
        } finally {
          const releaseStarted = traceStageStart()
          capture.canvas.width = capture.canvas.height = 0
          traceStage('page-capture-release', releaseStarted)
        }
      }
      let capture: Awaited<ReturnType<typeof captureSupported>>
      try {
        capture = await captureSupported()
      } catch (error) {
        if (!(error instanceof UnsupportedPaint)) throw error
        // Retry only a padding failure, not unsupported paint inside required support.
        const unpadded = sides(padded.map(part => ({ ...part, x: part.x + 32, width: part.width - 64 })))
        const rejected = paintInkBounds(error.element, host.ownerDocument.defaultView!.getComputedStyle(error.element))
        if (error.reason !== 'capture demand outside scope' && (!rejected || unpadded.some(part =>
          rejected.x < part.x + part.width && rejected.x + rejected.width > part.x &&
          rejected.y < part.y + part.height && rejected.y + rejected.height > part.y,
        ))) throw error
        demand = unpadded
        capture = await captureSupported()
      }
      const { image } = capture
      const id = `page-plane-${index}`
      const key = `${id}:${revision}:front`
      images.push({ slot: id, key, image })
      planes.push({
        id,
        key,
        demand: demand.map(part => ({
          ...part,
          x: part.x + scroll.x - (root ? 0 : rect.x),
          y: part.y + scroll.y - (root ? 0 : rect.y),
        })),
        host,
        document: root,
        window,
        resolution,
        origin: { x: capture.origin.x + scroll.x - (root ? 0 : rect.x), y: window.top },
        width: capture.width,
        height: capture.height,
        fill: capture.canvasColor
          ? [capture.canvasColor[0] / 255, capture.canvasColor[1] / 255, capture.canvasColor[2] / 255, 1]
          : [0, 0, 0, 0],
      })
    }
    if (!pageWindowsCover(planes, presenters))
      throw new UnsupportedPaint(scope, 'presenter extends beyond captured window')
    admit?.(planes)
    return { planes, images }
  } catch (error) {
    for (const { image } of images) image.close()
    throw error
  }
}
