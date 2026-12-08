import { captureArea, capturePage, UnsupportedPaint, type PageRect } from './capture.ts'

/**
 * A capture rasterized and read back in strips of pixel rows, one strip per animation frame.
 *
 * A theme switch repaints the whole page, and each provider captures its whole document plane
 * again: at the Duo geometry (951 x 576 pt, DPR 3) that is 9.5 and 17.8 Mpx, and the raster
 * and readback held one frame for 150 to 250 ms. The glass is hidden behind its CSS material
 * while it captures, so splitting the same work over frames costs nothing visible, and the page
 * keeps animating meanwhile.
 *
 * Strips from every provider in a window share one queue: the first strip runs at once, then at
 * most one strip runs in each animation frame. Each strip is sized from the measured cost of the
 * strips before it, to take about `STRIP_BUDGET_MS`.
 */
const STRIP_BUDGET_MS = 8
/** The cost assumed before a window has timed a strip (Catalyst, Duo geometry: 4 to 7). */
const INITIAL_MS_PER_MEGAPIXEL = 8
const MIN_STRIP_PIXELS = 250_000
/** Restarts after the content moves between strips before the rest is captured in one strip. */
const MAX_STRIP_RESTARTS = 2

type StripQueue = { waiting: (() => void)[]; frame: number; msPerMegapixel: number }
const queues = new WeakMap<Window, StripQueue>()

function queueOf(view: Window) {
  let queue = queues.get(view)
  if (!queue) {
    queue = { waiting: [], frame: 0, msPerMegapixel: INITIAL_MS_PER_MEGAPIXEL }
    queues.set(view, queue)
  }
  return queue
}

/** Lets the next waiting strip run, and holds the rest of this frame. A frame with nobody
 * waiting leaves the queue idle, so the next strip runs as soon as it asks. */
function grant(view: Window, queue: StripQueue) {
  const next = queue.waiting.shift()
  if (!next) {
    queue.frame = 0
    return
  }
  queue.frame = view.requestAnimationFrame(() => grant(view, queue))
  next()
}

function stripTurn(view: Window) {
  const queue = queueOf(view)
  return new Promise<void>(resolve => {
    queue.waiting.push(resolve)
    if (!queue.frame) grant(view, queue)
  })
}

export class CaptureSuperseded extends DOMException {
  constructor() {
    super('A newer page change replaced this glass capture', 'AbortError')
  }
}

type StripCapture = Awaited<ReturnType<typeof rasterStrips>>
type CaptureOptions = {
  demand: readonly PageRect[]
  excluded: ReadonlySet<Element>
  stale: () => boolean
  /** Providers of the same page whose captures have the same key and start in the same task
   * share one capture of the union of their demands (the same rows, wider columns). */
  share?: string
}

/** A shared capture that has not started yet: providers can still join it. */
type OpenCapture = {
  key: string
  demand: PageRect[]
  stale: (() => boolean)[]
  result: Promise<StripCapture>
}
const open = new WeakMap<HTMLElement, OpenCapture>()

/**
 * `rasterStrips`, shared with the other providers of the page that ask for the same capture of
 * `host` in this task. Two providers of one page capture the same document at the same
 * resolution; when a theme switch repaints it, both capture again in the same frame, and one
 * capture spanning both of their demands costs a third less than two (Duo geometry: 17.8 Mpx
 * instead of 9.5 + 17.8). Each provider then holds the same bytes as its own image.
 *
 * Unsupported paint is judged per provider: when a shared capture fails, each provider captures
 * its own demand alone, so another provider's paint never decides its material.
 */
