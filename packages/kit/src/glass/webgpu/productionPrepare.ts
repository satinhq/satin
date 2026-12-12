import { chromeSampleDemand } from './chromeSampleDemand.ts'
import { uncoveredCapturePlane } from './productionPlanes.ts'
import { SupersededImage } from '../../image/resource.ts'
import { contextBackdrop } from './contextBackdrop.ts'
import { tabGlyphContextStyle } from '../lens/tabGlyphColours.ts'
import type { Appearance } from '../lens/theme.ts'
import type { RuntimeGeometry, RuntimeOptions, SurfaceRenderSpec } from '../renderSpecs.ts'
import type { WebGPURequest as Request } from '../worker/protocol.ts'
import { backdropOwner, cssColor, discoverBackdropHosts } from './backdropLayers.ts'
import { deferredHeldContent, menuClosing } from './heldContent.ts'
import { topLayerDialogOf } from '../topLayer.ts'
import { confirmHeldSources, heldPresentations } from '../presentationFrame.ts'
import {
  reportUnavailablePhotos,
  captureProductionGlyphs,
  productionSourceHeight,
  rasterProductionSourceTiles,
  type CaptureRows,
  type TiledRasterResult,
} from './capture.ts'
import { CAPTURE_CONTEXT } from './captureContext.ts'
import { releaseCaptureCanvases, releaseCaptureCanvasesAfter } from './captureRelease.ts'
import { inkForRevision } from './keptGlyphs.ts'
import { discardChangedPinnedTops, preparePinnedTops } from './productionPinnedTopPrepare.ts'
import {
  extractBandRows,
  keepSourceBands,
  keepSourceReuse,
  pixelImage,
  takeSourceBands,
  takeSourcePixels,
  type SourceBand,
} from './preparedSourcePixels.ts'
import { CAPTURE_TILE_PIXELS, texelCount } from '../captureWindow.ts'
import { markProvisionalTiles, resignedTiles, scrollDependentContent, tileRuns } from './captureTiles.ts'
import type { ProductionGlassRuntime } from './production.ts'
import {
  backdropLayers,
  commitMaterialContext,
  composeMaterialContext,
  findVisibleContentPlane,
  flushMaterialRowTiming,
  materialContextAreas,
  measurePlane,
  presentationPlane,
  TAB_CONTEXT_RADIUS,
  planeDiagnostics,
  planeSetContextKey,
  textKey,
  visiblePlaneSetKey,
  type MaterialContext,
  type Plane,
  type PlaneCanvasEntry,
  type PlaneEntry,
  type PlaneCapture,
  type PlaneCaptureFrame,
} from './productionPlanes.ts'
import {
  clearVerifiedDamage,
  commitPlaneSet,
  sourceImages,
  surfaceInstalls,
  syncPlaneScrolls,
} from './productionInstalls.ts'
import { placeSurfaceCanvases } from './productionViewport.ts'
import { glassNow, glassTiming, traceStage, traceStageStart } from './profile.ts'
import { readLayoutViewport } from '../../app/viewport.ts'
import { lagTraceEnabled } from './lagTrace.ts'
import { readScrollEdges } from './scrollEdgeBackdrop.ts'
import type { SampleRect } from './captureDemand.ts'
import {
  MAX_YIELD_TOUCH_ABORTS,
  MAX_YIELD_WATCHDOG_ABORTS,
  PREPARE_POLICY,
  YIELD_WATCHDOG_MS,
  isBelowVisibleGlassReach,
  mergePrepareReason,
  type PrepareReason,
} from './preparePolicy.ts'

type RuntimeElements = RuntimeOptions['elements']

/** Lifecycle aborts that have their own follow-up trigger (new revision, visibility resume,
 * teardown, or navigation settle). Every other abort — including `yield-watchdog` — reschedules
 * through `schedulePrepare`'s rAF so pending repairs never drop silently when frames resume. */
const SELF_TRIGGERED_YIELD_ABORTS = new Set(['stale', 'hidden', 'teardown', 'navigation'])

/** Opens the renderer's content-install barrier right at atomic commit time so the
 * outgoing tab and its spring thumb animate freely while the incoming tab prepares. */
export function beginPendingContentInstall(
  runtime: Pick<
    ProductionGlassRuntime,
    'contentSwitchPending' | 'contentInstall' | 'nextTransport' | 'fire'
  >,
) {
  if (!runtime.contentSwitchPending) return false
  runtime.contentSwitchPending = false
  runtime.contentInstall = runtime.nextTransport()
  runtime.fire({ type: 'content-begin', revision: runtime.contentInstall })
  return true
}

export async function commitPreparedContent(
  runtime: Pick<ProductionGlassRuntime, 'contentInstall' | 'post'>,
  current: () => boolean,
) {
  if (!current()) return false
  const revision = runtime.contentInstall
  if (revision === undefined) return true
  const receipt = await runtime.post({ type: 'content-commit', revision })
  if (!current()) return false
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    !('accepted' in receipt) ||
    receipt.accepted !== true ||
    !('revision' in receipt) ||
    receipt.revision !== revision
  )
    throw Error(`WebGPU content commit rejected for revision ${revision}`)
  if (runtime.contentInstall === revision) runtime.contentInstall = undefined
  return true
}

/** A stale commit acknowledgement must retain the barrier record for resume. */
export async function commitPreparedAppearance(
  runtime: Pick<ProductionGlassRuntime, 'appearanceInstall' | 'post'>,
  appearance: Appearance,
  current: () => boolean,
) {
  if (!current()) return false
  const appearanceInstall = runtime.appearanceInstall
  if (appearanceInstall?.value !== appearance) return current()
  const acknowledgement = await runtime.post({
    type: 'appearance-commit',
    revision: appearanceInstall.revision,
  })
  if (!current()) return false
  if (
    !acknowledgement ||
    typeof acknowledgement !== 'object' ||
    !('accepted' in acknowledgement) ||
    acknowledgement.accepted !== true ||
    !('revision' in acknowledgement) ||
    acknowledgement.revision !== appearanceInstall.revision
  ) {
    // A current capture rejection is a protocol failure, not successful preparation.
    // The preparation owner reports it and bounds its same-renderer rebuild to one retry.
    throw new Error(`WebGPU appearance commit rejected for revision ${appearanceInstall.revision}`)
  }
  if (runtime.appearanceInstall === appearanceInstall) runtime.appearanceInstall = undefined
  return true
}

/** One preparation at a time. Requests during a run coalesce into one follow-up run,
 * so continuous DOM updates cannot starve the glass of a committed source. */
export async function prepareSources(
  runtime: ProductionGlassRuntime,
  explicitReason?: PrepareReason,
) {
  if (runtime.preparing) {
    if (explicitReason)
      runtime.pendingPrepareReason = mergePrepareReason(
        runtime.pendingPrepareReason,
        explicitReason,
      )
    runtime.prepareAgain = true
    if (
      (explicitReason && PREPARE_POLICY[explicitReason].urgency === 'urgent') ||
      (runtime.domDamaged?.size ?? 0) > 0
    ) {
      runtime.cancelBackgroundYield?.(explicitReason ?? 'dom-damage')
    }
    if (lagTraceEnabled()) glassTiming('prepare-coalesced')
    return runtime.preparing
  }
  const revision = ++runtime.revision
  const reason = explicitReason
    ? mergePrepareReason(runtime.pendingPrepareReason, explicitReason)
    : (runtime.pendingPrepareReason ?? 'attach')
  runtime.pendingPrepareReason = undefined
  if (lagTraceEnabled()) glassTiming('prepare-requested', glassNow(), `${revision}:${reason}`)
  const navigationRevision = runtime.navigationRevision
  const switchGeneration = runtime.contentSwitchGeneration
  // This run measures every plane at its scroll offset now: it serves any recentre asked so far.
  runtime.pendingRecentre = false
  // Superseded work (hidden, detached, navigation, geometry) is dropped quietly at every await.
  const current = () =>
    runtime.attached &&
    revision === runtime.revision &&
    navigationRevision === runtime.navigationRevision &&
    !runtime.navigationActive &&
    !document.hidden &&
    !runtime.lifecycleHidden
  // A real failure is reported loudly, then the same renderer rebuilds every source once.
  const run = async () => {
    let committed = false
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          committed = await prepareRevision(runtime, revision, current, reason)
          return
        } catch (error) {
          if (!current()) return
          // An image changed source mid-capture: measure the page again, without waiting for
          // the abandoned decode.
          if (error instanceof SupersededImage) {
            runtime.prepareAgain = true
            return
          }
          if (attempt) {
            runtime.releasePendingContentSwitch(switchGeneration)
            throw error
          }
          runtime.fail('source preparation; rebuilding same WebGPU renderer', error, true)
          runtime.replaceFailedSourcePixels()
          glassTiming('source-rebuild')
        }
      }
    } finally {
      // Carry an aborted urgent run's urgency forward (including when cut off by backgrounding,
      // so the next resume refresh replaces stale content urgently; a plain resume with no
      // interrupted urgent run remains background).
      if (!committed && runtime.attached && PREPARE_POLICY[reason].urgency === 'urgent') {
        runtime.pendingPrepareReason = mergePrepareReason(runtime.pendingPrepareReason, reason)
      }
      runtime.stagedMemoryBytes = 0
      clearPreparation(runtime)
    }
  }
  runtime.serial = runtime.serial.then(run, run)
  runtime.preparing = runtime.serial.finally(() => {
    runtime.preparing = undefined
    if (runtime.prepareAgain) {
      runtime.prepareAgain = false
      // Preserve an urgent reason that preempted or coalesced into this run (with its flags).
      const nextReason = runtime.pendingRecentre
        ? 'window-recentre'
        : (runtime.pendingPrepareReason ?? 'coalesced-followup')
      runtime.schedulePrepare(nextReason)
    }
  })
  return runtime.preparing
}

