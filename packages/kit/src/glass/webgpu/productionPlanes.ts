import { keyboardBackdrop } from './keyboardBackdrop.ts'
import type { MirrorNode } from '../lens/Scene.tsx'
import { uncoveredRows, type SampleRect } from './captureBands.ts'
import { searchBackdropScroll } from '../../search/searchBackdrop.ts'
import { LazyRegularMaterialContext } from '../regularMaterialContext.ts'
import type { Appearance } from '../lens/theme.ts'
import type { RuntimeGeometry, SurfaceRenderSpec } from '../renderSpecs.ts'
import type { BackdropLayer } from '../worker/protocol.ts'
import { measureProductionSource, type MeasuredSource } from './capture.ts'
import { mirrorExtentOf } from '../lens/mirrorExtents.ts'
import { unmeasuredSource } from './measureSource.ts'
import {
  budgetedWindow,
  keptTiles,
  stampCapture,
  stampHolds,
  damagedRows,
  damagedTiles,
  PROVISIONAL,
  restampCapture,
  stampState,
  type CaptureStamp,
  type DamagedElement,
  tiledSignature,
  tileFingerprints,
  tileRuns,
  tileSpan,
  type CaptureTiles,
} from './captureTiles.ts'
import { reportGlassError } from '../errors.ts'
import { CAPTURE_CONTEXT } from './captureContext.ts'
import {
  backdropOwner,
  backdropClip,
  cssColor,
  effectiveBackground,
  paintsFill,
} from './backdropLayers.ts'
import { atRest, presentationTravel } from '../presentationFrame.ts'
import { pinnedTopLayer, type PinnedTop } from './productionPinnedTop.ts'
import { demandBands, type CaptureBand, type PlaneDemand } from './captureDemand.ts'
import type { SourceBand } from './preparedSourcePixels.ts'
import { glassNow, glassTiming, traceStage, traceStageStart } from './profile.ts'
import {
  planCaptureWindow,
  filterCaptureNodes,
  ACCELERATED_CANVAS_PIXELS,
  texelCount,
  tilePoints,
  type CaptureWindow,
} from '../captureWindow.ts'

export type MaterialContext = { sample: LazyRegularMaterialContext['sample'] }
/** An installed plane capture: worker image key and the settled viewport geometry it was taken at. */
export type PlaneEntry = {
  searchAnchor?: MeasuredSource['searchAnchor']
  keyboardAnchor?: MeasuredSource['keyboardAnchor']
  window?: CaptureWindow
  /** The only rows the capture holds: the ones glass samples (captureDemand.ts). */
  bands?: readonly CaptureBand[]
  /** A scrolling plane's capture, tile by tile (captureTiles.ts). */
  tiles?: CaptureTiles
  signature: string
  /** What the capture's pixels depend on beyond its signature (rasterInputs in
   * productionPrepare.ts), when every photo it drew was confirmed drawn. Undefined otherwise: a
   * damaged plane without it is always drawn again. */
  verifiable?: string
  key: string
  revision: number
  origin: { x: number; y: number }
  width: number
  height: number
  resolution: number
  host: HTMLElement
  appearance: Appearance
  text: string
}
/** Dynamic Type: the root's resolved system body size. A capture made at another text size is stale. */
export const textKey = () => {
  const root = document.querySelector('[data-satin-root]')
  return root ? getComputedStyle(root).fontSize : ''
}
export type Plane = {
  id: string
  host: HTMLElement
  measured: MeasuredSource
  origin: { x: number; y: number }
  clip: readonly [number, number, number, number]
  fill: readonly [number, number, number, number]
  width: number
  height: number
  signature: string
  /** Set by its raster: see PlaneEntry.verifiable. */
  verifiable?: string
  hidden?: boolean
  window?: CaptureWindow
  /** The only rows the capture holds: the ones glass samples (captureDemand.ts). */
  bands?: readonly CaptureBand[]
  /** The height of the host's whole content in points (a window holds a part of it). */
  contentHeight: number
  /** A scrolling plane's capture, tile by tile, and the tiles it keeps from the capture it
   * replaces (captureTiles.ts). `measured` then holds only the nodes of the tiles it draws when
   * the others were not measured again. */
  tiles?: CaptureTiles & {
    kept: readonly number[]
    /** Whether `measured` holds the nodes of every tile (false: the kept tiles were not measured). */
    measured: boolean
  }
}
/** A fresh capture of a plane, with the signature it installs under. */
export type PlaneCapture = { bitmap: ImageBitmap; signature: string }
/** Page background behind every plane, straight RGB. */
export type PageColour = readonly [number, number, number]
/** What every plane of one preparation is captured at. */
export type PlaneCaptureFrame = {
  page: PageColour
  resolution: number
  appearance: Appearance
  /** Glass is waiting for this capture (ProductionGlassRuntime.coverFor): a presentation that
   * moves elsewhere (a sheet held for its glass) does not delay a plane that is not in it. */
  covering?: boolean
}

const roundToSixtyFourth = (value: number) => Math.round(value * 64) / 64

/** What the runtime knows about a plane when its capture window is chosen (captureWindow.ts,
 * "Bounded capture"). */
export type PlaneWindowHint = {
  /** What the plane holds now, installed or resident: a window, the whole content, or nothing. */
  current?: CaptureWindow | 'full'
  /** The bands it holds instead of its whole content (captureDemand.ts). */
  bands?: readonly CaptureBand[]
  /** The scene is idle: an entry window may grow. */
  grow: boolean
  /** The host's scroll speed in points per second (positive: towards the end of the content). */
  velocity: number
  /** What glass samples, for a host that does not scroll (captureDemand.ts). */
  demand?: PlaneDemand
  /** The tiles the plane's installed capture holds (captureTiles.ts). */
  tiles?: CaptureTiles
  /** The plane is damaged: its tiles are measured again, whatever their stamp. */
  damaged?: boolean
  /** Measure the window in full, whatever the stamp (its tiles are still kept where their
   * fingerprints did not change). */
  remeasure?: boolean
  /** Font loads so far (ProductionGlassRuntime.fontGeneration) and the text size (textKey): part
   * of the tiles' key. */
  fonts?: number
  text?: string
  /** Photos the plane draws as unavailable (photoRecovery.ts): part of their tiles' fingerprints. */
  unavailable?: ReadonlySet<string>
}

/** The window a host is captured for; undefined captures its whole content. A vertically
 * scrolling host gets a scroll window; one that does not scroll, the rows glass samples. */
function boundedCaptureRange(
  host: HTMLElement,
  rect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
  resolution: number,
  hint: PlaneWindowHint,
): { window?: CaptureWindow; bands?: readonly CaptureBand[] } {
  const viewport = Math.max(1, host.clientHeight || rect.height)
  const contentHeight = host.scrollHeight
  if (!Number.isFinite(contentHeight)) return {}
  if (contentHeight <= viewport + 0.5) {
    if (!hint.demand) return {}
    const bands = demandBands({
      host: rect,
      contentHeight: Math.max(rect.height, contentHeight),
      resolution,
      demand: hint.demand,
      current: hint.bands ?? (hint.current === 'full' ? 'full' : undefined),
    })
    return bands ? { bands } : {}
  }
  const scrollTop = Math.max(0, Math.min(host.scrollTop, contentHeight - viewport))
  const target = planCaptureWindow({
    scrollTop,
    viewport,
    contentHeight,
    resolution,
    current: hint.current,
    grow: hint.grow,
    velocity: hint.velocity,
    tiled: true,
  })
  // A capture adds a bounded number of tiles; a window still short of its lead moves on at the
  // next scroll event (captureWindowExhausted).
  const window = budgetedWindow(
    hint.current,
    target,
    { top: scrollTop, viewport, contentHeight, velocity: hint.velocity },
    resolution,
  )
  return { window }
}

/** Invalid scroll geometry must fail before a full-content canvas reaches the GPU. */
function assertCaptureHeight(
  id: string,
  host: HTMLElement,
  height: number,
  resolution: number,
  window?: CaptureWindow,
) {
  const pixels = texelCount(height, resolution)
  if (!Number.isFinite(pixels) || pixels <= 0 || pixels > ACCELERATED_CANVAS_PIXELS)
    throw Error(
      `Glass plane ${id} capture height ${pixels}px exceeds the ${ACCELERATED_CANVAS_PIXELS}px limit: ` +
        `window=${window ? `${window.top}..${window.bottom}` : 'full'}, ` +
        `clientHeight=${host.clientHeight}, scrollHeight=${host.scrollHeight}, ` +
        `axis=${host.getAttribute('data-satin-scroll-axis')}. ` +
        'A long list requires a bounded scrollport and capture window.',
    )
}

