import type { Appearance } from '../lens/theme.ts'
import type { SharedSourceImage } from '../worker/protocol.ts'
import { cssColor } from './backdropLayers.ts'
import { rasterProductionSourceTiles, reportUnavailablePhotos } from './capture.ts'
import {
  bandsCoverRows,
  extractBandRows,
  keepSourceBands,
  keepSourcePixels,
  pixelImage,
  takeSourceBands,
  takeSourcePixels,
  type SourceBand,
} from './preparedSourcePixels.ts'
import type { ProductionGlassRuntime } from './production.ts'
import {
  cropTopRows,
  pinnedTopWindow,
  planPinnedTop,
  type PinnedTop,
} from './productionPinnedTop.ts'
import {
  measurePlane,
  type Plane,
  type PlaneCapture,
  type PlaneCaptureFrame,
} from './productionPlanes.ts'
import { traceStage, traceStageStart } from './profile.ts'

/** What one source revision changes about pinned tops: applied with its commit. */
export type PinnedTopChanges = {
  /** These pins keep their last complete capture; other planes may still commit. */
  pendingPhotos?: Set<string>
  /** New pinned images, for the batch (slot `plane:<id>:top`). */
  images: SharedSourceImage[]
  /** Slots of pinned tops that are no longer kept. */
  release: string[]
  /** The pinned tops after the commit. */
  next: Map<string, PinnedTop>
  /** Snapshot separately from the preparation revision: damage invalidates only this pin. */
  generations: Map<string, number>
  /** True when an inter-tile yield aborted a pinned-top capture before completion. */
  aborted?: boolean
}

const slot = (id: string) => `plane:${id}:top`

/** Check immediately before the synchronous commit, after all preparation awaits have finished. */
export function discardChangedPinnedTops(
  runtime: ProductionGlassRuntime,
  changes: PinnedTopChanges,
  opened: ImageBitmap[],
) {
  for (const [id, generation] of changes.generations) {
    if ((runtime.damageGenerations?.get(id) ?? 0) === generation) continue
    changes.next.delete(id)
    const index = changes.images.findIndex(source => source.slot === slot(id))
    if (index >= 0) {
      const [{ image }] = changes.images.splice(index, 1)
      if (image) {
        const openedIndex = opened.indexOf(image)
        if (openedIndex >= 0) opened.splice(openedIndex, 1)
        image.close()
      }
    }
    if (!changes.release.includes(slot(id))) changes.release.push(slot(id))
  }
}

/** Decide and make each plane's pinned top for this revision (productionPinnedTop.ts): crop the
 * capture a window is leaving, capture the top from the page when the preparation may, or let a
 * pinned top go. Nothing of the runtime is changed here; the commit takes `next`. */
export async function preparePinnedTops(
  runtime: ProductionGlassRuntime,
  planes: readonly Plane[],
  captures: ReadonlyMap<string, PlaneCapture>,
  frame: PlaneCaptureFrame,
  text: string,
  capturedGenerations?: ReadonlyMap<string, number>,
  pendingPhotos: ReadonlySet<string> = new Set(),
  yieldTile?: () => Promise<boolean>,
): Promise<PinnedTopChanges> {
  const changes: PinnedTopChanges = {
    images: [],
    release: [],
    next: new Map(),
    generations: new Map(),
  }
  // A renderer in a worker takes bitmaps, which cannot be cropped or kept as bytes here.
  if (!runtime.client.documentOwned) return changes
  const { resolution, appearance } = frame
  for (const id of runtime.pinnedOrphans) changes.release.push(slot(id))
  for (const [id] of runtime.pinnedTops)
    if (!planes.some(plane => plane.id === id && !plane.hidden)) changes.release.push(slot(id))
  for (const plane of planes) {
    if (plane.hidden) continue
    if (
      pendingPhotos.has(plane.id) ||
      (runtime.photoRecovery?.pending(plane.id, 'top') &&
        !runtime.photoRecovery.ready(plane.id, 'top'))
    ) {
      const kept = runtime.pinnedTops.get(plane.id)
      if (kept) changes.next.set(plane.id, kept)
      continue
    }
    changes.generations.set(plane.id, runtime.damageGenerations?.get(plane.id) ?? 0)
    const existing = runtime.pinnedTops.get(plane.id)
    const installed = captures.has(plane.id) ? runtime.planes.get(plane.id) : undefined
    const outgoingImage = installed ? runtime.planeImages.get(plane.id) : undefined
    const outgoingBands = outgoingImage ? takeSourceBands(outgoingImage) : undefined
    const outgoingBytes =
      outgoingImage && !outgoingBands ? takeSourcePixels(outgoingImage) : undefined
    const viewport = Math.max(1, plane.host.clientHeight)
    const wantedTop = pinnedTopWindow(viewport, plane.contentHeight, resolution)
    const neededRows = outgoingImage
      ? Math.min(outgoingImage.height, Math.round(wantedTop.bottom * resolution))
      : 0
    const hasBytes = outgoingImage
      ? outgoingBands
        ? neededRows > 0 && bandsCoverRows(outgoingBands, 0, neededRows, outgoingImage.width)
        : !!outgoingBytes && outgoingBytes.byteLength >= neededRows * outgoingImage.width * 4
      : false
    const plan = planPinnedTop({
      window: plane.window,
      viewport,
      contentHeight: plane.contentHeight,
      resolution,
      width: plane.width,
      appearance,
      text,
      existing,
      outgoing: installed && {
        // A capture of the whole content holds the top as a window from 0 does.
        window: installed.window ?? { top: 0, bottom: installed.height, viewport },
        width: installed.width,
        resolution: installed.resolution,
        appearance: installed.appearance,
        text: installed.text,
        damaged: runtime.damaged.has(plane.id),
        hasBytes,
      },
      mayCapture:
        runtime.growPlanes.has(plane.id) || !!runtime.photoRecovery?.pending(plane.id, 'top'),
    })
    if (plan.action !== 'capture') runtime.photoRecovery?.complete(plane.id, 'top')
    if (plan.action === 'none') continue
    if (plan.action === 'keep') {
      changes.next.set(plane.id, existing!)
      continue
    }
    if (plan.action === 'release') {
      changes.release.push(slot(plane.id))
      continue
    }
    const started = traceStageStart()
    let image: ImageBitmap | undefined
    if (plan.action === 'crop') {
      // Cropping keeps the older plane's pixels, not the page state at this pin's start.
      if (capturedGenerations)
        changes.generations.set(plane.id, capturedGenerations.get(plane.id) ?? 0)
      const rows = Math.min(outgoingImage!.height, Math.round(plan.window.bottom * resolution))
      image = cropTopImage(outgoingImage!, rows, outgoingBands, outgoingBytes)
    } else {
      const captured = await capturePinnedTop(
        runtime,
        plane,
        plan.window,
        frame,
        appearance,
        yieldTile,
      )
      if (captured === 'aborted') {
        changes.aborted = true
        return changes
      }
      image = captured
    }
    if (!image) {
      ;(changes.pendingPhotos ??= new Set()).add(plane.id)
      if (existing) changes.next.set(plane.id, existing)
      continue
    }
    traceStage('pinned-top', started, () => `${plan.action} ${image.width}x${image.height}`)
    const key = `backdrop:${plane.id}:top:${++runtime.captureRevision}`
    changes.images.push({ slot: slot(plane.id), key: `${key}:front`, image })
    changes.next.set(plane.id, {
      key,
      window: plan.window,
      width: plane.width,
      resolution,
      appearance,
      text,
      stale: plan.action === 'crop' && plan.stale,
    })
  }
  return changes
}