function clearPreparation(runtime: ProductionGlassRuntime) {
  runtime.preparingPlaneHosts.clear()
  runtime.preparingPlaneWindows?.clear()
  runtime.preparingPinnedWindows?.clear()
}

/** A stack may mount its first glass region during a push. The navigation job already
 * owns the serial queue, so initialize its backdrop here rather than scheduling a
 * preparation behind ourselves. Later navigation revisions still invalidate this work. */
export async function prepareInitialNavigationSource(
  runtime: ProductionGlassRuntime,
  current: () => boolean,
) {
  try {
    await prepareRevision(runtime, ++runtime.revision, current)
  } finally {
    clearPreparation(runtime)
  }
}

/** Capture what changed (backdrop planes, material context, chrome glyphs) and install it in the
 * worker, then (re)install every chrome surface on its layer. */
async function prepareRevision(
  runtime: ProductionGlassRuntime,
  revision: number,
  current: () => boolean,
  reason: PrepareReason = 'attach',
): Promise<boolean> {
  const started = glassNow()
  const startedWall = performance.now()
  const viewport = readLayoutViewport()
  if (!current()) return false
  runtime.flushSourceDamage()
  const damageGenerations = new Map(runtime.damageGenerations)
  const fontGeneration = runtime.fontGeneration ?? 0
  const { geometry, appearance, elements } = runtime.options
  const resolution = devicePixelRatio
  const dark = appearance === 'dark'
  const text = textKey()
  // Dynamic Type changed: every resident capture was laid out at the old size.
  if (runtime.lastText !== undefined && runtime.lastText !== text) runtime.dropRetained()
  runtime.lastText = text
  // Right after a navigation the content host can still be the covered route until the
  // retarget commit hands over the new top: preparing now would capture a stale content
  // plane and be redone. Wait briefly for the retarget (it schedules its own preparation).
  if (
    runtime.contentPlane &&
    (!elements.contentHost.isConnected ||
      elements.contentHost.closest('[data-satin-covered="true"]'))
  ) {
    runtime.coveredSince ||= performance.now()
    if (performance.now() - runtime.coveredSince < 250) {
      glassTiming('prepare-deferred-retarget', started)
      clearTimeout(runtime.coveredRetry)
      runtime.coveredRetry = setTimeout(
        () => runtime.schedulePrepare('covered-retry'),
        260,
      ) as unknown as number
      return false
    }
  }
  runtime.coveredSince = 0
  clearTimeout(runtime.coveredRetry)
  const opened: ImageBitmap[] = []
  /** Capture canvases of planes that left the plane set in this revision's commit. */
  const droppedCanvases: HTMLCanvasElement[] = []
  try {
    // Screen-space backdrop: every visible scroll container (and every static screen)
    // is a plane with its own content-space capture; the worker composes them per glass.
    const scene =
      elements.contentHost.closest<HTMLElement>('[data-satin-scene-paint-layer]') ?? document.body
    const page = dark ? ([0, 0, 0] as const) : ([242 / 255, 242 / 255, 247 / 255] as const)
    const frame: PlaneCaptureFrame = {
      page,
      resolution,
      appearance,
      covering: runtime.coverageWaiting,
    }
    const planeId = (host: HTMLElement) => runtime.planeId(host)
    const windowHint = (id: string, host: HTMLElement) => runtime.windowHint(id, host)
    runtime.preparingPlaneWindows ??= new Map()
    const captureChosen = (id: string, capture: Pick<PlaneEntry, 'host' | 'window' | 'width'>) =>
      runtime.preparingPlaneWindows.set(id, capture)
    // Read only if a plane that does not scroll is measured (windowHint): it reads every region's box.
    let demand: SampleRect[] | undefined
    runtime.captureDemand = () => (demand ??= sampleDemand(runtime))
    const planes: Plane[] = []
    // Presentations held for their first glass while these planes are measured: once the renderer
    // holds this backdrop, their nested glass may be drawn over it (presentationFrame.ts).
    const held = heldPresentations()
    // While a menu morphs, the content of a presentation held for its first glass that no glass
    // samples is left out: it is captured once the morph has ended (heldContent.ts).
    const deferred = deferredHeldContent(runtime.options.regions)
    const isDeferred = (host: HTMLElement) => {
      const dialog = deferred.size ? topLayerDialogOf(host) : null
      return !!dialog && deferred.has(dialog) && host !== elements.contentHost
    }
    for (const host of discoverBackdropHosts(scene, elements.contentHost)) {
      if (isDeferred(host)) continue
      if (reason === 'presentation-backdrop') {
        const id = planeId(host)
        const installed = runtime.planes.get(id)
        if (installed?.window && !runtime.photoRecovery.pending(id, 'main')) {
          const kept = presentationPlane(id, host, frame, installed, windowHint(id, host))
          if (kept) {
            glassTiming('presentation-plane-reused')
            captureChosen(id, kept)
            planes.push(kept)
            continue
          }
        }
      }
      const found = await measurePlane(
        host,
        frame,
        planeId,
        false,
        windowHint,
        undefined,
        captureChosen,
      )
      if (!current()) return dropped(runtime, revision)
      if (found) planes.push(found)
    }
    // Navigation motion applies to the plane that holds the navigation source. A hidden
    // source (a collapsed sidebar) still backs the chrome's navigation input, but is not
    // part of the screen: with nothing visible the backdrop is the page background alone.
    const visibleContent = findVisibleContentPlane(planes, elements.contentHost)
    const contentPlane =
      visibleContent ??
      (await measurePlane(
        elements.contentHost,
        frame,
        planeId,
        true,
        windowHint,
        undefined,
        captureChosen,
      ))!
    if (!current()) return dropped(runtime, revision)
    if (!visibleContent) planes.push(contentPlane)
    runtime.photoRecovery.retain(new Set(planes.map(plane => plane.id)))
    // Revision-local staging: nothing mutates `runtime.planeCanvases`, `runtime.planeBytes`,
    // `runtime.photoRecovery` swaps, or GPU textures until atomic commit, so an aborted or
    // preempted yielding capture stays 100% invisible.
    const stagedCanvases = new Map<string, PlaneCanvasEntry>()
    const stagedPlaneBytes = new Map<string, number>()
    const stagedSwaps = new Map<string, HTMLCanvasElement | undefined>()
    const stagedCompletedPhotos = new Set<string>()
    const mergedCanvases = {
      get: (id: string) => stagedCanvases.get(id) ?? runtime.planeCanvases.get(id),
    }
    const updateStagedMemory = () => {
      runtime.stagedMemoryBytes = stagedBandsBytes(stagedCanvases)
    }
    const applyStagedState = () => {
      for (const [id, previous] of stagedSwaps) runtime.photoRecovery.swap(id, previous)
      for (const [id, entry] of stagedCanvases) runtime.planeCanvases.set(id, entry)
      for (const [id, bytes] of stagedPlaneBytes) runtime.planeBytes.set(id, bytes)
      runtime.stagedMemoryBytes = 0
    }
    const canYield =
      PREPARE_POLICY[reason].urgency === 'background' &&
      runtime.planes.size > 0 &&
      held.length === 0 &&
      !backgroundYieldBlockReason(runtime) &&
      !planesHaveVisiblePendingPhoto(planes, runtime.photoRecovery, viewport)
    const snapScroll = new Map(
      planes.map(plane => [plane.id, { top: plane.host.scrollTop, left: plane.host.scrollLeft }]),
    )
    const yieldState = canYield
      ? createBackgroundYield({
          runtime,
          reason,
          planes,
          current,
          viewport,
          fontGeneration,
          startedWall,
          snapScroll,
        })
      : undefined
    const yieldTile = yieldState?.yieldTile
    const abortYield = () => {
      const why = yieldState?.abortWhy ?? 'yield-aborted'
      runtime.stagedMemoryBytes = 0
      if (why === 'yield-watchdog') runtime.watchdogAborts = (runtime.watchdogAborts ?? 0) + 1
      if (why === 'touch' && reason !== 'window-grow') {
        runtime.touchYieldAborts = (runtime.touchYieldAborts ?? 0) + 1
      }
      // When a touch or DOM damage interrupts a window-grow, drop growPlanes and defer growth back
      // to the idle timer so the urgent press/DOM repair captures only the current visible window
      // (reusing its kept tiles) instead of synchronously growing the below-fold window.
      if (reason === 'window-grow' && (why === 'touch' || why === 'dom-damage')) {
        runtime.growPlanes?.clear()
        runtime.scheduleIdleGrow?.()
      }
      if (!SELF_TRIGGERED_YIELD_ABORTS.has(why)) {
        const needsDomRepair = why === 'dom-damage' || (runtime.domDamaged?.size ?? 0) > 0
        if (needsDomRepair) {
          // Always schedule an immediate atomic DOM-damage repair — including when `window-grow`
          // flushed and cancelled the pending damage rAF at a yield boundary.
          runtime.pendingPrepareReason = mergePrepareReason(
            runtime.pendingPrepareReason,
            'dom-damage',
          )
          runtime.prepareAgain = true
        } else if (!(reason === 'window-grow' && why === 'touch')) {
          runtime.pendingPrepareReason = mergePrepareReason(runtime.pendingPrepareReason, reason)
          runtime.prepareAgain = true
        }
      }
      return dropped(runtime, revision, opened, `yield:${why}`)
    }
    const captures = new Map<string, PlaneCapture>()
    const reused = new Set<string>()
    /** Damaged planes whose measurement draws exactly what is installed. */
    const verified = new Set<string>()
    const pendingPhotos = new Set<string>()
    let capture: { context: MaterialContext } | undefined
    const overlay = contextBackdrop(scene.ownerDocument)
    const overlayKey = JSON.stringify(overlay ?? null)
    for (const plane of planes) {
      if (
        runtime.photoRecovery.pending(plane.id, 'main') &&
        !runtime.photoRecovery.ready(plane.id)
      ) {
        pendingPhotos.add(plane.id)
        keepPendingPlane(runtime, plane)
        continue
      }
      const installedPlane = runtime.planes.get(plane.id)
      if (
        installedPlane?.signature === plane.signature &&
        (runtime.context || mergedCanvases.get(plane.id)?.signature === plane.signature)
      ) {
        if (!runtime.damaged.has(plane.id)) continue
        // Damage that changed no node's paint (a style written on `body`, a dialog inserted beside
        // the plane's content) leaves the installed capture current: the signature holds every
        // node as the raster draws it, and rasterInputs the rest of what the raster reads. Pixels
        // no node describes (a decoded image, a loaded font) are not judged by it (unseenDamage),
        // nor is a capture that holds a photo whose drawing was not confirmed (verifiable).
        if (
          !runtime.unseenDamage?.has(plane.id) &&
          installedPlane.verifiable !== undefined &&
          installedPlane.verifiable === rasterInputs(runtime, plane.id, text)
        ) {
          verified.add(plane.id)
          continue
        }
      }
      if (installsUnderMorph(runtime)) return dropped(runtime, revision, opened, 'menu morph')
      const retained = runtime.resident.usable(plane.id, appearance, text)
      if (!runtime.damaged.has(plane.id) && retained?.signature === plane.signature) {
        reused.add(plane.id)
        continue
      }
      const domStarted = glassNow()
      if (plane.tiles?.kept.length && !tileRaster(runtime, plane, resolution)) {
        // Tiles were kept unmeasured from a capture that no longer holds them: measure in full.
        const remeasured = await measurePlane(
          plane.host,
          frame,
          planeId,
          plane.hidden,
          (id, host) => ({ ...runtime.windowHint(id, host), tiles: undefined }),
          undefined,
          captureChosen,
        )
        if (!current()) return dropped(runtime, revision, opened)
        if (!remeasured) continue
        Object.assign(plane, remeasured)
      }
      // Planned before the raster replaces the installed capture: kept rows are sliced from it.
      const tiles = tileRaster(runtime, plane, resolution)
      const rasterized = await rasterPlane(runtime, plane, resolution, dark, tiles, {
        stagedCanvases,
        stagedSwaps,
        stagedCompletedPhotos,
        yieldTile,
        forceSpare: canYield,
      })
      if (rasterized === 'aborted') return abortYield()
      if (!current()) return dropped(runtime, revision, opened)
      if (!rasterized) {
        pendingPhotos.add(plane.id)
        keepPendingPlane(runtime, plane)
        continue
      }
      updateStagedMemory()
      if (!stagedCompletedPhotos.has(plane.id) && runtime.photoRecovery.pending(plane.id, 'main'))
        pendingPhotos.add(plane.id)
      const bitmap = await planeImage(runtime, rasterized)
      opened.push(bitmap)
      stagedPlaneBytes.set(plane.id, imageBytes(bitmap))
      glassTiming('dom-source', domStarted, plane.id)
      captures.set(plane.id, { bitmap, signature: mergedCanvases.get(plane.id)!.signature! })
      if (!current()) return dropped(runtime, revision, opened)
    }
    if (reused.size) glassTiming('planes-retained', started, () => [...reused].join(','))
    // The top of a long list whose window is further down (productionPinnedTop.ts).
    const pinned = await preparePinnedTops(
      runtime,
      planes,
      captures,
      frame,
      text,
      damageGenerations,
      pendingPhotos,
      yieldTile,
    )
    for (const entry of pinned.images) if (entry.image) opened.push(entry.image)
    if (pinned.aborted) return abortYield()
    // Separate the final tile turn from the Commit turn (context + commitPlaneSet + gpu-upload)
    // so neither stacks past one 60 Hz frame.
    if (yieldTile && (captures.size > 0 || pinned.images.length > 0)) {
      if (!(await yieldTile())) return abortYield()
    }
    if (!current()) return dropped(runtime, revision, opened)
    // The context is also rebuilt when only the visible plane SET changed (a popped page's plane
    // leaving): reusing it kept the popped page's context and tab ink regime. Geometry alone (a
    // sheet or route moving) does not rebuild it: that readback cost frames during motion.
    const contextGeometry = visiblePlaneSetKey(
      planes,
      runtime.planes,
      contentPlane,
      geometry,
      overlayKey,
    )
    // A context key includes every tile fingerprint. Only a resident lookup
    // needs one before composition, which can change the final plane set.
    const cached = !captures.size && reused.size
      ? runtime.resident.context(planeSetContextKey(planes, contentPlane, geometry, page) + overlayKey)
      : undefined
    let contextBytes = 0
    const contextUnchanged =
      !reused.size && contextGeometry === runtime.contextGeometry && runtime.context
    if (!captures.size && (cached || contextUnchanged)) {
      glassTiming('capture-reused', started)
      if (cached) capture = { context: cached }
    } else {
      // In document-owned mode, a plane returning from retention still has its bands attached to
      // its retained ImageBitmap: restore `planeCanvases` directly and skip re-rastering.
      // Otherwise (worker mode or shared storage) re-raster for this readback only.
      for (const plane of planes)
        if (
          !plane.hidden &&
          !pendingPhotos.has(plane.id) &&
          mergedCanvases.get(plane.id)?.signature !== plane.signature
        ) {
          if (runtime.client.documentOwned && reused.has(plane.id)) {
            const retained = runtime.resident.get(plane.id)
            const retainedBands = retained?.image ? takeSourceBands(retained.image) : undefined
            if (retained?.image && retainedBands) {
              stagedCanvases.set(plane.id, {
                signature: retained.signature,
                scale: retained.resolution,
                bands: retainedBands,
                width: retained.image.width,
                height: retained.image.height,
                fill: plane.fill,
              })
              continue
            }
          }
          const source = await rasterPlane(runtime, plane, resolution, dark, undefined, {
            stagedCanvases,
            stagedSwaps,
            stagedCompletedPhotos,
            yieldTile,
            forceSpare: canYield,
          })
          if (source === 'aborted') return abortYield()
          if (!current()) return dropped(runtime, revision, opened)
          if (
            !source ||
            (!stagedCompletedPhotos.has(plane.id) &&
              runtime.photoRecovery.pending(plane.id, 'main'))
          ) {
            pendingPhotos.add(plane.id)
            keepPendingPlane(runtime, plane)
          }
        }
      const dockTabCount = runtime.client.documentOwned
        ? elements.chrome.dock.querySelectorAll('[role="tab"]').length
        : undefined
      const composed = composeMaterialContext(
        runtime.contextCanvas,
        planes,
        stagedCanvases.size ? new Map([...runtime.planeCanvases, ...stagedCanvases]) : runtime.planeCanvases,
        contentPlane,
        geometry,
        frame,
        materialContextAreas(
          runtime.currentSpecs(),
          elements.scroller,
          geometry.height,
          dockTabCount,
        ),
        overlay?.alpha,
      )
      capture = { context: composed.context }
      contextBytes = composed.bytes
    }
    const contextKey = planeSetContextKey(planes, contentPlane, geometry, page) + overlayKey
    if (yieldState) {
      const preCommitWhy = yieldState.checkInterrupt()
      if (preCommitWhy) {
        yieldState.setAbortWhy(preCommitWhy)
        return abortYield()
      }
    }
    const context = capture?.context ?? runtime.context!
    const baseSpecs = withoutDeferredOwners(runtime.currentSpecs(), deferred)
    const specs = baseSpecs.map(spec =>
      runtime.minimizeDom?.current(spec) ?? spec,
    )
    const [dock] = specs
    if (dock) {
      applyTabGlyphContext(dock, elements, context, geometry, appearance)
      flushMaterialRowTiming(context, 'prepare-dock')
    }
    // Glyph ink is keyed by the controls' own content and computed paint; unchanged glyphs keep
    // their worker slot. Which ink this revision installs: inkForRevision.
    const backdropChanges = captures.size > 0 || reused.size > 0
    const deferredInk = new Set<string>()
    const glyphSignatures = new Map(
      specs.map(spec => {
        const signature = `${fontGeneration}:${glyphSignature(spec, elements.chrome.dock, appearance, resolution, geometry)}`
        const ink = inkForRevision({
          signature,
          installed: runtime.glyphs.get(spec.id),
          kept: !!runtime.keptGlyphs.find(spec.id, signature),
          transformed: !!runtime.minimizeDom?.inkTransformed,
          backdropChanges,
          deferredBefore: runtime.deferredInk.has(spec.id),
        })
        if (ink.deferred) deferredInk.add(spec.id)
        return [spec.id, ink.signature] as const
      }),
    )
    runtime.deferredInk = deferredInk
    if (deferredInk.size) runtime.prepareAgain = true
    const glyphs = new Map<SurfaceRenderSpec['id'], ImageBitmap>()
    /** Slots whose new ink the renderer still keeps: installed by key, nothing is captured. */
    const keptGlyphs = new Map<SurfaceRenderSpec['id'], string>()
    for (const spec of specs) {
      const signature = glyphSignatures.get(spec.id)!
      if (runtime.glyphs.get(spec.id)?.signature === signature) continue
      const kept = runtime.keptGlyphs.find(spec.id, signature)
      if (kept) {
        keptGlyphs.set(spec.id, kept)
        continue
      }
      const glyphStarted = glassNow()
      let canvas = runtime.glyphCanvases.get(spec.id)
      if (!canvas) {
        canvas = document.createElement('canvas')
        runtime.glyphCanvases.set(spec.id, canvas)
      }
      const glyphCanvas = await captureProductionGlyphs(
        elements.chrome.dock,
        spec,
        resolution,
        canvas,
      )
      const bitmap = await createImageBitmap(glyphCanvas)
      opened.push(bitmap)
      glyphs.set(spec.id, bitmap)
      glassTiming('chrome-glyphs', glyphStarted, spec.id)
      if (!current()) return dropped(runtime, revision, opened)
    }
    // Plane geometry (origin, clip, fill, order) decides composition even when no capture changed.
    const planeGeometry = planes.map(plane => [
      plane.id,
      plane.signature,
      plane.origin,
      plane.clip,
      plane.fill,
    ])
    const preparedSignature = JSON.stringify([
      overlayKey,
      planeGeometry,
      contentPlane.id,
      baseSpecs,
      appearance,
      runtime.liftAttached,
      runtime.appRegions.needsBackdrop,
      [...glyphSignatures],
    ])
    // Measurement, image decode and rasterization can span a viewport resize. Even a
    // reused capture must be validated before it releases waiting region draws.
    const liveViewport = readLayoutViewport()
    if (viewport.width !== liveViewport.width || viewport.height !== liveViewport.height) {
      runtime.prepareAgain = true
      return dropped(runtime, revision, opened, 'viewport resized')
    }
    // Photo recovery can retain a plane from the old viewport while its image is
    // decoded again. Its retry will install the resized set together.
    if (runtime.sourceViewportChanged && pendingPhotos.size)
      return dropped(runtime, revision, opened, 'resized photo pending')
    const commitStagedRevision = () => {
      applyStagedState()
      for (const plane of planes)
        if (!pendingPhotos.has(plane.id)) runtime.photoRecovery.complete(plane.id)
      if (capture && contextBytes)
        runtime.resident.storeContext(contextKey, capture.context, contextBytes)
      runtime.watchdogAborts = 0
      runtime.touchYieldAborts = 0
    }
    if (
      !captures.size &&
      !glyphs.size &&
      !keptGlyphs.size &&
      !pinned.images.length &&
      !pinned.release.length &&
      !runtime.resumePending &&
      preparedSignature === runtime.preparedSignature
    ) {
      // Nothing the worker holds would change; only app regions may need a scene refresh.
      // The renderer already holds this tab's backdrop: its regions need not stay held.
      commitStagedRevision()
      const switching = beginPendingContentInstall(runtime)
      runtime.appRegions.releaseHeldRegions()
      if (capture) {
        runtime.context = capture.context
        runtime.contextGeometry = contextGeometry
        commitMaterialContext(capture.context, runtime.contextCanvas)
      }
      clearVerifiedDamage(runtime, verified, damageGenerations)
      runtime.deferredContent = deferred
      runtime.sourceViewport = viewport
      confirmHeldSources(held)
      runtime.coverageInstalled()
      await runtime.appRegions.sourceChanged(appearance)
      if (switching) {
        // Ordered on the worker's FIFO channel before content-commit below; no reply needed.
        runtime.fire({
          type: 'source-scroll',
          y: elements.scroller.scrollTop,
          x: elements.scroller.scrollLeft,
          layer: runtime.scrollerPlane,
        })
      }
      if (!(await commitPreparedAppearance(runtime, appearance, current))) return false
      if (!(await commitPreparedContent(runtime, current))) return false
      runtime.viewportPresented?.(viewport)
      runtime.options.onSourceReady?.(elements.scroller)
      runtime.windowsCommitted()
      glassTiming('production-reused', started, () =>
        JSON.stringify({
          tab: document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
          planes: planes.map(planeDiagnostics),
        }),
      )
      runtime.record({
        kind: 'prepared',
        revision,
        at: performance.now(),
        regions: specs.map(spec => spec.id),
        capture: 'reused',
        planes: planes.map(plane => plane.id),
        planeInfo: planes.map(planeDiagnostics),
      })
      return true
    }
    if (!current()) return dropped(runtime, revision, opened)
    if (installsUnderMorph(runtime)) return dropped(runtime, revision, opened, 'menu morph')
    if (fontGeneration !== (runtime.fontGeneration ?? 0)) runtime.prepareAgain = true
    // Measurement and readback awaited while Search (or any glass) could move. Never
    // install obsolete bands and rely on a later coverage acknowledgement to repair them.
    const uncovered = uncoveredCapturePlane(
      planes.filter(plane => !pendingPhotos.has(plane.id)),
      sampleDemand(runtime),
      resolution,
    )
    if (uncovered) {
      runtime.prepareAgain = true
      runtime.pendingRecentre = true
      return dropped(runtime, revision, opened, `capture demand moved: ${uncovered}`)
    }
    if (yieldState) {
      const preCommitWhy = yieldState.checkInterrupt()
      if (preCommitWhy) {
        yieldState.setAbortWhy(preCommitWhy)
        return abortYield()
      }
    }
    const commitStarted = traceStageStart()
    // Commit: one synchronous block, so nothing (navigation included) can interleave
    // its own source messages between this revision's transport numbers.
    commitStagedRevision()
    // Regions of unselected tabs are held on their own backdrop; the selected tab's resume.
    const suspendedRegions = runtime.appRegions.inactiveRegionIds()
    discardChangedPinnedTops(runtime, pinned, opened)
    const committed = commitPlaneSet(runtime, {
      planes,
      contentPlane,
      captures,
      reused,
      verified,
      capture,
      contextKey,
      contextOverlayKey: overlayKey,
      geometry,
      resolution,
      appearance,
      text,
      damageGenerations,
    })
    const { removed, retain, restore, unretain } = committed
    runtime.deferredContent = deferred
    droppedCanvases.push(...committed.droppedCanvases)
    const installed = runtime.installedSource!
    const batch = runtime.nextTransport()
    // A slot that takes other ink leaves its own with the renderer (KeptGlyphs), to come back to.
    const keep: string[] = []
    const unkeep: string[] = []
    const installedGlyphs = () => [...runtime.glyphs.values()].map(glyph => glyph.key)
    for (const id of [...glyphs.keys(), ...keptGlyphs.keys()]) {
      const outgoing = runtime.glyphs.get(id)
      const signature = glyphSignatures.get(id)!
      const key = keptGlyphs.get(id) ?? `production-glyph:${id}:${++runtime.glyphRevision}`
      runtime.glyphs.set(id, { signature, key })
      runtime.keptGlyphs.used(id, signature)
      const kept = runtime.keptGlyphs.replace(id, outgoing, installedGlyphs())
      keep.push(...kept.keep)
      unkeep.push(...kept.unkeep)
    }
    // The captures whose bytes stay on the page, and the pinned tops this revision leaves.
    for (const id of removed) runtime.planeImages.delete(id)
    for (const id of reused) {
      const restored = committed.restoredImages.get(id)
      if (restored) runtime.planeImages.set(id, restored)
      else runtime.planeImages.delete(id)
    }
    for (const [id, { bitmap }] of captures) runtime.planeImages.set(id, bitmap)
    runtime.pinnedTops = pinned.next
    runtime.pinnedOrphans.clear()
    const images = [...sourceImages(runtime, captures, glyphs, keptGlyphs.keys()), ...pinned.images]
    const layers = backdropLayers(planes, runtime.planes, resolution, runtime.pinnedTops)
    if (overlay) {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')
      if (!context) throw Error('Context backdrop has no 2D context')
      context.fillStyle = `rgb(0 0 0 / ${overlay.alpha})`
      context.fillRect(0, 0, 1, 1)
      const image = await createImageBitmap(canvas)
      opened.push(image)
      if (!current()) return dropped(runtime, revision, opened)
      const key = `context-backdrop:${overlayKey}`
      images.push({ slot: 'context-backdrop', key, image })
      layers.push({
        id: 'context-backdrop',
        key,
        owner: overlay.owner,
        menuOverlay: true,
        width: geometry.width,
        height: geometry.height,
        resolution: 1,
        origin: { x: 0, y: 0 },
        scroll: { x: 0, y: 0 },
        clip: [0, 0, geometry.width, geometry.height],
        fill: [0, 0, 0, overlay.alpha],
      })
    }
    opened.length = 0
    syncPlaneScrolls(runtime, planes, elements.scroller)
    // The finished navigation's atlas is no longer sampled: rasters that still show it hold their own leases.
    const release = [
      ...(runtime.installedNavigation ? ['navigation', 'navigation-glyphs'] : []),
      ...removed.map(id => `plane:${id}`),
      ...pinned.release,
      ...(!overlay ? ['context-backdrop'] : []),
    ]
    runtime.installedNavigation = undefined
    const edges = readScrollEdges(scene, dark)
    runtime.installedEdges = JSON.stringify(edges)
    runtime.sourceViewport = viewport
    beginPendingContentInstall(runtime)
    runtime.appRegions.sourceWillChange(batch)
    const sent: Promise<unknown>[] = [
      runtime.post(
        {
          type: 'source-images',
          revision: batch,
          images,
          release,
          keep,
          unkeep,
          layers,
          suspendedRegions,
          edges,
          retain,
          restore,
          unretain,
          backdrop: runtime.appRegions.needsBackdrop
            ? {
                regions: true,
                key: `${installed.key}:front`,
                revision: installed.revision,
                appearance,
                reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
                resolution,
              }
            : { regions: false },
        },
        images.flatMap(entry => (entry.image ? [entry.image] : [])),
      ),
    ]
    // Only accepted source batches release a held presentation. Coverage waiters also retry
    // after rejection so cancellation and the bounded coverage deadline remain live.
    const navigationCoverage = runtime.navigationCoverage
    sent[0]!.then(
      () => {
        if (!runtime.navigationActive && runtime.navigationCoverage === navigationCoverage)
          runtime.navigationCoverage = undefined
        confirmHeldSources(held)
        runtime.coverageInstalled()
      },
      () => runtime.coverageInstalled(),
    )
    // The regions' scene follows the renderer's acknowledgement of the batch above; if the renderer
    // rejects it, held regions stay held (RegionBridge.sourceInstalled).
    const regionsInstalled = runtime.appRegions.sourceInstalled(sent[0], appearance)
    sent.push(regionsInstalled)
    const installs: Request[] = placeSurfaceCanvases(
      baseSpecs,
      geometry,
      {
        chrome: runtime.canvas,
        chromeLift: runtime.liftCanvas,
      },
      runtime.liftAttached,
      runtime.liftViewports,
    )
    installs.push(
      ...surfaceInstalls(runtime, specs, {
        appearance,
        sourceKey: installed.key,
        contentLayer: contentPlane.id,
        sourceScrollY: elements.scroller.scrollTop,
        geometry,
        resolution,
      }),
    )
    const lastSourceInstall = installs.findLastIndex(
      install => install.type === 'source' || install.type === 'layer-source',
    )
    const deferSettle = runtime.appRegions.needsBackdrop && lastSourceInstall >= 0
    // One GPU fence and one present for the whole batch: per-install fences serialized
    // the worker queue for tens of milliseconds and starved concurrent motion frames.
    // When appRegions also commits a canonical transaction in this batch, the last source
    // install presents immediately (`settle: 'deferred'`) and defers only the completion
    // fence to that transaction so the shared GPU queue fences once.
    installs.forEach((install, i) => {
      if (install.type !== 'source' && install.type !== 'layer-source') {
        sent.push(runtime.post(install))
        return
      }
      const isLastSource = i === lastSourceInstall
      const req =
        isLastSource && deferSettle
          ? ({ ...install, settle: 'deferred' } as Request)
          : isLastSource
            ? install
            : ({ ...install, settle: false } as Request)
      sent.push(runtime.post(req))
    })
    sent.push(runtime.post({ type: 'source-scroll', y: elements.scroller.scrollTop }))
    if (deferSettle) {
      sent.push(
        regionsInstalled.then(committed => {
          if (!committed && current()) return runtime.post({ type: 'settle-installs' })
        }),
      )
    }
    runtime.searchGeometry()
    // Visibility restoration already presented retained planes. This completes only
    // the background source refresh.
    const resuming = runtime.resumePending
    traceStage('prepare-commit-post', commitStarted)
    // Released once the worker has acknowledged (or rejected) the batch. The release is a
    // synchronous GPU-process round trip that waits behind whatever the GPU process is doing: 80 ms
    // while the worker was still uploading this batch (which also held back the new tab's first
    // paint), 1-2 ms once it is idle. A worker that never answers must not keep them allocated:
    // they are released after a fallback delay. A failure before this point releases them in the
    // catch below.
    const acknowledged = Promise.all(sent)
    releaseCaptureCanvasesAfter(acknowledged, droppedCanvases)
    const acknowledgeStarted = traceStageStart()
    await acknowledged
    traceStage('prepare-acknowledge', acknowledgeStarted)
    if (!current()) return false
    if (!(await commitPreparedAppearance(runtime, appearance, current))) return false
    if (!(await commitPreparedContent(runtime, current))) return false
    if (resuming) {
      runtime.resumePending = false
      glassTiming('resume-ready', runtime.resumeAt || started)
    }
    runtime.preparedSignature = preparedSignature
    runtime.windowsCommitted()
    glassTiming('production-prepared', started, () =>
      JSON.stringify({
        tab: document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
        planes: planes.map(planeDiagnostics),
      }),
    )
    runtime.options.onSourceReady?.(elements.scroller)
    runtime.viewportPresented?.(viewport)
    runtime.options.onPresented?.(true)
    runtime.record({
      kind: 'prepared',
      revision,
      at: performance.now(),
      regions: specs.map(spec => spec.id),
      capture: captures.size ? [...captures.keys()].join(',') : 'unchanged',
      planes: planes.map(plane => plane.id),
      planeInfo: planes.map(planeDiagnostics),
    })
    return true
  } catch (error) {
    // A failed transfer leaves the worker's slots unknown: the next revision resends everything.
    for (const bitmap of opened) bitmap.close()
    releaseCaptureCanvases(droppedCanvases)
    runtime.installedSource = undefined
    runtime.planes.clear()
    runtime.dropRetained()
    for (const id of runtime.pinnedTops.keys()) runtime.pinnedOrphans.add(id)
    runtime.pinnedTops.clear()
    runtime.planeImages.clear()
    runtime.glyphs.clear()
    runtime.keptGlyphs.reset()
    runtime.preparedSignature = ''
    throw error
  }
}