/**
 * A presentation changes the layer stack, but a scrolling plane underneath it
 * often still holds the exact window. Reuse the installed signature as well as
 * its pixels, without rebuilding fingerprints, signatures or a tile plan.
 * Always read the current clip, origin and scroll anchors. Banded demand,
 * damaged tiles and new coverage go through normal measurement.
 */
export function presentationPlane(
  id: string,
  host: HTMLElement,
  frame: PlaneCaptureFrame,
  installed: PlaneEntry,
  hint: PlaneWindowHint,
): Plane | undefined {
  const { tiles, window } = installed
  if (
    !tiles ||
    !window ||
    tiles !== hint.tiles ||
    installed.host !== host ||
    hint.damaged ||
    hint.remeasure ||
    hint.unavailable?.size ||
    frame.resolution !== installed.resolution ||
    frame.appearance !== installed.appearance ||
    (globalThis as { __SATIN_MIRROR_AUDIT__?: unknown }).__SATIN_MIRROR_AUDIT__ ||
    tiles.fingerprints.some(print => print.startsWith(PROVISIONAL)) ||
    !stampHolds(tiles.stamp)
  )
    return
  const travel = presentationTravel(host)
  const rect = atRest(host.getBoundingClientRect(), travel)
  const next = boundedCaptureRange(
    host,
    {
      left: rect.x,
      top: rect.y,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
      width: rect.width,
      height: rect.height,
    },
    frame.resolution,
    hint,
  ).window
  if (!next || next.top !== window.top || next.bottom !== window.bottom) return
  const clip = backdropClip(host, travel)
  if (!clip) return
  const fill = effectiveBackground(host, frame.page)
  const width =
    Math.max(1, Math.ceil(roundToSixtyFourth(rect.width) * frame.resolution)) / frame.resolution
  if (width !== installed.width || tiles.key !== tilesKey(width, frame, fill, hint)) return
  const measured = unmeasuredSource(host)
  const contentHeight = Math.max(roundToSixtyFourth(rect.height), measured.layout.contentHeight)
  return {
    id,
    host,
    clip,
    fill,
    contentHeight,
    window: next,
    width: installed.width,
    height: installed.height,
    signature: installed.signature,
    origin: { x: rect.x, y: rect.y + next.top },
    measured: {
      ...measured,
      top: -next.top,
      left: 0,
      layout: { ...measured.layout, contentHeight: next.bottom },
    },
    tiles: { ...tiles, kept: tiles.rows.map((_, i) => tiles.first + i), measured: false },
  }
}

/** Measure one backdrop host as a plane (undefined when it is clipped out of the screen). A hidden
 * plane (a collapsed sidebar's navigation source) keeps its capture but shows nothing. With a
 * `windowHint` a scrolling host is measured and captured for a bounded window (the default in
 * production); without one, for its whole content. */
export async function measurePlane(
  host: HTMLElement,
  frame: PlaneCaptureFrame,
  planeId: (host: HTMLElement) => string,
  hidden = false,
  windowHint?: (id: string, host: HTMLElement) => PlaneWindowHint,
  /** Measure exactly this window (a window pinned at the top of a list), whatever the host's
   * scroll offset and whatever the plane holds. */
  forcedWindow?: CaptureWindow,
  /** Publish the immutable capture bounds before asynchronous source measurement. */
  captureChosen?: (id: string, capture: Pick<PlaneEntry, 'host' | 'window' | 'width'>) => void,
): Promise<Plane | undefined> {
  const { page, resolution, appearance } = frame
  const id = planeId(host)
  const initialRect = host.getBoundingClientRect()
  // Held and travelling sheets are captured in their resting frame. Choose
  // demand bands in that same frame; offscreen entrance coordinates otherwise
  // select unrelated rows and fail every subsequent coverage check.
  const initialTravel = presentationTravel(host)
  const initialRestingRect = {
    left: initialRect.left - initialTravel.x,
    top: initialRect.top - initialTravel.y,
    right: initialRect.right - initialTravel.x,
    bottom: initialRect.bottom - initialTravel.y,
    width: initialRect.width,
    height: initialRect.height,
  }
  const hint = !forcedWindow ? windowHint?.(id, host) : undefined
  const bounded = hint ? boundedCaptureRange(host, initialRestingRect, resolution, hint) : {}
  const bands = bounded.bands
  const captureRange = forcedWindow ?? bounded.window
  assertCaptureHeight(
    id,
    host,
    captureRange
      ? captureRange.bottom - captureRange.top
      : Math.max(1, initialRect.height, Number.isFinite(host.scrollHeight) ? host.scrollHeight : 0),
    resolution,
    captureRange,
  )
  captureChosen?.(id, { host, window: captureRange, width: initialRect.width })
  // A scrolling plane is captured in tiles (captureTiles.ts). The tiles its installed capture
  // holds are kept unmeasured while their stamp holds: only the others are measured.
  const plan =
    hint && !bands ? planTiles(host, initialRestingRect, frame, hint, captureRange) : undefined
  const measure = (range: MirrorRange | undefined) =>
    measureProductionSource(host, false, 'viewport', range, true, !!frame.covering)
  // Band coverage participates in mirror reuse; the resting presentation frame is unchanged.
  const measured = !plan?.kept.length
    ? await measure(captureRange ?? (bands ? bandsRange(bands) : undefined))
    : plan.measure
      ? await measure(plan.measure)
      : unmeasuredSource(host)
  const travel = presentationTravel(host)
  const clip = hidden ? ([0, 0, 0, 0] as const) : backdropClip(host, travel)
  if (!clip) return
  const rect = atRest(host.getBoundingClientRect(), travel)
  const fill = effectiveBackground(host, page)
  // Texel-exact extent: the plane's image maps 1:1 onto device pixels.
  const width = Math.max(1, Math.ceil(roundToSixtyFourth(rect.width) * resolution)) / resolution
  const contentHeight = Math.max(roundToSixtyFourth(rect.height), measured.layout.contentHeight)
  // Keep measurement, raster coordinates and signature on the same immutable window.
  // A subsequent scroll schedules another preparation; it must not reinterpret this snapshot.
  const window = captureRange
  const height = window
    ? window.bottom - window.top
    : Math.max(1, Math.ceil(contentHeight * resolution)) / resolution
  // DOM measurement can discover content beyond scrollHeight. Recheck the final raster extent.
  assertCaptureHeight(id, host, height, resolution, window)
  const windowed = window
    ? filterCaptureNodes(measured.layout.nodes, window)
    : bands
      ? filterBandNodes(measured.layout.nodes, bands)
      : measured.layout.nodes
  // A tiled capture leaves out the host's own background (it follows the scroll, and the fill
  // paints it), or, when it is not the fill, its scroll offset is part of the plane's stamp.
  const scrollport = plan ? scrollportBackground(host, windowed, fill) : undefined
  const nodes = scrollport?.nodes ?? windowed
  const signatureStarted = traceStageStart()
  const geometry = [
    width,
    height,
    resolution,
    appearance,
    fill,
    // The window's pixels identify the capture; the scrollport height it records does not (a
    // kept window takes the new height when the keyboard comes or goes: nothing to capture).
    window ? [window.top, window.bottom] : measured.layout.contentHeight,
    bands?.map(band => [band.top, band.bottom]) ?? null,
  ]
  const tileKey = plan ? tilesKey(width, frame, fill, hint) : ''
  if (
    plan?.damaged.length &&
    (!damageMeasured(host, plan, resolution) ||
      !layoutKeptOutsideDamage(host, plan, nodes, resolution, hint!.unavailable))
  ) {
    glassTiming('tile-damage-outgrown', glassNow())
    // A damaged subtree now reaches tiles that were kept, or something outside it moved: measure
    // the window in full.
    return measurePlane(
      host,
      frame,
      planeId,
      hidden,
      (planeId, host) => ({ ...windowHint!(planeId, host), remeasure: true }),
      undefined,
      captureChosen,
    )
  }
  if (plan?.kept.length && plan.key !== tileKey) {
    // The kept tiles were judged on a width or fill that changed while measuring: measure again.
    return measurePlane(
      host,
      frame,
      planeId,
      hidden,
      (planeId, host) => {
        const again = windowHint!(planeId, host)
        return { ...again, damaged: true }
      },
      undefined,
      captureChosen,
    )
  }
  const tiles = plan && {
    ...plan.span,
    ...(await tileState(host, plan, nodes, tileKey, resolution, hint!, window, {
      followsScroll: !!scrollport?.follows,
      drawn: measured => scrollportBackground(host, measured, fill).nodes,
    })),
  }
  const signature = tiles
    ? tiledSignature([...geometry, tileKey], tiles.first, tiles.fingerprints)
    : untiledSignature(geometry, nodes)
  traceStage('plane-signature', signatureStarted, () => `${signature.length} chars`)
  return {
    id,
    host,
    measured: {
      ...measured,
      top: -(window?.top ?? 0),
      left: 0,
      layout: {
        ...measured.layout,
        nodes,
        contentHeight: window?.bottom ?? measured.layout.contentHeight,
      },
    },
    origin: { x: rect.x, y: rect.y + (window?.top ?? 0) },
    window,
    ...(bands ? { bands } : {}),
    clip,
    fill,
    width,
    height,
    hidden,
    contentHeight,
    signature,
    ...(tiles ? { tiles } : {}),
  }
}

