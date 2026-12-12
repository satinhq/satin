import type { ViewportMaterial } from './viewportMaterial.ts'
import { invalidateLayoutViewportCache, readLayoutViewport } from '../../app/viewport.ts'
import { afterResumeGeometry, geometryHeld } from '../../app/resumeGeometry.ts'
import { PhotoRecovery } from './photoRecovery.ts'
import { PadSearchBarMotion } from '../../search/padSearchBarMotion.ts'
import { toolbarMaterialOwner } from '../toolbarMaterialContext.ts'
import { SCROLL_INSERTION_MOTION } from '../../scroll/insertionMotion.ts'
import { KEYBOARD_CARRIER_MOTION } from '../../safe-area/keyboardCarrierGeometry.ts'
import { keyboardBackdrop } from './keyboardBackdrop.ts'
import {
  setProgrammaticScrollTop,
  observeNativeScroll,
  type NativeScrollSnapshot,
} from '../../scroll/nativeScroll.ts'
import { GLASS_READINESS_BUDGET_MS, VisibleDeadline } from '../visibleDeadline.ts'
import { searchBackdropScroll } from '../../search/searchBackdrop.ts'
import { SupersededImage } from '../../image/resource.ts'
import { atRest, presentationsAwaitingSource, presentationTravel } from '../presentationFrame.ts'
import { glassSamplesDialog, heldContentSampled, menuClosing, menuMorphing } from './heldContent.ts'
import { watchPresentationBackdrop } from './presentationBackdrop.ts'
import { backdropExclusions } from './backdropLayers.ts'
import { GLASS_SOURCE_DAMAGE_EVENT } from '../sourceDamage.ts'
import { watchRegionBackdrop } from './regionBackdrop.ts'
import { SourcePixels } from './sourcePixels.ts'
import { releaseCaptureCanvas } from './captureRelease.ts'
import { peekSourcePixels, takeSourceBands } from './preparedSourcePixels.ts'
import {
  LENS_REACH_POINTS,
  captureWindowExhausted,
  grownExtent,
  windowCoversScrollport,
  type CaptureWindow,
} from '../captureWindow.ts'
import { waitForLoadingFonts } from '@satinhq/glass/internal'
import { glassNow, glassTiming, glassProfile } from './profile.ts'
import { lagMark, lagMarks, lagTraceEnabled, lagTraceRequested, setLagTrace } from './lagTrace.ts'
import { RegionBridge } from './regionBridge.ts'
import { glassFailureCode } from './errorCode.ts'
import { onScrollJump } from '../../scroll/scrollJump.ts'
import { KeptGlyphs } from './keptGlyphs.ts'
import { pinnedTopCovers, type PinnedTop } from './productionPinnedTop.ts'
import { ResidentPlanes } from './residentPlanes.ts'
import { WebGPUClient } from './client.ts'
import { reportGlassError, getGlassErrors } from '../errors.ts'
import { markGlassWebGPUCapable } from '../failurePolicy.ts'
import {
  createRenderSpecs,
  type RuntimeOptions,
  type RuntimeGeometry,
  type SurfaceRenderSpec,
  type LensMode,
} from '../renderSpecs.ts'
import type { Appearance } from '../lens/theme.ts'
import type { ScreenId } from '../lens/Scene.tsx'
import { readScrollEdges } from './scrollEdgeBackdrop.ts'
import { releaseTab, tabBarScaleForPress, tabVerticalPull } from '../lens/tabMotion.ts'
import { tabHeldGeometry } from './interactionProfiles.ts'
import {
  observeNavigationGlass,
  type NavigationGlassState,
} from '../../navigation/glassTransition.ts'
import { WorkerMinimize } from './minimize.ts'
import { resumeDebugEnabled, showResumeOverlay, type ResumeReadout } from './resumeOverlay.ts'
import type { RestorePath } from '../lens/tabRestoreMotion.ts'
import { TabBarMinimization, type TabBarMinimizeBehavior } from '../../tabs/tabMinimization.ts'
import type { WebGPURequest as Request } from '../worker/protocol.ts'
import {
  releaseCpuMaterialComposition,
  type MaterialContext,
  type PlaneCanvasEntry,
  type PlaneEntry,
  type PlaneWindowHint,
} from './productionPlanes.ts'
import { prepareSources } from './productionPrepare.ts'
import {
  PREPARE_POLICY,
  isStrictCaptureWindowDamage,
  mergePrepareReason,
  type PrepareReason,
} from './preparePolicy.ts'
import { uncoveredSourceRows } from './captureBands.ts'
import { beneathPresentation, enteringPresentation, type SampleRect } from './captureDemand.ts'
import { prepareNavigation } from './productionNavigation.ts'
import { placeCanvas, type CanvasViewport } from './productionViewport.ts'

/** Last scroll anywhere in the document (capture listener, installed once). */
const SCROLL_IDLE_MS = 150
/** How long a capture a scroll asked for waits at most for the renderer to draw one offset. */
const SCROLL_DRAWN_LIMIT_MS = 50
/** Offsets a capture a scroll asked for tries to start at before it starts at a moving one. */
const SCROLL_DRAWN_ROUNDS = 2