/** What a plane's raster reads that its signature does not hold: the fonts loaded so far, the text
 * size, and the photos it draws as unavailable (photoRecovery.ts). A tiled plane has them in its
 * tiles' key and fingerprints; an untiled one (a banded plane) does not. Decoded image pixels are
 * not here: an image that decodes reports damage that is always drawn (unseenDamage). */
function rasterInputs(runtime: ProductionGlassRuntime, id: string, text: string) {
  const unavailable = [...(runtime.photoRecovery?.unavailable(id) ?? [])].sort()
  return JSON.stringify([runtime.fontGeneration ?? 0, text, unavailable])
}

/** The raster inputs a plane's new capture can be judged by later (PlaneEntry.verifiable), or
 * undefined when it holds a photo whose drawing was not confirmed: one left out or still missing,
 * or one the blank probe cannot judge (it matches the fill where the probe looks). Rows kept from
 * the installed capture carry that capture's confirmation. */
function verifiableRaster(
  runtime: ProductionGlassRuntime,
  plane: Plane,
  result: TiledRasterResult,
  keptTiles: PlaneTilePlan | undefined,
) {
  const inputs = rasterInputs(runtime, plane.id, runtime.lastText ?? '')
  const unavailable = runtime.photoRecovery?.unavailable(plane.id) ?? new Set<string>()
  const omitted = [...result.omittedImages].some(source => !unavailable.has(source))
  if (result.incomplete || omitted || result.unjudgedImages.size) return undefined
  if (keptTiles?.kept.length && runtime.planes.get(plane.id)?.verifiable !== inputs)
    return undefined
  return inputs
}