/** What a scrolling host paints for its own box. A scroll container's background is fixed to its
 * scrollport (CSS Backgrounds, `background-attachment: scroll`), so measured in content space every
 * node of the host's own box (its background colour, a background image or gradient, an absolute
 * pseudo-element) lies wherever the list has scrolled to: it is not content of any tile. A plain
 * background colour that paints the plane's fill is left out (the fill paints the same pixels).
 * Anything else the host paints for itself makes the capture follow the scroll: its scroll offset
 * is part of the stamp, so every scroll measures the window and draws the tiles that changed. */
function scrollportBackground(
  host: HTMLElement,
  nodes: readonly MirrorNode[],
  fill: readonly number[],
) {
  const own = nodes.filter(node => node.hostBox)
  if (!own.length) return { nodes, follows: false }
  const [only] = own
  const paintsOnlyFill =
    own.length === 1 &&
    only.kind === 'rect' &&
    !only.clips?.length &&
    !only.radius &&
    Math.abs(only.height - host.clientHeight) < 1 &&
    paintsFill(only.color, fill)
  if (paintsOnlyFill) return { nodes: nodes.filter(node => node !== only), follows: false }
  return { nodes, follows: true }
}

/** The signature of a capture that is not tiled: its geometry and every node it draws. */
function untiledSignature(geometry: readonly unknown[], nodes: readonly MirrorNode[]) {
  return JSON.stringify([
    ...geometry,
    // Region foreground is composited above its own glass and is excluded by
    // drawProductionSource. Its movement must not invalidate the backdrop.
    // Retain all ordinary nodes so reflow and real paint changes still recapture.
    // Generated IDs can shift when excluded nodes are inserted or removed.
    // They do not affect rasterization; keep node order and all paint inputs.
    nodes.filter(node => !node.regionId).map(node => ({ ...node, id: undefined })),
  ])
}

type MirrorRange = Parameters<typeof measureProductionSource>[3]
type TilePlan = {
  span: ReturnType<typeof tileSpan>
  /** Tiles of the installed capture kept without measuring them (their stamp holds). */
  kept: readonly number[]
  /** The rows to measure when some tiles are kept: the other tiles, or nothing. */
  measure?: MirrorRange
  /** Width, resolution, appearance and fill the kept tiles were judged on. */
  key: string
  held?: CaptureTiles
  /** Elements whose subtree changed under the held stamp: their tiles are measured again. */
  damaged: readonly DamagedElement[]
  /** The tiles measured again for them (in the span, not kept). */
  remeasured: readonly number[]
  /** The stamp of this capture when it measures damaged tiles (taken before measuring). */
  stamp?: CaptureStamp
}

/** What every tile of a capture is drawn with besides its nodes: width, resolution, appearance,
 * fill, the text size and the fonts loaded. A loaded font changes glyphs without moving a box, and
 * which tiles it touches is not known: a new key draws every tile again. */
function tilesKey(
  width: number,
  frame: PlaneCaptureFrame,
  fill: readonly number[],
  hint: PlaneWindowHint | undefined,
) {
  return JSON.stringify([
    width,
    frame.resolution,
    frame.appearance,
    fill,
    hint?.text ?? '',
    hint?.fonts ?? 0,
  ])
}

/** The tiles a scrolling plane's capture spans, and those its installed capture holds unchanged
 * (captureTiles.ts). Undefined for a capture whose window is not on the tile grid. */
function planTiles(
  host: HTMLElement,
  rect: Pick<DOMRect, 'width' | 'height'>,
  frame: PlaneCaptureFrame,
  hint: PlaneWindowHint,
  window: CaptureWindow | undefined,
): TilePlan | undefined {
  const { resolution, page } = frame
  const tile = tilePoints(resolution)
  const top = window?.top ?? 0
  if (Math.abs(top / tile - Math.round(top / tile)) > 1e-6) return undefined
  const bottom = window?.bottom ?? Math.max(roundToSixtyFourth(rect.height), host.scrollHeight)
  const span = tileSpan(top, bottom, resolution)
  const width = Math.max(1, Math.ceil(roundToSixtyFourth(rect.width) * resolution)) / resolution
  const key = tilesKey(width, frame, effectiveBackground(host, page), hint)
  const held = hint.tiles
  const state = held && !hint.damaged && !hint.remeasure ? stampState(held.stamp) : undefined
  if (state && !state.holds) glassTiming('tile-stamp-ended', glassNow(), state.ended)
  const damaged = state?.holds ? state.damaged : []
  const remeasured = new Set(damaged.flatMap(entry => damagedTiles(host, entry, resolution)))
  const kept = state?.holds
    ? keptTiles(held, span.first, span.rows, key).filter(index => !remeasured.has(index))
    : []
  if (damaged.length)
    glassTiming('tile-damage', glassNow(), () => {
      const causes = [...new Set(damaged.map(entry => entry.cause))].join(' ')
      return `${damaged.length} elements (${causes}), tiles ${[...remeasured].join(',')}`
    })
  const fresh = span.rows
    .map((_, index) => span.first + index)
    .filter(index => !kept.includes(index))
  const runs = tileRuns(fresh).map(run => ({
    top: run.first * tile,
    bottom: Math.min(bottom, (run.first + run.count) * tile),
  }))
  const measure = runs.length
    ? { top: runs[0].top, bottom: runs.at(-1)!.bottom, bands: runs }
    : undefined
  return {
    span,
    kept,
    measure,
    key,
    held,
    damaged: kept.length ? damaged : [],
    remeasured: fresh.filter(index => remeasured.has(index)),
    stamp: kept.length && damaged.length ? restampCapture(held!.stamp) : undefined,
  }
}

/** Whether every node the damaged tiles hold outside the damaged elements' rows (where they were
 * and where they are) is as the held capture recorded it. A damaged element whose change moved
 * anything else (a margin, an offset, a transform pushing the rows below) changes those nodes:
 * the tiles it did not reach may have moved too. */
function layoutKeptOutsideDamage(
  host: HTMLElement,
  plan: TilePlan,
  nodes: readonly MirrorNode[],
  resolution: number,
  unavailable?: ReadonlySet<string>,
) {
  const held = plan.held!
  const rows = plan.damaged.flatMap(entry => {
    const fresh = mirrorExtentOf(host, entry.element)
    return [entry, ...(fresh ? [{ element: entry.element, extent: fresh }] : [])].flatMap(reach =>
      damagedRows(host, reach),
    )
  })
  const outside = (node: { y: number; height: number }) =>
    !rows.some(([top, bottom]) => node.y >= top - 0.5 && node.y + node.height <= bottom + 0.5)
  const { first, count } = plan.span
  const measured = tileFingerprints(nodes, first, count, resolution, unavailable)
  const others = (print: string) =>
    JSON.stringify(
      (JSON.parse(print.replace(PROVISIONAL, '')) as { y: number; height: number }[]).filter(
        outside,
      ),
    )
  return plan.remeasured.every(index => {
    const heldIndex = index - held.first
    if (heldIndex < 0 || heldIndex >= held.fingerprints.length) return true
    return others(held.fingerprints[heldIndex]) === others(measured[index - first])
  })
}