export async function captureInStrips(
  host: HTMLElement,
  frames: readonly PageRect[],
  resolution: number,
  options: CaptureOptions,
): Promise<StripCapture> {
  if (options.share === undefined)
    return rasterStrips(host, frames, resolution, options.demand, options.excluded, options.stale)
  let capture = open.get(host)
  const joined = capture?.key === options.share
  if (capture && joined) {
    capture.demand.push(...options.demand)
    capture.stale.push(options.stale)
  } else {
    const created: OpenCapture = {
      key: options.share,
      demand: [...options.demand],
      stale: [options.stale],
      result: Promise.resolve().then(() => {
        // Everyone who asked in this task has joined; the area is final from here.
        if (open.get(host) === created) open.delete(host)
        const everyoneStale = () => created.stale.every(stale => stale())
        return rasterStrips(
          host,
          frames,
          resolution,
          created.demand,
          options.excluded,
          everyoneStale,
        )
      }),
    }
    open.set(host, created)
    capture = created
  }
  const shared = capture
  try {
    const result = await shared.result
    if (options.stale()) throw new CaptureSuperseded()
    // Each provider installs the capture in a frame of its own, without a strip: its upload
    // writes the whole capture to that provider's texture.
    await stripTurn(host.ownerDocument.defaultView!)
    return result
  } catch (error) {
    if (!(error instanceof UnsupportedPaint) || shared.stale.length === 1) throw error
    return rasterStrips(host, frames, resolution, options.demand, options.excluded, options.stale)
  }
}

/**
 * Rasterizes an opaque capture of `host` (as `capturePage` with `demand` would) strip by strip
 * and returns its straight RGBA bytes. `demand` is in presented viewport coordinates when this
 * starts; if the content scrolls between strips, each strip follows it (by the host's own box),
 * so every strip lands on the same pixel grid. Throws `CaptureSuperseded` once `stale()` is true.
 */
async function rasterStrips(
  host: HTMLElement,
  frames: readonly PageRect[],
  resolution: number,
  demand: readonly PageRect[],
  excluded: ReadonlySet<Element>,
  stale: () => boolean,
) {
  const view = host.ownerDocument.defaultView!
  const queue = queueOf(view)
  const area = captureArea(demand, resolution)
  const anchor = host.getBoundingClientRect().y
  const bytes = new Uint8ClampedArray(area.columns * area.rows * 4)
  const sampledImages = new Set<HTMLImageElement>()
  let canvasColor: number[] | undefined
  // How far the content had moved when the current run of strips began. Every strip of one run
  // must see the same offset: strips taken either side of a scroll would not join, and the seam
  // between them is a change no paint check can see. So a move between strips starts the run
  // again, and after a few restarts the rest is captured in one strip, which cannot tear.
  let offset: number | undefined
  let restarts = 0
  for (let row = 0; row < area.rows;) {
    await stripTurn(view)
    if (stale()) throw new CaptureSuperseded()
    const moved = host.getBoundingClientRect().y - anchor
    if (offset === undefined) offset = moved
    else if (Math.abs(moved - offset) > 1e-3 / resolution) {
      offset = moved
      row = 0
      restarts++
    }
    const started = performance.now()
    const budgetPixels = (STRIP_BUDGET_MS / queue.msPerMegapixel) * 1e6
    const rows = restarts > MAX_STRIP_RESTARTS
      ? area.rows - row
      : Math.min(
          area.rows - row,
          Math.max(1, Math.floor(Math.max(MIN_STRIP_PIXELS, budgetPixels) / area.columns)),
        )
    // Whole device pixels keep the run on the bitmap's pixel grid; the run's common sub-pixel
    // offset is far inside the glass blur.
    const scrolled = Math.round(offset * resolution) / resolution
    const strip = capturePage(host, frames, resolution, {
      demand: demand.map(part => ({ ...part, y: part.y + scrolled })),
      plane: host,
      excluded,
      area: {
        ...area,
        y: area.y + scrolled + row / resolution,
        height: rows / resolution,
        rows,
      },
    })
    try {
      const pixels = strip.canvas.getContext('2d')!.getImageData(0, 0, area.columns, rows).data
      bytes.set(pixels, row * area.columns * 4)
    } finally {
      strip.canvas.width = strip.canvas.height = 0
    }
    for (const image of strip.sampledImages) sampledImages.add(image)
    canvasColor ??= strip.canvasColor
    const megapixels = (area.columns * rows) / 1e6
    const measured = (performance.now() - started) / megapixels
    // Follows a changing cost (other work, a cold image decode) without trusting one strip.
    queue.msPerMegapixel = queue.msPerMegapixel * 0.5 + measured * 0.5
    row += rows
  }
  return {
    bytes,
    sampledImages: [...sampledImages],
    canvasColor,
    origin: { x: area.x, y: area.y },
    width: area.width,
    height: area.height,
    columns: area.columns,
    rows: area.rows,
  }
}