/** While a menu closes in a runtime with chrome surfaces (a tab bar), a preparation installs
 * nothing: a new plane set reinstalls the tab bar and parks every region's submissions, the morph's
 * included, until their scene follows. The preparation is dropped before it draws, and the first
 * one after the close does its work (ProductionGlassRuntime.installAfterMorph). This includes
 * captures for coverage and for a list's window, which otherwise run under motion. The capture that
 * releases a menu item's sheet installs nothing and is not dropped (heldContent.ts). Glass waiting
 * for coverage meanwhile stays held, within its visible readiness budget. */
function installsUnderMorph(runtime: ProductionGlassRuntime) {
  if (!menuClosing() || !runtime.chromeSurfaces()) return false
  runtime.installAfterMorph = true
  return true
}

/** Chrome surfaces exclude the planes of every open dialog (backdropExclusions). A dialog whose
 * content this preparation left out has no plane to exclude: naming it would change the surfaces'
 * install for no pixel, and reinstall the tab bar under the morphing menu. The preparation that
 * captures that content names it again. */
function withoutDeferredOwners(
  specs: readonly SurfaceRenderSpec[],
  deferred: ReadonlySet<Element>,
): SurfaceRenderSpec[] {
  if (!deferred.size) return [...specs]
  const owners = new Set([...deferred].flatMap(dialog => backdropOwner(dialog) ?? []))
  return specs.map(spec =>
    spec.backdropExclusions
      ? {
          ...spec,
          backdropExclusions: spec.backdropExclusions.filter(owner => !owners.has(owner)),
        }
      : spec,
  )
}