/** Whether every tile a damaged element's subtree reaches now (its reach as this measurement
 * recorded it) was measured: a subtree that grew beyond its old reach (an absolute child that
 * appeared) could have reached a kept tile. */
function damageMeasured(host: HTMLElement, plan: TilePlan, resolution: number) {
  const measured = new Set(
    plan.span.rows
      .map((_, index) => plan.span.first + index)
      .filter(index => !plan.kept.includes(index)),
  )
  return plan.damaged.every(({ element }) => {
    const extent = mirrorExtentOf(host, element)
    if (!extent) return false
    const first = plan.span.first
    const last = first + plan.span.count - 1
    return damagedTiles(host, { element, extent }, resolution).every(
      index => index < first || index > last || measured.has(index),
    )
  })
}

/** Fingerprints, stamp and kept tiles of a tiled capture once its nodes are measured. Tiles kept
 * unmeasured take their installed fingerprints; measured tiles are kept when their fingerprint is
 * unchanged, except that a damaged plane with no changed tile draws every tile again (its damage
 * is a change that no measured node shows, such as decoded image pixels). */
async function tileState(
  host: HTMLElement,
  plan: TilePlan,
  nodes: Parameters<typeof tileFingerprints>[0],
  key: string,
  resolution: number,
  hint: PlaneWindowHint,
  window: CaptureWindow | undefined,
  scrollport: {
    followsScroll: boolean
    /** The nodes of a fresh measurement that tiles draw (scrollportBackground). */
    drawn: (nodes: readonly MirrorNode[]) => readonly MirrorNode[]
  },
) {
  const { span, held } = plan
  const measured = tileFingerprints(nodes, span.first, span.count, resolution, hint.unavailable)
  const heldPrint = (index: number) => held!.fingerprints[index - held!.first]
  const fingerprints = measured.map((print, offset) =>
    plan.kept.includes(span.first + offset) ? heldPrint(span.first + offset) : print,
  )
  if (plan.kept.length) {
    await auditKeptTiles(host, plan, resolution, window, scrollport.drawn, hint.unavailable)
    // A damaged tile measured again is kept too when its fingerprint did not change.
    const kept = plan.damaged.length
      ? keptTiles(held, span.first, span.rows, key, fingerprints)
      : plan.kept
    return { fingerprints, key, stamp: plan.stamp ?? held!.stamp, kept, measured: false }
  }
  let kept = keptTiles(held, span.first, span.rows, key, fingerprints)
  if (hint.damaged && kept.length === span.count) kept = []
  return {
    fingerprints,
    key,
    stamp: stampCapture(host, scrollport.followsScroll),
    kept,
    measured: true,
  }
}

/** The audit hook (`globalThis.__SATIN_MIRROR_AUDIT__`, mirrorReuse.ts): tiles kept unmeasured are
 * measured again and compared; a difference is a GlassError. */
async function auditKeptTiles(
  host: HTMLElement,
  plan: TilePlan,
  resolution: number,
  window: CaptureWindow | undefined,
  drawn: (nodes: readonly MirrorNode[]) => readonly MirrorNode[],
  unavailable?: ReadonlySet<string>,
) {
  const hook = (globalThis as { __SATIN_MIRROR_AUDIT__?: { scans: number; mismatches: string[] } })
    .__SATIN_MIRROR_AUDIT__
  if (!hook || !plan.held) return
  const { span, held } = plan
  const top = span.first * tilePoints(resolution)
  const bottom = window?.bottom ?? top + span.rows.reduce((sum, rows) => sum + rows, 0) / resolution
  const fresh = await measureProductionSource(host, false, 'viewport', { top, bottom })
  const prints = tileFingerprints(
    drawn(fresh.layout.nodes),
    span.first,
    span.count,
    resolution,
    unavailable,
  )
  for (const index of plan.kept) {
    if (prints[index - span.first] === held.fingerprints[index - held.first]) continue
    const detail = `${host.dataset.satinScroll ?? host.tagName}: kept tile ${index} changed unmeasured`
    hook.mismatches.push(detail)
    reportGlassError('presentation', Error(detail), 'backdrop capture', 'stale-capture-tile')
  }
}

/** The rows a banded capture measures: every band, and nothing between them. */
function bandsRange(bands: readonly CaptureBand[]) {
  return { top: bands[0].top, bottom: bands.at(-1)!.bottom, bands }
}

/** The measured nodes a banded capture paints: those that reach into a band (with the raster's
 * paint overflow, as for a window). */
function filterBandNodes<Node extends { y: number; height: number }>(
  nodes: readonly Node[],
  bands: readonly CaptureBand[],
  paintOverflow = 64,
) {
  return nodes.filter(node =>
    bands.some(
      band =>
        node.y + node.height >= band.top - paintOverflow && node.y <= band.bottom + paintOverflow,
    ),
  )
}

/** The plane that holds the navigation source, when it is part of the visible screen. */
export function findVisibleContentPlane(planes: readonly Plane[], contentHost: HTMLElement) {
  return (
    planes.find(plane => plane.host === contentHost) ??
    planes.find(plane => plane.host.contains(contentHost) || contentHost.contains(plane.host))
  )
}

/** The material context of this exact plane set (ids, captures, geometry, scroll): valid only
 * when every plane is unchanged, so a retained set comes back with the context it had. */
export function planeSetContextKey(
  planes: readonly Plane[],
  contentPlane: Plane,
  geometry: RuntimeGeometry,
  page: PageColour,
) {
  return JSON.stringify([
    planes.map(plane => [
      plane.id,
      plane.signature,
      plane.origin,
      plane.clip,
      plane.fill,
      plane.hidden,
      plane === contentPlane ? 0 : plane.host.scrollTop,
      plane === contentPlane ? 0 : plane.host.scrollLeft,
    ]),
    contentPlane.id,
    geometry.width,
    geometry.height,
    page,
  ])
}

/** The visible plane SET and the capture each one holds: a change rebuilds the material context. */
export function visiblePlaneSetKey(
  planes: readonly Plane[],
  installed: ReadonlyMap<string, PlaneEntry>,
  contentPlane: Plane,
  geometry: RuntimeGeometry,
  overlayKey = 'null',
) {
  return JSON.stringify([
    planes
      .filter(plane => !plane.hidden)
      .map(plane => [plane.id, installed.get(plane.id)?.key ?? '']),
    contentPlane.id,
    geometry.width,
    geometry.height,
    overlayKey,
  ])
}

/** A rectangle of the material context that is read back, in its sample coordinates (the
 * navigation plane's content space): x, y, width, height in points. */
export type ContextArea = readonly [number, number, number, number]

type ContextPart = {
  /** The area asked for; rows beyond the composed screen are left out of the read, as before. */
  area: ContextArea
  /** Sample coordinates of the read image's first pixel. */
  origin: readonly [number, number]
  context: LazyRegularMaterialContext
}

/** The composition each context canvas holds now (a later composition replaces it). */
const compositions = new WeakMap<HTMLCanvasElement, number>()
let nextComposition = 0

/** Per-plane capture backing retained for material context composition and worker bitmaps.
 * In document-owned mode, `bands` holds the full-resolution RGBA bytes already read back per tile
 * (no 1x summary canvas, placeholder canvas, or GPU blit); in worker mode, `canvas` holds the
 * full-res destination. */
export type PlaneCanvasEntry = {
  canvas?: HTMLCanvasElement
  signature?: string
  scale?: number
  bands?: readonly SourceBand[]
  width?: number
  height?: number
  fill?: readonly [number, number, number, number]
}

export type ComposedBandLayer = {
  bands: readonly SourceBand[]
  pixelWidth: number
  pixelHeight: number
  resolution: number
  ox: number
  oy: number
  clip?: readonly [number, number, number, number]
  fill: readonly [number, number, number, number]
}

type BandRowRef = { bytes: Uint8Array | Uint8ClampedArray; base: number }