/** Resolves in a task after the current one (after a frame the current task scheduled). */
function afterThisTask() {
  return new Promise<void>(resolve => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}
/** Frames after a menu item's tap that carry the menu's own row handoff (schedulePrepare). */
const MENU_HANDOFF_FRAMES = 2
/** A navigator transition (any layout, including split panes), a presentation in motion
 * (entrance, drag, release), a swiped list row (contact and settle) or the bottom inset chain
 * following the keyboard. Backdrop captures are deferred until it settles: a capture of a
 * moving scene is stale by the time it uploads, and it would run on the main thread in the
 * frames that start the motion. Presented menu morphs use the same policy; a pending
 * menu still needs its initial capture. Glass over motion samples the installed planes. */
const sceneInMotion = (host?: HTMLElement, heldPresentationCapture = false) =>
  !!document.querySelector(
    '[data-satin-transition-active="true"],[data-satin-presentation-moving],[data-satin-keyboard-moving],' +
      '[data-satin-row-swipe-moving]',
  ) ||
  !!host?.hasAttribute('data-satin-search-moving') ||
  // A menu morphs glass over a still page. A presentation it opened (a menu item's sheet) waits
  // for this capture behind its hold, unless the runtime says the capture may run under the
  // morph (heldPresentationCapture): deferring it held the sheet behind the whole close morph,
  // about 1,050 ms from tap to motion on Catalyst.
  (menuMorphing() && !heldPresentationCapture)
/** A presentation held for its first glass whose own content has not been captured for this
 * show yet (holdPresentationForGlass). */
const presentationAwaitingSource = () =>
  presentationsAwaitingSource().some(
    node => !!node.querySelector('[data-satin-presentation-content]'),
  )
/** Resident bytes for covered routes' and unselected tabs' captures (image + texture each) and
 * worker-mode cached material context readbacks (document-owned mode uses per-area row-lazy CPU
 * contexts and does not store contexts in `ResidentPlanes`). Sized so that a phone keeps the
 * planes of a tab bar's other tabs when one of them is a long list: a grown capture window
 * (1320 x 8192 px, 43 MB, 86 MB resident) and three single-viewport planes (15 MB, 30 MB resident
 * each), totalling 148 MB (149 MB at the canvas ceiling), plus headroom for worker-mode cached
 * contexts (2 to 5 MB each). It is a ceiling, not an allocation: an app whose tabs are single
 * viewports keeps about 30 MB per tab. See ResidentPlanes. */
export const RESIDENT_BYTES = 176e6
/** An entry window grows once the scene has been idle this long after its capture: late enough
 * for the tab bar's selection travel (about 520 ms) to have ended. */
const WINDOW_GROW_IDLE_MS = 700
/** A scroll speed older than this is no longer a speed (the scroll has stopped). */
const SCROLL_SPEED_STALE_MS = 120
/** A scroll's speed is its travel over the last 100 ms of scroll events. One event's distance over
 * its own interval swings with when the event is handled: after a long task the next event looks
 * several times faster than the scroll, and the window lead that speed asks for
 * (captureWindowExhausted) made every window look exhausted at every event of a fast scroll. */
const SCROLL_SPEED_SPAN_MS = 100
/** Longest a region refresh waits for a capture of rows its glass newly samples. Past it the scene
 * is sent anyway and the renderer reports the uncovered sample as a GlassError. */
/** Pointers that are down, and since when: a touch may start a scroll, so an entry window does
 * not grow under one. A pointer whose release was never seen stops counting after a while. */
const pointersDown = new Map<number, number>()
const POINTER_HELD_STALE_MS = 15000
if (typeof document !== 'undefined') {
  const release = (event: Event) => pointersDown.delete((event as PointerEvent).pointerId)
  document.addEventListener(
    'pointerdown',
    event => pointersDown.set(event.pointerId, performance.now()),
    { capture: true, passive: true },
  )
  document.addEventListener('pointerup', release, { capture: true, passive: true })
  document.addEventListener('pointercancel', release, { capture: true, passive: true })
}
const pointerHeld = () => {
  const now = performance.now()
  for (const [id, since] of pointersDown) {
    if (now - since < POINTER_HELD_STALE_MS) return true
    pointersDown.delete(id)
  }
  return false
}
/** A style change on out-of-flow glass (a lens the finger drags by its `left`/`top`) moves only
 * that glass. Glass is never part of the backdrop capture, and its geometry reaches the renderer
 * through its own observers (presenter viewport, resize). Counted as source damage, every move
 * re-measured the scene and re-sent it with a second draw of the glass: about 34 preparations a
 * second while the playground lens was dragged. In-flow glass can reflow its neighbours and still
 * counts. */
const movesOwnGlass = (record: MutationRecord, target: Element) =>
  record.type === 'attributes' &&
  record.attributeName === 'style' &&
  target === record.target &&
  target.hasAttribute('data-satin-glass-region-id') &&
  /^(absolute|fixed)$/.test(getComputedStyle(target).position)
/** App-lifetime worker. Reuses the semantic controls and measured geometry.
 *
 * Source preparation (productionPrepare.ts) and navigation glass (productionNavigation.ts) are
 * functions over this runtime; members they use carry no access modifier. None of it is public API. */
/** Longest wait for the launch's first-screen artwork before glass captures (its normal ready time
 * is well under 200 ms). Kept below the glass readiness watchdog (2.5 s without progress). */
const LAUNCH_CONTENT_WAIT_MS = 1000

export class ProductionGlassRuntime {
  private static shared?: Promise<ProductionGlassRuntime>
  client = new WebGPUClient()
  sourcePixels = new SourcePixels()
  /** A source staging whose upload worker failed (its GPU device was lost, or a reply never came)
   * stays failed. The bounded retry of a preparation replaces it, so glass recovers without a
   * reload: the failed instance rejected its own jobs when it failed and terminated its worker,
   * so nothing of it can reach the replacement. */
  replaceFailedSourcePixels() {
    if (this.sourcePixels.failed) this.sourcePixels = new SourcePixels()
  }
  appRegions: RegionBridge
  options: RuntimeOptions
  canvas: HTMLCanvasElement
  liftCanvas = document.createElement('canvas')
  /** Installed lift canvas extents, [x,y,w,h] CSS px: a band around each lift, never the full screen. */
  liftViewports = new Map<string, string>()
  liftAttached = false
  specs = new Map<string, SurfaceRenderSpec>()
  context?: MaterialContext
  revision = 0
  private transportRevision = 0
  serial = Promise.resolve()
  attached = true
  private damageFrame = 0
  private pendingDamage = new Map<Node, boolean>()
  /** Queued damage whose pixels no DOM node describes (an image decoded, a source-damage event). */
  private pendingUnseenDamage = new Set<Node>()
  /** Queued damage targets requiring urgent atomic DOM repair (`domDamaged`). */
  private pendingUrgentDamage = new Set<Node>()
  private pendingDamageReason?: PrepareReason
  private largeTitleFadeGenerations = new WeakMap<HTMLElement, number>()
  private largeTitleIdleTimers = new Map<HTMLElement, number>()
  private observer?: MutationObserver
  /** Scroll-edge strength/visibility changes (scroll-driven styles, excluded from damage). */
  private edgeObserver?: MutationObserver
  private edgeFrame = 0
  installedEdges = ''
  resize?: ResizeObserver
  private unsubscribeAppearance?: () => void
  private unsubscribe?: () => void
  navigationObserver?: MutationObserver
  navigationInput?: () => void
  navigationFrame = 0
  navigationRevision = 0
  appearanceInstall?: { revision: number; value: Appearance }
  /** Holds the outgoing painted frame during the atomic GPU commit of a tab switch. */
  contentInstall?: number
  /** A tab switch is preparing its incoming source; the outgoing tab remains live and painted
   * until the atomic commit point so the tab bar's spring thumb animates uninterrupted at 60 fps. */
  contentSwitchPending = false
  /** Monotonic generation incremented on every tab retarget so a failing older prepare cannot
   * clear a newer switch's pending flag or region hold. */
  contentSwitchGeneration = 0
  private prepareFrame = 0
  /** True while `initialize()` is awaiting launch content/fonts before its first `prepare()`. */
  private initialPreparePending = false
  /** Last document `pointerdown`, sharing `SCROLL_IDLE_MS` with `lastScrollAt` so optional
   * background captures stay clear of the first 150 ms of a touch without ever remaining stale
   * longer than `SCROLL_IDLE_MS` under a resting finger. */
  lastContactAt = -Infinity
  private unsubscribeContact?: () => void
  pointer = false
  private pointerX = 0
  private pointerY?: number
  private pointerStart = 0
  private pointerIndex = 0
  private tabLensLifted = false
  private domSelectedTabIndex = 0
  private pendingTabCommitIndex?: number
  private pendingTabTransitionManaged = false
  private unsubscribeTabEvents?: () => void
  private unsubscribeReducedMotion?: () => void
  private padSearch?: PadSearchBarMotion
  private minimize = new TabBarMinimization()
  minimizeDom?: WorkerMinimize
  navigationRoutes: NavigationGlassState['routes'] = []
  navigationActive = false
  private navigationState?: NavigationGlassState
  private navigationCoveragePreparation?: Promise<void>
  navigationAnimations?: () => void
  navigationRelease?: () => void
  navigationCoverage?: {
    key: string
    width: number
    height: number
    rows: readonly { top: number; bottom: number }[]
  }
  private events: unknown[] = []
  record(event: unknown) {
    this.events.push(event)
    if (this.events.length > 300) this.events.shift()
  }
  regionIds = new Map<string, string>()
  // Source pipeline state. Canvases are reused across revisions: every capture is
  // rasterized tile-by-tile through `scratchCanvas` (<= 1152 device rows).
  private sourceCanvas = document.createElement('canvas')
  scratchCanvas = document.createElement('canvas')
  glyphCanvases = new Map<string, HTMLCanvasElement>()
  atlasCanvas: HTMLCanvasElement | OffscreenCanvas = document.createElement('canvas')
  atlasGlyphs = document.createElement('canvas')
  /** Pixel identity of the capture installed in the worker's `content` slot. */
  installedSource?: { signature: string; key: string; revision: number }
  /** Installed backdrop planes by id: capture signature and worker image key. */
  planes = new Map<string, PlaneEntry>()
  /** Layout viewport used to measure the installed backdrop. */
  sourceViewport?: { width: number; height: number }
  get sourceViewportChanged() {
    const viewport = this.sourceViewport
    if (!viewport) return false
    const live = readLayoutViewport()
    return viewport.width !== live.width || viewport.height !== live.height
  }
  planeIds = new WeakMap<HTMLElement, string>()
  private nextPlane = 0
  /** Each plane's retained capture backing (full-res `SourceBand`s in document-owned mode for CPU
   * material-context downsampling; full-res destination canvas in worker mode) and signature. */
  planeCanvases = new Map<string, PlaneCanvasEntry>()
  /** Planes that left the set (a route covered by a push) but stay resident in the worker, so a
   * pop back composes from them: no raster, bitmap, transfer or upload at the end of the pop. */
  resident = new ResidentPlanes<MaterialContext>(RESIDENT_BYTES)
  planeBytes = new Map<string, number>()
  /** Installed planes with DOM damage since their capture (a pending, possibly deferred, preparation):
   * a navigation atlas never copies them from the GPU. */
  damaged = new Set<string>()
  /** Damaged planes whose damage includes pixels no measured node describes: an image that
   * decoded, a source-damage event, a photo that drew blank. Such a plane is drawn again. A plane
   * with DOM damage alone keeps its installed capture when its measurement draws exactly what is
   * installed (prepareRevision). */
  unseenDamage = new Set<string>()
  /** Planes with pending DOM mutation damage (`damageSource`). Any pending DOM damage forces
   * atomic (non-yielding) preparation and preempts an active background yield immediately. */
  domDamaged = new Set<string>()
  private planeHost(id: string, planes?: ReadonlyMap<string, HTMLElement>) {
    return (
      planes?.get(id) ??
      this.preparingPlaneWindows?.get(id)?.host ??
      this.planes.get(id)?.host ??
      this.preparingPlaneHosts.get(id)
    )
  }
  /** Active inter-tile yield handle for a yielding background capture, if any. Calling
   * `cancelBackgroundYield` cancels the pending yield immediately so urgent callers, touches,
   * scrolls, or lifecycle hides never wait behind a background tile turn. */
  activeYield?: {
    cancel: (why: string) => void
    reason: PrepareReason
    /** The capture finishes across scroll frames instead of being cancelled by them. */
    outlivesScroll?: () => boolean
  }
  cancelBackgroundYield(why: string) {
    // A large title's background recapture is a short repair that a touch does not invalidate,
    // and that a scroll does not either when nothing it captures follows the scroll offset (no
    // pinned top, window growth or sticky content): cancelled, its retry
    // waited for the scene to be idle again, and for the whole next scroll the bar's glass kept
    // the old title (iPhone 16e: no title refracted in a bar button for 0.3-0.5 s). Its few
    // remaining tiles finish across the first frames of the scroll instead.
    if (this.activeYield?.reason === 'large-title-idle') {
      if (why === 'touch') return
      if (why === 'scroll' && this.activeYield.outlivesScroll?.()) return
    }
    this.activeYield?.cancel(why)
  }
  isSceneInMotion() {
    return sceneInMotion(this.options.elements?.scroller, this.heldPresentationCapture())
  }
  isPresentationAwaitingSource() {
    return presentationAwaitingSource()
  }
  get isMinimizing() {
    return !!(this.minimizeDom?.active || this.padSearch?.active)
  }
  /** Consecutive `yield-watchdog` aborts; hitting `MAX_YIELD_WATCHDOG_ABORTS` forces one atomic
   * retry before yielding resumes, preventing sustained long tasks from restarting forever. */
  watchdogAborts = 0
  /** Consecutive `touch` aborts on non-grow yielding repairs; hitting `MAX_YIELD_TOUCH_ABORTS`
   * forces one atomic retry so rapid tapping cannot starve a pending repair indefinitely. */
  touchYieldAborts = 0
  /** Transient staged byte count during a revision (zero once committed or discarded). */
  stagedMemoryBytes = 0
  /** Dialogs whose content the last preparation left out (heldContent.ts): none of their planes
   * is installed. Glass that samples one of them waits for a capture (uncoveredPlane). */
  deferredContent = new Set<Element>()
  /** The material context is composed here (its read areas are kept by the context). */
  contextCanvas = document.createElement('canvas')
  /** Sample rectangles of every glass surface and region, read once per preparation when first
   * needed: what a plane that does not scroll is captured for (captureDemand.ts). */
  captureDemand: () => readonly SampleRect[] = () => []
  /** Region refreshes waiting for a capture that covers their glass (`coverFor`). */
  private coverageWaiters: (() => void)[] = []
  /** Content changes do not cancel a preparation; its commit only clears damage it captured. */
  damageGenerations = new Map<string, number>()
  /** Include newly discovered planes while their first capture is still in flight. */
  preparingPlaneHosts = new Map<string, HTMLElement>()
  preparingPinnedWindows = new Map<string, CaptureWindow>()
  preparingPlaneWindows = new Map<string, Pick<PlaneEntry, 'host' | 'window' | 'width'>>()
  lastText?: string
  /** Last scroll inside this scene (its planes and scroller), for the scroll-idle capture hold. */
  lastScrollAt = -Infinity
  private scrolled = () => {
    this.lastScrollAt = performance.now()
    this.cancelBackgroundYield('scroll')
  }
  private scrollScopes: HTMLElement[] = []
  coveredSince = 0
  coveredRetry = 0
  private scrollIdle = 0
  /** Scroll listeners of the committed planes (the navigation scroller reports through `scroll`). */
  planeScrolls = new Map<HTMLElement, () => void>()
  scrollerPlane?: string
  /** Plane that holds the navigation source (navigation motion and route atlases apply to it). */
  contentPlane?: string
  planeId(host: HTMLElement) {
    let id = this.planeIds.get(host)
    if (!id) {
      id = `plane-${++this.nextPlane}`
      this.planeIds.set(host, id)
    }
    if (this.preparing) this.preparingPlaneHosts.set(id, host)
    return id
  }
  captureRevision = 0
  /** Loaded fonts change ink even when the computed CSS font and size are unchanged. */
  fontGeneration = 0
  navigationCapture = 0
  navigationGlyphs = 0
  installedNavigation?: { signature: string; key: string }
  private fontsChanged = () => this.damageFontSources()
  private damageFontSources() {
    this.fontGeneration++
    const ids = new Set([
      ...this.planes.keys(),
      ...this.preparingPlaneHosts.keys(),
      ...this.pinnedTops.keys(),
    ])
    // Glyphs change without a node changing: these planes are drawn again.
    for (const id of ids) this.markPlaneDamaged(id, true, true)
    this.cancelBackgroundYield('font-loaded')
    this.dropRetained()
    // Ink kept from before the fonts loaded was drawn with the fallback font.
    this.keptGlyphs.reset()
    this.invalidatePinnedTops([...ids])
    this.schedulePrepare('font-loaded')
  }
  /** Forget every retained plane (and cached context) here and in the worker. */
  dropRetained() {
    const keys = this.resident.clear().map(key => `${key}:front`)
    if (keys.length)
      this.fire({
        type: 'source-images',
        revision: this.nextTransport(),
        images: [],
        unretain: keys,
      })
  }
  /** Chrome glyph images installed in the worker's `glyph:<id>` slots. */
  glyphs = new Map<SurfaceRenderSpec['id'], { signature: string; key: string }>()
  glyphRevision = 0
  /** Glyph ink the renderer keeps for reuse after its slot took other ink. */
  keptGlyphs = new KeptGlyphs()
  /** Surfaces whose new ink the last preparation put off by one revision (inkForRevision). */
  deferredInk = new Set<string>()
  /** Each long list's capture of its top, kept while its own window is further down
   * (productionPinnedTop.ts): a jump to the top lands on it. */
  pinnedTops = new Map<string, PinnedTop>()
  /** The image of each installed plane capture that was read back in this document: its bytes
   * are still on the page, so the rows of a window that leaves the top can be kept. */
  planeImages = new Map<string, ImageBitmap>()
  /** Pinned-top slots the renderer may still hold after a failed batch: released by the next. */
  pinnedOrphans = new Set<string>()
  private unsubscribeRegionBackdrop?: () => void
  private unsubscribePresentationBackdrop?: () => void
  private unsubscribeScrollJump?: () => void
  private unsubscribeNativeScroll?: () => void
  /** Everything the last committed preparation sent; equal means nothing to send. */
  preparedSignature = ''
  contextGeometry = ''
  photoRecovery = new PhotoRecovery(() => this.schedulePrepare('photo-recovery'))
  preparing?: Promise<void>
  prepareAgain = false
  pendingPrepareReason?: PrepareReason
  private deferredPrepareReason?: PrepareReason
  resumePending = false
  lifecycleHidden = false
  private viewportResizeHeld = false
  private stopResume?: () => void
  resumeAt = 0
  private resumeFrame = 0
  private initialViewport = readLayoutViewport()
  private layoutWidth = this.initialViewport.width
  private layoutHeight = this.initialViewport.height
  private ViewportMaterial!: typeof ViewportMaterial
  private viewportMaterial?: ViewportMaterial

  private viewportResized = () => this.handleViewportResize()

  /** Once the returning window's geometry is committed, apply a size held while hidden. */
  private reconcileHeldViewport() {
    // Glass that has not seen its own return yet reconciles in that transition instead, where a
    // prepare can be scheduled.
    if (!this.viewportResizeHeld || geometryHeld() || this.lifecycleHidden) return
    this.viewportResizeHeld = false
    this.handleViewportResize(true)
  }

  handleViewportResize(returning = false) {
    // App-switcher pictures resize the page; keep the planes for the person's window. The end
    // of the hold reconciles with the live size once.
    if (!returning && (this.lifecycleHidden || geometryHeld())) {
      this.viewportResizeHeld = true
      return
    }
    const live = readLayoutViewport()
    if (this.layoutWidth === live.width && this.layoutHeight === live.height) return
    this.layoutWidth = live.width
    this.layoutHeight = live.height
    // Invalidate even a portrait -> landscape -> portrait round trip during one upload.
    this.revision++
    this.preparedSignature = ''
    this.dropRetained()
    this.viewportMaterial?.dispose()
    this.viewportMaterial = new this.ViewportMaterial(this.options, [this.canvas, this.liftCanvas])
    this.viewportMaterial.update(
      this.options,
      this.currentSpecs().find(spec => spec.id === 'dock'),
    )
    this.schedulePrepare('viewport-resize')
  }

  viewportPresented(viewport: { width: number; height: number }) {
    const live = readLayoutViewport()
    if (viewport.width !== live.width || viewport.height !== live.height) return
    const material = this.viewportMaterial
    if (material)
      void material.reveal(() => {
        material.dispose()
        if (this.viewportMaterial === material) this.viewportMaterial = undefined
      })
  }

  private constructor(options: RuntimeOptions) {
    this.client.deferResume = true
    this.appRegions = new RegionBridge(this.client, options.appearance)
    this.appRegions.coverage = rects => this.coverFor(rects)
    this.options = options
    this.owner = options
    this.canvas = options.elements.band.canvas
  }
  static async create(options: RuntimeOptions): Promise<ProductionGlassRuntime> {
    if (this.shared) {
      const runtime = await this.shared
      if (runtime.client.status().failed) {
        runtime.teardown()
        runtime.client.close()
        this.shared = undefined
        return this.create(options)
      }
      runtime.rebind(options)
      await runtime.prepare('attach')
      return runtime
    }
    this.shared = (async () => {
      const runtime = new ProductionGlassRuntime(options)
      try {
        await runtime.initialize()
        return runtime
      } catch (error) {
        // A rejected create never reaches the React owner's cleanup. Retire its
        // listeners and captures here before a release app mounts CSS material.
        runtime.teardown()
        runtime.client.close()
        this.shared = undefined
        throw error
      }
    })()
    return this.shared
  }
  fail(stage: string, error: unknown, rebuilding = false) {
    const reported = reportGlassError(glassFailureCode(stage, error), error, stage, undefined, {
      recovering: rebuilding,
    })
    if (!reported.transient) this.options.onPresentationError?.(error, rebuilding)
  }
  private send(request: Request, transfer: Transferable[] = []) {
    return this.client.request(request, transfer)
  }
  fire(request: Request) {
    void this.send(request).catch(error => this.fail(request.type, error))
  }
  private async initialize() {
    // Load the resize material with the renderer. Its outline code does not
    // belong in the startup bundle, and it must be available on the first resize.
    const [material] = await Promise.all([
      import('./viewportMaterial.ts'),
      this.client.init(
        this.canvas,
        devicePixelRatio,
        true,
        true,
        () => this.options.currentAppearance?.() ?? this.options.appearance,
        // Renderer placement is independent of retained accessory ink. OffscreenCanvas
        // presentation has a separate WebKit cost and must be measured on its own.
        document.documentElement.hasAttribute('data-satin-experimental-glass-worker')
          ? 'worker'
          : 'document',
      ),
    ])
    this.ViewportMaterial = material.ViewportMaterial
    markGlassWebGPUCapable()
    if (lagTraceRequested()) {
      setLagTrace(true)
      this.fire({ type: 'lag-trace', enabled: true })
    }
    this.mount()
    await this.client.attachLayer(this.liftCanvas, {
      id: 'chrome-lift',
      depth: 50,
      attachment: { kind: 'fixed' },
    })
    this.liftAttached = true
    this.initialPreparePending = true
    this.bind()
    // The first capture follows the launch's first-screen artwork, for at most a short bound:
    // artwork still pending is captured as its placeholder and recaptured when it lands, while
    // waiting out the launch's own deadline would let the readiness watchdog give up on glass.
    let launchWait: ReturnType<typeof setTimeout> | undefined
    const launchContent = this.options.launchContentReady?.catch(() => {})
    await Promise.all([
      waitForLoadingFonts(),
      launchContent &&
        Promise.race([
          launchContent,
          new Promise<void>(resolve => {
            launchWait = setTimeout(resolve, LAUNCH_CONTENT_WAIT_MS)
          }),
        ]).finally(() => clearTimeout(launchWait)),
    ])
    this.initialPreparePending = false
    if (!this.attached) return
    cancelAnimationFrame(this.damageFrame)
    this.damageFrame = 0
    this.pendingDamage.clear()
    this.pendingUnseenDamage.clear()
    this.pendingUrgentDamage?.clear()
    this.clearLargeTitleIdleTimers()
    this.damaged.clear()
    this.unseenDamage.clear()
    this.domDamaged?.clear()
    await this.prepare('attach')
  }
  private mount() {
    const { band } = this.options.elements
    const geometry = this.options.geometry
    band.rimClip.style.display = 'none'
    band.frame.style.cssText = `position:absolute;left:0;top:0;width:${geometry.width}px;height:${geometry.height}px;pointer-events:none`
    for (const element of [band.clip, band.base, band.track])
      element.style.cssText =
        'position:absolute;inset:0;overflow:visible;clip-path:none;transform:none'
    this.canvas.style.cssText = `position:absolute;left:0;top:0;width:${geometry.width}px;height:${geometry.height}px;pointer-events:none`
    if (!this.client.documentOwned) {
      this.canvas.style.objectFit = 'contain'
      this.canvas.style.objectPosition = 'left bottom'
    }
    this.canvas.dataset.satinWebgpu = 'production'
    // Chrome canvases start as one pixel; each preparation places them on the band their surfaces
    // reach. A remount (geometry change, rebind) keeps the band the worker is drawing for until the
    // next preparation lays it out again: collapsing it here hid the tab bar and menu glass until then
    // (and a preparation waits out any motion in progress).
    const place = (canvas: HTMLCanvasElement, layerId: string) => {
      const viewport = this.liftViewports.get(layerId)
      if (!viewport) return false
      placeCanvas(canvas, JSON.parse(viewport) as CanvasViewport)
      return true
    }
    if (!place(this.canvas, 'chrome')) this.canvas.style.width = this.canvas.style.height = '1px'
    // Lift canvases start empty and full-layer; each preparation places them on the band its lift can reach.
    for (const [canvas, kind] of [[this.liftCanvas, 'chrome']] as const) {
      canvas.style.cssText = `position:absolute;left:0;top:0;width:${geometry.width}px;height:${geometry.height}px;pointer-events:none;z-index:50`
      place(canvas, `${kind}-lift`)
      canvas.dataset.satinGlassLift = kind
      this.canvas.closest('[data-satin-liquid]')?.append(canvas)
    }
    const shell = this.canvas.closest<HTMLElement>('[data-satin-liquid]')
    if (shell) shell.style.visibility = 'visible'
    this.fire({
      type: 'tab-config',
      centres: geometry.tabBarCentres,
      width: geometry.tabBarPillWidth,
      widths: geometry.tabBarPillWidths,
      height: geometry.tabBarPillHeight,
      centerY: geometry.tabBarPillCenterY,
      dockWidth: geometry.dockWidth,
      dockHeight: geometry.dockHeight,
      placement: geometry.tabBarPlacement,
      phone: geometry.tabBarPhone,
      selected: geometry.tabBarSelectedIndex ?? 0,
      sharedLift: true,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
    if (resumeDebugEnabled()) showResumeOverlay()
    ;(globalThis as unknown as { __SATIN_WEBGPU__: unknown }).__SATIN_WEBGPU__ = {
      lensDebug: (view: import('./lensDebug.ts').LensDebugView) =>
        this.client.request({ type: 'lens-debug', view }),
      profile: glassProfile,
      /** Resolve slot ink through the same material ownership used by the renderer. */
      materialOwner: (content: HTMLElement) =>
        content.hasAttribute('data-satin-glass-slot-content')
          ? toolbarMaterialOwner(content)
          : content,
      /** Registered DOM regions, for per-frame ownership probes without GPU readback. */
      regions: () =>
        this.options.regions?.values().map(entry => ({
          id: entry.id,
          toolbarSlot: entry.element.dataset.satinToolbarGlass,
          connected: entry.element.isConnected,
        })) ?? [],
      lagTrace: () => lagMarks(),
      /** Diagnostic readback of a layer canvas ({width, height, pixels}, bottom row first). */
      snapshot: (layerId?: string) => this.client.request({ type: 'snapshot', layerId }),
      report: () => this.client.request({ type: 'report' }),
      /** Resume diagnostics: the minimize transaction and accessory run as the page holds
       * them, and the renderer's tracks and presenters (two presenters for one region would
       * draw one canvas alternately). */
      resume: () => this.resumeReadout(),
      loseDeviceForTest: () => this.client.request({ type: 'lose-context' }),
      forceNullAdaptersForTest: (attempts: number) =>
        this.client.request({ type: 'force-null-adapters', attempts }),
      status: () => ({
        ...this.client.status(),
        attached: this.attached,
        appearance: this.options.appearance,
        revision: this.revision,
        appearanceInstall: this.appearanceInstall,
        preparing: !!this.preparing,
        prepareAgain: this.prepareAgain,
        navigationActive: this.navigationActive,
        lifecycleHidden: this.lifecycleHidden,
      }),
      source: (y: number) => this.sourceProbe(y),
      errors: () => getGlassErrors().filter(error => !error.transient),
      events: () => this.events,
      diagnosticStage: (stage: 'source' | 'composed') =>
        this.client.request({ type: 'stage', stage, level: 0 }),
      /** What planes that do not scroll were last captured for (captureDemand.ts). */
      captureDemand: () => ({
        rects: this.captureDemand(),
        planes: [...this.planes].map(([id, entry]) => ({
          id,
          window: entry.window ?? null,
          bands: entry.bands ?? null,
          covered: beneathPresentation(entry.host),
          scrolls: entry.host.scrollHeight > entry.host.clientHeight + 0.5,
          damaged: this.damaged.has(id),
        })),
      }),
      /** Bounded capture diagnostics: each installed plane's window, recentres and outruns. */
      captureWindows: () => ({
        ...this.captureWindows,
        planes: [...this.planes].map(([id, entry]) => ({
          id,
          window: entry.window ?? null,
          height: entry.height,
          pinnedTop: this.pinnedTops.get(id)
            ? {
                bottom: this.pinnedTops.get(id)!.window.bottom,
                stale: this.pinnedTops.get(id)!.stale,
              }
            : null,
        })),
      }),
    }
  }
  private rebind(options: RuntimeOptions) {
    this.teardown()
    this.owner = options
    this.resumePending = true
    options.elements.band.canvas.replaceWith(this.canvas)
    this.options = {
      ...options,
      elements: { ...options.elements, band: { ...options.elements.band, canvas: this.canvas } },
    }
    this.attached = true
    this.mount()
    this.client.resume()
    this.bind()
    // The last region parks the page-lifetime worker. Rebinding is a resume even
    // when the document never hid; use the same retained-frame/appearance path.
    this.handleVisibility()
  }
  private bindAppearance() {
    this.unbindAppearance()
    const synchronize = () => {
      this.setAppearance(this.options.currentAppearance?.() ?? this.options.appearance)
    }
    this.unsubscribeAppearance = this.options.subscribeAppearance?.(synchronize)
    if (typeof matchMedia === 'function') {
      const media = matchMedia('(prefers-reduced-motion: reduce)')
      const onReducedMotion = () => {
        const geometry = this.options.geometry
        this.fire({
          type: 'tab-config',
          centres: geometry.tabBarCentres,
          width: geometry.tabBarPillWidth,
          widths: geometry.tabBarPillWidths,
          height: geometry.tabBarPillHeight,
          centerY: geometry.tabBarPillCenterY,
          dockWidth: geometry.dockWidth,
          dockHeight: geometry.dockHeight,
          placement: geometry.tabBarPlacement,
          phone: geometry.tabBarPhone,
          selected: geometry.tabBarSelectedIndex ?? 0,
          sharedLift: true,
          reducedMotion: media.matches,
        })
      }
      media.addEventListener?.('change', onReducedMotion)
      this.unsubscribeReducedMotion = () => media.removeEventListener?.('change', onReducedMotion)
    }
    synchronize()
  }
  private unbindAppearance() {
    this.unsubscribeAppearance?.()
    this.unsubscribeAppearance = undefined
    this.unsubscribeReducedMotion?.()
    this.unsubscribeReducedMotion = undefined
  }
  /** Enable input only after the replacement frame has been made visible. */
  activateRecovery() {
    if (!this.options.recovery) return
    this.options = { ...this.options, recovery: false }
    this.bindInput()
  }
  private bindInput(retained?: WorkerMinimize) {
    this.minimizeDom =
      retained ??
      new WorkerMinimize(
        this.options,
        path => this.restoreMinimizingTabBar(path),
        {
          begin: x => {
            this.tabPointerDown(x, this.options.geometry.tabBarSelectedIndex ?? 0)
          },
          move: x => this.tabPointerMove(x),
          end: cancelled => this.tabPointerUp(cancelled),
        },
        track => this.trackDock(track.specs, track.duration, track.at),
      )
    this.minimize.bind(this.options.elements.scroller)
  }
  private bind(
    retained?: WorkerMinimize,
    regionOptions?: { deferRefresh?: boolean; preserveForegrounds?: boolean },
  ) {
    this.domSelectedTabIndex = this.options?.geometry?.tabBarSelectedIndex ?? 0
    this.unsubscribeTabEvents?.()
    this.unsubscribeTabEvents = this.client?.onEvent?.(event => {
      if (event.type === 'tab-lens-lifted') this.handleTabLensLifted(event.lifted)
    })
    this.bindAppearance()
    if (!this.options.recovery) this.bindInput(retained)
    this.appRegions.bind(this.options.regions, this.options.elements.contentHost, regionOptions)
    window.addEventListener(KEYBOARD_CARRIER_MOTION, this.keyboardGeometry)
    window.addEventListener(SCROLL_INSERTION_MOTION, this.keyboardGeometry)
    this.unsubscribeRegionBackdrop =
      this.options.regions &&
      watchRegionBackdrop(this.options.regions, () => {
        // A held first show is preparation, not motion. Normal scheduling
        // still defers if another screen or presentation is actually moving.
        this.schedulePrepare('region-backdrop')
      })
    const contactDown = () => {
      this.lastContactAt = performance.now()
      this.cancelBackgroundYield('touch')
    }
    const contactEnd = () => {
      this.lastContactAt = -Infinity
    }
    document.addEventListener('pointerdown', contactDown, { capture: true, passive: true })
    document.addEventListener('pointerup', contactEnd, { capture: true, passive: true })
    document.addEventListener('pointercancel', contactEnd, { capture: true, passive: true })
    this.unsubscribeContact = () => {
      document.removeEventListener('pointerdown', contactDown, true)
      document.removeEventListener('pointerup', contactEnd, true)
      document.removeEventListener('pointercancel', contactEnd, true)
    }
    const host = this.options.elements.scroller
    this.unsubscribeNativeScroll = observeNativeScroll(host, snapshot =>
      this.scroll(snapshot.event, snapshot),
    )
    host.addEventListener('satin:search-geometry', this.searchGeometry)
    document.addEventListener('visibilitychange', this.visibility, true)
    window.addEventListener('pagehide', this.visibility, true)
    window.addEventListener('pageshow', this.visibility)
    document.fonts.addEventListener('loadingdone', this.fontsChanged)
    // Every backdrop plane of the scene can hold images (not only the navigation content host):
    // a photo decoding after its plane was captured must recapture it.
    this.loadTarget =
      this.options.elements.contentHost.closest<HTMLElement>('[data-satin-scene-paint-layer]') ??
      this.options.elements.contentHost
    this.loadTarget.addEventListener('load', this.sourceLoaded, true)
    // Artwork captured while still loading is recaptured when it lands or fails.
    this.loadTarget.addEventListener('error', this.sourceLoaded, true)
    this.loadTarget.addEventListener(GLASS_SOURCE_DAMAGE_EVENT, this.sourceLoaded, true)
    // Class/style/src changes can repaint the source without a childList change; the
    // damage key keeps a no-op mutation to one layout measurement.
    // Every plane of the scene can change, not only the navigation source. Chrome, tab bar
    // and scroll-edge updates (scroll-driven styles) are presentation, never backdrop damage.
    const scene =
      this.options.elements.contentHost.closest<HTMLElement>('[data-satin-scene-paint-layer]') ??
      this.options.elements.contentHost
    this.unsubscribePresentationBackdrop = watchPresentationBackdrop(document.body, () =>
      this.schedulePrepare('presentation-backdrop'),
    )
    const presentation =
      'canvas,[data-satin-navigation-chrome],[data-satin-navigation-edge-host],[data-satin-tab-bar],[data-satin-tab-bottom-accessory],[data-satin-search],[data-satin-scroll-indicator-track],[data-satin-scroll-indicator-thumb],[data-satin-role="chrome"]:not([data-satin-root])'
    const damage = (record: MutationRecord) => {
      const target = record.target instanceof Element ? record.target : record.target.parentElement
      return !!target && !target.closest(presentation) && !movesOwnGlass(record, target)
    }
    // The launch reveal changes which planes are visible (hidden panes count as visible under a hidden root).
    const root = scene.closest('[data-satin-root]')
    this.observer = new MutationObserver(records => {
      let launchChanged = false
      for (const record of records) {
        if (
          record.type === 'attributes' &&
          record.attributeName === 'data-satin-launch' &&
          record.target === root
        ) {
          // Revealing the launch root can narrow which panes are visible without repainting
          // already-captured plane content: re-run plane discovery via schedulePrepare instead
          // of damaging every plane under root (eliminates the duplicate full recapture at reveal+2 ms).
          launchChanged = true
          continue
        }
        if (!damage(record)) continue
        if (
          record.type === 'attributes' &&
          record.attributeName === 'data-satin-large-title-collapsed' &&
          record.target instanceof HTMLElement
        ) {
          this.queueLargeTitleCollapseDamage(record.target)
          continue
        }
        // A removed node has no current box. Conservatively damage its former plane.
        this.queueMutationDamage(record)
      }
      if (launchChanged) this.schedulePrepare('launch-reveal')
    })
    // The keyboard's motion flag is the root's: a preparation deferred during it runs as it ends.
    if (root)
      this.observer.observe(root, {
        attributes: true,
        attributeFilter: ['data-satin-launch', 'data-satin-keyboard-moving'],
      })
    // Motion flags (a navigator's transition, a moving presentation) end with an attribute change:
    // a preparation deferred during that motion runs then.
    this.observer.observe(scene, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: [
        'class',
        'style',
        'src',
        'hidden',
        // Measured: a concealed Image paints no artwork until this attribute goes (paintedImage).
        'data-satin-image-concealed',
        'data-satin-large-title-collapsed',
        'data-satin-covered',
        'data-satin-sidebar-hidden',
        'data-satin-transition-active',
        'data-satin-presentation-moving',
        'data-satin-row-swipe-moving',
        'data-satin-search-moving',
        'data-satin-search-presented',
      ],
    })
    this.edgeObserver = new MutationObserver(records => {
      if (
        records.some(
          record =>
            (record.target instanceof Element &&
              record.target.matches(
                "[data-satin-scroll-edge],[data-satin-navigation-edge-host],[data-satin-section-header='true']",
              )) ||
            record.type === 'childList',
        )
      )
        this.scheduleEdges(scene)
    })
    this.edgeObserver.observe(scene, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'style',
        'data-satin-scroll-edge-visible',
        'data-satin-scroll-edge-fading',
        'data-satin-scroll-edge-yielded',
        'data-satin-section-header-pinned',
      ],
    })
    this.unsubscribeScrollJump = onScrollJump((element, top) =>
      top <= 0 ? this.prepareScrollToTop(element as HTMLElement) : undefined,
    )
    window.addEventListener('resize', this.viewportResized)
    this.stopResume = afterResumeGeometry('renderer', () => this.reconcileHeldViewport())
    const initialRect = host.getBoundingClientRect()
    let lastBorderWidth = initialRect.width
    let lastBorderHeight = initialRect.height
    let lastContentWidth: number | undefined
    let lastContentHeight: number | undefined
    this.resize = new ResizeObserver(entries => {
      invalidateLayoutViewportCache()
      this.viewportResized()
      const entry = entries[entries.length - 1]
      const border = entry?.borderBoxSize?.[0]
      const rect = border ? undefined : host.getBoundingClientRect()
      const borderWidth = border?.inlineSize ?? rect!.width
      const borderHeight = border?.blockSize ?? rect!.height
      const content = entry?.contentRect
      const borderChanged = borderWidth !== lastBorderWidth || borderHeight !== lastBorderHeight
      const contentChanged =
        content !== undefined &&
        lastContentWidth !== undefined &&
        (content.width !== lastContentWidth || content.height !== lastContentHeight)
      lastBorderWidth = borderWidth
      lastBorderHeight = borderHeight
      if (content !== undefined) {
        lastContentWidth = content.width
        lastContentHeight = content.height
      }
      if (borderChanged || contentChanged) this.schedulePrepare('host-resize')
    })
    this.resize.observe(host)
    // Scroll-idle hold: only scrolling inside this scene (its planes, its scroller) defers captures.
    this.scrollScopes = [...new Set([scene, this.options.elements.scroller])]
    for (const scope of this.scrollScopes)
      scope.addEventListener('scroll', this.scrolled, { capture: true, passive: true })
    const navigator =
      host.closest<HTMLElement>('[data-satin-navigator-host]') ??
      host.closest<HTMLElement>('[data-satin-screen-container]')?.parentElement
    if (navigator)
      this.unsubscribe = observeNavigationGlass(navigator, state => {
        // A superseded image means the routes changed under the capture: capture them again.
        const prepare = (): Promise<void> =>
          this.navigation(state).catch(async error => {
            if (error instanceof SupersededImage) return prepare()
            this.fail('navigation source', error)
            // The material owner decides whether this failure is recoverable. Navigation
            // remains held until replacement material has reached a rendering opportunity.
            if (this.options.onMaterialReplacement) return this.options.onMaterialReplacement(error)
            throw error
          })
        return prepare()
      })
  }
  /** Retiming, reversal and endpoint commit republish the carrier, not a page capture. */
  private keyboardGeometry = () => {
    const layers = [...this.planes].flatMap(([id, entry]) => {
      const keyboard = keyboardBackdrop(entry.host, entry.keyboardAnchor)
      return keyboard
        ? [
            {
              id,
              key: `${entry.key}:front`,
              keyboard,
              scroll: {
                x: entry.host.scrollLeft,
                y: searchBackdropScroll(entry.host, entry.searchAnchor),
              },
            },
          ]
        : []
    })
    if (layers.length) this.fire({ type: 'backdrop-keyboard', layers })
  }
  private searchGeometryWaiting = false
  searchGeometry = (event?: Event) => {
    if (this.searchGeometryWaiting) return
    /** The drawer's backdrop offset, when the scroller's own scroll does not already carry it. */
    const drawerOffset = () => {
      const id = this.scrollerPlane
      const entry = id ? this.planes.get(id) : undefined
      if (!id || !entry?.searchAnchor) return undefined
      const y = searchBackdropScroll(entry.host, entry.searchAnchor)
      if (!event && y === entry.host.scrollTop) return undefined
      return { id, x: entry.host.scrollLeft, y }
    }
    const sendCurrent = () => {
      if (!this.attached) return
      const offset = drawerOffset()
      if (offset) this.fire({ type: 'backdrop-scroll', ...offset })
    }
    // Called for every scroll: with no drawer offset to send, there is no coverage to check
    // (that check measures every region). Glass that moves with a scroll checks its own
    // coverage before its new viewport is sent (RegionBridge.updateViewport).
    if (!event && !drawerOffset()) return
    // The drawer moves captured content without a DOM scroll. That changes the rows
    // every stationary glass region samples just as a presenter move does.
    const covering = this.coverFor(() => this.appRegions.sampleRects())
    if (!covering) return sendCurrent()
    this.searchGeometryWaiting = true
    void covering
      .then(() => {
        this.searchGeometryWaiting = false
        sendCurrent()
      })
      .catch(error => {
        this.searchGeometryWaiting = false
        this.fail('search backdrop coverage', error)
      })
  }
  /** Lag trace: numbers this scroller's scroll events (the worker reports which one each frame used). */
  private scrollSequence = 0
  /** The scroller's offset in the last source-scroll message. */
  private postedScroll = { top: NaN, left: NaN }
  private scroll = (event?: Event, snapshot?: NativeScrollSnapshot) => {
    const traced = lagTraceEnabled()
    const started = traced ? glassNow() : 0
    if (event) this.cancelBackgroundYield('scroll')
    const host = this.options.elements.scroller
    const top = snapshot?.top ?? host.scrollTop
    const left = snapshot?.left ?? host.scrollLeft
    if (this.scrollerPlane) this.followWindow(this.scrollerPlane, host)
    this.postScroll(top, left)
    const triggerDone = traced ? glassNow() : 0
    this.searchGeometry()
    const direction =
      snapshot && this.minimize.observe(host, snapshot, this.options.geometry.tabBarPlacement)
    if (direction) this.minimizeTrack(direction)
    if (traced)
      lagMark({
        stage: 'scroll-event',
        at: started,
        ms: glassNow() - started,
        sequence: this.scrollSequence,
        values: {
          eventAt: event ? performance.timeOrigin + event.timeStamp : null,
          y: top,
          triggerMs: triggerDone - started,
          minimize: direction ?? null,
        },
      })
  }
  /** Give the renderer the scroller's offset. */
  private postScroll(top: number, left: number) {
    // While a tab switch prepares in the background, the outgoing tab's planes are still live
    // on the renderer; a layout/restoration scroll on the hidden incoming scroller must not
    // move the outgoing backdrop. The incoming offset is sent atomically in prepareRevision.
    if (this.contentSwitchPending) return
    this.postedScroll = { top, left }
    this.fire({
      type: 'source-scroll',
      y: top,
      layer: this.scrollerPlane,
      x: left,
      ...(lagTraceEnabled() ? { sequence: ++this.scrollSequence } : {}),
    })
  }
  /** Each plane host's last scroll offset, when it was read, its speed, and the scroll events of
   * the last SCROLL_SPEED_SPAN_MS it is measured over. */
  private scrollSpeeds = new WeakMap<
    HTMLElement,
    { top: number; at: number; velocity: number; samples: { top: number; at: number }[] }
  >()
  /** Record a scroll of `host`; returns its speed in points per second (signed, 0 when stale). */
  private scrollSpeed(host: HTMLElement) {
    const at = performance.now()
    const top = host.scrollTop
    const last = this.scrollSpeeds.get(host)
    const fresh = !!last && at - last.at < SCROLL_SPEED_STALE_MS
    const samples = fresh ? last.samples : []
    while (samples.length > 1 && at - samples[1].at >= SCROLL_SPEED_SPAN_MS) samples.shift()
    const oldest = samples[0]
    const elapsed = oldest ? at - oldest.at : 0
    const velocity = elapsed > 0 ? ((top - oldest.top) / elapsed) * 1000 : 0
    samples.push({ top, at })
    this.scrollSpeeds.set(host, { top, at, velocity, samples })
    return velocity
  }
  /** Planes whose entry window may grow at the next preparation (the scene has been idle). */
  growPlanes = new Set<string>()
  private growTimer = 0
  /** A recentre was requested: the next preparation must run now, scrolling or not. */
  pendingRecentre = false
  /** Bounded capture: recentres started, and every time a scroll left the window before its
   * recentre was installed (how far, in points, and how fast). Diagnostics only. */
  captureWindows = {
    recentres: 0,
    grows: 0,
    outruns: [] as { plane: string; by: number; velocity: number; at: number; forMs?: number }[],
  }
  private outrunSince = new Map<string, number>()
  /** What a plane's capture window is chosen from (see measurePlane). */
  windowHint(id: string, host: HTMLElement): PlaneWindowHint {
    const installed = this.planes.get(id)
    const text = this.lastText ?? ''
    // A resident capture that cannot be used as it is (stale, another appearance) is captured
    // again: as an entry, not at the extent it had grown to.
    const held = installed ?? this.resident.usable(id, this.options.appearance, text)
    const last = this.scrollSpeeds.get(host)
    const moving = last && performance.now() - last.at < SCROLL_SPEED_STALE_MS
    const captureDemand = this.captureDemand
    // Tiles are kept from the installed capture's staged bands (document-owned) or canvas (worker).
    const drawable =
      !!installed?.tiles &&
      this.planeCanvases.get(id)?.signature === installed.signature &&
      (!this.client?.documentOwned || this.planeImages.has(id)) &&
      !installed.signature.startsWith('pending:')
    return {
      current: held ? (held.window ?? 'full') : undefined,
      bands: held?.bands,
      grow: this.growPlanes.has(id),
      velocity: moving ? last.velocity : 0,
      ...(drawable ? { tiles: installed.tiles } : {}),
      damaged: this.damaged.has(id),
      fonts: this.fontGeneration,
      text,
      unavailable: this.photoRecovery.unavailable(id),
      // A plane that does not scroll is captured for the rows its glass samples.
      ...(host.scrollHeight <= host.clientHeight + 0.5 &&
      !host.closest('[data-satin-keyboard-carrier]')
        ? {
            demand: {
              // Whole captures return before consulting demand. Do not measure every glass
              // region when a covering presentation or an unchanged full capture fixes the range.
              get rects() {
                return captureDemand?.() ?? []
              },
              covered: beneathPresentation(host) || enteringPresentation(host),
              damaged: !held || this.damaged.has(id),
            },
          }
        : {}),
    }
  }
  /** Undefined when the installed captures hold every row `rects` sample; otherwise a capture that
   * does is scheduled now, and the promise resolves once the renderer has acknowledged one (or
   * within the shared visible readiness budget, without authorizing an uncovered draw). */
  coverFor(sampled: () => readonly SampleRect[]) {
    // A whole settled capture may still be replaced by a cropped navigation atlas.
    if (
      !this.sourceViewportChanged &&
      !this.navigationCoverage &&
      !this.deferredContent?.size &&
      ![...this.planes.values()].some(entry => entry.bands)
    )
      return
    const missing = this.uncoveredPlane(sampled())
    if (!missing) return
    const started = performance.now()
    this.record({ kind: 'coverage-wait', at: started, plane: missing })
    this.prepareCoverage()
    return new Promise<void>((resolve, reject) => {
      const check = () => {
        // A completed capture may have sampled geometry from before the keyboard's next
        // step. Only acknowledge coverage of today's demand, not merely a source upload.
        if (this.attached && this.uncoveredPlane(sampled())) {
          this.coverageWaiters.push(check)
          this.prepareCoverage()
          return
        }
        deadline.cancel()
        this.record({ kind: 'coverage-installed', at: performance.now(), plane: missing })
        resolve()
      }
      // Capture intentionally waits for Search/presentation layout motion before measuring.
      // Its queue and that motion are part of glass preparation, not a 500 ms renderer fault.
      // Success still requires this waiter's live-demand check after a source acknowledgement.
      const deadline = new VisibleDeadline(GLASS_READINESS_BUDGET_MS, () => {
        this.coverageWaiters = this.coverageWaiters.filter(waiter => waiter !== check)
        this.record({ kind: 'coverage-timeout', at: performance.now(), plane: missing })
        reject(
          Error(
            `Capture coverage was not installed for ${missing} within the visible readiness budget`,
          ),
        )
      })
      this.coverageWaiters.push(check)
      deadline.start()
    })
  }
  private prepareCoverage() {
    if (!this.navigationActive || !this.navigationState) {
      this.schedulePrepare('coverage-demand')
      return
    }
    // A settled-source capture cannot enlarge the active atlas. Serialize a new
    // atlas from the same route set, holding new region/viewport draws until it lands.
    if (this.navigationCoveragePreparation) return
    const preparation = this.navigation(this.navigationState)
    this.navigationCoveragePreparation = preparation
    void preparation
      .catch(error => this.fail('navigation coverage', error))
      .finally(() => {
        if (this.navigationCoveragePreparation === preparation)
          this.navigationCoveragePreparation = undefined
        this.coverageInstalled()
      })
  }
  /** Region glass is waiting for a capture of rows no capture holds yet. */
  get coverageWaiting() {
    return this.coverageWaiters.length > 0
  }
  /** A source batch was acknowledged (or refused): waiting region refreshes check again. */
  coverageInstalled() {
    const waiters = this.coverageWaiters
    this.coverageWaiters = []
    for (const waiter of waiters) waiter()
  }
  /** The first installed plane whose bands do not hold every row `rects` sample there. */
  private uncoveredPlane(rects: readonly SampleRect[]) {
    // Existing rows can cover the sample numerically while holding artwork laid out at
    // another size. Keep the last presented material until its replacement is ready.
    if (this.sourceViewportChanged && !this.navigationActive) return 'resized backdrop'
    // Content left out of the last capture is installed nowhere: glass that samples it waits.
    for (const dialog of this.deferredContent ?? [])
      if (dialog.isConnected && glassSamplesDialog(dialog, this.options.regions))
        return 'deferred presentation content'
    for (const [id, entry] of this.planes) {
      const navigation = id === this.contentPlane ? this.navigationCoverage : undefined
      if ((!entry.bands && !navigation) || !entry.host.isConnected) continue
      // Glass in a presentation above the plane moves over all of it (a sheet's own material
      // samples everything under the sheet): only a whole capture covers it.
      if (beneathPresentation(entry.host)) return id
      // Captures and nested glass share the presentation's resting frame. Its
      // offscreen entrance must not hide missing rows from this admission check.
      const box = atRest(entry.host.getBoundingClientRect(), presentationTravel(entry.host))
      for (const [x, y, width, height] of rects) {
        if (x + width <= box.x || x >= box.x + box.width) continue
        const top = Math.max(y, box.y)
        const bottom = Math.min(y + height, box.y + box.height)
        if (bottom <= top) continue
        if (
          uncoveredSourceRows(
            [x, y, width, height],
            {
              origin: {
                ...entry.origin,
                y:
                  entry.origin.y +
                  (keyboardBackdrop(entry.host, entry.keyboardAnchor)?.offsetY ?? 0),
              },
              scroll: { y: searchBackdropScroll(entry.host, entry.searchAnchor) },
              height: entry.height,
              resolution: entry.resolution,
              clip: [box.x, box.y, box.width, box.height],
              rows: entry.bands,
            },
            navigation,
          )
        )
          return id
      }
    }
    return undefined
  }
  /** A scroll of a windowed plane: recentre before the scrollport reaches the window's edge, and
   * record when it got there first. The scroll itself is always forwarded to the renderer. */
  followWindow(id: string, host: HTMLElement) {
    const window = this.planes.get(id)?.window
    const velocity = this.scrollSpeed(host)
    if (!window) return
    // The scrollport as it is now: a window is never judged by the height it was captured with.
    const viewport = host.clientHeight
    const scrollTop = Math.max(0, Math.min(host.scrollTop, host.scrollHeight - viewport))
    this.noteOutrun(id, window, host, scrollTop, velocity)
    if (captureWindowExhausted(window, scrollTop, host.scrollHeight, velocity, viewport)) {
      if (!this.pendingRecentre) this.captureWindows.recentres++
      this.pendingRecentre = true
      this.schedulePrepare('window-recentre')
    }
  }
  private noteOutrun(
    id: string,
    window: CaptureWindow,
    host: HTMLElement,
    scrollTop: number,
    velocity: number,
  ) {
    const at = performance.now()
    const viewport = host.clientHeight
    const contentHeight = host.scrollHeight
    if (
      windowCoversScrollport(window, scrollTop, viewport, contentHeight) ||
      // At the top of the list the pinned window has the pixels (a jump to the top).
      pinnedTopCovers(this.pinnedTops.get(id), scrollTop, viewport, contentHeight)
    ) {
      this.endOutrun(id, at)
      return
    }
    // How far what glass can sample (the scrollport and the lens reach) lies outside the window.
    const needTop = Math.max(0, scrollTop - LENS_REACH_POINTS)
    const needBottom = Math.min(contentHeight, scrollTop + viewport + LENS_REACH_POINTS)
    const by = Math.max(window.top - needTop, needBottom - window.bottom)
    const outruns = this.captureWindows.outruns
    if (!this.outrunSince.has(id)) {
      this.outrunSince.set(id, at)
      outruns.push({ plane: id, by, velocity, at })
      if (outruns.length > 200) outruns.shift()
      glassTiming('window-outrun', glassNow(), () => `${id} by ${Math.round(by)}pt`)
    } else {
      const current = outruns.at(-1)
      if (current && current.plane === id) current.by = Math.max(current.by, by)
    }
  }
  /** The plane's window covers its scrollport again (a recentre was installed, or it scrolled back). */
  endOutrun(id: string, at = performance.now()) {
    const since = this.outrunSince.get(id)
    if (since === undefined) return
    this.outrunSince.delete(id)
    const current = this.captureWindows.outruns.findLast(outrun => outrun.plane === id)
    if (current) current.forMs = at - since
  }
  /** Whether a plane's window is smaller than a grown window of its content would be. */
  private windowCanGrow(entry: PlaneEntry) {
    if (!entry.window) return false
    const largest = grownExtent({ viewport: entry.host.clientHeight, resolution: entry.resolution })
    const extent = entry.window.bottom - entry.window.top
    return extent < Math.min(entry.host.scrollHeight, largest) - 1 / 64
  }
  /** Whether a plane's window has left the top of its list without a current capture of the top
   * (the next idle preparation, or a jump to the top, captures one). */
  needsPinnedTop(id: string, entry: PlaneEntry) {
    if (!this.client.documentOwned || !entry.window || entry.window.top <= 0) return false
    const pinned = this.pinnedTops.get(id)
    return !pinned || pinned.stale
  }
  /** Request pixels opportunistically. Scroll ownership stays with the initiating tap. */
  prepareScrollToTop(element: HTMLElement): undefined {
    const id = this.planeIds.get(element)
    const entry = id ? this.planes.get(id) : undefined
    if (id && entry && this.attached && this.needsPinnedTop(id, entry))
      this.schedulePrepare('scroll-to-top')
    return undefined
  }
  private invalidatePinnedTops(ids: string[]) {
    if (!ids.length) return
    for (const id of ids) {
      const pinned = this.pinnedTops.get(id)
      if (pinned) pinned.stale = true
    }
    this.fire({
      type: 'source-images',
      revision: this.nextTransport(),
      images: [],
      removePinned: ids,
      release: ids.map(id => `plane:${id}:top`),
    })
  }
  private queueMutationDamage(record: MutationRecord) {
    if (
      record.type === 'attributes' &&
      record.attributeName === 'style' &&
      record.target instanceof HTMLElement &&
      record.target.matches("[data-satin-section-header='true']")
    ) {
      const stripReach = (style: string) =>
        style
          .replace(/(?:^|;)\s*--satin-pinned-header-reach\s*:[^;]*/gi, '')
          .replace(/;+/g, ';')
          .replace(/^;|;$/g, '')
          .replace(/\s/g, '')
      // Pinned plain-list section header reach is scroll-edge presentation rendered on the GPU
      // (scrollEdgeBackdrop.ts), not backdrop page content; skip full-plane damage when only it changes.
      if (
        stripReach(record.oldValue ?? '') === stripReach(record.target.getAttribute('style') ?? '')
      )
        return
    }
    // textContent replaces text children inside a live element. Its box is still available;
    // treating those records as detached elements defeats spatial damage filtering.
    const replacesText =
      record.addedNodes.length > 0 &&
      [...record.addedNodes, ...record.removedNodes].every(node => node.nodeType === Node.TEXT_NODE)
    this.queueSourceDamage(
      record.target,
      (record.removedNodes.length > 0 && !replacesText) ||
        (record.type === 'attributes' && ['class', 'style'].includes(record.attributeName ?? '')),
    )
    // A detached plane host is no longer contained by the mutation parent.
    for (const node of record.removedNodes) {
      if (node instanceof Element) this.queueSourceDamage(node, true)
    }
  }
  /** Bottom edge of the navigation bar owning `target` (in viewport coordinates), or 0 if absent. */
  private navigationBarBottom(target: HTMLElement): number {
    const scope =
      target.closest<HTMLElement>('[data-satin-tab-panel], [data-satin-scene-paint-layer]') ??
      this.options.elements.contentHost.closest<HTMLElement>('[data-satin-scene-paint-layer]') ??
      this.options.elements.contentHost
    for (const element of scope.querySelectorAll<HTMLElement>(
      '[data-satin-scroll-edge], [data-satin-navigation-chrome]',
    )) {
      if (!element.getClientRects().length) continue
      const bottom = element.getBoundingClientRect().bottom
      if (bottom > 0) return bottom
    }
    return 0
  }
  private clearLargeTitleIdleTimer(target: HTMLElement) {
    const timer = this.largeTitleIdleTimers?.get(target)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.largeTitleIdleTimers.delete(target)
    }
  }
  private clearLargeTitleIdleTimers() {
    if (!this.largeTitleIdleTimers?.size) return
    for (const timer of this.largeTitleIdleTimers.values()) clearTimeout(timer)
    this.largeTitleIdleTimers.clear()
  }
  /** Defer off-bar collapse and expand repairs until scroll and touch contact settle so threshold
   * crossings never force layout/style work mid-fling. The first check always waits for a timer:
   * called from the mutation observer during a scroll event, `lastScrollAt` may not yet include
   * that event. Once idle, a title clear of the bar recaptures as a yielding background capture
   * (`large-title-idle`); one under the bar repairs atomically, like any other DOM damage there. */
  private scheduleIdleTitleRepair(target: HTMLElement, generation: number, settled = false) {
    this.clearLargeTitleIdleTimer(target)
    const now = performance.now()
    const sinceActivity = Math.min(now - this.lastScrollAt, now - this.lastContactAt)
    if (!settled || sinceActivity < SCROLL_IDLE_MS) {
      const timers = (this.largeTitleIdleTimers ??= new Map())
      const delay = sinceActivity < SCROLL_IDLE_MS ? SCROLL_IDLE_MS - sinceActivity + 5 : 0
      const timer = setTimeout(() => {
        if (this.largeTitleIdleTimers?.get(target) === timer)
          this.largeTitleIdleTimers.delete(target)
        if (!this.attached || this.largeTitleFadeGenerations?.get(target) !== generation) return
        this.scheduleIdleTitleRepair(target, generation, true)
      }, delay) as unknown as number
      timers.set(target, timer)
      return
    }
    const box = target.getBoundingClientRect()
    const barBottom = this.navigationBarBottom(target)
    const overlapsBar = barBottom > 0 && box.bottom > 0 && box.top < barBottom
    this.queueSourceDamage(target, true, false, overlapsBar ? 'dom-damage' : 'large-title-idle')
  }
  /** Damage the scroll plane when a large title collapses or expands. On collapse, wait for any
   * running fade-out animation to finish, and bypass the scroll-idle hold only when the collapsed
   * title still overlaps the navigation bar (so bar glass does not retain a stale ghost). Off-bar
   * collapses and expands defer until scroll settles and recapture in the background. */
  private queueLargeTitleCollapseDamage(target: HTMLElement) {
    const collapsed = target.getAttribute('data-satin-large-title-collapsed') === 'true'
    const generations = (this.largeTitleFadeGenerations ??= new WeakMap())
    const generation = (generations.get(target) ?? 0) + 1
    generations.set(target, generation)
    this.clearLargeTitleIdleTimer(target)
    if (!collapsed) {
      this.scheduleIdleTitleRepair(target, generation)
      return
    }
    const commitCollapse = () => {
      if (
        !this.attached ||
        generations.get(target) !== generation ||
        target.getAttribute('data-satin-large-title-collapsed') !== 'true'
      )
        return
      const box = target.getBoundingClientRect()
      const barBottom = this.navigationBarBottom(target)
      const overlapsBar = barBottom > 0 && box.bottom > 0 && box.top < barBottom
      if (overlapsBar) {
        this.queueSourceDamage(target, true, false, 'large-title-collapse')
      } else {
        this.scheduleIdleTitleRepair(target, generation)
      }
    }
    if (typeof target.getAnimations === 'function') {
      const running = target
        .getAnimations()
        .filter(animation => animation.playState === 'running' || animation.pending === true)
      if (running.length) {
        void Promise.allSettled(running.map(animation => animation.finished)).then(commitCollapse)
        return
      }
    }
    commitCollapse()
  }
  /** Coalesce mutation records and image loads before reading layout, once per target per frame. */
  private queueSourceDamage(
    target: Node,
    removed = false,
    unseen = false,
    reason: PrepareReason = 'dom-damage',
  ) {
    const element = target instanceof Element ? target : target.parentElement
    const key = element ?? target
    this.pendingDamage.set(key, removed || this.pendingDamage.get(key) === true)
    if (unseen) (this.pendingUnseenDamage ??= new Set()).add(key)
    if (PREPARE_POLICY[reason].urgency === 'urgent')
      (this.pendingUrgentDamage ??= new Set()).add(key)
    if (!this.pendingDamageReason || reason === 'large-title-collapse')
      this.pendingDamageReason = reason
    else this.pendingDamageReason = mergePrepareReason(this.pendingDamageReason, reason)
    if (this.damageFrame) return
    this.damageFrame = requestAnimationFrame(() => {
      this.damageFrame = 0
      const nextReason = this.pendingDamageReason ?? 'dom-damage'
      this.pendingDamageReason = undefined
      if (this.applySourceDamage()) this.schedulePrepare(nextReason)
    })
  }
  /** A presentation waiting for its first capture finishes its layout just before it (its
   * measured insets and title heights). Applied after that capture, the same damage marked the
   * planes it had just taken, and they were captured again before the presentation could move.
   * Other preparations keep the damage for the next frame: folded in, it put a capture before a
   * confirmation dialog's reveal that otherwise follows it (Chats, 45 ms to 97 ms). */
  flushSourceDamage() {
    if (!this.damageFrame || !presentationAwaitingSource()) return
    cancelAnimationFrame(this.damageFrame)
    this.damageFrame = 0
    this.pendingDamageReason = undefined
    this.applySourceDamage()
  }
  /** Flush queued urgent DOM damage at an inter-tile yield boundary so visible mutations preempt
   * immediately as urgent instead of letting another background tile run first. */
  flushPendingDamageForYield() {
    if (!this.damageFrame && !this.pendingDamage.size) return false
    if (!this.pendingUrgentDamage?.size) return false
    cancelAnimationFrame(this.damageFrame)
    this.damageFrame = 0
    this.pendingDamageReason = undefined
    return this.applySourceDamage()
  }
  /** Mark the planes the queued damage changes. Returns whether any plane was damaged. */
  private applySourceDamage() {
    const damageStarted = glassNow()
    const pending = this.pendingDamage
    const unseen = this.pendingUnseenDamage ?? new Set<Node>()
    const urgent = this.pendingUrgentDamage ?? new Set<Node>()
    this.pendingDamage = new Map()
    this.pendingUnseenDamage = new Set()
    this.pendingUrgentDamage = new Set()
    const boxes = new Map<Element, DOMRect>()
    const styles = new Map<Element, CSSStyleDeclaration>()
    const pins = new Set<string>()
    let damaged = false
    for (const [node, removed] of pending) {
      damaged =
        this.damageSource(node, removed, boxes, styles, pins, unseen.has(node), urgent.has(node)) ||
        damaged
    }
    if (pins.size) this.invalidatePinnedTops([...pins])
    glassTiming('source-damage', damageStarted, () => `targets=${pending.size}, pins=${pins.size}`)
    return damaged
  }
  /** Skip only proven downstream damage. Above-window reflow can change every captured row. */
  damageSource(
    target: Node,
    removed = false,
    boxes = new Map<Element, DOMRect>(),
    styles = new Map<Element, CSSStyleDeclaration>(),
    pendingPins?: Set<string>,
    unseen = false,
    domDamage = true,
  ) {
    this.resident.damage(target)
    const element = target instanceof Element ? target : target.parentElement
    const belongs = (host: Element) => host.contains(target) || !!element?.contains(host)
    const changes = (host: HTMLElement, window: CaptureWindow | undefined) =>
      isStrictCaptureWindowDamage(target, host, window?.bottom, removed, boxes, styles)
    const affected = new Set<string>()
    const pins = pendingPins ?? new Set<string>()
    for (const [id, entry] of this.planes) {
      if (!belongs(entry.host)) continue
      const pinned = this.pinnedTops?.get(id)
      const pinChanged = !!pinned && !pinned.stale && changes(entry.host, pinned.window)
      if (changes(entry.host, entry.window) || pinChanged) affected.add(id)
      if (pinChanged) pins.add(id)
    }
    for (const [id, host] of this.preparingPlaneHosts) {
      if (!belongs(host)) continue
      if (changes(host, this.preparingPlaneWindows?.get(id)?.window)) affected.add(id)
    }
    for (const [id, window] of this.preparingPinnedWindows ?? []) {
      const host = this.planeHost(id)
      if (host && belongs(host) && changes(host, window)) {
        affected.add(id)
        pins.add(id)
      }
    }
    for (const id of affected) {
      this.photoRecovery.damage(id, target)
      this.markPlaneDamaged(id, unseen, domDamage)
    }
    if (domDamage && affected.size > 0) this.cancelBackgroundYield('dom-damage')
    // The frame batch detaches each affected pin once, including provisional pins.
    if (!pendingPins && pins.size) this.invalidatePinnedTops([...pins])
    return affected.size > 0
  }
  private markPlaneDamaged(id: string, unseen = false, domDamage = false) {
    this.damaged.add(id)
    if (unseen) (this.unseenDamage ??= new Set()).add(id)
    if (domDamage) (this.domDamaged ??= new Set()).add(id)
    this.damageGenerations.set(id, (this.damageGenerations.get(id) ?? 0) + 1)
  }
  /** Release both committed pins and slots left behind by an interrupted preparation. */
  releasePinnedTops() {
    this.invalidatePinnedTops([...new Set([...this.pinnedTops.keys(), ...this.pinnedOrphans])])
    this.pinnedTops.clear()
    this.pinnedOrphans.clear()
  }
  /** A preparation committed: its windows are installed. Outruns they end are closed, and the
   * entry windows it left grow once the scene has been idle. */
  windowsCommitted() {
    this.growPlanes.clear()
    for (const [id, entry] of this.planes) {
      const host = entry.host
      const viewport = host.clientHeight
      const scrollTop = Math.max(0, Math.min(host.scrollTop, host.scrollHeight - viewport))
      const covered =
        !entry.window ||
        windowCoversScrollport(entry.window, scrollTop, viewport, host.scrollHeight) ||
        pinnedTopCovers(this.pinnedTops.get(id), scrollTop, viewport, host.scrollHeight)
      if (covered) this.endOutrun(id)
    }
    clearTimeout(this.growTimer)
    this.growTimer = 0
    this.scheduleIdleGrow()
  }
  /** Re-arms the idle window-grow timer when any plane still has room to grow or needs a pinned
   * top. Also called when an in-flight `window-grow` aborts on touch/damage so its cleared
   * `growPlanes` still grow once the user goes idle again without inflating the urgent repair. */
  scheduleIdleGrow() {
    clearTimeout(this.growTimer)
    this.growTimer = 0
    const idleWork = [...this.planes].some(
      ([id, entry]) => this.windowCanGrow(entry) || this.needsPinnedTop(id, entry),
    )
    if (!this.attached || !idleWork) return
    this.growTimer = setTimeout(() => this.growWindows(), WINDOW_GROW_IDLE_MS) as unknown as number
  }
  private growWindows() {
    if (!this.attached || document.hidden || this.lifecycleHidden) return
    const busy =
      pointerHeld() ||
      this.pointer ||
      this.navigationActive ||
      !!this.minimizeDom?.active ||
      sceneInMotion(this.options.elements?.scroller) ||
      performance.now() - this.lastScrollAt < WINDOW_GROW_IDLE_MS
    if (busy) {
      this.growTimer = setTimeout(() => this.growWindows(), 200) as unknown as number
      return
    }
    for (const [id, entry] of this.planes)
      if (this.windowCanGrow(entry) || this.needsPinnedTop(id, entry)) this.growPlanes.add(id)
    if (!this.growPlanes.size) return
    this.captureWindows.grows++
    this.schedulePrepare('window-grow')
  }
  private loadTarget?: HTMLElement
  private sourceLoaded = (event: Event) => {
    if (event.target instanceof Node) this.queueSourceDamage(event.target, false, true)
  }
  private hasAnimatingScrollEdge(scene: ParentNode): boolean {
    for (const edge of scene.querySelectorAll<HTMLElement>('[data-satin-scroll-edge]')) {
      // readScrollEdges excludes boxes with no layout. Their fades have
      // nothing to sample until the next screen or tab installation.
      if (!edge.getClientRects().length) continue
      if (edge.getAttribute('data-satin-scroll-edge-fading') === 'true') return true
      if (
        edge.getAttribute('data-satin-scroll-edge-visible') === 'true' &&
        typeof edge.getAnimations === 'function' &&
        edge
          .getAnimations()
          .some(animation => animation.playState === 'running' || animation.pending === true)
      )
        return true
    }
    return false
  }
  /** Post the bars' scroll edges when their strength or visibility changes (one message per frame at most). */
  scheduleEdges(
    scene = this.options.elements.contentHost.closest<HTMLElement>(
      '[data-satin-scene-paint-layer]',
    ) ?? this.options.elements.contentHost,
  ) {
    if (this.edgeFrame || !this.attached || this.lifecycleHidden || document.hidden) return
    this.edgeFrame = requestAnimationFrame(() => {
      this.edgeFrame = 0
      if (!this.attached || !this.installedSource || this.lifecycleHidden || document.hidden) return
      const edges = readScrollEdges(
        scene,
        this.options.appearance === 'dark',
        this.navigationRoutes,
      )
      const key = JSON.stringify(edges)
      if (key !== this.installedEdges) {
        this.installedEdges = key
        this.fire({ type: 'backdrop-edges', edges })
      }
      // Continue sampling while a scroll-edge fade animation is active so the glass backdrop
      // reaches 1 on fade-in and 0 on fade-out, stopping as soon as the edge settles.
      if (this.hasAnimatingScrollEdge(scene)) this.scheduleEdges(scene)
    })
  }
  /** Hidden: cancel capture work while retaining the last frame and its source planes.
   * Visible: retint and present retained sources immediately, then refresh captures. */
  private visibility = (event?: Event) => this.handleVisibility(event)
  handleVisibility(event?: Event) {
    const hidden = event?.type === 'pagehide' || document.hidden
    const changed = hidden !== this.lifecycleHidden
    this.lifecycleHidden = hidden
    if (lagTraceEnabled())
      lagMark({
        stage: 'glass-lifecycle',
        at: glassNow(),
        values: {
          event: event?.type ?? 'rebind',
          hidden,
          changed,
          preparing: !!this.preparing,
          revision: this.revision,
        },
      })
    // Browser lifecycle signals can describe one transition twice. Keep an in-flight
    // source refresh and its frame deadline; appearance arrivals still synchronize.
    // An explicit rebind has no event and must restore the page-lifetime renderer.
    if (event && !changed) {
      if (!hidden) this.setAppearance(this.options.currentAppearance?.() ?? this.options.appearance)
      return
    }
    cancelAnimationFrame(this.resumeFrame)
    this.resumeFrame = 0
    if (this.lifecycleHidden) {
      cancelAnimationFrame(this.edgeFrame)
      this.edgeFrame = 0
      this.cancelBackgroundYield('hidden')
      clearTimeout(this.growTimer)
      this.growTimer = 0
      clearTimeout(this.scrollIdle)
      this.scrollIdle = 0
      if (this.deferredPrepareReason) {
        if (PREPARE_POLICY[this.deferredPrepareReason].urgency === 'urgent') {
          this.pendingPrepareReason = mergePrepareReason(
            this.pendingPrepareReason,
            this.deferredPrepareReason,
          )
        }
        this.deferredPrepareReason = undefined
      }
      // A capture waiting for the end of a frame would be throttled while hidden and keep the
      // resumed page from scheduling its own.
      clearTimeout(this.prepareAfterFrame)
      this.prepareAfterFrame = undefined
      this.lifecycleCounts.hidden++
      // Nothing moves across a suspension: the tab bar's minimize transaction and the bottom
      // accessory's run end at their committed layout now (the renderer settles its tracks
      // at the same end), so the first resumed frame has one pose from one owner.
      this.minimizeDom?.settle()
      // Keep the last correctly tinted frame and its sources throughout suspension.
      this.revision++
      this.appRegions.invalidateSources()
      this.resumePending = true
      this.dropRetained()
      this.installedNavigation = undefined
      this.preparedSignature = ''
      return
    }
    this.lifecycleCounts.visible++
    this.resumeAt = glassNow()
    // The geometry owner may already have committed the returning window (its readers run on the
    // first sign of the return); otherwise it calls back once it has.
    if (this.viewportResizeHeld && !geometryHeld()) this.reconcileHeldViewport()
    if (this.contentInstall !== undefined) {
      this.contentInstall = this.nextTransport()
      this.fire({ type: 'content-begin', revision: this.contentInstall })
    }
    this.setAppearance(this.options.currentAppearance?.() ?? this.options.appearance)
    // Hide invalidates an unfinished capture's worker epoch. Re-arm its barrier
    // even when the held appearance is unchanged, so the fresh capture can release it.
    if (this.appearanceInstall && this.appearanceInstall.revision !== this.revision) {
      this.appearanceInstall = { revision: this.revision, value: this.options.appearance }
      this.fire({ type: 'appearance-begin', revision: this.revision })
      this.appRegions.setAppearance(this.options.appearance)
    }
    // Present retained planes now. The worker retints them while suspended before
    // its first submission; source recapture never controls canvas visibility.
    this.fire({ type: 'visible', visible: true })
    // WebKit restores viewport metrics after visibility. Refresh the source envelope
    // in the background once those metrics have settled.
    this.resumeFrame = requestAnimationFrame(() => {
      this.resumeFrame = requestAnimationFrame(() => {
        this.resumeFrame = 0
        this.schedulePrepare('visibility-resume')
      })
    })
  }
  /** Lifecycle transitions this page has handled (resume readout). */
  private lifecycleCounts = { hidden: 0, visible: 0 }
  async resumeReadout(): Promise<ResumeReadout> {
    const report = (await this.client.request({ type: 'report' })) as {
      visible?: boolean
      loop?: { tracks?: unknown }
      regionPresenters?: unknown[][]
    }
    const presenters = new Map<string, number>()
    for (const [region, role] of report.regionPresenters ?? [])
      presenters.set(`${region}:${role}`, (presenters.get(`${region}:${role}`) ?? 0) + 1)
    return {
      lifecycle: {
        hides: this.lifecycleCounts.hidden,
        resumes: this.lifecycleCounts.visible,
        hidden: this.lifecycleHidden,
      },
      compact: this.minimize.compact,
      minimize: this.minimizeDom?.readout() ?? null,
      renderer: {
        visible: report.visible ?? null,
        tracks: report.loop?.tracks ?? null,
        duplicatePresenters: [...presenters].filter(([, count]) => count > 1),
        presenters: report.regionPresenters?.length ?? 0,
      },
    }
  }
  /** A source change during tab-bar minimize/restore is applied when the motion finishes
   * (its track schedules a preparation): reinstalling every surface mid-motion stalled worker frames. */
  schedulePrepare(reason: PrepareReason) {
    if (this.initialPreparePending) return
    const { bypassMinimize, bypassScrollHold, bypassScrollIdle } = PREPARE_POLICY[reason]
    const urgent = PREPARE_POLICY[reason].urgency === 'urgent' || (this.domDamaged?.size ?? 0) > 0
    if (urgent) this.cancelBackgroundYield?.(reason)
    if (!bypassMinimize && (this.minimizeDom?.active || this.padSearch?.active)) return
    if (
      this.resumeFrame ||
      !this.attached ||
      document.hidden ||
      this.lifecycleHidden ||
      this.navigationActive
    )
      return
    if (this.prepareFrame || this.prepareAfterFrame !== undefined) {
      this.pendingPrepareReason = mergePrepareReason(this.pendingPrepareReason, reason)
      return
    }
    if (this.installAfterMorph) {
      if (menuClosing()) return glassTiming('prepare-deferred-motion')
      this.installAfterMorph = false
    }
    if (
      !bypassScrollHold &&
      sceneInMotion(this.options.elements?.scroller, this.heldPresentationCapture())
    ) {
      glassTiming('prepare-deferred-motion')
      return
    }
    const prepare = () =>
      this.prepare(reason).catch(error => this.fail('source preparation', error))
    // The resized page is already laying out its regions against new artwork. A scroll
    // acknowledgement or another frame at the previous size cannot cover that demand.
    if (this.sourceViewportChanged && !bypassScrollHold && !presentationAwaitingSource()) {
      clearTimeout(this.scrollIdle)
      this.scrollIdle = 0
      if (this.deferredPrepareReason) {
        if (PREPARE_POLICY[this.deferredPrepareReason].urgency === 'urgent') {
          this.pendingPrepareReason = mergePrepareReason(
            this.pendingPrepareReason,
            this.deferredPrepareReason,
          )
        }
        this.deferredPrepareReason = undefined
      }
      this.pendingPrepareReason = mergePrepareReason(this.pendingPrepareReason, reason)
      void prepare()
      return
    }
    // Scrolling and fresh touch contact share SCROLL_IDLE_MS: planes follow scroll on the GPU,
    // and optional background captures stay out of the first 150 ms of a touch while never
    // remaining stale past SCROLL_IDLE_MS under a resting finger. Held presentations are exempt
    // from touch contact so a sheet opening on press never waits 150 ms.
    const now = performance.now()
    const sinceScroll = now - this.lastScrollAt
    const sinceContact = presentationAwaitingSource() ? Infinity : now - this.lastContactAt
    const sinceActivity = Math.min(sinceScroll, sinceContact)
    // The pending tab still shows its outgoing frame. Its layout/scroll restoration
    // cannot defer the source that admits the destination by another idle interval.
    if (
      !bypassScrollHold &&
      !bypassScrollIdle &&
      this.contentInstall === undefined &&
      !this.contentSwitchPending &&
      sinceActivity < SCROLL_IDLE_MS
    ) {
      clearTimeout(this.scrollIdle)
      this.deferredPrepareReason = mergePrepareReason(this.deferredPrepareReason, reason)
      this.scrollIdle = setTimeout(
        () => this.schedulePrepare(reason),
        SCROLL_IDLE_MS - sinceActivity + 5,
      ) as unknown as number
      glassTiming('prepare-deferred-scroll')
      return
    }
    // Clear any superseded idle retry; if prepareFrame later drops for sceneInMotion, the
    // motion-end attribute observer reschedules preparation as before.
    clearTimeout(this.scrollIdle)
    this.scrollIdle = 0
    if (this.deferredPrepareReason) {
      this.pendingPrepareReason = mergePrepareReason(
        this.pendingPrepareReason,
        this.deferredPrepareReason,
      )
      this.deferredPrepareReason = undefined
    }
    this.pendingPrepareReason = mergePrepareReason(this.pendingPrepareReason, reason)
    const requested = lagTraceEnabled() ? glassNow() : 0
    const run = () => {
      if (lagTraceEnabled()) glassTiming('prepare-frame-wait', requested)
      void prepare()
    }
    const clearStaleBackground = () => {
      if (
        this.pendingPrepareReason &&
        PREPARE_POLICY[this.pendingPrepareReason].urgency === 'background'
      )
        this.pendingPrepareReason = undefined
    }
    this.prepareFrame = requestAnimationFrame(() => {
      this.prepareFrame = 0
      // A menu can start after damage queued this frame. Keep its morph clear of
      // optional captures, while still admitting a capture required for coverage.
      if (
        !bypassScrollHold &&
        sceneInMotion(this.options.elements?.scroller, this.heldPresentationCapture())
      ) {
        clearStaleBackground()
        return
      }
      // A presentation finishes its first layout in this frame's ResizeObserver callbacks: its
      // content measured itself before the dialog was shown (row separator insets, a title's
      // height) and corrects that now. Captured here, before those callbacks, it was captured a
      // second time for that damage, and its motion waited for both (Lab sheet, 40 ms on Catalyst).
      // A capture for coverage or a list's window waits for it too: it confirms the hold, and the
      // presentation would show at its uncorrected layout.
      const held = presentationAwaitingSource()
      if (!held) this.menuHandoffFrames = 0
      if (bypassScrollHold && !held && !this.contentSwitchPending) {
        if (lagTraceEnabled()) glassTiming('prepare-frame-wait', requested)
        // One capture waits for a drawn offset at a time; the window it plans is the latest.
        if (!this.scrollWaiting) void this.whenScrollDrawn(prepare)
        return
      }
      if (!held) return run()
      // A menu item's presentation: the menu hands its rows to glass in the frames after the tap
      // (their ink is captured and uploaded; 24-28 ms frames in Music on Catalyst). This capture
      // in the first of them made it 32-34 ms. It starts once those frames have passed.
      const waited = this.menuHandoffFrames ?? 0
      if (menuMorphing() && waited < MENU_HANDOFF_FRAMES) {
        this.menuHandoffFrames = waited + 1
        this.prepareAfterFrame = setTimeout(() => {
          this.prepareAfterFrame = undefined
          this.schedulePrepare(reason)
        }) as unknown as number
        return
      }
      this.menuHandoffFrames = 0
      const scrolledAt = this.lastScrollAt
      this.prepareAfterFrame = setTimeout(() => {
        this.prepareAfterFrame = undefined
        // The task can run a frame or more later (React's own tasks come first). What was true
        // when the frame was requested is checked again: a scroll or a motion that started since
        // defers this capture as it would have deferred the request.
        // A scroll that moved the list's window meanwhile asked for a capture and was turned away
        // by this timer; its request (`pendingRecentre`) is made again here.
        if (this.lastScrollAt !== scrolledAt) {
          const retryReason: PrepareReason = this.pendingRecentre
            ? 'window-recentre'
            : bypassMinimize
              ? 'post-minimize'
              : 'coalesced-followup'
          return this.schedulePrepare(retryReason)
        }
        if (
          !bypassScrollHold &&
          sceneInMotion(this.options.elements?.scroller, this.heldPresentationCapture())
        ) {
          clearStaleBackground()
          return
        }
        run()
      }) as unknown as number
    })
  }
  /** Frames a held presentation's capture has waited for a menu's row handoff (schedulePrepare). */
  private menuHandoffFrames = 0
  /** A preparation was dropped because it would have installed planes under a menu morph
   * (productionPrepare.ts, installsUnderMorph): every preparation waits for the close to end, and
   * the first one after it does that work. */
  installAfterMorph = false
  /** A preparation waiting for the end of the current frame (schedulePrepare). */
  private prepareAfterFrame?: number
  /** Whether a preparation reinstalls chrome surfaces: the tab bar (currentSpecs). */
  chromeSurfaces() {
    return this.options.geometry?.tabBarSelectedIndex !== undefined
  }
  /** A capture that a scroll asked for (a window that moved) starts only at an offset the
   * renderer has drawn. Its measure and paint are synchronous (tens of ms): started at an offset
   * the renderer had not drawn, glass kept that older offset over content the compositor had
   * already moved, until the capture landed. Each round gives the renderer the list's current
   * offset (a scroll event fires only at the next rendering update), waits until a submitted frame
   * has drawn it (`frame-drawn`), and then, after that frame, starts the capture in the same task
   * in which it finds the list still at that offset. A list that moved during the wait is still
   * moving: it is captured at once (traced as unpaired), since glass is a frame behind a moving
   * list in any case and the window cannot wait for it to stop. An offset the renderer could not
   * draw is asked for again, SCROLL_DRAWN_ROUNDS times in all. */
  private scrollWaiting = false
  private async whenScrollDrawn(start: () => unknown) {
    this.scrollWaiting = true
    try {
      await this.untilScrollDrawn()
    } finally {
      this.scrollWaiting = false
    }
    start()
  }
  private async untilScrollDrawn() {
    const requested = glassNow()
    const scroller = this.options.elements?.scroller
    for (let round = 1; scroller && round <= SCROLL_DRAWN_ROUNDS; round++) {
      const top = scroller.scrollTop
      const left = scroller.scrollLeft
      if (top !== this.postedScroll.top || left !== this.postedScroll.left) {
        this.postScroll(top, left)
        this.searchGeometry()
      }
      const drawn = await this.scrollDrawn(top)
      await afterThisTask()
      const moved = scroller.scrollTop !== top || scroller.scrollLeft !== left
      if (drawn && !moved) {
        if (lagTraceEnabled()) glassTiming('prepare-scroll-drawn', requested, `round ${round}`)
        return
      }
      // Still moving: its glass is a frame behind it whenever the capture starts.
      if (moved) break
    }
    glassTiming('prepare-scroll-unpaired', requested)
  }
  /** Whether the renderer has submitted a frame that drew the content scroller at `top`. A renderer
   * that does not answer in time has not. */
  private async scrollDrawn(top: number) {
    let timer = 0
    const reply = await Promise.race([
      this.send({ type: 'frame-drawn', y: top }).catch(() => undefined),
      new Promise<undefined>(resolve => {
        timer = setTimeout(resolve, SCROLL_DRAWN_LIMIT_MS) as unknown as number
      }),
    ])
    clearTimeout(timer)
    return (reply as { drawn?: boolean } | undefined)?.drawn === true
  }
  /** Whether the capture that releases a held presentation may run while a menu morphs.
   * Without chrome surfaces it may: the capture fits beside the morph (Chats' About sheet). With
   * them (a tab bar) it may when it installs no new plane: the presentation's content is left out
   * when no glass samples it (heldContent.ts). Content that glass does sample would install a plane
   * set mid-morph, which reinstalls the tab bar and parks the morph's regions until their scene
   * follows (Music: the close took 1,585 ms instead of 906 and its trigger had no glass meanwhile):
   * that capture still waits for the morph to end. */
  private heldPresentationCapture() {
    if (!presentationAwaitingSource()) return false
    return !this.chromeSurfaces() || !heldContentSampled(this.options.regions)
  }
  currentSpecs() {
    if (this.options.geometry.tabBarSelectedIndex === undefined) return []
    return createRenderSpecs(this.options.geometry, this.options.appearance)
      .filter(spec => spec.id === 'dock')
      .map(spec => ({
        ...spec,
        tabSelection: spec.tabSelection ? { ...spec.tabSelection, glyphLayers: true } : undefined,
        backdropExclusions: backdropExclusions(this.options.elements.contentHost, false),
      }))
  }
  /** Transport sequence: assigned when a source message is posted, so the worker
   * sees strictly increasing revisions and never has to reject a stale one. */
  post(request: Request, transfer: Transferable[] = []) {
    return this.send(request, transfer)
  }
  nextTransport() {
    return ++this.transportRevision
  }
  /** One preparation at a time (productionPrepare.ts). */
  private prepare(reason: PrepareReason = 'attach') {
    return prepareSources(this, reason)
  }
  /** Diagnostic: the installed capture's extent and its colour at viewport row `y` (CSS px, x centre). */
  private sourceProbe(y: number) {
    const planeId = this.contentPlane ?? ''
    const resolution = devicePixelRatio
    const top = this.options.elements.contentHost.getBoundingClientRect().top
    const row = Math.round((y + this.options.elements.scroller.scrollTop) * resolution)
    const image = this.planeImages.get(planeId)
    if (image) {
      const x = Math.floor(image.width / 2)
      let pixel: number[] | null = null
      if (row >= 0 && row < image.height) {
        const bands = takeSourceBands(image)
        if (bands) {
          const band = bands.find(entry => row >= entry.row && row < entry.row + entry.rows)
          if (band) {
            const at = ((row - band.row) * image.width + x) * 4
            pixel = [...band.bytes.subarray(at, at + 4)]
          }
        } else {
          const bytes = peekSourcePixels(image)
          if (bytes) {
            const at = (row * image.width + x) * 4
            pixel = [...bytes.subarray(at, at + 4)]
          }
        }
      }
      return {
        installed: this.installedSource?.key,
        hostTop: top,
        width: image.width / resolution,
        height: image.height / resolution,
        row,
        pixel,
      }
    }
    const entry = this.planeCanvases.get(planeId)
    const canvas = entry?.canvas ?? this.sourceCanvas
    const scale = entry?.scale ?? resolution
    const scaledRow = Math.round((y + this.options.elements.scroller.scrollTop) * scale)
    const ctx = canvas.getContext('2d')
    const pixel =
      ctx && scaledRow >= 0 && scaledRow < canvas.height
        ? [...ctx.getImageData(Math.floor(canvas.width / 2), scaledRow, 1, 1).data]
        : null
    return {
      installed: this.installedSource?.key,
      hostTop: top,
      width: canvas.width / scale,
      height: canvas.height / scale,
      row: scaledRow,
      pixel,
    }
  }
  private trackDock(specs: SurfaceRenderSpec[], duration: number, at: number) {
    const region = this.regionIds.get('dock')
    if (!region) return
    this.specs.set('dock', specs.at(-1)!)
    const center = (spec: SurfaceRenderSpec) =>
      `${(spec.frameX + spec.shape.first.centerX).toFixed(1)},${(spec.frameY + spec.shape.first.centerY).toFixed(1)}`
    glassTiming(
      'region-track',
      glassNow(),
      () => `dock ${duration.toFixed(0)}ms ${center(specs[0])}→${center(specs.at(-1)!)}`,
    )
    const track = { id: region, epoch: performance.timeOrigin + at, duration, specs }
    this.fire({ type: 'region-track', track })
  }
  tabInput(
    event: 'down' | 'move' | 'up' | 'select' | 'reset',
    index: number,
    cancelled = false,
    extra?: { release?: number; follow?: boolean },
  ) {
    if (lagTraceEnabled() && event !== 'move')
      lagMark({ stage: 'tab-input', at: glassNow(), values: { event, index, cancelled } })
    const reducedMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    this.fire({
      type: 'tab-input',
      event,
      index,
      x: this.pointerX,
      y: this.pointerY,
      at: performance.timeOrigin + performance.now(),
      cancelled,
      reducedMotion,
      ...extra,
    })
  }
  private handleTabLensLifted(lifted: boolean) {
    this.tabLensLifted = lifted
    const dock = this.options?.elements?.chrome?.dock
    if (!dock?.dataset) return
    if (lifted) {
      dock.dataset.satinTabPressing = 'true'
    } else if (this.pendingTabCommitIndex === undefined || !this.pendingTabTransitionManaged) {
      const unresolved =
        this.pendingTabCommitIndex !== undefined &&
        this.pendingTabCommitIndex !== this.domSelectedTabIndex
      this.pendingTabCommitIndex = undefined
      this.pendingTabTransitionManaged = false
      delete dock.dataset.satinTabPressing
      if (unresolved && !this.pointer) this.tabInput('reset', this.domSelectedTabIndex)
    }
  }
  private clearTabPressVisuals() {
    this.tabLensLifted = false
    this.pendingTabCommitIndex = undefined
    this.pendingTabTransitionManaged = false
    const dock = this.options?.elements?.chrome?.dock
    if (!dock?.dataset) return
    delete dock.dataset.satinTabPressing
    delete dock.dataset.satinTabHeld
    dock.style?.removeProperty('--satin-tab-scale-x')
    dock.style?.removeProperty('--satin-tab-scale-y')
  }
  private canScaleBarOnPress() {
    if (this.minimizeDom?.inkTransformed || this.minimizeDom?.active || this.minimize?.compact)
      return false
    const dockSpec = this.specs?.get('dock')
    if (dockSpec?.shape?.members?.length) return false
    if (
      dockSpec?.shape?.first &&
      this.options?.geometry?.dockWidth !== undefined &&
      Math.abs(dockSpec.shape.first.halfWidth * 2 - this.options.geometry.dockWidth) > 2
    )
      return false
    return true
  }
  private updateTabPressScale(y: number | undefined) {
    const dock = this.options?.elements?.chrome?.dock
    if (!dock?.dataset || dock.dataset.satinTabHeld !== 'true') return
    const halfHeight = this.options.geometry.dockHeight / 2
    const centerY = this.options.geometry.tabBarPillCenterY ?? halfHeight
    const pull = tabVerticalPull(y ?? centerY, centerY, halfHeight)
    if (pull === 0) {
      dock.style?.removeProperty('--satin-tab-scale-x')
      dock.style?.removeProperty('--satin-tab-scale-y')
      return
    }
    const { scaleX, scaleY } = tabBarScaleForPress(1, pull)
    dock.style?.setProperty('--satin-tab-scale-x', scaleX.toFixed(4))
    dock.style?.setProperty('--satin-tab-scale-y', scaleY.toFixed(4))
  }
  tabPointerDown(x: number, index: number, y?: number) {
    if (this.pointer || this.navigationActive) return false
    // Backstop: clear any stale unresolved commit from an earlier gesture before starting a new one.
    this.pendingTabCommitIndex = undefined
    this.pendingTabTransitionManaged = false
    const dock = this.options?.elements?.chrome?.dock
    if (!this.tabLensLifted && dock?.dataset) delete dock.dataset.satinTabPressing
    this.pointer = true
    this.pointerX = x
    this.pointerY = y
    this.pointerStart = x
    this.pointerIndex = index
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    // Gate icon press scale on the exact same single-capsule condition as the glass bar scale.
    if (!reduced && dock?.dataset && this.canScaleBarOnPress()) {
      dock.dataset.satinTabHeld = 'true'
      this.updateTabPressScale(y)
    }
    this.tabInput('down', index)
    return true
  }
  tabPointerMove(x: number, y?: number) {
    this.pointerX = x
    if (y !== undefined) this.pointerY = y
    this.updateTabPressScale(this.pointerY)
    this.tabInput('move', this.pointerIndex)
  }
  tabPointerUp(cancelled = false) {
    this.pointer = false
    const previous = this.options.geometry.tabBarSelectedIndex ?? 0
    const dragged = Math.abs(this.pointerX - this.pointerStart) > 3
    const geometry = this.options.geometry
    const hysteresis = tabHeldGeometry(
      geometry.tabBarPillWidth,
      geometry.tabBarPillHeight,
      geometry.dockWidth,
      geometry.tabBarPlacement,
      geometry.tabBarPhone,
    )?.releaseHysteresisPt
    // With release hysteresis (the calibrated phone bar) a tap also resolves from where it lifts.
    const byPosition = dragged || !!hysteresis
    const index = cancelled
      ? previous
      : byPosition
        ? releaseTab(this.pointerX, geometry.tabBarCentres, previous, hysteresis)
        : this.pointerIndex
    const dock = this.options?.elements?.chrome?.dock
    if (dock?.dataset) {
      delete dock.dataset.satinTabHeld
      dock.style?.removeProperty('--satin-tab-scale-x')
      dock.style?.removeProperty('--satin-tab-scale-y')
    }
    const targetButton = dock?.querySelector?.<HTMLButtonElement>(`[data-tab-index="${index}"]`)
    const effectiveCancelled = cancelled || Boolean(targetButton?.disabled)
    if (effectiveCancelled) {
      this.pendingTabCommitIndex = undefined
      this.pendingTabTransitionManaged = false
      if (!this.tabLensLifted && dock?.dataset) delete dock.dataset.satinTabPressing
    } else if (index !== this.domSelectedTabIndex) {
      this.pendingTabCommitIndex = index
      this.pendingTabTransitionManaged = false
    }
    this.tabInput('up', previous, effectiveCancelled, byPosition ? { release: index } : undefined)
    if (!effectiveCancelled) this.commitTabSelection(index)
  }
  selectTabAnimated(index: number) {
    // A disabled tab is never selected (TabView refuses it), so the lens does not travel there.
    const button = this.options?.elements?.chrome?.dock?.querySelector?.<HTMLButtonElement>(
      `[data-tab-index="${index}"]`,
    )
    if (button?.disabled) return
    if (index !== this.domSelectedTabIndex) {
      this.pendingTabCommitIndex = index
      this.pendingTabTransitionManaged = false
    }
    this.tabInput('select', index)
    this.commitTabSelection(index)
  }
  private commitTabSelection(index: number) {
    const traced = lagTraceEnabled()
    const started = traced ? glassNow() : 0
    const changed = this.options.geometry.tabBarSelectedIndex !== index
    if (changed && !this.options.consumerMode) {
      this.options = {
        ...this.options,
        geometry: { ...this.options.geometry, tabBarSelectedIndex: index },
      }
    }
    // The incoming tab must not inherit the outgoing content's scroll-idle hold.
    if (changed) this.lastScrollAt = -Infinity
    const activation = this.options.onTabActivated?.(index)
    this.pendingTabTransitionManaged = activation === true
    const activated = traced ? glassNow() : 0
    if (changed && !this.options.consumerMode) this.options.onTabSelected?.(index)
    if (traced)
      lagMark({
        stage: 'tab-commit',
        at: started,
        ms: glassNow() - started,
        values: { index, changed, activateMs: activated - started },
      })
  }
  setTabSelection(index: number | undefined, settled = false) {
    if (index === undefined) return
    const previousDom = this.domSelectedTabIndex
    this.domSelectedTabIndex = index
    if (
      settled ||
      this.pendingTabCommitIndex === index ||
      (this.pendingTabCommitIndex !== undefined && index !== previousDom) ||
      (!this.pointer && this.pendingTabCommitIndex === undefined)
    ) {
      this.pendingTabCommitIndex = undefined
      this.pendingTabTransitionManaged = false
      if (!this.tabLensLifted) {
        const dock = this.options?.elements?.chrome?.dock
        if (dock?.dataset) delete dock.dataset.satinTabPressing
      }
    }
    this.options = {
      ...this.options,
      geometry: { ...this.options.geometry, tabBarSelectedIndex: index },
    }
    this.minimizeDom?.update(this.options)
    // A changed (or refused, `settled`) selection is what the app committed: a lens still
    // travelling after release heads there. Other resets wait until the lens settles.
    if (!this.pointer)
      this.tabInput('reset', index, false, { follow: settled || index !== previousDom })
  }
  private minimizeTrack(direction: 'collapse' | 'restore', path: RestorePath = 'tap') {
    const spec = this.currentSpecs().find(candidate => candidate.id === 'dock')
    if (!spec || !this.minimizeDom) return
    glassTiming('minimize-track', glassNow(), direction)
    // Minimize owns selection geometry until restore completes. Retire an earlier tap's
    // lens so it cannot repaint the committed capsule from a second animation clock.
    if (!this.pointer) this.tabInput('reset', this.options.geometry.tabBarSelectedIndex ?? 0, true)
    const track = this.minimizeDom.start(direction, spec, path)
    this.trackDock(track.specs, track.duration, track.at)
    void track.finished.then(() => {
      if (performance.now() >= track.at + track.duration - 50) this.schedulePrepare('post-minimize')
    })
  }
  restoreMinimizingTabBar(path: RestorePath = 'tap') {
    if (!this.minimize.restore()) return false
    this.minimizeTrack('restore', path)
    return true
  }
  setTabBarMinimizeBehavior(behavior: TabBarMinimizeBehavior | undefined) {
    const direction = this.minimize.setBehavior(behavior)
    if (direction) this.minimizeTrack(direction)
  }
  private navigation(state: NavigationGlassState) {
    this.navigationState = state
    return prepareNavigation(this, state)
  }
  updateGeometry(next: Partial<RuntimeGeometry>) {
    const previous = this.options.geometry
    this.options = { ...this.options, geometry: { ...previous, ...next } }
    this.minimizeDom?.update(this.options)
    if (
      previous.tabBarPlacement === 'top' &&
      next.tabBarOpacity !== undefined &&
      previous.tabBarOpacity !== next.tabBarOpacity
    ) {
      const spec = this.currentSpecs().find(candidate => candidate.id === 'dock')
      if (spec) {
        if (!this.pointer)
          this.tabInput('reset', this.options.geometry.tabBarSelectedIndex ?? 0, true)
        const track = (this.padSearch ??= new PadSearchBarMotion()).start(
          this.options.elements.chrome.dock,
          1 - next.tabBarOpacity,
          spec,
        )
        if (track.duration) this.trackDock(track.specs, track.duration, track.at)
        else {
          const region = this.regionIds.get('dock')
          this.specs.set('dock', spec)
          if (region) this.fire({ type: 'region-spec', id: region, spec })
        }
        void track.finished.then(() => {
          if (!this.padSearch?.active) this.schedulePrepare('post-pad-search')
        })
        return
      }
    }
    if (previous.tabBarPlacement !== this.options.geometry.tabBarPlacement) {
      const direction = this.minimize.setPlacement(
        this.options.geometry.tabBarPlacement ?? 'bottom',
      )
      if (direction) this.minimizeTrack(direction)
    }
    if (
      JSON.stringify({ ...previous, tabBarSelectedIndex: 0 }) !==
      JSON.stringify({ ...this.options.geometry, tabBarSelectedIndex: 0 })
    ) {
      this.revision++
      this.mount()
      this.viewportResized()
      this.viewportMaterial?.update(
        this.options,
        this.currentSpecs().find(spec => spec.id === 'dock'),
      )
      this.schedulePrepare('geometry-change')
    } else if (previous.tabBarSelectedIndex !== this.options.geometry.tabBarSelectedIndex) {
      // Async initialization can finish after tab restoration, without changing any dimensions.
      // Synchronize the worker's pill too, while retaining its in-flight selection motion.
      this.setTabSelection(this.options.geometry.tabBarSelectedIndex)
    }
  }
  /** Clears a pending tab-switch deferral after an unrecoverable prepare failure so scroll
   * tracking and non-tab region refreshes resume immediately. Guarded by switch generation so
   * a failing older prepare cannot clear a newer tab switch's flags. */
  releasePendingContentSwitch(generation?: number) {
    if (generation !== undefined && generation !== this.contentSwitchGeneration) return
    const wasPending = this.contentSwitchPending
    this.contentSwitchPending = false
    this.appRegions?.releaseContentHold?.()
    if (wasPending) {
      const scroller = this.options.elements?.scroller
      if (scroller) this.postScroll(scroller.scrollTop, scroller.scrollLeft)
    }
  }
  retargetContent(scroller: HTMLDivElement, contentHost: HTMLDivElement) {
    if (
      scroller === this.options.elements.scroller &&
      contentHost === this.options.elements.contentHost
    )
      return
    const switchingTab =
      scroller.closest('[data-satin-tab-panel]') !==
      this.options.elements.scroller.closest('[data-satin-tab-panel]')
    if (switchingTab) this.contentSwitchGeneration++
    // Preserve any still-pending switch across teardown(); defer `content-begin` until
    // prepareRevision reaches its atomic GPU commit so the tab bar thumb holds 60 fps.
    const deferContent = switchingTab || this.contentSwitchPending
    // Only the content changed: the tab bar keeps its minimize state and running motion. Disposing
    // the DOM minimize here cancelled the tab ink's keyframes while the worker's capsule track ran
    // on (glass collapsed, icons left floating at their expanded positions).
    const minimize = this.minimize
    const minimizeDom = this.minimizeDom
    this.minimizeDom = undefined
    this.teardown(true)
    this.contentSwitchPending = deferContent
    this.minimize = minimize
    this.options = {
      ...this.options,
      elements: { ...this.options.elements, scroller, contentHost },
    }
    this.attached = true
    this.bind(minimizeDom, {
      deferRefresh: this.contentSwitchPending,
      preserveForegrounds: true,
    })
    this.schedulePrepare('content-retarget')
    glassTiming(
      'retarget',
      glassNow(),
      () =>
        `${scroller.id || scroller.className} minimizing:${minimizeDom?.active ?? false} compact:${minimize.compact}`,
    )
  }
  setContentHost(host: HTMLDivElement) {
    this.retargetContent(this.options.elements.scroller, host)
  }
  setAppearance(appearance: Appearance) {
    if (appearance === this.options.appearance) return
    this.options = { ...this.options, appearance }
    // A queued preparation may wait for motion or scrolling. Invalidate the
    // current capture now so it cannot commit the previous appearance meanwhile.
    this.revision++
    if (!this.lifecycleHidden && !document.hidden) {
      this.appearanceInstall = { revision: this.revision, value: appearance }
      this.fire({ type: 'appearance-begin', revision: this.revision })
      this.appRegions.setAppearance(appearance)
    }
    this.dropRetained()
    this.schedulePrepare('appearance-change')
  }
  commitAppearance(appearance: Appearance) {
    this.setAppearance(appearance)
  }
  setScroll(offset: number) {
    setProgrammaticScrollTop(this.options.elements.scroller, offset)
    this.scroll()
  }
  setScreen(screen: ScreenId) {
    this.options = { ...this.options, screen }
    this.schedulePrepare('screen-change')
  }
  regionDiagnostics() {
    return undefined
  }
  setGlassEnabled(enabled: boolean) {
    if (!enabled) throw Error('WebGPU glass cannot degrade to a substitute')
  }
  setLensMode(mode: LensMode) {
    if (mode !== 'reference-regular')
      throw Error('Production WebGPU currently exposes the material regular material')
  }
  setDragProgress(_progress: number) {
    throw Error('Use production navigation gestures for the WebGPU renderer')
  }
  startLiquidMotion(_repeats?: number, _speed?: number): void {
    throw Error('Use production tab interaction for the WebGPU renderer')
  }
  resetMetrics() {
    this.events = []
  }
  exportFrameTrace() {
    return { backend: 'webgpu', events: this.events, errors: getGlassErrors() }
  }
  benchmarkRestingMaterials(): Record<string, unknown> {
    throw Error('Use __SATIN_WEBGPU__.report() and the worker benchmark protocol')
  }
  exportDiagnosticBuffers() {
    throw Error('WebGPU buffers require asynchronous diagnostic readback')
  }
  /** The options of the create() call that owns this shared runtime now. A StrictMode or remount
   * sequence can create twice while initialization is pending: the cancelled first caller's
   * release must not tear down the runtime the second caller has already rebound. */
  private owner?: RuntimeOptions
  /** Releases the runtime for `owner` (every caller passes its create() options); a stale owner is ignored. */
  detach(owner?: RuntimeOptions) {
    if (owner && owner !== this.owner) return
    this.teardown()
  }
  private teardown(preserveTabBar = false) {
    this.unsubscribeTabEvents?.()
    this.unsubscribeTabEvents = undefined
    if (!preserveTabBar) this.clearTabPressVisuals()
    this.padSearch?.dispose()
    this.unbindAppearance()
    if (this.minimizeDom && (this.minimizeDom.active || this.minimize.compact)) {
      const dock = this.currentSpecs().find(spec => spec.id === 'dock')
      const region = this.regionIds.get('dock')
      if (dock && region) this.fire({ type: 'region-spec', id: region, spec: dock })
    }
    cancelAnimationFrame(this.resumeFrame)
    this.resumeFrame = 0
    this.preparedSignature = ''
    this.photoRecovery.dispose()
    if (this.scratchCanvas) releaseCaptureCanvas(this.scratchCanvas)
    this.revision++
    this.navigationRevision++
    this.unsubscribePresentationBackdrop?.()
    this.unsubscribePresentationBackdrop = undefined
    this.unsubscribeRegionBackdrop?.()
    this.unsubscribeRegionBackdrop = undefined
    this.unsubscribeContact?.()
    this.unsubscribeContact = undefined
    this.lastContactAt = -Infinity
    window.removeEventListener(KEYBOARD_CARRIER_MOTION, this.keyboardGeometry)
    window.removeEventListener(SCROLL_INSERTION_MOTION, this.keyboardGeometry)
    this.appRegions.unbind()
    this.contentSwitchPending = false
    this.minimize.unbind()
    // A rebind starts expanded but keeps the app's TabView option.
    this.minimize = new TabBarMinimization(this.minimize.behavior)
    this.minimizeDom?.dispose()
    this.minimizeDom = undefined
    this.navigationActive = false
    this.attached = false
    this.initialPreparePending = false
    this.pendingPrepareReason = undefined
    this.deferredPrepareReason = undefined
    this.teardownYieldAndDamage()
    this.coverageInstalled()
    cancelAnimationFrame(this.prepareFrame)
    this.prepareFrame = 0
    clearTimeout(this.prepareAfterFrame)
    this.prepareAfterFrame = undefined
    clearTimeout(this.scrollIdle)
    this.scrollIdle = 0
    clearTimeout(this.growTimer)
    this.growTimer = 0
    this.observer?.disconnect()
    cancelAnimationFrame(this.damageFrame)
    this.damageFrame = 0
    this.pendingDamage?.clear()
    this.pendingUnseenDamage?.clear()
    this.pendingUrgentDamage?.clear()
    this.pendingDamageReason = undefined
    this.largeTitleFadeGenerations = new WeakMap()
    this.clearLargeTitleIdleTimers()
    this.edgeObserver?.disconnect()
    cancelAnimationFrame(this.edgeFrame)
    this.edgeFrame = 0
    this.navigationObserver?.disconnect()
    this.navigationAnimations?.()
    this.navigationRelease?.()
    cancelAnimationFrame(this.navigationFrame)
    this.navigationFrame = 0
    if (this.navigationInput) document.removeEventListener('scroll', this.navigationInput, true)
    this.navigationInput = undefined
    window.removeEventListener('resize', this.viewportResized)
    this.stopResume?.()
    this.stopResume = undefined
    this.viewportMaterial?.dispose()
    this.viewportMaterial = undefined
    this.resize?.disconnect()
    this.unsubscribe?.()
    this.unsubscribeScrollJump?.()
    this.unsubscribeScrollJump = undefined
    this.releasePinnedTops()
    this.loadTarget?.removeEventListener('load', this.sourceLoaded, true)
    this.loadTarget?.removeEventListener('error', this.sourceLoaded, true)
    this.loadTarget?.removeEventListener(GLASS_SOURCE_DAMAGE_EVENT, this.sourceLoaded, true)
    this.loadTarget = undefined
    this.unsubscribeNativeScroll?.()
    this.unsubscribeNativeScroll = undefined
    this.options.elements.scroller.removeEventListener('satin:search-geometry', this.searchGeometry)
    document.removeEventListener('visibilitychange', this.visibility, true)
    window.removeEventListener('pagehide', this.visibility, true)
    window.removeEventListener('pageshow', this.visibility)
    document.fonts.removeEventListener('loadingdone', this.fontsChanged)
    for (const scope of this.scrollScopes) scope.removeEventListener('scroll', this.scrolled, true)
    this.scrollScopes = []
    releaseCpuMaterialComposition(this.contextCanvas)
    this.context = undefined
  }
  private teardownYieldAndDamage() {
    this.cancelBackgroundYield('teardown')
    this.domDamaged?.clear()
    this.watchdogAborts = 0
    this.touchYieldAborts = 0
    this.stagedMemoryBytes = 0
  }
  dispose(owner?: RuntimeOptions) {
    if (owner && owner !== this.owner) return
    this.teardown()
    void this.client.park().catch(error => this.fail('park', error))
  }
}