type KeptRowRun = { readonly source: number; readonly row: number; readonly rows: number }

/** Incremental tile-reuse plan for a scrolling plane capture. */
type PlaneTilePlan = {
  /** Contiguous runs kept from the installed capture (device pixels). */
  kept: readonly KeptRowRun[]
  /** Kept tile bytes sliced from the previous capture (document-owned mode). */
  keptBands?: readonly SourceBand[]
  /** Contiguous device-row runs to paint through the unified tiled scratch rasterizer. */
  paint: readonly CaptureRows[]
  /** The installed capture's source key (`${installed.key}:front`). */
  from: string
}

type RasterizedPlane = {
  result: TiledRasterResult
  bands: readonly SourceBand[]
  canvas?: HTMLCanvasElement
  plan?: PlaneTilePlan
}

/** Build the renderer image from a unified tiled scratch-canvas raster result.
 *
 * A document-owned renderer stages the per-tile bands directly (zero full-plane canvas allocation
 * and zero second readback) plus GPU row-reuse metadata when scrolling kept unchanged tiles. A
 * worker-owned renderer takes an ImageBitmap from the verified full-res destination canvas. */
async function planeImage(runtime: ProductionGlassRuntime, rasterized: RasterizedPlane) {
  const { result, bands, canvas, plan } = rasterized
  if (!runtime.client.documentOwned) {
    const bitmapStarted = traceStageStart()
    const bitmap = await createImageBitmap(canvas!)
    traceStage('capture-bitmap', bitmapStarted, () => `${bitmap.width}x${bitmap.height}`)
    return bitmap
  }
  const pixelsStarted = traceStageStart()
  const image = pixelImage(result.width, result.height)
  keepSourceBands(image, bands)
  if (plan?.keptBands?.length) keepSourceReuse(image, { from: plan.from, rows: plan.kept })
  traceStage('source-pixels', pixelsStarted, () => `${image.width}x${image.height} tiled`)
  return image
}