type PreparedBandLayer = {
  layer: ComposedBandLayer
  sorted: readonly SourceBand[]
  fr: number
  fg: number
  fb: number
  fa: number
  x0: number
  x1: number
  y0: number
  y1: number
  d: number
  iox: number
  ioy: number
  integerGrid: boolean
}

function findBandRow(
  sorted: readonly SourceBand[],
  pixelWidth: number,
  sy: number,
): BandRowRef | undefined {
  let lo = 0
  let hi = sorted.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const band = sorted[mid]!
    if (sy < band.row) hi = mid - 1
    else if (sy >= band.row + band.rows) lo = mid + 1
    else {
      const rowBytes = pixelWidth * 4
      const base = (sy - band.row) * rowBytes
      return base + rowBytes <= band.bytes.byteLength ? { bytes: band.bytes, base } : undefined
    }
  }
  return undefined
}

function prepareBandLayers(
  layers: readonly ComposedBandLayer[],
  width: number,
  height: number,
): PreparedBandLayer[] {
  const prepared: PreparedBandLayer[] = []
  for (const layer of layers) {
    const { bands, pixelWidth, pixelHeight, resolution, ox, oy, clip, fill } = layer
    if (pixelWidth <= 0 || pixelHeight <= 0 || resolution <= 0) continue
    const planeW = pixelWidth / resolution
    const planeH = pixelHeight / resolution
    let x0 = Math.max(0, Math.floor(ox))
    let y0 = Math.max(0, Math.floor(oy))
    let x1 = Math.min(width, Math.ceil(ox + planeW))
    let y1 = Math.min(height, Math.ceil(oy + planeH))
    if (clip) {
      x0 = Math.max(x0, Math.floor(clip[0]))
      y0 = Math.max(y0, Math.floor(clip[1]))
      x1 = Math.min(x1, Math.ceil(clip[0] + clip[2]))
      y1 = Math.min(y1, Math.ceil(clip[1] + clip[3]))
    }
    if (x1 <= x0 || y1 <= y0) continue
    const d = Math.round(resolution)
    const integerGrid =
      d >= 1 &&
      Math.abs(resolution - d) < 1e-6 &&
      Math.abs(ox - Math.round(ox)) < 1e-6 &&
      Math.abs(oy - Math.round(oy)) < 1e-6 &&
      (!clip ||
        (Math.abs(clip[0] - Math.round(clip[0])) < 1e-6 &&
          Math.abs(clip[1] - Math.round(clip[1])) < 1e-6 &&
          Math.abs(clip[2] - Math.round(clip[2])) < 1e-6 &&
          Math.abs(clip[3] - Math.round(clip[3])) < 1e-6))
    prepared.push({
      layer,
      sorted: [...bands].sort((a, b) => a.row - b.row),
      fr: Math.round(fill[0] * 255),
      fg: Math.round(fill[1] * 255),
      fb: Math.round(fill[2] * 255),
      fa: Math.round(fill[3] * 255),
      x0,
      x1,
      y0,
      y1,
      d,
      iox: Math.round(ox),
      ioy: Math.round(oy),
      integerGrid,
    })
  }
  return prepared
}

/** Compose one 1x CSS-point row `py` across `[left, left + outW)` into `out` at `dstOffset`. */
function composeBandRow(
  out: Uint8ClampedArray,
  dstOffset: number,
  py: number,
  left: number,
  outW: number,
  pageRgb: readonly [number, number, number],
  layers: readonly PreparedBandLayer[],
  overlayAlpha: number,
) {
  const [pr, pg, pb] = pageRgb
  const end = dstOffset + outW * 4
  for (let i = dstOffset; i < end; i += 4) {
    out[i] = pr
    out[i + 1] = pg
    out[i + 2] = pb
    out[i + 3] = 255
  }

  const right = left + outW
  for (const item of layers) {
    if (py < item.y0 || py >= item.y1) continue
    const x0 = Math.max(left, item.x0)
    const x1 = Math.min(right, item.x1)
    if (x1 <= x0) continue

    const { layer, sorted, d, iox, ioy, integerGrid } = item
    const { pixelWidth, pixelHeight } = layer
    const iy0 = (py - ioy) * d
    if (
      integerGrid &&
      iy0 >= 0 &&
      iy0 + d <= pixelHeight &&
      (x0 - iox) * d >= 0 &&
      (x1 - iox) * d <= pixelWidth
    ) {
      const rowRefs: BandRowRef[] = []
      for (let dy = 0; dy < d; dy++) {
        const ref = findBandRow(sorted, pixelWidth, iy0 + dy)
        if (!ref) break
        rowRefs.push(ref)
      }
      if (rowRefs.length === d) {
        const samples = d * d
        const maxAlpha = samples * 255
        const half = samples >> 1
        const stride = d * 4
        for (let px = x0, dst = dstOffset + (x0 - left) * 4; px < x1; px++, dst += 4) {
          const col = (px - iox) * stride
          let rSum = 0,
            gSum = 0,
            bSum = 0,
            aSum = 0
          for (let dy = 0; dy < d; dy++) {
            const { bytes, base } = rowRefs[dy]!
            for (let dx = 0, o = base + col; dx < d; dx++, o += 4) {
              rSum += bytes[o]!
              gSum += bytes[o + 1]!
              bSum += bytes[o + 2]!
              aSum += bytes[o + 3]!
            }
          }
          if (aSum === maxAlpha) {
            out[dst] = ((rSum + half) / samples) | 0
            out[dst + 1] = ((gSum + half) / samples) | 0
            out[dst + 2] = ((bSum + half) / samples) | 0
            out[dst + 3] = 255
          } else if (aSum > 0) {
            let premulR = 0,
              premulG = 0,
              premulB = 0
            for (let dy = 0; dy < d; dy++) {
              const { bytes, base } = rowRefs[dy]!
              for (let dx = 0, o = base + col; dx < d; dx++, o += 4) {
                const a = bytes[o + 3]!
                premulR += bytes[o]! * a
                premulG += bytes[o + 1]! * a
                premulB += bytes[o + 2]! * a
              }
            }
            const invA = 1 - aSum / maxAlpha
            out[dst] = Math.round(premulR / maxAlpha + out[dst]! * invA)
            out[dst + 1] = Math.round(premulG / maxAlpha + out[dst + 1]! * invA)
            out[dst + 2] = Math.round(premulB / maxAlpha + out[dst + 2]! * invA)
            out[dst + 3] = 255
          }
        }
        continue
      }
    }
    boxFilterRow(out, dstOffset, left, py, x0, x1, item)
  }

  if (overlayAlpha > 0) {
    const keep = 1 - overlayAlpha
    for (let i = dstOffset; i < end; i += 4) {
      out[i] = Math.round(out[i]! * keep)
      out[i + 1] = Math.round(out[i + 1]! * keep)
      out[i + 2] = Math.round(out[i + 2]! * keep)
    }
  }
}

/** Compose one requested 1x CSS-point `area` directly on the CPU from full-resolution plane
 * `SourceBand` bytes using exact box-filter downsampling. Avoids GPU-backed scratch->summary
 * blits, double resampling, and fractional kept-row blur accumulation. */
export function composeBandsArea(
  area: ContextArea,
  width: number,
  height: number,
  contextTop: number,
  page: readonly [number, number, number],
  layers: readonly ComposedBandLayer[],
  overlayAlpha = 0,
):
  | { origin: readonly [number, number]; data: Uint8ClampedArray; width: number; height: number }
  | undefined {
  const [x, y, areaWidth, areaHeight] = area
  const left = Math.max(0, Math.floor(x))
  const top = Math.max(0, Math.floor(y - contextTop))
  const right = Math.min(width, Math.ceil(x + areaWidth))
  const bottom = Math.min(height, Math.ceil(y + areaHeight - contextTop))
  const outW = right - left
  const outH = bottom - top
  if (outW <= 0 || outH <= 0) return undefined

  const data = new Uint8ClampedArray(outW * outH * 4)
  const pageRgb: readonly [number, number, number] = [
    Math.round(page[0] * 255),
    Math.round(page[1] * 255),
    Math.round(page[2] * 255),
  ]
  const prepared = prepareBandLayers(layers, width, height)
  for (let py = top; py < bottom; py++) {
    composeBandRow(data, (py - top) * outW * 4, py, left, outW, pageRgb, prepared, overlayAlpha)
  }
  return { origin: [left, top + contextTop], data, width: outW, height: outH }
}