/** Crop the top `rows` device rows from either a banded or contiguous outgoing plane image. */
function cropTopImage(
  outgoing: ImageBitmap,
  rows: number,
  bands: readonly SourceBand[] | undefined,
  bytes: Uint8Array | Uint8ClampedArray | undefined,
): ImageBitmap | undefined {
  if (bands) {
    const cropped = extractBandRows(bands, 0, rows, outgoing.width)
    if (!cropped) return undefined
    const image = pixelImage(outgoing.width, rows)
    keepSourceBands(image, [{ row: 0, rows, bytes: cropped }])
    return image
  }
  if (!bytes) return undefined
  const image = pixelImage(outgoing.width, rows)
  keepSourcePixels(image, cropTopRows(bytes, outgoing.width, rows))
  return image
}

/** Capture the first `window.bottom` points of a plane's content from the page using the unified
 * tiled scratch-canvas rasterizer. */
async function capturePinnedTop(
  runtime: ProductionGlassRuntime,
  plane: Plane,
  window: PinnedTop['window'],
  frame: PlaneCaptureFrame,
  appearance: Appearance,
  yieldTile?: () => Promise<boolean>,
): Promise<ImageBitmap | 'aborted' | undefined> {
  runtime.preparingPinnedWindows ??= new Map()
  runtime.preparingPinnedWindows.set(plane.id, window)
  const top = await measurePlane(plane.host, frame, () => plane.id, false, undefined, window)
  if (!top) throw Error(`Glass pinned top: ${plane.id} is clipped out of the screen`)
  const scratch = (runtime.scratchCanvas ??= document.createElement('canvas'))
  const raster = (unavailable: ReadonlySet<string> | undefined) =>
    rasterProductionSourceTiles({
      scratch,
      measured: top.measured,
      width: top.width,
      height: top.height,
      resolution: frame.resolution,
      dark: appearance === 'dark',
      fill: cssColor(top.fill),
      unavailable,
      readback: true,
      yieldTile,
    })
  const deferTopMissing = (missing: readonly string[], preservePending = false) => {
    const settled = runtime.photoRecovery.defer(plane.id, missing, 'top', preservePending)
    reportUnavailablePhotos(top.measured, settled)
    runtime.damaged.add(plane.id)
    runtime.unseenDamage?.add(plane.id)
    if (settled.size) {
      // An earlier main capture in this revision must adopt the settled material too.
      runtime.damageGenerations.set(plane.id, (runtime.damageGenerations.get(plane.id) ?? 0) + 1)
      runtime.prepareAgain = true
    }
  }
  let result = await raster(runtime.photoRecovery?.unavailable(plane.id))
  if (result.aborted) return 'aborted'
  if (result.incomplete) {
    // Teardown can finish while the raster awaits a page callback.
    if (!runtime.attached) return undefined
    deferTopMissing(result.missingPhotos)
    if (runtime.photoRecovery.pending(plane.id, 'top')) return undefined
    result = await raster(runtime.photoRecovery.unavailable(plane.id))
    if (result.aborted) return 'aborted'
    if (!runtime.attached) return undefined
    if (result.incomplete) {
      deferTopMissing(result.missingPhotos, true)
      return undefined
    }
  }
  runtime.photoRecovery?.complete(plane.id, 'top')
  const image = pixelImage(result.width, result.height)
  keepSourceBands(image, result.bands)
  return image
}