/** Extract owned per-tile `SourceBand` slices for each kept tile from the previous capture image.
 * Returns undefined if any kept row is unavailable or has mismatched width. */
function sliceKeptTileBands(
  previous: ImageBitmap | undefined,
  pixelWidth: number,
  keptTiles: readonly KeptRowRun[],
): SourceBand[] | undefined {
  if (!previous || previous.width !== pixelWidth) return undefined
  const previousBands = takeSourceBands(previous)
  const previousBytes = !previousBands ? takeSourcePixels(previous) : undefined
  if (!previousBands && !previousBytes) return undefined
  const rowBytes = pixelWidth * 4
  const out: SourceBand[] = []
  for (const { source, row, rows } of keptTiles) {
    if (previousBands) {
      const bytes = extractBandRows(previousBands, source, rows, pixelWidth)
      if (!bytes) return undefined
      out.push({ row, rows, bytes })
    } else if (previousBytes) {
      const start = source * rowBytes
      const end = (source + rows) * rowBytes
      if (end > previousBytes.byteLength) return undefined
      out.push({ row, rows, bytes: previousBytes.slice(start, end) })
    }
  }
  return out
}

/** Which rows of a tiled plane's capture are kept from its installed capture and which are drawn.
 * Undefined draws the whole capture: the plane is not tiled, keeps no tile, or the installed
 * capture's bytes/summary are no longer held. */
function tileRaster(
  runtime: ProductionGlassRuntime,
  plane: Plane,
  resolution: number,
): PlaneTilePlan | undefined {
  const tiles = plane.tiles
  const installed = runtime.planes.get(plane.id)
  const entry = runtime.planeCanvases.get(plane.id)
  if (!tiles?.kept.length || !installed?.tiles || !entry) return undefined
  if (entry.signature !== installed.signature || installed.signature.startsWith('pending:'))
    return undefined
  const held = installed.tiles
  const rowOf = (index: number, first: number) => (index - first) * CAPTURE_TILE_PIXELS
  const kept = tileRuns(tiles.kept).map(run => ({
    source: rowOf(run.first, held.first),
    row: rowOf(run.first, tiles.first),
    rows: tiles.rows
      .slice(run.first - tiles.first, run.first - tiles.first + run.count)
      .reduce((sum, rows) => sum + rows, 0),
  }))
  const keptPerTile: KeptRowRun[] = tiles.kept.map(index => ({
    source: rowOf(index, held.first),
    row: rowOf(index, tiles.first),
    rows: tiles.rows[index - tiles.first]!,
  }))
  const pixelWidth = texelCount(plane.width, resolution)
  let keptBands: SourceBand[] | undefined
  if (runtime.client.documentOwned) {
    keptBands = sliceKeptTileBands(runtime.planeImages.get(plane.id), pixelWidth, keptPerTile)
    if (!keptBands) return undefined
  }
  const drawn = tiles.rows
    .map((_, offset) => tiles.first + offset)
    .filter(index => !tiles.kept.includes(index))
  const paint = tileRuns(drawn).map(run => ({
    row: rowOf(run.first, tiles.first),
    rows: tiles.rows
      .slice(run.first - tiles.first, run.first - tiles.first + run.count)
      .reduce((sum, rows) => sum + rows, 0),
  }))
  return { kept, keptBands, paint, from: `${installed.key}:front` }
}

/** Bytes a plane's image keeps on the page: its bands, or all of it. */
function imageBytes(image: ImageBitmap) {
  const bands = takeSourceBands(image)
  return bands
    ? bands.reduce((sum, band) => sum + band.bytes.byteLength, 0)
    : image.width * image.height * 4
}

/** Preserve the captured window while its replacement is pending. */
function keepPendingPlane(runtime: ProductionGlassRuntime, plane: Plane) {
  const installed = runtime.planes.get(plane.id)
  if (!installed) return
  plane.signature = installed.signature
  plane.window = installed.window
  plane.bands = installed.bands
  plane.tiles = installed.tiles && { ...installed.tiles, kept: [], measured: false }
  plane.width = installed.width
  plane.height = installed.height
}

/** Rasterize one plane through the unified tile-based scratch-canvas rasterizer.
 *
 * Every capture (full, banded, incremental kept-tile, urgent or background) runs through the
 * single reusable tile-sized `runtime.scratchCanvas`. In document-owned mode, per-tile RGBA bands
 * are staged directly for GPU upload and retained on `planeCanvases` for CPU material-context
 * downsampling (zero full-plane or 1x summary canvas allocation and zero GPU blits). In worker
 * mode, each tile blits into a full-res destination canvas and verifies probes on that destination. */
type RasterPlaneStaging = {
  stagedCanvases: Map<string, PlaneCanvasEntry>
  stagedSwaps: Map<string, HTMLCanvasElement | undefined>
  stagedCompletedPhotos: Set<string>
  yieldTile?: () => Promise<boolean>
  forceSpare?: boolean
}