function boxFilterRow(
  data: Uint8ClampedArray,
  dstOffset: number,
  left: number,
  py: number,
  x0: number,
  x1: number,
  item: PreparedBandLayer,
) {
  const { layer, sorted, fr, fg, fb, fa } = item
  const { pixelWidth, pixelHeight, resolution, ox, oy, clip } = layer
  const clipY0 = clip ? Math.max(py, clip[1]) : py
  const clipY1 = clip ? Math.min(py + 1, clip[1] + clip[3]) : py + 1
  const sy0 = Math.max(0, (clipY0 - oy) * resolution)
  const sy1 = Math.min(pixelHeight, (clipY1 - oy) * resolution)
  if (sy1 <= sy0) return
  const yStart = Math.floor(sy0)
  const yEnd = Math.ceil(sy1)
  const rowRefs: (BandRowRef | undefined)[] = []
  const rowWeights: number[] = []
  for (let sy = yStart; sy < yEnd; sy++) {
    rowRefs.push(findBandRow(sorted, pixelWidth, sy))
    rowWeights.push(Math.min(sy + 1, sy1) - Math.max(sy, sy0))
  }
  const pixelArea = resolution * resolution
  for (let px = x0, dst = dstOffset + (x0 - left) * 4; px < x1; px++, dst += 4) {
    const clipX0 = clip ? Math.max(px, clip[0]) : px
    const clipX1 = clip ? Math.min(px + 1, clip[0] + clip[2]) : px + 1
    const sx0 = Math.max(0, (clipX0 - ox) * resolution)
    const sx1 = Math.min(pixelWidth, (clipX1 - ox) * resolution)
    if (sx1 <= sx0) continue
    const xStart = Math.floor(sx0)
    const xEnd = Math.ceil(sx1)
    let premulR = 0
    let premulG = 0
    let premulB = 0
    let alphaWeight = 0
    for (let ry = 0; ry < rowRefs.length; ry++) {
      const wy = rowWeights[ry]!
      const ref = rowRefs[ry]
      for (let sx = xStart; sx < xEnd; sx++) {
        const w = wy * (Math.min(sx + 1, sx1) - Math.max(sx, sx0))
        if (ref) {
          const at = ref.base + sx * 4
          const a = ref.bytes[at + 3]! / 255
          const wa = w * a
          premulR += ref.bytes[at]! * wa
          premulG += ref.bytes[at + 1]! * wa
          premulB += ref.bytes[at + 2]! * wa
          alphaWeight += wa
        } else {
          const wa = w * (fa / 255)
          premulR += fr * wa
          premulG += fg * wa
          premulB += fb * wa
          alphaWeight += wa
        }
      }
    }
    if (alphaWeight <= 0) continue
    const alpha = Math.min(1, alphaWeight / pixelArea)
    const invA = 1 - alpha
    data[dst] = Math.round(premulR / pixelArea + data[dst]! * invA)
    data[dst + 1] = Math.round(premulG / pixelArea + data[dst + 1]! * invA)
    data[dst + 2] = Math.round(premulB / pixelArea + data[dst + 2]! * invA)
    data[dst + 3] = 255
  }
}

type CpuCompositionBacking = {
  owner: HTMLCanvasElement
  composition: number
  width: number
  height: number
  pageRgb: readonly [number, number, number]
  layers: readonly PreparedBandLayer[]
  overlayAlpha: number
}

/** Single committed CPU band-layer composition slot. Promoted only when a prepare commits so a
 * dropped prepare never invalidates the live `runtime.context`; cleared alongside `this.context`
 * on teardown so prior plane bands are immediately collectible. */
let activeCpuComposition: CpuCompositionBacking | undefined

/** Release any committed CPU composition layers owned by `owner` (called on teardown). */
export function releaseCpuMaterialComposition(owner: HTMLCanvasElement) {
  if (activeCpuComposition?.owner === owner) activeCpuComposition = undefined
}

/** Promote a newly composed lazy CPU material context into the active slot on commit and clear its
 * local `pending` backing so the context itself never pins plane bands across future commits. When
 * a non-CPU (area) context commits for `owner`, clear any prior lazy slot for `owner` then (never
 * at compose time, so a dropped prepare cannot invalidate the committed lazy context). */
export function commitMaterialContext(
  context: MaterialContext | undefined,
  owner?: HTMLCanvasElement,
) {
  if (context instanceof LazyCpuMaterialContext) {
    context.commit()
  } else if (owner && activeCpuComposition?.owner === owner) {
    activeCpuComposition = undefined
  }
}

/** Emit a `material-rows` timing event for any lazy CPU rows composed since the last flush. */
export function flushMaterialRowTiming(context: MaterialContext | undefined, cause: string) {
  if (!(context instanceof LazyCpuMaterialContext)) return
  context.flushRowTiming(cause)
}

/** Diagnostic/test helper: whether `owner` holds a committed CPU composition slot. */
export function activeCpuCompositionOwner() {
  return activeCpuComposition
    ? { owner: activeCpuComposition.owner, composition: activeCpuComposition.composition }
    : undefined
}

type LazyCpuPart = {
  area: ContextArea
  origin: readonly [number, number]
  context: LazyRegularMaterialContext
}

/** Maximum number of ad-hoc parts created for samples outside declared `materialContextAreas`. */
const MAX_AD_HOC_PARTS = 8

/** Per-area row-lazy CPU material context for document-owned captures. Each `materialContextAreas`
 * rectangle (a per-tab strip or the full dock) composes only its own columns on demand, cutting
 * scroll-path CPU work and retained prefix-row memory. Holds its backing locally in `pending`
 * only until commit, then reads through the committed `activeCpuComposition` slot without pinning
 * bands. Never throws on a stale sample: returns `undefined` and emits `material-context-stale`. */
class LazyCpuMaterialContext {
  private readonly owner: HTMLCanvasElement
  private readonly composition: number
  private readonly width: number
  private readonly height: number
  private readonly contextTop: number
  private readonly parts: LazyCpuPart[] = []
  private readonly declaredPartCount: number
  private pending?: CpuCompositionBacking
  composedRows = 0
  composedPixels = 0
  private pendingRows = 0
  private pendingPixels = 0
  private pendingMs = 0
  constructor(backing: CpuCompositionBacking, contextTop: number, areas: readonly ContextArea[]) {
    this.owner = backing.owner
    this.composition = backing.composition
    this.width = backing.width
    this.height = backing.height
    this.contextTop = contextTop
    this.pending = backing
    for (const area of areas) this.addPart(area)
    this.declaredPartCount = this.parts.length
  }
  commit() {
    if (!this.pending) return
    activeCpuComposition = this.pending
    this.pending = undefined
  }
  get memoryBytes() {
    let bytes = 0
    for (const part of this.parts) bytes += part.context.memoryBytes
    return bytes
  }
  flushRowTiming(cause: string) {
    if (!this.pendingRows) return
    const rows = this.pendingRows
    const pixels = this.pendingPixels
    const ms = this.pendingMs
    this.pendingRows = 0
    this.pendingPixels = 0
    this.pendingMs = 0
    glassTiming('material-rows', glassNow() - ms, () =>
      JSON.stringify({
        cause,
        rows,
        pixels,
        totalRows: this.composedRows,
        memoryBytes: this.memoryBytes,
      }),
    )
  }
  private backing(): CpuCompositionBacking | undefined {
    if (this.pending) return this.pending
    const active = activeCpuComposition
    return active && active.owner === this.owner && active.composition === this.composition
      ? active
      : undefined
  }
  private addPart(area: ContextArea): LazyCpuPart | undefined {
    const [x, y, areaWidth, areaHeight] = area
    const left = Math.max(0, Math.floor(x))
    const top = Math.max(0, Math.floor(y - this.contextTop))
    const right = Math.min(this.width, Math.ceil(x + areaWidth))
    const bottom = Math.min(this.height, Math.ceil(y + areaHeight - this.contextTop))
    const outW = right - left
    const outH = bottom - top
    if (outW <= 0 || outH <= 0) return undefined
    const rowScratch = new Uint8ClampedArray(outW * 4)
    const part: LazyCpuPart = {
      area,
      origin: [left, top + this.contextTop],
      context: new LazyRegularMaterialContext({
        width: outW,
        height: outH,
        row: localY => {
          const active = this.backing()!
          composeBandRow(
            rowScratch,
            0,
            top + localY,
            left,
            outW,
            active.pageRgb,
            active.layers,
            active.overlayAlpha,
          )
          this.composedRows++
          this.composedPixels += outW
          this.pendingRows++
          this.pendingPixels += outW
          return rowScratch
        },
      }),
    }
    this.parts.push(part)
    return part
  }
  private findPart(centerX: number, radius: number, from: number, to: number) {
    let best: LazyCpuPart | undefined
    for (const part of this.parts) {
      const [x, y, width, height] = part.area
      if (
        centerX - radius >= x - 0.5 &&
        centerX + radius <= x + width + 0.5 &&
        from >= y - 0.5 &&
        to <= y + height + 0.5
      ) {
        if (!best || part.context.width < best.context.width) best = part
      }
    }
    return best
  }
  sample(centerX: number, centerY: number, radius: number, top?: number, bottom?: number) {
    const from = Math.max(centerY - radius, top ?? -Infinity)
    const to = Math.min(centerY + radius, bottom ?? Infinity)
    let part = this.findPart(centerX, radius, from, to)
    if (!part) {
      if (!this.backing()) {
        glassTiming('material-context-stale', glassNow(), 'outside-areas')
        return undefined
      }
      // Span the full context height so subsequent scroll events at these columns hit this same
      // part (rows are lazy so unvisited rows cost 0 bytes), and cap ad-hoc parts if X drifts.
      if (this.parts.length - this.declaredPartCount >= MAX_AD_HOC_PARTS) {
        this.parts.splice(this.declaredPartCount, 1)
      }
      part = this.addPart([centerX - radius - 1, this.contextTop, 2 * radius + 2, this.height])
    }
    if (!part) return undefined
    const [ox, oy] = part.origin
    const localCenterY = centerY - oy
    const visibleTop = top === undefined ? 0 : top - oy
    const visibleBottom = bottom === undefined ? part.context.height : bottom - oy
    if (!this.backing()) {
      const localCenterX = centerX - ox
      const yStart = Math.max(
        0,
        Math.ceil(visibleTop - 0.5),
        Math.ceil(localCenterY - radius - 0.5),
      )
      const yEnd = Math.min(part.context.height, visibleBottom - 0.5, localCenterY + radius - 0.5)
      for (let y = yStart; y < yEnd; y++) {
        const dy = y + 0.5 - localCenterY
        const half = Math.sqrt(Math.max(0, radius * radius - dy * dy))
        const left = Math.max(0, Math.ceil(localCenterX - half - 0.5))
        const right = Math.min(part.context.width, Math.ceil(localCenterX + half - 0.5))
        if (right <= left) continue
        if (!part.context.hasRow(y)) {
          glassTiming('material-context-stale', glassNow(), `row:${y + oy}`)
          return undefined
        }
      }
    }
    const rowsBefore = this.composedRows
    const started = glassNow()
    const result = part.context.sample(
      centerX - ox,
      localCenterY,
      radius,
      top === undefined ? undefined : visibleTop,
      bottom === undefined ? undefined : visibleBottom,
    )
    if (this.composedRows > rowsBefore) this.pendingMs += glassNow() - started
    return result
  }
}

/** The composed screen of one preparation, read back only where it is sampled. The areas known to
 * be sampled are read when it is composed. A sample outside those areas reads its own disc while
 * this composition is current. After another composition it has nothing to read, and the sample
 * is an error. */
class AreaMaterialContext {
  private readonly parts: ContextPart[] = []
  private readonly owner: HTMLCanvasElement
  private readonly reader: (
    area: ContextArea,
  ) =>
    | { origin: readonly [number, number]; data: Uint8ClampedArray; width: number; height: number }
    | undefined
  private readonly composition: number
  /** Pixels read back or composed so far. */
  bytes = 0
  constructor(
    owner: HTMLCanvasElement,
    reader: (area: ContextArea) =>
      | {
          origin: readonly [number, number]
          data: Uint8ClampedArray
          width: number
          height: number
        }
      | undefined,
    areas: readonly ContextArea[],
  ) {
    this.owner = owner
    this.reader = reader
    this.composition = compositions.get(owner)!
    for (const area of areas) this.read(area)
  }
  private read(area: ContextArea) {
    if (compositions.get(this.owner) !== this.composition)
      throw Error(
        `Glass material context was sampled at ${JSON.stringify(area)}, outside the areas read ` +
          `when it was composed (${JSON.stringify(this.parts.map(part => part.area))})`,
      )
    const image = this.reader(area)
    if (!image) return undefined
    this.bytes += image.width * image.height * 4
    const part: ContextPart = {
      area,
      origin: image.origin,
      context: new LazyRegularMaterialContext(image),
    }
    this.parts.push(part)
    return part
  }
  sample(centerX: number, centerY: number, radius: number, top?: number, bottom?: number) {
    const from = Math.max(centerY - radius, top ?? -Infinity)
    const to = Math.min(centerY + radius, bottom ?? Infinity)
    const part =
      this.parts.find(
        ({ area: [x, y, width, height] }) =>
          centerX - radius >= x - 0.5 &&
          centerX + radius <= x + width + 0.5 &&
          from >= y - 0.5 &&
          to <= y + height + 0.5,
      ) ?? this.read([centerX - radius - 1, from - 1, 2 * radius + 2, Math.max(0, to - from) + 2])
    if (!part) return undefined
    const [x, y] = part.origin
    return part.context.sample(
      centerX - x,
      centerY - y,
      radius,
      top === undefined ? undefined : top - y,
      bottom === undefined ? undefined : bottom - y,
    )
  }
}

/** Material context for tab glyphs read from the composed screen in the navigation plane's
 * content space, where rows move with its scroll. In document-owned mode, rows are box-filtered
 * lazily on the CPU from each plane's full-res `SourceBand` bytes only when sampled (zero GPU
 * blit, zero eager window scan, and zero band pinning across compositions). Worker mode draws
 * plane canvases onto `contextCanvas` and reads back only `areas`. */