async function rasterPlane(
  runtime: ProductionGlassRuntime,
  plane: Plane,
  resolution: number,
  dark: boolean,
  keptTiles?: PlaneTilePlan,
  staging?: RasterPlaneStaging,
): Promise<RasterizedPlane | 'aborted' | undefined> {
  const entry = runtime.planeCanvases.get(plane.id)
  const pixelWidth = texelCount(plane.width, resolution)
  const pixelHeight = texelCount(productionSourceHeight(plane.measured, plane.height), resolution)
  const documentOwned = runtime.client.documentOwned
  let spare = false
  let canvas: HTMLCanvasElement | undefined
  if (!documentOwned) {
    const photos = plane.measured.layout.nodes.some(
      node => node.kind === 'image' && !node.regionId && node.imageSource,
    )
    const moved = !!keptTiles?.kept.some(run => run.source !== run.row)
    const resized =
      !entry?.canvas || entry.canvas.width !== pixelWidth || entry.canvas.height !== pixelHeight
    // Yielding worker-mode captures always draw into a spare destination canvas so an abort
    // never overwrites the live installed canvas in place.
    spare = !!staging?.forceSpare || photos || moved || (!!keptTiles?.kept.length && resized)
    canvas = spare
      ? runtime.photoRecovery.canvas(plane.id)
      : (entry?.canvas ?? document.createElement('canvas'))
  }
  if (plane.tiles?.kept.length && !plane.tiles.measured && !keptTiles)
    throw Error(`Glass plane ${plane.id} keeps unmeasured tiles that no capture holds`)
  const fill = cssColor(plane.fill)
  const paint: readonly CaptureRows[] = keptTiles
    ? keptTiles.paint
    : plane.bands
      ? plane.bands
          .map(band => {
            const row = Math.max(0, Math.floor(band.top * resolution))
            const rows = Math.min(pixelHeight, Math.ceil(band.bottom * resolution)) - row
            return { row, rows }
          })
          .filter(band => band.rows > 0)
      : [{ row: 0, rows: pixelHeight }]
  const scratch = (runtime.scratchCanvas ??= document.createElement('canvas'))

  const prepareWorkerDestination = () => {
    if (!canvas) return undefined
    const canvasResized = canvas.width !== pixelWidth || canvas.height !== pixelHeight
    if (canvasResized) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }
    const ctx = canvas.getContext('2d', CAPTURE_CONTEXT)
    if (!ctx) return undefined
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    if (keptTiles?.kept.length && entry?.canvas) {
      if (entry.canvas !== canvas || canvasResized) {
        ctx.fillStyle = fill
        ctx.fillRect(0, 0, pixelWidth, pixelHeight)
        for (const run of keptTiles.kept) {
          ctx.drawImage(
            entry.canvas,
            0,
            run.source,
            pixelWidth,
            run.rows,
            0,
            run.row,
            pixelWidth,
            run.rows,
          )
        }
      }
    } else {
      ctx.fillStyle = fill
      ctx.fillRect(0, 0, pixelWidth, pixelHeight)
    }
    return canvas
  }

  const raster = async (unavailable: ReadonlySet<string>) => {
    const destination = prepareWorkerDestination()
    return rasterProductionSourceTiles({
      scratch,
      measured: plane.measured,
      width: plane.width,
      height: plane.height,
      resolution,
      dark,
      fill,
      unavailable,
      paint,
      readback: documentOwned,
      destination,
      yieldTile: staging?.yieldTile,
    })
  }

  const deferMissing = (missing: readonly string[], preservePending = false) => {
    const settled = runtime.photoRecovery.defer(plane.id, missing, 'main', preservePending)
    reportUnavailablePhotos(plane.measured, settled)
    runtime.damaged.add(plane.id)
    runtime.unseenDamage?.add(plane.id)
  }

  let result = await raster(runtime.photoRecovery.unavailable(plane.id))
  if (result.aborted) return 'aborted'
  if (!runtime.attached) return undefined
  if (!result.incomplete) {
    if (staging) staging.stagedCompletedPhotos.add(plane.id)
    else runtime.photoRecovery.complete(plane.id)
  } else {
    const missing = result.missingPhotos
    deferMissing(missing)
    if (runtime.photoRecovery.pending(plane.id, 'main')) {
      if (entry) return undefined
      // A first capture has no previous pixels. Publish silent material until readiness settles.
      result = await raster(new Set([...runtime.photoRecovery.unavailable(plane.id), ...missing]))
    } else result = await raster(runtime.photoRecovery.unavailable(plane.id))
    if (result.aborted) return 'aborted'
    if (!runtime.attached) return undefined
    if (result.incomplete) {
      // A second photo dropped during the re-raster: defer it while preserving earlier pending
      // flags. Keep previous capture if one exists; on a first capture install full-row fill.
      deferMissing(result.missingPhotos, true)
      if (entry) return undefined
    }
  }
  // Tiles drawn without some of their photos hold pixels no fingerprint describes: never kept.
  if (plane.tiles) {
    const unavailable = runtime.photoRecovery.unavailable(plane.id)
    const omitted = new Set([...result.omittedImages].filter(src => !unavailable.has(src)))
    const drawn = plane.tiles.rows
      .map((_, offset) => plane.tiles!.first + offset)
      .filter(index => !keptTiles?.kept.length || !plane.tiles!.kept.includes(index))
    const fingerprints = markProvisionalTiles(
      plane.tiles,
      plane.measured.layout.nodes,
      omitted,
      drawn,
      resolution,
    )
    if (fingerprints !== plane.tiles.fingerprints) {
      plane.tiles = { ...plane.tiles, fingerprints }
      plane.signature = resignedTiles(plane.signature, fingerprints)
    }
  }
  plane.verifiable = verifiableRaster(runtime, plane, result, keptTiles)
  const completedNow = staging?.stagedCompletedPhotos.has(plane.id) ?? false
  const signature =
    !completedNow && runtime.photoRecovery.pending(plane.id, 'main')
      ? `pending:${plane.signature}`
      : plane.signature
  const bands = keptTiles?.keptBands?.length
    ? [...keptTiles.keptBands, ...result.bands].sort((a, b) => a.row - b.row)
    : result.bands
  const nextEntry: PlaneCanvasEntry = documentOwned
    ? {
        signature,
        scale: resolution,
        bands,
        width: result.width,
        height: result.height,
        fill: plane.fill,
      }
    : { canvas, signature, scale: resolution }
  if (staging) {
    if (spare) staging.stagedSwaps.set(plane.id, entry?.canvas)
    staging.stagedCanvases.set(plane.id, nextEntry)
  } else {
    if (spare) runtime.photoRecovery.swap(plane.id, entry?.canvas)
    runtime.planeCanvases.set(plane.id, nextEntry)
  }
  return { result, bands, canvas, plan: keptTiles }
}

/** Whether any plane has a pending photo-recovery URL that is not wholly below the viewport
 * expanded by `VISIBLE_GLASS_REACH_POINTS` (or cannot be matched to a measured node). Visible
 * or above-viewport pictures must repair atomically without yielding between tiles. */
function planesHaveVisiblePendingPhoto(
  planes: readonly Plane[],
  photoRecovery: ProductionGlassRuntime['photoRecovery'],
  viewport: { width: number; height: number },
) {
  for (const plane of planes) {
    if (plane.hidden) continue
    const mainPending = photoRecovery.pendingSources(plane.id, 'main')
    const topPending = photoRecovery.pendingSources(plane.id, 'top')
    if (!mainPending.size && !topPending.size) continue
    const sources = new Set([...mainPending, ...topPending])
    const scrollTop = plane.host.scrollTop
    let matched = 0
    for (const node of plane.measured.layout.nodes) {
      if (node.kind !== 'image' || node.regionId || !node.imageSource) continue
      if (!sources.has(node.imageSource)) continue
      matched++
      const top = plane.origin.y + (plane.measured.top ?? 0) + node.y - scrollTop
      if (!isBelowVisibleGlassReach({ top }, viewport)) {
        return true
      }
    }
    // Conservatively treat an unmatched pending photo (e.g. a pinned-top photo outside the
    // main window or a URL whose node was not measured) as visible.
    if (matched === 0) return true
  }
  return false
}

/** Shared eligibility and preemption check for yielding background captures. */
export function backgroundYieldBlockReason(runtime: ProductionGlassRuntime): string | undefined {
  if ((runtime.domDamaged?.size ?? 0) > 0) return 'dom-damage'
  if ((runtime.watchdogAborts ?? 0) >= MAX_YIELD_WATCHDOG_ABORTS) return 'watchdog-cap'
  if ((runtime.touchYieldAborts ?? 0) >= MAX_YIELD_TOUCH_ABORTS) return 'touch-abort-cap'
  if (
    runtime.pendingPrepareReason &&
    PREPARE_POLICY[runtime.pendingPrepareReason].urgency === 'urgent'
  ) {
    return 'urgent-preempt'
  }
  if (
    runtime.isPresentationAwaitingSource?.() ||
    runtime.contentSwitchPending ||
    runtime.contentInstall !== undefined ||
    runtime.coverageWaiting
  ) {
    return 'urgent-consumer'
  }
  if (runtime.sourceViewportChanged) return 'viewport'
  return undefined
}

function stagedBandsBytes(staged: ReadonlyMap<string, PlaneCanvasEntry>) {
  const seen = new Set<ArrayBufferLike>()
  let bytes = 0
  for (const entry of staged.values()) {
    for (const band of entry.bands ?? []) {
      if (seen.has(band.bytes.buffer)) continue
      seen.add(band.bytes.buffer)
      bytes += band.bytes.byteLength
    }
  }
  return bytes
}