export function composeMaterialContext(
  contextCanvas: HTMLCanvasElement,
  planes: readonly Plane[],
  planeCanvases: ReadonlyMap<string, PlaneCanvasEntry>,
  contentPlane: Plane,
  geometry: RuntimeGeometry,
  frame: Pick<PlaneCaptureFrame, 'page' | 'resolution'>,
  areas: readonly ContextArea[],
  overlayAlpha = 0,
) {
  const { page, resolution } = frame
  const contextStarted = glassNow()
  const scroll = contentPlane.host.scrollTop
  const width = Math.ceil(geometry.width)
  const contextTop = contentPlane.window?.top ?? 0
  const height = Math.ceil(
    Math.max(geometry.height, contentPlane.height + contentPlane.origin.y - contextTop),
  )
  const composition = ++nextComposition
  compositions.set(contextCanvas, composition)

  const visibleEntries = planes
    .filter(plane => !plane.hidden)
    .map(plane => ({ plane, entry: planeCanvases.get(plane.id) }))
    .filter((item): item is { plane: Plane; entry: PlaneCanvasEntry } => item.entry !== undefined)
  const useCpuBands =
    visibleEntries.length > 0 && visibleEntries.every(({ entry }) => entry.bands !== undefined)

  if (useCpuBands) {
    const layers: ComposedBandLayer[] = visibleEntries.map(({ plane, entry }) => {
      const dy = plane === contentPlane ? 0 : scroll - plane.host.scrollTop
      const dx = plane === contentPlane ? 0 : -plane.host.scrollLeft
      const res = entry.scale ?? resolution
      return {
        bands: entry.bands!,
        pixelWidth: entry.width ?? texelCount(plane.width, res),
        pixelHeight: entry.height ?? texelCount(plane.height, res),
        resolution: res,
        ox: plane.origin.x + dx,
        oy: plane.origin.y + dy - contextTop,
        clip:
          plane === contentPlane
            ? undefined
            : [plane.clip[0], plane.clip[1] + scroll - contextTop, plane.clip[2], plane.clip[3]],
        fill: entry.fill ?? plane.fill,
      }
    })
    const backing: CpuCompositionBacking = {
      owner: contextCanvas,
      composition,
      width,
      height,
      pageRgb: [Math.round(page[0] * 255), Math.round(page[1] * 255), Math.round(page[2] * 255)],
      layers: prepareBandLayers(layers, width, height),
      overlayAlpha,
    }
    const context = new LazyCpuMaterialContext(backing, contextTop, areas)
    glassTiming(
      'source-context',
      contextStarted,
      () => `${width}x${height} cpu lazy (${areas.length} areas)`,
    )
    // Lazy CPU contexts compose rows on demand with zero eager ImageData allocation and are never
    // cached in `resident.contexts`, so prior plane bands can never be pinned across compositions.
    return { context: context as MaterialContext, bytes: 0 }
  }

  if (contextCanvas.width !== width) contextCanvas.width = width
  if (contextCanvas.height !== height) contextCanvas.height = height
  const ctx = contextCanvas.getContext('2d', CAPTURE_CONTEXT)
  if (!ctx) throw Error(`Glass context canvas ${width}x${height} has no 2D context`)
  ctx.fillStyle = cssColor(page)
  ctx.fillRect(0, 0, width, height)
  for (const plane of planes) {
    const entry = planeCanvases.get(plane.id)
    const canvas = entry?.canvas
    if (!canvas || plane.hidden) continue
    const canvasScale = entry.scale ?? resolution
    const dy = plane === contentPlane ? 0 : scroll - plane.host.scrollTop
    const dx = plane === contentPlane ? 0 : -plane.host.scrollLeft
    ctx.save()
    ctx.beginPath()
    ctx.rect(plane.clip[0], plane.clip[1] + scroll - contextTop, plane.clip[2], plane.clip[3])
    if (plane !== contentPlane) ctx.clip()
    ctx.drawImage(
      canvas,
      plane.origin.x + dx,
      plane.origin.y + dy - contextTop,
      canvas.width / canvasScale,
      canvas.height / canvasScale,
    )
    ctx.restore()
  }
  if (overlayAlpha) {
    ctx.fillStyle = `rgb(0 0 0 / ${overlayAlpha})`
    ctx.fillRect(0, 0, width, height)
  }
  const context = new AreaMaterialContext(
    contextCanvas,
    area => {
      const [x, y, areaWidth, areaHeight] = area
      const left = Math.max(0, Math.floor(x))
      const top = Math.max(0, Math.floor(y - contextTop))
      const right = Math.min(width, Math.ceil(x + areaWidth))
      const bottom = Math.min(height, Math.ceil(y + areaHeight - contextTop))
      if (right <= left || bottom <= top) return undefined
      const image = ctx.getImageData(left, top, right - left, bottom - top)
      return {
        origin: [left, top + contextTop],
        data: image.data,
        width: image.width,
        height: image.height,
      }
    },
    areas,
  )
  glassTiming('source-context', contextStarted, () => `${context.bytes / 4} px read`)
  return { context: context as MaterialContext, bytes: context.bytes }
}

/** The tab glyph discs in sample coordinates, across the scroller's full range.
 * Reserve another viewport at either end for rubber-band offsets. */
export function materialContextAreas(
  specs: readonly SurfaceRenderSpec[],
  scroller: { scrollHeight: number; clientHeight: number },
  viewport: number,
  dockTabCount?: number,
): ContextArea[] {
  const range = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const bounce = range > 0 ? viewport : 0
  const areas: ContextArea[] = []
  for (const spec of specs) {
    if (spec.id !== 'dock') continue
    const stripWidth = 2 * TAB_CONTEXT_RADIUS
    const fullWidth = spec.frameWidth + stripWidth
    const areaY = spec.frameY - TAB_CONTEXT_RADIUS - bounce
    const areaHeight = spec.frameHeight + stripWidth + range + 2 * bounce
    if (dockTabCount && dockTabCount > 0 && dockTabCount * stripWidth < fullWidth) {
      const slot = (spec.frameWidth - 20) / dockTabCount
      for (let i = 0; i < dockTabCount; i++) {
        const centerX = spec.frameX + 10.5 + slot * (i + 0.5)
        areas.push([centerX - TAB_CONTEXT_RADIUS, areaY, stripWidth, areaHeight])
      }
    } else {
      areas.push([spec.frameX - TAB_CONTEXT_RADIUS, areaY, fullWidth, areaHeight])
    }
  }
  return areas
}

/** The disc each tab's glyph colour is read from (points). */
export const TAB_CONTEXT_RADIUS = 24

/** The worker's backdrop layers for the visible planes. Scroll offsets are read now (at commit):
 * later scroll events are ordered after this batch. */
export function backdropLayers(
  planes: readonly Plane[],
  installed: ReadonlyMap<string, PlaneEntry>,
  resolution: number,
  pinnedTops: ReadonlyMap<string, PinnedTop> = new Map(),
): BackdropLayer[] {
  return planes
    .filter(plane => !plane.hidden)
    .flatMap(plane => {
      const window = plane.window
      // Edges of the window beyond which the list goes on, uncaptured (BackdropLayer.openEdges).
      const openEdges = window
        ? (window.top > 0 ? 1 : 0) | (window.bottom < plane.contentHeight - 1 / 64 ? 2 : 0)
        : 0
      const candidate = window && window.top > 0 ? pinnedTops.get(plane.id) : undefined
      const pinned =
        candidate && !candidate.stale && candidate.window.bottom <= plane.contentHeight + 1 / 64
          ? candidate
          : undefined
      const layer: BackdropLayer = {
        owner: backdropOwner(plane.host),
        id: plane.id,
        key: `${installed.get(plane.id)!.key}:front`,
        width: plane.width,
        height: plane.height,
        resolution,
        origin: plane.origin,
        keyboard: keyboardBackdrop(plane.host, plane.measured.keyboardAnchor),
        clip: plane.clip,
        scroll: {
          x: plane.host.scrollLeft,
          y: searchBackdropScroll(plane.host, plane.measured.searchAnchor),
        },
        fill: plane.fill,
        ...(plane.host.hasAttribute('data-satin-scroll') ? { fillEdges: 3 } : {}),
        ...(openEdges ? { openEdges } : {}),
        ...(pinned ? { band: true } : {}),
        ...(plane.bands ? { rows: plane.bands } : {}),
      }
      // The pinned top lies under the plane's own window (drawn first).
      return pinned
        ? [pinnedTopLayer(layer, pinned, window!.top, plane.contentHeight), layer]
        : [layer]
    })
}

/** A capture measured before an asynchronous readback may already be behind the drawer.
 * Check the exact renderer mapping before replacing its installed source. */
export function uncoveredCapturePlane(
  planes: readonly Plane[],
  rects: readonly SampleRect[],
  resolution: number,
) {
  return planes.find(
    plane =>
      !plane.hidden &&
      plane.bands &&
      rects.some(rect => {
        // Capture demand intersects the host as well as its ancestor clip. The root
        // clip can be unbounded: after rotation a retained landscape sample can lie
        // entirely to the right of the portrait plane and needs no rows from it.
        const left = Math.max(plane.origin.x, plane.clip[0])
        const right = Math.min(plane.origin.x + plane.width, plane.clip[0] + plane.clip[2])
        if (rect[0] + rect[2] <= left || rect[0] >= right || right <= left) return false
        return !!uncoveredRows(rect, {
          origin: {
            ...plane.origin,
            y:
              plane.origin.y +
              (keyboardBackdrop(plane.host, plane.measured.keyboardAnchor)?.offsetY ?? 0),
          },
          scroll: { y: searchBackdropScroll(plane.host, plane.measured.searchAnchor) },
          height: plane.height,
          resolution,
          clip: plane.clip,
          rows: plane.bands,
        })
      }),
  )?.id
}

/** One diagnostic line per plane for the prepared-event record. */
export function planeDiagnostics(plane: Plane) {
  return [
    plane.id,
    plane.host.dataset.satinScroll ?? plane.host.dataset.satinScreen ?? plane.host.tagName,
    plane.hidden ? 'hidden' : '',
    plane.clip.map(value => Math.round(value)).join(','),
    Math.round(plane.origin.x) + ',' + Math.round(plane.origin.y),
    'images:' + plane.measured.layout.nodes.filter(node => node.kind === 'image').length,
  ].join(' ')
}