function createBackgroundYield(options: {
  runtime: ProductionGlassRuntime
  reason: PrepareReason
  planes: readonly Plane[]
  current: () => boolean
  viewport: { width: number; height: number }
  fontGeneration: number
  startedWall: number
  snapScroll: ReadonlyMap<string, { top: number; left: number }>
}) {
  const {
    runtime,
    reason,
    planes,
    current,
    viewport,
    fontGeneration,
    startedWall,
    snapScroll,
  } = options
  let abortWhy: string | undefined
  // See ProductionGlassRuntime.cancelBackgroundYield. Only a recapture that does not depend on
  // the scroll offset may run on into a scroll: not with a pinned top, not with content that
  // follows the scroll (sticky section headers), and not with a window growth merged into it.
  // Sticky content is read once (adding any is DOM damage, which interrupts the run); a pinned
  // top or a window growth can arrive during the run, so those are read at each check.
  const scrollFree =
    reason === 'large-title-idle' &&
    planes.every(plane => !(plane.tiles?.stamp.followsScroll ?? scrollDependentContent(plane.host)))
  const outlivesScroll = () =>
    scrollFree &&
    planes.every(
      plane => !runtime.pinnedTops?.has(plane.id) && !runtime.growPlanes?.has(plane.id),
    )

  const checkInterrupt = (): string | undefined => {
    if (!current()) return 'stale'
    runtime.flushPendingDamageForYield?.()
    const blocked = backgroundYieldBlockReason(runtime)
    if (blocked) return blocked
    const liveVp = readLayoutViewport()
    if (liveVp.width !== viewport.width || liveVp.height !== viewport.height) return 'viewport'
    if ((runtime.fontGeneration ?? 0) !== fontGeneration) return 'font'
    if (installsUnderMorph(runtime)) return 'menu-morph'
    if (!PREPARE_POLICY[reason].bypassMinimize && runtime.isMinimizing) {
      return 'minimize'
    }
    if (runtime.isSceneInMotion?.()) return 'motion'
    // A touch alone leaves a large title's recapture running (see cancelBackgroundYield).
    if (runtime.lastContactAt > startedWall && reason !== 'large-title-idle') return 'touch'
    if (outlivesScroll()) return undefined
    if (runtime.lastScrollAt > startedWall) return 'scroll'
    for (const plane of planes) {
      const snap = snapScroll.get(plane.id)
      if (snap && (plane.host.scrollTop !== snap.top || plane.host.scrollLeft !== snap.left)) {
        return 'scroll'
      }
    }
    return undefined
  }

  const yieldTile = (): Promise<boolean> => {
    const immediate = checkInterrupt()
    if (immediate) {
      abortWhy = immediate
      glassTiming('capture-yield-abort', glassNow(), immediate)
      return Promise.resolve(false)
    }
    return new Promise<boolean>(resolve => {
      let settled = false
      let frame = 0
      let watchdog = 0
      const finish = (ok: boolean, why?: string) => {
        if (settled) return
        settled = true
        if (frame) cancelAnimationFrame(frame)
        if (watchdog) clearTimeout(watchdog)
        if (runtime.activeYield?.cancel === cancel) runtime.activeYield = undefined
        if (!ok) {
          abortWhy = why ?? 'yield-aborted'
          glassTiming('capture-yield-abort', glassNow(), abortWhy)
        }
        resolve(ok)
      }
      const cancel = (why: string) => finish(false, why)
      runtime.activeYield = { cancel, reason, outlivesScroll }
      frame = requestAnimationFrame(() => {
        frame = 0
        const why = checkInterrupt()
        finish(!why, why)
      })
      watchdog = setTimeout(() => {
        watchdog = 0
        finish(false, 'yield-watchdog')
      }, YIELD_WATCHDOG_MS) as unknown as number
    })
  }

  return {
    yieldTile,
    checkInterrupt,
    get abortWhy() {
      return abortWhy
    },
    setAbortWhy(why: string) {
      abortWhy = why
    },
  }
}

/** Each tab's glyph colours follow the material context under its slot of the dock. */
function applyTabGlyphContext(
  dock: SurfaceRenderSpec,
  elements: RuntimeElements,
  context: MaterialContext,
  geometry: RuntimeGeometry,
  appearance: Appearance,
) {
  const tabs = [...elements.chrome.dock.querySelectorAll<HTMLElement>('[role="tab"]')]
  tabs.forEach((tab, i) => {
    const sample = context.sample(
      dock.frameX +
        (geometry.tabBarCentres?.[i] ?? 10.5 + ((dock.frameWidth - 20) / tabs.length) * (i + 0.5)),
      dock.frameY + dock.frameHeight / 2 + elements.scroller.scrollTop,
      TAB_CONTEXT_RADIUS,
      elements.scroller.scrollTop,
      elements.scroller.scrollTop + geometry.height,
    )
    if (!sample) return
    const tint = getComputedStyle(tab).getPropertyValue('--satin-tab-tint').trim()
    for (const [property, value] of Object.entries(
      tabGlyphContextStyle(appearance, sample.rgb, tint),
    ))
      tab.style.setProperty(property, value)
  })
}

const rgbTriplet = /^rgb\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)\s*\)$/i
/** Canvas2D rasterizes sRGB to 8-bit channels; round fractional rgb() strings in the glyph key so
 * sub-LSB backdrop luminance jitter never misses KeptGlyphs or triggers a redundant ink capture. */
function quantizeGlyphColor(value: string) {
  const trimmed = value.trim()
  const match = rgbTriplet.exec(trimmed)
  if (!match) return trimmed
  return `rgb(${Math.round(Number(match[1]))} ${Math.round(Number(match[2]))} ${Math.round(Number(match[3]))})`
}

/** The tab glyph capture key includes each tab's content and computed paint. */
export function glyphSignature(
  spec: SurfaceRenderSpec,
  dock: HTMLElement,
  appearance: Appearance,
  resolution: number,
  geometry: RuntimeGeometry,
) {
  const controls = [...dock.querySelectorAll<HTMLElement>('[role="tab"]')]
  return JSON.stringify([
    appearance,
    resolution,
    geometry.width,
    geometry.height,
    spec.sampleWidth,
    spec.sampleHeight,
    spec.sampleInsetX,
    spec.sampleInsetY,
    geometry.tabBarCentres,
    controls.map(control => {
      const style = getComputedStyle(control)
      const selectedIcon = style.getPropertyValue('--tab-selected-icon').trim()
      const selectedLabel = style.getPropertyValue('--tab-selected-label').trim()
      // Capture uses the selected colours. Keying on unselected ink would invalidate
      // the glyph capture when backdrop luminance changes under a tinted tab bar.
      return [
        control.textContent,
        [...control.querySelectorAll('svg')].map(svg => svg.outerHTML),
        style.font,
        quantizeGlyphColor(selectedIcon || style.color),
        quantizeGlyphColor(selectedLabel || style.color),
        inkBoxes(control),
      ]
    }),
  ])
}

/** The boxes of a control that its ink capture paints (captureRegionForeground draws every
 * descendant that has a background): where each is, its colour, corner radius and mask. A dot
 * badge is one of them and has no text, so the text of the control does not tell it. */
function inkBoxes(control: HTMLElement) {
  const origin = control.getBoundingClientRect()
  const sixtyFourth = (value: number) => Math.round(value * 64) / 64
  const boxes: unknown[] = []
  for (const child of control.querySelectorAll<HTMLElement>('*')) {
    if (child.closest('svg') || child.tagName === 'CANVAS') continue
    const style = getComputedStyle(child)
    const colour = style.backgroundColor
    if (!colour || colour === 'rgba(0, 0, 0, 0)' || colour === 'transparent') continue
    const rect = child.getBoundingClientRect()
    boxes.push([
      sixtyFourth(rect.left - origin.left),
      sixtyFourth(rect.top - origin.top),
      sixtyFourth(rect.width),
      sixtyFourth(rect.height),
      colour,
      style.borderRadius,
      style.opacity,
      style.visibility,
      style.maskImage || style.webkitMaskImage || '',
    ])
  }
  return boxes
}

/** The sample rectangle of every glass surface on screen, in viewport points: the chrome surfaces
 * (`raster.ts` backdropRect) and the app regions. */
function sampleDemand(runtime: ProductionGlassRuntime): SampleRect[] {
  const chrome = runtime
    .currentSpecs()
    .map(spec => chromeSampleDemand(spec, runtime.options.geometry.tabBarPlacement))
  return [...chrome, ...runtime.appRegions.sampleRects()]
}

/** Superseded work: close the bitmaps it opened and record the drop. */
function dropped(
  runtime: ProductionGlassRuntime,
  revision: number,
  opened: ImageBitmap[] = [],
  reason?: string,
): false {
  for (const bitmap of opened) bitmap.close()
  opened.length = 0
  runtime.record({ kind: 'superseded', revision, at: performance.now(), reason })
  return false
}
