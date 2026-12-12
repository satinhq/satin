import { presentationMip } from './presentationDiffusion.ts'
import { recordPresentation } from './canvasPresentation.ts'
import {
  canvasSubmissionCosts,
  submitCanvasCommands,
  trackCanvasWrite,
} from './canvasSubmission.ts'
import { morphFieldSampleBounds } from '../morphField.ts'
import { bandsCover, uncoveredSourceRows } from './captureBands.ts'
import type { GlassCanvas, GlassViewport } from '../rendererContract.ts'
import { TAB_BAR_BLUR_SIGMA, stableTabSelection } from '../lens/tabSelectionMaterial.ts'
/// <reference types="@webgpu/types" />
import { contextBackdropFit } from './contextComposite.ts'
import { glassNow, glassTimed, glassTimedAsync, glassTiming } from './profile.ts'
import { collectDraw, takeCollectedDraw } from './drawCollection.ts'
import { lagTraceEnabled } from './lagTrace.ts'
import {
  passLedgerEnabled,
  recordDirectOrigin,
  resultPathForced,
  setLedgerSurface,
} from './passLedger.ts'
import { traceCapture, traceResult, traceSourcePlane, traceSubmitted } from './sampleTrace.ts'
import { lensDebugIndex, type LensDebugView } from './lensDebug.ts'
import { FrameGraph, type GraphLease } from './frameGraph.ts'
import { Backdrop, type BackdropPlane } from './backdrop.ts'
import { edgesUnderSurface, encodeScrollEdges } from './edgePass.ts'
import type { NavigationPose } from './productionTracks.ts'
import { gpuScope, drainGPUErrors, reportGpuError } from './errors.ts'
import { batchEncoder, batchSubmitted } from './drawBatch.ts'
import { LayerDevice, type GlassLayer } from './layers.ts'
import {
  Passes,
  bindGroup,
  bindGroupLayoutOf,
  clampScissor,
  encodePass,
  viewOf,
  type PassDraw,
  type Target,
  type Values,
} from './passes.ts'
import type { RasterSetup } from '../worker/protocol.ts'
import type { SurfaceRenderSpec } from '../renderSpecs.ts'
import { rasterPipelines } from './rasterShaders.ts'
import {
  areaMipLevels,
  encodeAreaMips,
  pyramidClamp,
  pyramidContent,
  pyramidStorage,
} from './areaMips.ts'
import {
  drawsMemberHighlight,
  encodesTint,
  encodeMaterial,
  barTint,
  encodeTabSelection,
  intersectRects,
  LIFT_OVERLAY_HOLD_MS,
  materialScissor,
  materialScissorParts,
  resultSampleOrigin,
  usesAreaMips,
  usesBarKernel,
  type ClearDirectSource,
  type KernelDrawSpec,
} from './rasterMaterial.ts'
import {
  barMaterialBounds,
  disjointRects,
  presentedMaterialBounds,
  resultBounds,
  sampleRectPixels,
  type SampleRect,
} from './outputBounds.ts'
import {
  compositeUniforms,
  backdropFillEdges,
  lensLiftUniforms,
  liftLighting,
  liftLightingClocks,
  liftVisibleAmount,
  materialUniforms,
  pageBackground,
  planeCompositeUniforms,
  sharedLiftUniforms,
  type ResultLayout,
} from './rasterUniforms.ts'

/** One result encode's shared inputs (encodeResult and the passes it runs). */
type ResultFrame = {
  encoder: GPUCommandEncoder
  /** The tab-drag pose (CSS px). */
  x: number
  layout: ResultLayout
  sampleRect: readonly number[]
  backdrop: Backdrop
  backdropRect: readonly [number, number, number, number]
  backdropKey: string
  background: number[]
}

/** A surface whose material draws straight into its canvas instead of into the result texture.
 *
 * The usual tail of a bar surface is three passes over three attachments: the bar kernel into the
 * material target (and a tint pass), a present of the material into the result texture, and a
 * present of the result onto the canvas (for the tab bar, its selection pill into the result in
 * between). When
 * both presents are texel for texel (the material sits on whole result pixels at its own size,
 * and the result on whole canvas pixels), they change no value: the canvas gets exactly the
 * kernel's output, rounded to 8 bits once. The kernel then draws straight into the canvas pass,
 * and the pill after it. Neither the material target nor the result texture is written.
 *
 * The bar kernel's rounded variant (passes.ts, roundedKernel) also draws the tint pass that may
 * follow it, so a tinted surface draws in one pass too.
 *
 * A result texture is still encoded whenever something else reads it or draws into it: a lift or
 * a lift overlay, a lens, a member highlight, ink, a faded or occluded present, or a canvas
 * on which the surface is not at the bottom (`resolveDirect`). Both paths give the same pixels, so
 * a surface can move between them in any frame without a visible step.
 *
 * Coordinates are result-texture pixels; a present shifts them by the whole-pixel offset from
 * the result to the canvas. */
type DirectMaterial = {
  layout: ResultLayout
  material: Values
  textures: { uTexture: Target }
  sampleRect: readonly number[]
  /** The bar kernel's frame (the sample rectangle) and scissor, in result pixels. */
  frame: readonly [number, number, number, number]
  scissor?: readonly number[]
  /** The bar kernel's scissor split per group of shape members that lie apart (result pixels,
   * disjoint, each inside `scissor`): the kernel is drawn once per part instead of once over the
   * gap between them. */
  parts?: readonly (readonly number[])[]
  /** The tab bar's selection pill, drawn after the material (`frame` in result pixels as well). */
  pill?: KernelDrawSpec
  /** The inputs the draws read and what each held when they were encoded (FrameGraph keys). */
  inputs: readonly (readonly [Target, string])[]
}

/** A surface on its own canvas whose material target is placed straight onto the canvas.
 *
 * Where the material does not sit on whole result pixels (a sub-pixel position or size, a
 * presentation treatment, clear glass), the copy into the result resamples it, so its kernel
 * cannot draw into the canvas directly. The canvas present after that copy is still texel for
 * texel, so the copy can write the canvas instead of the result: the same single resampling and
 * the same 8-bit rounding, one pass and one attachment fewer. Only for a surface presented on its
 * own canvas in the same encode (`encodeSingle`), since the material target is shared scratch. */
type MaterialTail = {
  layout: ResultLayout
  /** The material target's contents (FrameGraph key) when this tail was encoded. */
  key: string
  /** The copy into the result's scissor, in result pixels, inside the result. */
  scissor?: readonly number[]
}

/** Whether `value` is a whole number of pixels (float noise aside). */
const wholePixel = (value: number) => Math.abs(value - Math.round(value)) < 1e-4

/** [x,y,w,h] snapped outward to whole pixels, as a pass's scissor is (clampScissor). */
function snapRect(rect: readonly number[] | undefined) {
  if (!rect) return rect
  const x = Math.floor(rect[0])
  const y = Math.floor(rect[1])
  return [x, y, Math.ceil(rect[0] + rect[2]) - x, Math.ceil(rect[1] + rect[3]) - y]
}

// Cumulative acquired drawable cost, sampled at both ends of a perf window.
// Acquisition can precede an abandoned command buffer; submitted area is tracked separately.
const drawableCost = { pixels: 0, waitMs: 0, count: 0 }
export const drawableCosts = () => ({ ...drawableCost, ...canvasSubmissionCosts() })
let nextRaster = 0
/** A layer canvas that covers only part of its layer: [x,y,width,height] in layer CSS px. */
const canvasViewports = new WeakMap<GlassCanvas, readonly [number, number, number, number]>()
/** A canvas's next drawable. WebKit blocks here when the canvas presented again before the
 * compositor released a drawable; that wait stalls the whole worker thread (timed for the probe). */
function drawable(context: GPUCanvasContext, kind: string, encoder: GPUCommandEncoder) {
  const at = glassNow()
  const texture = context.getCurrentTexture()
  const waited = glassNow() - at
  trackCanvasWrite(encoder, context, texture.width * texture.height)
  drawableCost.pixels += texture.width * texture.height
  drawableCost.waitMs += waited
  drawableCost.count++
  if (waited > 3) glassTiming('drawable-wait', at, kind)
  if (lagTraceEnabled()) presentedCanvases.push(`${texture.width}x${texture.height}`)
  // Whatever is drawn now replaces the canvas content: presentLayer records it again if it is the one drawing.
  presentedLayers.delete(context.canvas)
  return texture
}
/** What each canvas last presented through `presentLayer` (every visible surface's result
 * revision and its placement on the canvas) or through a single surface's present (its result
 * revision and placement).
 *
 * WebKit blocks a worker thread for every canvas a frame draws to, in proportion to the
 * canvas's pixels (measured in the Catalyst host: about 21 ms per megapixel, whatever is drawn).
 * So a frame presents only the layer canvases whose content changed; an untouched canvas keeps
 * showing its last frame. A renderer that runs in the document (page-owned canvases) is not
 * blocked that way: there the skip only spares the GPU the unchanged canvases (a menu morph
 * presents 0.66 MP per frame instead of 1.49 MP). Any other draw to a canvas (a clear, a draw over
 * the canvas content) forgets its entry, so the next present is never skipped. */
const presentedLayers = new WeakMap<object, string>()
/** Lag trace: the pixel size of every canvas drawn to since the last call (each one is presented
 * by WebKit when the frame ends, and the worker waits for it). */
const presentedCanvases: string[] = []
export function takePresentedCanvases() {
  return presentedCanvases.splice(0).join(' ')
}
/** Thin WebGPU reference candidate. No Pixi imports, contexts, tickers, or DOM reads. */
/** A retained spec's material at a new appearance. The tab bar's material blur follows the
 * appearance; any other selection (the scope bar's thumb) keeps its region's own material. */
export function retainedAppearanceSpec(
  spec: SurfaceRenderSpec,
  appearance: RasterSetup['appearance'],
): SurfaceRenderSpec {
  if (!spec.tabSelection || spec.id !== 'dock') return spec
  return {
    ...spec,
    blurSigmaCssPx: TAB_BAR_BLUR_SIGMA[appearance],
    tabSelection: { ...spec.tabSelection, ...stableTabSelection(appearance) },
  }
}
export class WebGPURaster {
  private submissionAllowed = () => true
  setSubmissionGate(allowed: () => boolean) {
    this.submissionAllowed = allowed
  }
  private menuInResult = false
  private resultOwner = `raster-result-${++nextRaster}`
  private device!: GPUDevice
  private context!: GPUCanvasContext
  private canvas!: GlassCanvas
  private passes!: Passes
  private setup?: RasterSetup
  private lensDebug = 0
  setLensDebug(view: LensDebugView) {
    this.lensDebug = lensDebugIndex(view)
  }
  private targets: Record<string, Target> = {}
  private graph!: FrameGraph
  private textureLeases: GraphLease<Target>[] = []
  private imageLeases: GraphLease<ImageBitmap>[] = []
  private setupKeyCache = new WeakMap<RasterSetup, string>()
  private bitmaps?: { front: ImageBitmap; rear: ImageBitmap; glyphs: ImageBitmap }
  private compositePipeline!: GPURenderPipeline
  private overlayPipeline!: GPURenderPipeline
  private presentPipeline!: GPURenderPipeline
  private format: GPUTextureFormat = 'rgba8unorm'
  private presentationRoot?: WebGPURaster
  private presentationOrigin?: { x: number; y: number }
  private presentationMembers = new Set<WebGPURaster>()
  private presentationSequence?: readonly WebGPURaster[]
  private collectingPresentation = false
  /** Member samples encode their materials first. The root then presents the whole frame once. */
  withSharedPresentation(draw: () => void) {
    this.collectingPresentation = true
    try {
      draw()
    } finally {
      this.collectingPresentation = false
    }
  }
  /** Retain independent material sampling, but store overlapping fixed chrome once. */
  joinPresentation(root: WebGPURaster, origin: { x: number; y: number }) {
    if (this.presentationRoot === root) {
      this.presentationOrigin = origin
      if (root.setup) root.resizeCanvas()
      return
    }
    if (this.setup) this.clear()
    this.presentationRoot?.presentationMembers.delete(this)
    this.presentationRoot = root
    this.presentationOrigin = origin
    root.presentationMembers.add(this)
    if (root.setup) root.resizeCanvas()
    root.forgetPresent()
  }
  leavePresentation() {
    const root = this.presentationRoot
    root?.presentationMembers.delete(this)
    if (root?.setup) root.resizeCanvas()
    root?.forgetPresent()
    this.presentationRoot = undefined
    this.presentationOrigin = undefined
  }
  private lost = false
  private suspended = false
  private covered = false
  private initialized = false
  // Only the root diagnostic raster exposes arbitrary pyramid levels via "stage".
  private regionPresenter = false
  onLoss = () => {}
  onRestore = () => {}
  /** `presentPixels` counts fragments the layer-sized result/present passes shade; `presentAttachmentPixels` what they would shade unscissored. */
  readonly stats = {
    sourceInstalls: 0,
    /** Installs that only swapped the source capture (`swapsSource`). */
    sourceSwaps: 0,
    sourceBytes: 0,
    draws: 0,
    submissions: 0,
    presentPixels: 0,
    presentAttachmentPixels: 0,
  }
  private owner!: LayerDevice
  private unsubscribe?: () => void
  async init(
    canvas: GlassCanvas,
    owner: LayerDevice,
    layer: GlassLayer,
    presenter?: import('../rendererContract.ts').GlassPresenter,
  ) {
    if (this.initialized) throw Error('WebGPU renderer already initialized')
    this.initialized = true
    this.regionPresenter = !!presenter
    this.canvas = canvas
    this.owner = owner
    this.belowScrollEdges = layer.attachment.kind === 'scroll'
    this.context = await owner.attach(layer, canvas, presenter)
    this.bindDevice(owner)
  }
  private bindDevice(owner: LayerDevice) {
    this.graph = FrameGraph.for(owner)
    this.useDevice(owner.liveDevice!)
    this.unsubscribe = owner.subscribe(device => {
      if (!device) {
        this.lost = true
        this.release()
        this.onLoss()
        return
      }
      this.useDevice(device)
      this.lost = false
      this.forgetPresent()
      this.resultEmpty = false
      if (this.setup && !this.suspended) {
        this.allocate()
        this.upload()
      }
      this.onRestore()
    })
  }
  get appearance(): RasterSetup['appearance'] | undefined {
    return this.setup?.appearance
  }
  /** Update retained chrome material before unsuspending its first resume frame. */
  setAppearance(appearance: RasterSetup['appearance']) {
    if (!this.setup) return
    const spec = this.setup.spec
    this.setup = { ...this.setup, appearance, spec: retainedAppearanceSpec(spec, appearance) }
  }
  dispose() {
    this.presentationRoot?.presentationMembers.delete(this)
    this.presentationRoot?.forgetPresent()
    this.unsubscribe?.()
    this.release()
    this.passes?.destroy()
    for (const lease of this.imageLeases) lease.release()
    this.imageLeases = []
    this.bitmaps = undefined
    this.setup = undefined
  }
  /** Keep only the pixels this surface last presented on its canvas: drop its setup and every
   * image and texture lease (a hidden tab's region must not pin a capture that has left the
   * resident budget). A parked surface cannot draw by any path (motion, device restore, app
   * resume): nothing encodes without a setup. It draws again once it is installed again. */
  park() {
    this.release()
    for (const lease of this.imageLeases) lease.release()
    this.imageLeases = []
    this.bitmaps = undefined
    this.setup = undefined
    this.navigation = undefined
    this.lastBackdropKey = ''
  }
  forkRegion() {
    const region = new WebGPURaster()
    region.setSubmissionGate(this.submissionAllowed)
    region.initialized = true
    region.regionPresenter = true
    region.canvas = this.canvas
    region.context = this.context
    region.owner = this.owner
    region.bindDevice(this.owner)
    return region
  }
  private useDevice(device: GPUDevice) {
    return gpuScope(device, 'useDevice', () => this.useDeviceScoped(device))
  }
  private useDeviceScoped(device: GPUDevice) {
    this.device = device
    this.passes = new Passes(device)
    const cached = rasterPipelines(device, this.format)
    this.compositePipeline = cached.composite
    this.overlayPipeline = cached.overlay
    this.presentPipeline = cached.present
  }
  loseDevice() {
    this.owner.loseForTest()
  }
  private allocatedStorage?: string
  private release() {
    this.allocatedStorage = undefined
    this.menuInResult = false
    this.directMaterial = undefined
    this.materialTail = undefined
    for (const lease of this.textureLeases) lease.release()
    this.textureLeases = []
    this.targets = {}
  }
  /** The storage shape (`storageShape`) of the allocated storage. */
  private allocatedShape?: string
  private allocate() {
    gpuScope(this.device, 'allocate', () => this.allocateScoped())
    this.allocatedStorage = this.storageKey(this.setup!, this.imageLeases)
    this.allocatedShape = this.storageShape(this.setup!)
  }
  private allocateScoped() {
    const { spec, resolution } = this.setup!
    const sampleWidth = spec.sampleWidth
    const sampleHeight = spec.sampleHeight
    // Canvas dimensions change only at presentation, after preparation succeeds.
    // A material that draws straight into its canvas (DirectMaterial) reads its inputs when the
    // canvas is presented, after other surfaces of the frame have encoded: they are not scratch
    // shared with every surface of the same size. They are shared by the surfaces of one region
    // (its material and its lift overlay), which capture the same backdrop: the overlay reuses
    // the surface's capture and composed scratch while it is lifted, as it always has.
    const inputs = new Set<string>()
    if (usesBarKernel(spec)) inputs.add('source').add('pyramid')
    if (usesBarKernel(spec) && spec.tabSelection)
      inputs.add('composed').add('horizontal').add('vertical')
    const target = (name: string, x: number, y: number, mip: boolean | number = false) => {
      const source = ['front', 'rear', 'glyphs'].indexOf(name)
      const lease = this.graph.target(
        name,
        x,
        y,
        mip,
        source >= 0
          ? this.imageLeases[source].key
          : name === 'result'
            ? this.resultOwner
            : inputs.has(name)
              ? `region-inputs:${spec.id}`
              : undefined,
      )
      this.textureLeases.push(lease)
      this.targets[name] = lease.value
    }
    target('front', this.bitmaps!.front.width, this.bitmaps!.front.height)
    if (this.setup!.navigationAtlas || this.bitmaps!.front === this.bitmaps!.rear)
      this.targets.rear = this.targets.front
    else target('rear', this.bitmaps!.rear.width, this.bitmaps!.rear.height)
    target('glyphs', this.bitmaps!.glyphs.width, this.bitmaps!.glyphs.height)
    for (const name of ['source', 'composed'])
      target(name, sampleWidth * resolution, sampleHeight * resolution)
    // Results (and a menu's material) cover the surface's sample rectangle plus one pixel
    // for its fractional layer offset, not the whole layer: a full-screen intermediate is
    // cleared and stored every frame on a tile GPU. See resultOrigin in drawScoped.
    const [resultWidth, resultHeight] = this.resultSize()
    target(
      'material',
      spec.materialProfile === 'menu' ? resultWidth : sampleWidth * resolution,
      spec.materialProfile === 'menu' ? resultHeight : sampleHeight * resolution,
    )
    target('result', resultWidth, resultHeight)
    if (spec.treatment) {
      const presentationWidth =
        spec.treatment === 'alert' ||
        spec.treatment === 'confirmation' ||
        spec.treatment === 'sheet'
          ? Math.ceil(sampleWidth)
          : sampleWidth * resolution
      const presentationHeight =
        spec.treatment === 'alert' ||
        spec.treatment === 'confirmation' ||
        spec.treatment === 'sheet'
          ? Math.ceil(sampleHeight)
          : sampleHeight * resolution
      target('presentationHorizontal', presentationWidth, presentationHeight)
      target('presentationVertical', presentationWidth, presentationHeight)
    } else if (spec.variant === 'clear') {
      target('clearHorizontal', sampleWidth * resolution, sampleHeight * resolution)
      target('clearVertical', sampleWidth * resolution, sampleHeight * resolution)
    }
    // A field can highlight one member even when its resting material has no tint.
    // Keep that pass available throughout a press, including clear/presentation materials.
    if (spec.tint?.[3] || spec.shape?.members?.length)
      target('tinted', sampleWidth * resolution, sampleHeight * resolution)
    if (this.setup!.lift?.optics)
      target('liftRest', sampleWidth * resolution, sampleHeight * resolution)
    const scale = spec.materialProfile === 'menu' ? 0.25 : 0.5
    // WebKit rejects a viewport extending even fractionally past its attachment.
    // Preserve the logical sampling grid and pad storage to contain that viewport. The bar
    // material's pyramid pads to whole coarse texels, so its levels do not follow the surface's
    // size (areaMips.ts).
    const pyramidSize = usesAreaMips(spec) ? pyramidStorage : Math.ceil
    target(
      'pyramid',
      pyramidSize(sampleWidth * resolution * scale),
      pyramidSize(sampleHeight * resolution * scale),
      this.pyramidLevels(spec, resolution),
    )
    target(
      'horizontal',
      Math.ceil(sampleWidth * resolution * 0.25),
      Math.ceil(sampleHeight * resolution * 0.25),
    )
    target(
      'vertical',
      Math.ceil(sampleWidth * resolution * 0.25),
      Math.ceil(sampleHeight * resolution * 0.25),
    )
  }
  private upload() {
    for (const name of ['front', 'rear', 'glyphs'] as const)
      if (name !== 'rear' || this.targets.rear !== this.targets.front)
        this.graph.upload(this.bitmaps![name], this.targets[name])
  }
  /** `present:false` prepares storage and uploads without drawing; a batch's final render presents
   * every surface together. Returns whether the install only swapped the source capture
   * (`installLeases`). */
  install(
    setup: RasterSetup,
    front: ImageBitmap,
    rear: ImageBitmap,
    glyphs: ImageBitmap,
    present = true,
  ) {
    const leases: GraphLease<ImageBitmap>[] = []
    try {
      const first = this.graph.image(
        setup.sourceKey ? setup.sourceKey + ':front' : undefined,
        front,
      )
      leases.push(first)
      // One immutable capture serves as both composite inputs unless navigation supplies a distinct rear route.
      if (setup.navigationAtlas || rear === front) {
        if (rear !== front && rear !== first.value) rear.close()
        leases.push(this.graph.image(first.key, first.value))
      } else
        leases.push(this.graph.image(setup.sourceKey ? setup.sourceKey + ':rear' : undefined, rear))
      leases.push(this.graph.image(setup.glyphKey, glyphs))
    } catch (error) {
      // Shared slot images stay owned by their graph lease; only unowned transfers are closed.
      for (const lease of leases) lease.release()
      for (const image of new Set([front, rear, glyphs])) if (!this.graph.owns(image)) image.close()
      throw error
    }
    return this.installLeases(setup, leases, present)
  }
  /** The scene retains canonical images; each presenter acquires its own leases. */
  installRetained(
    setup: RasterSetup,
    source: GraphLease<ImageBitmap>,
    foreground: GraphLease<ImageBitmap>,
    present = true,
  ) {
    const leases = [
      this.graph.image(source.key, source.value),
      this.graph.image(source.key, source.value),
      this.graph.image(foreground.key, foreground.value),
    ]
    return this.installLeases(setup, leases, present)
  }
  /** Allocation identity belongs to GPU storage, never to a spec already changed by a live pose. */
  private storageKey(setup: RasterSetup, images: GraphLease<ImageBitmap>[]) {
    return JSON.stringify([this.storageShape(setup), images.map(lease => lease.key)])
  }
  /** The storage a setup needs, whatever images it samples. */
  private storageShape(setup: RasterSetup) {
    return JSON.stringify([
      setup.width,
      setup.height,
      setup.resolution,
      setup.spec.sampleWidth,
      setup.spec.sampleHeight,
      setup.spec.materialProfile,
      setup.spec.variant,
      setup.spec.treatment,
      !!(setup.spec.tint?.[3] || setup.spec.shape?.members?.length),
      !!setup.spec.tabSelection,
      !!setup.lift?.optics,
      !!setup.navigationAtlas,
    ])
  }
  /** Whether these leases are a new capture of the source this surface samples, over storage that
   * fits it as it is: a list window that moved, or content that changed. Only the source
   * image differs (its key), at the same size; the glyph image, the spec's storage and the
   * navigation state are the same. Everything but the source textures can stay as it is. */
  private swapsSource(setup: RasterSetup, leases: GraphLease<ImageBitmap>[]) {
    const installed = this.imageLeases
    const bitmaps = this.bitmaps
    if (this.allocatedStorage === undefined || !this.setup || !bitmaps) return false
    // A route atlas of a navigation is not a capture of the same source. (Region presenters name
    // their settled capture a one-route atlas, sampled where its region sits, without coverage.)
    if (this.navigation || setup.navigationCoverage || this.setup.navigationCoverage) return false
    if (setup.navigationAtlas !== this.setup.navigationAtlas) return false
    if (leases.length !== 3 || installed.length !== 3) return false
    const [front, rear, glyphs] = leases
    const sharesRear = rear.key === front.key
    return (
      front.key !== installed[0].key &&
      glyphs.key === installed[2].key &&
      sharesRear === (installed[1].key === installed[0].key) &&
      front.value.width === bitmaps.front.width &&
      front.value.height === bitmaps.front.height &&
      rear.value.width === bitmaps.rear.width &&
      rear.value.height === bitmaps.rear.height &&
      this.allocatedShape === this.storageShape(setup)
    )
  }
  /** Point the source textures at a new capture of the same size (`swapsSource`). The texture of
   * the new capture is shared with the backdrop that holds it, so its upload happens once. */
  private swapSourceTextures(leases: GraphLease<ImageBitmap>[]) {
    const previous = { front: this.targets.front, rear: this.targets.rear }
    const replaced: GraphLease<Target>[] = []
    const take = (name: 'front' | 'rear', image: GraphLease<ImageBitmap>) => {
      const lease = this.graph.target(name, image.value.width, image.value.height, false, image.key)
      const index = this.textureLeases.findIndex(held => held.value === previous[name])
      if (index >= 0) replaced.push(...this.textureLeases.splice(index, 1, lease))
      else this.textureLeases.push(lease)
      this.targets[name] = lease.value
    }
    take('front', leases[0])
    if (leases[1].key === leases[0].key) this.targets.rear = this.targets.front
    else take('rear', leases[1])
    return replaced
  }
  /** Install a setup over these image leases. Returns whether it only swapped the source capture
   * (`swapsSource`): then nothing is drawn here, whatever `present` says, and the caller draws the
   * surface with its next frame. The pixels it samples there are the same (a window move keeps
   * the rows under the glass), only the texture that holds them is new. */
  private installLeases(setup: RasterSetup, leases: GraphLease<ImageBitmap>[], present = true) {
    if (!this.suspended && !this.lost && this.swapsSource(setup, leases)) {
      this.installSwappedSource(setup, leases)
      return true
    }
    const replace = this.allocatedStorage !== this.storageKey(setup, leases)
    // New sources need their storage now (uploads). Over the same sources, storage of another
    // size follows at the next encode, like a spec update (`prepareStorage`): a page scene's
    // install and the field motion after it set different envelopes in every frame of a lens
    // drag, and only the one that is drawn needs storage. The lift's storage is checked by
    // `setLift` before any encode, so a change of lift keeps the immediate path.
    const deferred =
      replace &&
      this.allocatedStorage !== undefined &&
      leases.length === this.imageLeases.length &&
      leases.every((lease, index) => lease.key === this.imageLeases[index].key) &&
      !!setup.lift?.optics === !!this.setup?.lift?.optics
    if (deferred) this.storageMayChange = true
    // Acquire replacement storage before releasing the old: a texture whose key
    // survives (shared capture, unchanged glyphs) keeps its upload.
    const previousTextures = replace && !deferred ? this.textureLeases : []
    if (replace && !deferred) {
      this.textureLeases = []
      this.targets = {}
      this.allocatedStorage = undefined
    }
    const previousImages = this.imageLeases
    this.imageLeases = leases
    this.navigation = undefined
    this.bitmaps = { front: leases[0].value, rear: leases[1].value, glyphs: leases[2].value }
    this.setup = setup
    // Navigation can restore a scrolled route before the next source-scroll message.
    // The capture and its offset must reach the first presentation together.
    if (setup.sourceScrollY !== undefined) this.scrollY = setup.sourceScrollY
    this.stats.sourceBytes = [...new Set(Object.values(this.bitmaps))].reduce(
      (total, bitmap) => total + bitmap.width * bitmap.height * 4,
      0,
    )
    this.stats.sourceInstalls++
    try {
      if (!this.suspended && !this.lost) {
        if (replace && !deferred) {
          glassTimed('source-allocate', () => this.allocate())
          glassTimed('source-upload', () => this.upload())
        } else glassTiming('source-storage-reused')
        if (present) glassTimed('source-draw-submit', () => this.draw(0))
      }
    } finally {
      for (const lease of previousTextures) lease.release()
      for (const lease of previousImages) lease.release()
    }
    return false
  }
  private installSwappedSource(setup: RasterSetup, leases: GraphLease<ImageBitmap>[]) {
    const previousTextures = this.swapSourceTextures(leases)
    const previousImages = this.imageLeases
    this.imageLeases = leases
    this.bitmaps = { front: leases[0].value, rear: leases[1].value, glyphs: leases[2].value }
    this.setup = setup
    if (setup.sourceScrollY !== undefined) this.scrollY = setup.sourceScrollY
    this.allocatedStorage = this.storageKey(setup, leases)
    this.stats.sourceInstalls++
    this.stats.sourceSwaps++
    try {
      glassTimed('source-swap-upload', () => this.upload())
    } finally {
      for (const lease of previousTextures) lease.release()
      for (const lease of previousImages) lease.release()
    }
  }
  private presentClear = () => this.clear()
  private presentSingle = () => {
    if (!this.setup || this.lost || this.suspended || this.covered) return
    this.forgetPresent()
    this.draw(this.lastX)
  }
  private presentGroup = () => {
    if (!this.presentationSequence || this.lost || this.suspended || !this.submissionAllowed())
      return
    this.forgetPresent()
    const batched = this.batchEncoder()
    const encoder = batched ?? this.device.createCommandEncoder()
    if (!WebGPURaster.presentLayer(encoder, this.presentationSequence)) return
    const members = new Set([...this.presentationSequence, ...this.presentationMembers])
    if (!batched) submitCanvasCommands(this.device, encoder, encoder.finish())
    for (const raster of members) {
      if (batched) batchSubmitted(this.device, raster)
      else raster.submitted()
    }
  }
  clear() {
    if (this.lost || this.suspended || !this.submissionAllowed()) return
    // Cleared after a collected draw: the cleared canvas is what the frame shows.
    takeCollectedDraw(this)
    this.forgetPresent()
    gpuScope(this.device, 'clear presenter', () => {
      const encoder = this.device.createCommandEncoder()
      encodePass(
        encoder,
        {
          colorAttachments: [
            {
              view: drawable(this.context, 'clear', encoder).createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: [0, 0, 0, 0],
            },
          ],
        },
        () => {},
      )
      recordPresentation(encoder, this.context, this.presentClear)
      submitCanvasCommands(this.device, encoder, encoder.finish())
      this.stats.submissions++
    })
  }
  setCovered(covered: boolean) {
    this.covered = covered
    this.forgetPresent()
  }
  get isCovered() {
    return this.covered
  }
  setVisible(visible: boolean, deferDraw = false) {
    if (this.suspended === !visible) return
    this.suspended = !visible
    this.forgetPresent()
    if (!visible) this.release()
    else if (this.setup && !this.lost) {
      this.allocate()
      this.upload()
      if (!deferDraw) this.draw(this.lastX)
    }
  }
  /** `scissor` ([x,y,w,h] device pixels, clamped to `size`) bounds fragment work to the
   * pixels a pass can change; the clear load op still covers the whole attachment. */
  private custom(
    encoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    output: GPUTextureView,
    values: number[],
    textures: Target[],
    load = false,
    scissor?: readonly number[],
    size?: readonly [number, number],
    label = pipeline === this.compositePipeline ? 'composite' : 'present',
  ) {
    // Present draws carry an opacity slot (1 unless a surface fades, e.g. the bar trigger in a
    // menu morph) and an occluder (none for the passes that compose a result).
    if (pipeline === this.presentPipeline && values.length === 4)
      values = [...values, 1, 0, 0, 0, 0, 0, 0, 0]
    const group = bindGroup(this.device, bindGroupLayoutOf(pipeline), [
      this.passes.uniform(new Float32Array(values)),
      this.passes.sampler,
      ...textures.map(texture => viewOf(texture.texture)),
    ])
    const timestampWrites =
      this.timing && (pipeline === this.compositePipeline || pipeline === this.presentPipeline)
        ? {
            querySet: this.timing.queries,
            ...(pipeline === this.compositePipeline
              ? { beginningOfPassWriteIndex: 0 }
              : { endOfPassWriteIndex: 1 }),
          }
        : undefined
    const rect = scissor && size ? clampScissor(scissor, size[0], size[1]) : undefined
    if (size) {
      this.stats.presentAttachmentPixels += size[0] * size[1]
      this.stats.presentPixels += rect ? rect[2] * rect[3] : size[0] * size[1]
    }
    encodePass(
      encoder,
      {
        colorAttachments: [{ view: output, loadOp: load ? 'load' : 'clear', storeOp: 'store' }],
        timestampWrites,
      },
      pass => {
        if (rect) pass.setScissorRect(...rect)
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.draw(3)
      },
      label,
    )
    this.passes.draws++
  }
  private timing?: { queries: GPUQuerySet; resolve: GPUBuffer; read: GPUBuffer }
  async benchmark(count = 30) {
    if (this.lost || this.suspended || this.covered || !this.setup)
      throw Error('Cannot benchmark an inactive glass scene')
    const timed = this.device.features.has('timestamp-query')
    if (timed)
      this.timing = gpuScope(this.device, 'timestamp allocation', () => ({
        queries: this.device.createQuerySet({ type: 'timestamp', count: 2 }),
        resolve: this.device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        }),
        read: this.device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        }),
      }))
    const samples: { cpuMs: number; gpuMs: number | null }[] = []
    try {
      for (let i = 0; i < count + 5; i++) {
        const start = performance.now()
        this.draw(i)
        const cpuMs = performance.now() - start
        let gpuMs: number | null = null
        if (this.timing) {
          await this.timing.read.mapAsync(GPUMapMode.READ)
          const time = new BigUint64Array(this.timing.read.getMappedRange())
          gpuMs = Number(time[1] - time[0]) / 1e6
          this.timing.read.unmap()
        } else await this.device.queue.onSubmittedWorkDone()
        if (i >= 5) samples.push({ cpuMs, gpuMs })
      }
    } finally {
      this.timing?.queries.destroy()
      this.timing?.resolve.destroy()
      this.timing?.read.destroy()
      this.timing = undefined
    }
    return {
      samples,
      timestampQuery: timed,
      boundary:
        'Explicit isolated frame benchmark; excludes source capture/upload and compositor/scanout.',
    }
  }
  get spec() {
    return this.setup?.spec
  }
  private navigation?: NavigationPose
  setNavigation(pose: NavigationPose) {
    this.navigation = pose
  }
  /** Route cells in its installed navigation atlas (0 when it composes a settled capture). */
  get navigationRoutes() {
    return (this.setup?.navigationAtlas ?? 0) > 1 ? this.setup!.navigationAtlas! : 0
  }
  private scrollY = 0
  setTrigger(trigger: RasterSetup['trigger']) {
    if (this.setup) this.setup = { ...this.setup, trigger }
  }
  setScroll(y: number) {
    this.scrollY = y
  }
  /** A fixed region's backdrop moved under it: same storage and uploads, new sampling origin. */
  setSourceOrigin(origin: { x: number; y: number }) {
    if (this.setup) this.setup = { ...this.setup, sourceOrigin: origin }
  }
  /** A region presenter moved in the viewport (its canvas scrolled or relaid out). */
  setViewportOrigin(origin: { x: number; y: number }) {
    if (this.setup) this.setup = { ...this.setup, viewportOrigin: origin }
  }
  private liveViewport?: GlassViewport
  /** Moving the canvas changes where it looks, never its retained source or target storage. */
  setViewport(viewport: GlassViewport) {
    this.liveViewport = viewport
  }
  updateSpec(spec: RasterSetup['spec']) {
    if (!this.setup) throw Error('Region source is not installed')
    if (
      !Number.isFinite(spec.sampleWidth) ||
      !Number.isFinite(spec.sampleHeight) ||
      spec.sampleWidth <= 0 ||
      spec.sampleHeight <= 0
    )
      throw Error('Invalid glass sampling envelope')
    this.setup = { ...this.setup, spec }
    this.storageMayChange = true
  }
  /** Set when a spec update may need storage of another size (`prepareStorage`). */
  private storageMayChange = false
  /** Storage follows the spec when the surface next encodes, not at every spec update. Two
   * updates of one frame can disagree on the sampling envelope (a page scene's grown container
   * envelope, then a field motion's target spec): replacing storage at each of them created and
   * uploaded every target twice per frame during a lens drag, although only the spec of the
   * frame's draw is ever encoded. Until then the previous storage stays intact. */
  private prepareStorage() {
    if (!this.storageMayChange || this.suspended || this.lost) return
    this.storageMayChange = false
    if (this.allocatedStorage === this.storageKey(this.setup!, this.imageLeases)) return
    // Acquire before releasing, as an install does: source textures keep their uploads.
    const previousTextures = this.textureLeases
    this.textureLeases = []
    this.targets = {}
    this.allocatedStorage = undefined
    try {
      this.allocate()
      this.upload()
    } finally {
      for (const lease of previousTextures) lease.release()
    }
    glassTiming('envelope-reprepared')
  }
  setLift(lift: RasterSetup['lift']) {
    if (!this.setup) throw Error('Lift source is not installed')
    if (lift?.optics && !this.targets.liftRest && !this.suspended && !this.lost)
      throw Error('Shared lift storage was not prepared')
    this.setup = { ...this.setup, lift }
  }
  private lastX = 0
  draw(x: number, clear = true) {
    if (!this.submissionAllowed()) return
    // While draws are collected (drawCollection.ts), the last request is drawn once later.
    if (clear && collectDraw(this, x)) return
    // A draw that keeps the canvas content draws over this raster's collected draw, in order.
    const collected = clear ? undefined : takeCollectedDraw(this)
    if (collected !== undefined) this.drawInScope(collected, true)
    return this.drawInScope(x, clear)
  }
  /** A draw inside a batch (drawBatch.ts) runs under the batch's error scopes. */
  private drawInScope(x: number, clear: boolean) {
    if (!this.batchEncoder()) return gpuScope(this.device, 'draw', () => this.drawScoped(x, clear))
    try {
      this.drawScoped(x, clear)
    } catch (error) {
      reportGpuError(this.device, 'draw', error)
      throw error
    }
  }
  /** The open draw batch's encoder; timed benchmark draws keep their own submission. */
  private batchEncoder() {
    return this.device && !this.timing ? batchEncoder(this.device) : undefined
  }
  private drawScoped(x: number, clear = true) {
    if (!this.submissionAllowed()) return
    const batched = this.batchEncoder()
    const encoder = batched ?? this.device?.createCommandEncoder()
    if (!encoder || !this.encodeSingle(encoder, x)) return
    if (this.presentationRoot) {
      const root = this.presentationRoot
      if (!root.collectingPresentation && root.targets.result)
        WebGPURaster.presentLayer(encoder, root.presentationSequence ?? [root])
    } else {
      this.resizeCanvas()
      // The canvas already shows exactly this result here. The result's revision is part of
      // that, so this draw encoded nothing: an unbatched encoder is dropped unsubmitted.
      if (clear && !this.timing && !this.presentChanged()) return
      // A material placed on the canvas from the material target (MaterialTail) reads that shared
      // scratch now; if a surface of the same size has written it since, this one encodes again.
      const tail = this.materialTail
      if (
        (tail && !this.graph.matches(this.targets.material, tail.key)) ||
        !this.directInputsHeld()
      ) {
        this.graph.mark(this.targets.result, '')
        this.encodeSingle(encoder, x)
      }
      // A pill blends over the material alone: over kept canvas content it needs the result.
      const direct = this.directMaterial
      if (direct && (clear || !direct.pill)) this.presentDirect(encoder, direct, !clear)
      else if (this.materialTail) this.presentMaterial(encoder, this.materialTail, !clear)
      else {
        this.resolveDirect(encoder)
        this.custom(
          encoder,
          this.presentPipeline,
          drawable(this.context, 'single', encoder).createView(),
          this.presentUniform(),
          [this.targets.result],
          !clear,
          this.presentScissor(),
          [this.canvas.width, this.canvas.height],
          'present-canvas',
        )
      }
      recordPresentation(encoder, this.context, this.presentSingle)
      if (clear) presentedLayers.set(this.canvas, this.singlePresentSignature())
    }
    if (batched) {
      batchSubmitted(this.device, this)
      return
    }
    if (this.timing) {
      encoder.resolveQuerySet(this.timing.queries, 0, 2, this.timing.resolve, 0)
      encoder.copyBufferToBuffer(this.timing.resolve, 0, this.timing.read, 0, 16)
    }
    submitCanvasCommands(this.device, encoder, encoder.finish())
    this.submitted()
  }
  /** Whether this encode is presented on this surface's own canvas right after it (`drawScoped`),
   * not by a layer present after other surfaces have encoded. */
  private encodingSingle = false
  /** `encodeResult` for a surface on its own canvas (see `encodingSingle`). */
  private encodeSingle(encoder: GPUCommandEncoder, x: number) {
    this.encodingSingle = !this.presentationRoot
    try {
      return this.encodeResult(encoder, x)
    } finally {
      this.encodingSingle = false
    }
  }
  /** The material target placed straight onto this surface's own canvas, at its sub-pixel place in
   * the result: one pass in place of the copy into the result and the canvas present (see
   * MaterialTail). */
  private presentMaterial(encoder: GPUCommandEncoder, tail: MaterialTail, load: boolean) {
    const { resolution, sampleWidth, sampleHeight, resultSampleX, resultSampleY } = tail.layout
    const [x, y] = this.presentOrigin()
    const shift = [Math.round(x), Math.round(y)]
    const scissor = tail.scissor && [
      tail.scissor[0] + shift[0],
      tail.scissor[1] + shift[1],
      tail.scissor[2],
      tail.scissor[3],
    ]
    this.custom(
      encoder,
      this.presentPipeline,
      drawable(this.context, 'single', encoder).createView(),
      [
        resultSampleX + shift[0],
        resultSampleY + shift[1],
        sampleWidth * resolution,
        sampleHeight * resolution,
      ],
      [this.targets.material],
      load,
      intersectRects(scissor, this.presentScissor()),
      [this.canvas.width, this.canvas.height],
      'canvas-material',
    )
  }
  /** The direct material into this surface's own canvas: one pass in place of the copy into the
   * result and the canvas present (see DirectMaterial). */
  private presentDirect(encoder: GPUCommandEncoder, direct: DirectMaterial, load: boolean) {
    const size = [this.canvas.width, this.canvas.height] as const
    const uniform = this.presentUniform()
    const draws = this.directDraws(
      direct,
      [uniform[0], uniform[1]],
      size,
      this.presentScissor(),
      uniform,
    )
    this.stats.presentAttachmentPixels += size[0] * size[1]
    for (const draw of draws) {
      const shaded = clampScissor(draw.scissor ?? [0, 0, ...size], size[0], size[1])
      this.stats.presentPixels += shaded[2] * shaded[3]
    }
    this.passes.drawPass(
      encoder,
      {
        view: drawable(this.context, 'single', encoder).createView(),
        width: size[0],
        height: size[1],
      },
      load,
      draws,
      'canvas-material',
    )
  }
  submitted() {
    this.passes.submitted()
    this.stats.draws = this.passes.draws
    this.stats.submissions++
    if (lagTraceEnabled())
      traceSubmitted(this.targets.result.texture, {
        raster: this.resultOwner,
        region: this.setup!.spec.id,
        revision: this.resultRevision,
        submission: this.stats.submissions,
        empty: this.resultEmpty,
        scrollY: this.scrollY,
        viewport: JSON.stringify(this.liveViewport ?? null),
      })
  }
  private presentRect?: readonly number[]
  /** Layer-space device-pixel origin of the result texture (integer, so presents are 1:1). */
  private resultOrigin: [number, number] = [0, 0]
  /** Chrome surfaces (a bar or menu on a full-screen layer) keep a local result; a
   * region presenter's layer already is its sample rectangle and keeps layer space. */
  private localResult = false
  /** Device-pixel offset of this layer's canvas within its layer. */
  private presentationViewport() {
    const viewport = canvasViewports.get(this.canvas)
    if (!viewport || !this.setup || !this.presentationMembers.size) return viewport
    // The placeholder keeps its original band. object-fit:contain, aligned to the
    // bottom, lets the worker omit transparent rows above all retained morph bounds.
    const top = Math.max(
      viewport[1],
      Math.floor(
        Math.min(
          this.setup.spec.frameY - 64,
          ...[...this.presentationMembers].map(member => member.presentationOrigin!.y),
        ),
      ),
    )
    return [viewport[0], top, viewport[2], viewport[1] + viewport[3] - top] as const
  }
  private canvasOffset() {
    const viewport = this.presentationViewport()
    const resolution = this.setup!.resolution
    return viewport ? [viewport[0] * resolution, viewport[1] * resolution] : [0, 0]
  }
  private canvasSize(): [number, number] {
    const viewport = this.presentationViewport()
    const { resolution, width, height } = this.setup!
    return viewport
      ? [Math.round(viewport[2] * resolution), Math.round(viewport[3] * resolution)]
      : [Math.round(width * resolution), Math.round(height * resolution)]
  }
  private resizeCanvas() {
    const [width, height] = this.canvasSize()
    if (this.canvas.width !== width || this.canvas.height !== height) this.forgetPresent()
    if (this.canvas.width !== width) this.canvas.width = width
    if (this.canvas.height !== height) this.canvas.height = height
  }
  /** Size the shared layer canvas to a band of its layer (the element is placed there by
   * the page): a lift overlay presents a strip, not a second full-screen canvas. */
  setCanvasViewport(viewport: readonly [number, number, number, number] | undefined) {
    if (viewport) canvasViewports.set(this.canvas, viewport)
    else canvasViewports.delete(this.canvas)
    this.forgetPresent()
  }
  /** Surface opacity on its layer canvas (spec.opacity; 1 when absent). */
  private presentAlpha() {
    return Math.max(0, Math.min(1, this.setup?.spec.opacity ?? 1))
  }
  /** `spec.occluder` on the layer canvas: [radius, centre x, centre y, half width, half height]
   * in canvas pixels, or zeros. */
  private presentOccluder() {
    const spec = this.setup?.spec
    const occluder = spec?.occluder
    if (!spec || !occluder || occluder.halfWidth <= 0 || occluder.halfHeight <= 0)
      return [0, 0, 0, 0, 0]
    const resolution = this.setup!.resolution
    const [offsetX, offsetY] = this.canvasOffset()
    return [
      occluder.radius * resolution,
      (spec.frameX + occluder.centerX) * resolution - offsetX,
      (spec.frameY + occluder.centerY) * resolution - offsetY,
      occluder.halfWidth * resolution,
      occluder.halfHeight * resolution,
    ]
  }
  /** The present uniform for this surface's layer canvas: placement, opacity and occluder. */
  private presentUniform() {
    const [radius, ...occluder] = this.presentOccluder()
    return [...this.presentOrigin(), this.presentAlpha(), radius!, 0, 0, ...occluder]
  }
  private presentScissor() {
    const rect = this.presentRect
    if (!rect) return rect
    const [offsetX, offsetY] = this.canvasOffset()
    return [rect[0] - offsetX, rect[1] - offsetY, rect[2], rect[3]]
  }
  /** Present uniform: where the result texture lands on the layer canvas. */
  private presentOrigin() {
    const { resolution, width, height } = this.setup!
    const [resultX, resultY] = this.resultOrigin
    const result = this.targets.result
    const [offsetX, offsetY] = this.canvasOffset()
    return this.localResult
      ? [resultX - offsetX, resultY - offsetY, result.width, result.height]
      : [-offsetX, -offsetY, width * resolution, height * resolution]
  }
  private resultSize(): [number, number] {
    const { spec, resolution, width, height } = this.setup!
    const sampleWidth = spec.sampleWidth
    const sampleHeight = spec.sampleHeight
    const local: [number, number] =
      spec.materialProfile === 'menu'
        ? [
            Math.ceil(Math.ceil(sampleWidth * resolution * 0.25) / 0.25) + 1,
            Math.ceil(Math.ceil(sampleHeight * resolution * 0.25) / 0.25) + 1,
          ]
        : [Math.ceil(sampleWidth * resolution) + 1, Math.ceil(sampleHeight * resolution) + 1]
    this.localResult = local[0] * local[1] * 2 < width * resolution * height * resolution
    return this.localResult ? local : [width * resolution, height * resolution]
  }
  /** Result holds nothing (a lift overlay at rest): presenting it would only clear. */
  private resultEmpty = false
  /** Counts every re-encode of the result: an unchanged count means unchanged result pixels. */
  private resultRevision = 0
  /** The next layer present of this raster's canvas is never skipped (its content, size or
   * device changed outside `presentLayer`). */
  private forgetPresent() {
    presentedLayers.delete(this.canvas)
  }
  /** What a single-surface present puts on this raster's own canvas (see `presentedLayers`). */
  private singlePresentSignature() {
    return JSON.stringify([
      'single',
      this.canvas.width,
      this.canvas.height,
      this.resultOwner,
      this.resultRevision,
      this.presentUniform(),
      this.presentScissor() ?? null,
    ])
  }
  /** Whether a single-surface present would change what this raster's canvas shows. A frame can
   * ask a surface to draw more than once (a scroll redraw and a scene refresh); only the first
   * draw of a changed result needs the canvas. */
  private presentChanged() {
    return presentedLayers.get(this.canvas) !== this.singlePresentSignature()
  }
  /** Present every surface of one canvas layer in a single render pass: one clear, one
   * store of the canvas per frame instead of a load+store per surface. Results are
   * per-raster storage, so presenting after every surface has encoded is safe.
   * Returns false, drawing nothing, when the canvas already shows exactly this (see
   * `presentedLayers`): the same results at the same places, or nothing at all. */
  static presentLayer(encoder: GPUCommandEncoder, rasters: readonly WebGPURaster[]) {
    const root = rasters[0]
    // Only the presenter sizes shared canvas storage. Region results can have different
    // sample dimensions; encoding them must not repeatedly resize the layer canvas.
    root.resizeCanvas()
    root.presentationSequence = rasters
    const visible = [...new Set([...rasters, ...root.presentationMembers])].filter(
      raster =>
        !raster.resultEmpty && !!raster.targets.result && !raster.covered && !raster.suspended,
    )
    const signature = JSON.stringify([
      root.canvas.width,
      root.canvas.height,
      visible.map(raster => [
        raster.resultOwner,
        raster.resultRevision,
        raster.groupPresentUniform(root),
        raster.groupPresentScissor(root),
      ]),
    ])
    if (presentedLayers.get(root.canvas) === signature) return false
    if (passLedgerEnabled()) setLedgerSurface(`canvas:${root.setup?.spec.id ?? '?'}`)
    const size = [root.canvas.width, root.canvas.height] as const
    const draws = visible.flatMap((raster, index) =>
      raster.presentDraws(root, encoder, index === 0, size),
    )
    encodePass(
      encoder,
      {
        colorAttachments: [
          {
            view: drawable(root.context, 'layer', encoder).createView(),
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      },
      pass => {
        // One attachment per surface in this pass, however many draws (parts, pill) it makes.
        const attached = new Set<WebGPURaster>()
        for (const { raster, draw } of draws) {
          const rect: [number, number, number, number] = draw.scissor
            ? clampScissor(draw.scissor, size[0], size[1])
            : [0, 0, size[0], size[1]]
          pass.setScissorRect(...rect)
          pass.setPipeline(draw.pipeline)
          pass.setBindGroup(0, draw.group)
          pass.draw(draw.vertices)
          if (!attached.has(raster)) raster.stats.presentAttachmentPixels += size[0] * size[1]
          attached.add(raster)
          raster.stats.presentPixels += rect[2] * rect[3]
          raster.passes.draws++
        }
      },
      'canvas-layer',
    )
    recordPresentation(encoder, root.context, root.presentGroup)
    presentedLayers.set(root.canvas, signature)
    return true
  }
  private presentationOffset(root: WebGPURaster) {
    if (this.presentationRoot !== root || !this.presentationOrigin) return [0, 0]
    const resolution = this.setup!.resolution
    const [x, y] = this.canvasOffset()
    const [rootX, rootY] = root.canvasOffset()
    return [
      this.presentationOrigin.x * resolution + x - rootX,
      this.presentationOrigin.y * resolution + y - rootY,
    ]
  }
  private groupPresentUniform(root: WebGPURaster) {
    const values = this.presentUniform()
    const [x, y] = this.presentationOffset(root)
    values[0] += x
    values[1] += y
    values[8] += x
    values[9] += y
    return values
  }
  private groupPresentScissor(root: WebGPURaster) {
    const rect = this.presentScissor()
    if (!rect) return rect
    const [x, y] = this.presentationOffset(root)
    return [rect[0] + x, rect[1] + y, rect[2], rect[3]]
  }
  /** This surface's draws in its layer's canvas pass: its direct material (see DirectMaterial)
   * when it can be drawn there exactly, otherwise a present of its result. A pill blends over the
   * material alone, so a surface with one draws direct only at the bottom of the canvas. Any
   * passes this encodes (`resolveDirect`) come before the canvas pass begins. */
  private presentDraws(
    root: WebGPURaster,
    encoder: GPUCommandEncoder,
    bottom: boolean,
    canvas: readonly [number, number],
  ): { raster: WebGPURaster; draw: PassDraw }[] {
    const uniform = this.groupPresentUniform(root)
    const scissor = this.groupPresentScissor(root)
    // Inputs written since (by a surface of the same region): encode again, before the pass.
    if (!this.directInputsHeld()) {
      this.graph.mark(this.targets.result, '')
      this.encodeResult(encoder, this.lastX)
    }
    const direct = this.directMaterial
    if (
      direct &&
      (bottom || !direct.pill) &&
      Math.abs(uniform[2] - this.targets.result.width) < 1e-4 &&
      Math.abs(uniform[3] - this.targets.result.height) < 1e-4
    )
      return this.directDraws(direct, [uniform[0], uniform[1]], canvas, scissor, uniform).map(
        draw => ({
          raster: this,
          draw,
        }),
      )
    this.resolveDirect(encoder)
    const group = bindGroup(this.device, bindGroupLayoutOf(this.presentPipeline), [
      this.passes.uniform(new Float32Array(uniform)),
      this.passes.sampler,
      viewOf(this.targets.result.texture),
    ])
    return [{ raster: this, draw: { pipeline: this.presentPipeline, group, vertices: 3, scissor } }]
  }
  /** Scroll-attached glass is part of the scrolling content, and the navigation bar's scroll-edge
   * effect is painted over that content (CSS, a layer above the scroll container). Its own
   * backdrop is the content behind it, without the edge: composing the edge in as well applied
   * the effect twice where such glass passes under the bar, and redrew it in every scroll frame
   * while it was there. Bar glass sits above the edge and keeps refracting the treated backdrop. */
  private belowScrollEdges = false
  private lastBackdropKey = ''
  /** Diagnostics: the backdrop key the last composite used. */
  get composedBackdropKey() {
    return this.lastBackdropKey
  }
  /** This surface's sample rectangle in viewport coordinates. */
  private backdropRect(): readonly [number, number, number, number] {
    const { spec, viewportOrigin } = this.setup!
    const viewport = this.liveViewport
    const scaleX = viewport?.scaleX ?? 1
    const scaleY = viewport?.scaleY ?? 1
    return [
      (viewport?.x ?? viewportOrigin?.x ?? 0) + (spec.frameX - spec.sampleInsetX) * scaleX,
      (viewport?.y ?? viewportOrigin?.y ?? 0) + (spec.frameY - spec.sampleInsetY) * scaleY,
      spec.sampleWidth * scaleX,
      spec.sampleHeight * scaleY,
    ]
  }
  /** Whether the backdrop under this surface changed since its last encode (a plane scrolled or moved). */
  backdropStale() {
    const backdrop = Backdrop.for(this.owner)
    return (
      !!this.setup &&
      backdrop.installed &&
      backdrop.keyFor(
        this.backdropRect(),
        this.setup.contentLayer,
        this.setup.spec.backdropExclusions,
        this.belowScrollEdges,
        !!this.setup.spec.backdropMenuOverlay,
        this.navigation,
      ) !== this.lastBackdropKey
    )
  }
  /** Sample-sized scratch for the scroll-edge blur, acquired only by surfaces under a bar edge. */
  private edgeScratch(): [Target, Target] {
    const targets = this.targets
    for (const name of ['edgeH', 'edgeV'])
      if (!targets[name]) {
        const lease = this.graph.target(name, targets.source.width, targets.source.height)
        this.textureLeases.push(lease)
        targets[name] = lease.value
      }
    return [targets.edgeH, targets.edgeV]
  }
  /** Compose the screen-space backdrop under this surface into its source target: the
   * page background, then each plane clipped to its viewport rectangle. The content
   * plane keeps the navigation composite (pose, route atlas) on the raster's own capture. */
  private composeBackdrop(
    encoder: GPUCommandEncoder,
    backdrop: Backdrop,
    rect: readonly [number, number, number, number],
    content: number[],
    background: number[],
  ) {
    const targets = this.targets
    const resolution = this.setup!.resolution
    const scaleX = this.liveViewport?.scaleX ?? 1
    const scaleY = this.liveViewport?.scaleY ?? 1
    const size = [targets.source.width, targets.source.height] as const
    const contentLayer = this.setup!.contentLayer
    const draws = backdrop
      .under(rect, this.setup!.spec.backdropExclusions, !!this.setup!.spec.backdropMenuOverlay)
      .map(({ plane, clip }) => {
        const layer = plane.layer
        const missing = uncoveredSourceRows(
          rect,
          layer,
          layer.id === contentLayer ? this.setup!.navigationCoverage : undefined,
        )
        if (missing)
          throw Error(
            `Glass ${this.setup!.spec.id} samples rows ${missing.top.toFixed(1)}..` +
              `${missing.bottom.toFixed(1)} of plane ${layer.id}, whose capture holds only ` +
              JSON.stringify(
                layer.id === contentLayer
                  ? (this.setup!.navigationCoverage?.rows ?? layer.rows)
                  : layer.rows,
              ),
          )
        const x0 = Math.floor(((clip[0] - rect[0]) / scaleX) * resolution)
        const y0 = Math.floor(((clip[1] - rect[1]) / scaleY) * resolution)
        const scissor = clampScissor(
          [
            x0,
            y0,
            Math.ceil(((clip[0] + clip[2] - rect[0]) / scaleX) * resolution) - x0,
            Math.ceil(((clip[1] + clip[3] - rect[1]) / scaleY) * resolution) - y0,
          ],
          size[0],
          size[1],
        )
        let values: number[]
        let textures: Target[]
        if (layer.id === contentLayer) {
          values = [...content]
          if (this.liveViewport) {
            values[4] = rect[0]
            values[5] = rect[1]
          }
          // A route atlas is viewport-space; the settled capture is plane-local.
          if (!this.setup!.navigationAtlas) {
            values[3] = layer.width
            values[4] -= layer.origin.x
            values[5] -= layer.origin.y
            // A windowed content plane: its fill beyond the window's open edges (compositeSource).
            values[15] = backdropFillEdges(layer)
            values.splice(53, 3, ...layer.fill.slice(0, 3))
          }
          // Pixels and geometry of one capture: a layer set that arrives before this surface's
          // own install (a window that moved, a capture that changed) is drawn from the layer's
          // texture at the layer's origin and height, never from the capture this surface was
          // installed with, which the new origin would show shifted by the window's move.
          const paired = this.setup!.navigationAtlas || layer.key === this.imageLeases[0]?.key
          if (paired) textures = [targets.front, targets.rear]
          else {
            const texture = backdrop.texture(plane)
            values[12] = layer.height
            values[13] = layer.height
            textures = [texture, texture]
          }
        } else if (layer.follows === contentLayer && !this.setup!.navigationAtlas) {
          // The window pinned at the top of the content plane's list is the content plane there:
          // the same pose and the same treatment beside the capture, with its own pixels.
          const texture = backdrop.texture(plane)
          values = [...content]
          if (this.liveViewport) {
            values[4] = rect[0]
            values[5] = rect[1]
          }
          values[3] = layer.width
          values[4] -= layer.origin.x
          values[5] -= layer.origin.y
          values[12] = layer.height
          values[13] = layer.height
          values[15] = backdropFillEdges(layer)
          values.splice(53, 3, ...layer.fill.slice(0, 3))
          textures = [texture, texture]
        } else {
          const texture = backdrop.texture(plane)
          values = planeCompositeUniforms(size, resolution, layer, rect)
          textures = [texture, texture]
        }
        values[56] = scaleX
        values[57] = scaleY
        const pipeline = layer.menuOverlay ? this.overlayPipeline : this.compositePipeline
        const uniforms = new Float32Array(values)
        if (lagTraceEnabled() && scissor[2] && scissor[3])
          traceSourcePlane(
            targets.source.texture,
            {
              raster: this.resultOwner,
              region: this.setup!.spec.id,
              plane: layer.id,
              key: layer.key,
            },
            uniforms,
            scissor,
            {
              viewport: JSON.stringify(rect),
              originX: layer.origin.x,
              originY: layer.origin.y,
              scrollX: layer.scroll.x,
              scrollY: layer.scroll.y,
              rows: JSON.stringify(layer.rows ?? null),
              follows: layer.follows ?? null,
              overlay: !!layer.menuOverlay,
            },
          )
        const group = bindGroup(this.device, bindGroupLayoutOf(pipeline), [
          this.passes.uniform(uniforms),
          this.passes.sampler,
          ...textures.map(texture => viewOf(texture.texture)),
        ])
        return { scissor, group, pipeline, overlay: !!layer.menuOverlay }
      })
    encodePass(
      encoder,
      {
        colorAttachments: [
          {
            view: viewOf(targets.source.texture),
            loadOp: 'clear',
            clearValue: background,
            storeOp: 'store',
          },
        ],
      },
      pass => {
        pass.setPipeline(this.compositePipeline)
        for (const draw of draws) {
          if (draw.overlay || !draw.scissor[2] || !draw.scissor[3]) continue
          pass.setScissorRect(...draw.scissor)
          pass.setBindGroup(0, draw.group)
          pass.draw(3)
          this.passes.draws++
        }
      },
      'composite',
    )
    // Bar glass refracts the scroll-edge-treated backdrop, as native bar buttons do.
    const edges = this.belowScrollEdges
      ? []
      : edgesUnderSurface(
          backdrop.edgesUnder(rect, this.navigation),
          this.setup!.spec.materialProfile,
        )
    if (edges.length)
      encodeScrollEdges(
        encoder,
        this.device,
        values => this.passes.uniform(values),
        this.passes.sampler,
        targets.source,
        this.edgeScratch(),
        rect,
        resolution,
        edges,
        [scaleX, scaleY],
      )
    const overlays = draws.filter(draw => draw.overlay)
    if (overlays.length) {
      encodePass(
        encoder,
        {
          colorAttachments: [
            { view: viewOf(targets.source.texture), loadOp: 'load', storeOp: 'store' },
          ],
        },
        pass => {
          for (const draw of overlays) {
            if (!draw.scissor[2] || !draw.scissor[3]) continue
            pass.setPipeline(draw.pipeline)
            pass.setScissorRect(...draw.scissor)
            pass.setBindGroup(0, draw.group)
            pass.draw(3)
            this.passes.draws++
          }
        },
        'backdrop-overlay',
      )
    }
  }
  /** Encode this surface's passes up to its result; false when it cannot draw now. */
  encodeResult(encoder: GPUCommandEncoder, x: number) {
    if (!this.setup || this.lost || this.suspended || this.covered) return false
    if (passLedgerEnabled()) setLedgerSurface(this.setup.spec.id)
    this.prepareStorage()
    this.lastX = x
    const setup = this.setup
    const { spec, appearance, resolution } = setup
    const targets = this.targets
    const sampleRect = this.sampleRectangle()
    this.presentRect = this.presentedRectangle(sampleRect)
    // Result space = layer space shifted by an integer pixel origin, so every kernel
    // rasterizes at the same pixel centres (and sub-pixel phase) as in layer space.
    const local = this.localResult
    const originX = (spec.frameX - spec.sampleInsetX) * resolution
    const originY = (spec.frameY - spec.sampleInsetY) * resolution
    const resultX = local ? Math.floor(originX) : 0
    const resultY = local ? Math.floor(originY) : 0
    this.resultOrigin = [resultX, resultY]
    const layout: ResultLayout = {
      spec,
      appearance,
      resolution,
      width: setup.width,
      height: setup.height,
      sampleWidth: spec.sampleWidth,
      sampleHeight: spec.sampleHeight,
      local,
      resultSampleX: originX - resultX,
      resultSampleY: originY - resultY,
      result: targets.result,
    }
    const background = pageBackground(appearance)
    const backdrop = Backdrop.for(this.owner)
    const backdropRect = this.backdropRect()
    const backdropKey = backdrop.installed
      ? backdrop.keyFor(
          backdropRect,
          setup.contentLayer,
          setup.spec.backdropExclusions,
          this.belowScrollEdges,
          !!setup.spec.backdropMenuOverlay,
          this.navigation,
        )
      : ''
    this.lastBackdropKey = backdropKey
    const tail = this.drawsDirect()
      ? 'kernel'
      : this.encodingSingle && this.presentsMaterial(layout)
        ? 'material'
        : 'result'
    let setupKey = this.setupKeyCache.get(setup)
    if (setupKey === undefined) {
      setupKey = JSON.stringify(setup)
      this.setupKeyCache.set(setup, setupKey)
    }
    const imageKey = this.imageLeases.map(lease => lease.key).join('|')
    const navKey = this.navigation ? JSON.stringify(this.navigation) : ''
    const resultKey = `${imageKey}#${setupKey}#${this.scrollY}#${navKey}#${x}#${this.lensDebug}#${backdropKey}#${tail}`
    if (this.timing || !this.graph.matches(targets.result, resultKey)) {
      this.directMaterial = undefined
      this.menuInResult = false
      this.materialTail = undefined
      const liftAtRest = setup.liftOverlay && !(setup.lift && setup.lift.amount > 0)
      if (liftAtRest || spec.restHidden || (spec.opacity === 0 && !spec.prewarmTransparent)) {
        // A result that stays empty keeps its revision: its canvas already shows nothing, so a
        // resting lift overlay is not presented again in every frame its backdrop scrolls.
        if (!this.resultEmpty) {
          this.passes.clear(encoder, targets.result)
          this.resultRevision++
        }
        this.resultEmpty = true
        if (lagTraceEnabled()) traceResult(targets.result.texture, null)
        this.graph.unpublish(targets.result)
      } else {
        this.resultEmpty = false
        this.encodeVisibleResult(
          {
            encoder,
            x,
            layout,
            sampleRect,
            backdrop,
            backdropRect,
            backdropKey,
            background,
          },
          tail,
          resultKey,
        )
        this.resultRevision++
      }
      this.graph.mark(targets.result, resultKey)
    }
    return true
  }
  /** Outside a surface's sample rectangle its result is exactly transparent (every pass clears,
   * then writes only inside its output frame), so only that rectangle needs shading. A menu's
   * material frame is its padded pyramid extent. Device px on the layer. */
  private sampleRectangle() {
    const { spec, resolution } = this.setup!
    const left = (spec.frameX - spec.sampleInsetX) * resolution
    const top = (spec.frameY - spec.sampleInsetY) * resolution
    const fieldBounds = morphFieldSampleBounds(spec)
    if (fieldBounds) {
      const [fieldX, fieldY, fieldWidth, fieldHeight] = fieldBounds
      return [
        left + fieldX * resolution,
        top + fieldY * resolution,
        fieldWidth * resolution,
        fieldHeight * resolution,
      ] as const
    }
    const pyramid = this.targets.pyramid
    return spec.materialProfile === 'menu'
      ? ([left, top, pyramid.width / 0.25, pyramid.height / 0.25] as const)
      : ([left, top, spec.sampleWidth * resolution, spec.sampleHeight * resolution] as const)
  }
  /** The sample rectangle in sample space (points): the field's bounds for a field. */
  private sampleSpaceRectangle(): SampleRect {
    const { spec } = this.setup!
    return (
      (morphFieldSampleBounds(spec) as SampleRect | undefined) ?? [
        0,
        0,
        spec.sampleWidth,
        spec.sampleHeight,
      ]
    )
  }
  /** What the canvas present covers (device px on the layer): where the result can hold pixels
   * (outputBounds.ts), or the whole sample rectangle while a lift's lens can draw anywhere in it. */
  private presentedRectangle(sampleRect: readonly number[]) {
    const { spec, appearance, resolution, lift } = this.setup!
    if (spec.materialProfile === 'menu' || lift) return sampleRect
    const bounds = resultBounds(spec, appearance, resolution, this.sampleSpaceRectangle())
    if (!bounds) return sampleRect
    return sampleRectPixels(bounds, resolution, [
      (spec.frameX - spec.sampleInsetX) * resolution,
      (spec.frameY - spec.sampleInsetY) * resolution,
    ])
  }
  /** The whole layer, placed relative to this surface's sample rectangle (device px). */
  private layerPresentOrigin(layout: ResultLayout) {
    const { spec, resolution } = layout
    return [
      -(spec.frameX - spec.sampleInsetX) * resolution,
      -(spec.frameY - spec.sampleInsetY) * resolution,
      layout.width * resolution,
      layout.height * resolution,
    ]
  }
  /** Whether this surface can sample a single static captured backdrop plane directly (using the
   * plane's cached area-mip pyramid for bar surfaces or its raw texture for clear glass), skipping
   * per-frame backdrop composition and mip generation during scrolling and lens drags. */
  private directStaticPlane(
    frame: ResultFrame,
    kind: 'bar' | 'clear',
  ): { plane: BackdropPlane; offsetX: number; offsetY: number } | undefined {
    const setup = this.setup!
    if (
      this.timing ||
      lagTraceEnabled() ||
      this.navigation ||
      frame.x !== 0 ||
      setup.navigationAtlas ||
      !frame.backdrop.installed
    )
      return undefined
    if (
      this.liveViewport &&
      (Math.abs(this.liveViewport.scaleX - 1) > 1e-4 ||
        Math.abs(this.liveViewport.scaleY - 1) > 1e-4)
    )
      return undefined
    const { spec, appearance, resolution, sampleWidth, sampleHeight } = frame.layout
    const rect = frame.backdropRect
    const edges = this.belowScrollEdges
      ? []
      : edgesUnderSurface(frame.backdrop.edgesUnder(rect, this.navigation), spec.materialProfile)
    if (edges.length > 0) return undefined
    const under = frame.backdrop.under(rect, spec.backdropExclusions, !!spec.backdropMenuOverlay)
    if (under.length !== 1) return undefined
    const { plane, clip } = under[0]!
    const layer = plane.layer
    if (layer.menuOverlay || layer.resolution !== resolution) return undefined
    // Bar surfaces sample coarse pyramid levels across the plane; a partially captured banded
    // plane has transparent gaps outside its captured bands that would darken those coarse mips.
    if (
      kind === 'bar' &&
      layer.rows &&
      !bandsCover(layer.rows, [{ top: 0, bottom: layer.height }], resolution)
    )
      return undefined
    const bounds =
      kind === 'bar'
        ? (barMaterialBounds(spec, appearance, resolution, [0, 0, sampleWidth, sampleHeight]) ?? [
            0,
            0,
            sampleWidth,
            sampleHeight,
          ])
        : (morphFieldSampleBounds(spec) ?? [0, 0, sampleWidth, sampleHeight])
    const margin = kind === 'bar' ? 32 : 24
    const readLeft = rect[0] + bounds[0] - margin
    const readTop = rect[1] + bounds[1] - margin
    const readRight = rect[0] + bounds[0] + bounds[2] + margin
    const readBottom = rect[1] + bounds[1] + bounds[3] + margin
    const missing = uncoveredSourceRows(
      [readLeft, readTop, readRight - readLeft, readBottom - readTop],
      layer,
      layer.id === setup.contentLayer ? setup.navigationCoverage : undefined,
    )
    if (missing) return undefined
    if (clip[1] > readTop || clip[1] + clip[3] < readBottom) return undefined
    const originX = layer.origin.x - layer.scroll.x
    const originY = layer.origin.y - layer.scroll.y
    const planeX0 = readLeft - originX
    const planeX1 = readRight - originX
    const planeY0 = readTop - originY
    const planeY1 = readBottom - originY
    const fillEdges = backdropFillEdges(layer)
    if (planeY0 < 0 && (fillEdges & 1) !== 0) return undefined
    if (planeY1 > layer.height && (fillEdges & 2) !== 0) return undefined
    if (kind === 'clear') {
      if (clip[0] > readLeft || clip[0] + clip[2] < readRight) return undefined
      if (planeX0 < 0 || planeX1 > layer.width || planeY0 < 0 || planeY1 > layer.height)
        return undefined
    } else {
      const sameBackground =
        layer.fill.length >= 3 &&
        Math.abs(layer.fill[0]! - frame.background[0]!) < 1e-3 &&
        Math.abs(layer.fill[1]! - frame.background[1]!) < 1e-3 &&
        Math.abs(layer.fill[2]! - frame.background[2]!) < 1e-3
      const clampedLeft = Math.max(originX, readLeft)
      const clampedRight = Math.min(originX + layer.width, readRight)
      if (clip[0] > clampedLeft || clip[0] + clip[2] < clampedRight) return undefined
      if (
        (planeX0 < 0 || planeX1 > layer.width) &&
        !(planeX0 >= -40 && planeX1 <= layer.width + 40 && sameBackground)
      )
        return undefined
    }
    return { plane, offsetX: rect[0] - originX, offsetY: rect[1] - originY }
  }

  /** The backdrop capture, the material (or presentation treatment), the tab selection and the
   * lift, each re-encoded only when its inputs changed. */
  private encodeVisibleResult(
    frame: ResultFrame,
    tail: 'kernel' | 'material' | 'result',
    resultKey: string,
  ) {
    const { encoder, x, layout, backdropKey } = frame
    const { spec, appearance } = layout
    const setup = this.setup!
    const targets = this.targets
    const scale = spec.materialProfile === 'menu' ? 0.25 : 0.5
    // A lift overlay's pre-lift result equals the bar's own result (same sources, spec,
    // scroll and pose); reuse the bar's published result and composed scratch instead
    // of re-encoding the same material, selection blur and pill passes every frame.
    const baseKey = JSON.stringify([
      this.imageLeases.map(lease => lease.key),
      { ...setup, lift: undefined, liftOverlay: undefined },
      this.scrollY,
      this.navigation,
      x,
      this.lensDebug,
      layout.local,
      targets.result.width,
      targets.result.height,
      backdropKey,
    ])
    const published =
      !this.timing && setup.liftOverlay && setup.lift
        ? this.graph.publishedResult(baseKey)
        : undefined
    const baseResult =
      published &&
      published !== targets.result &&
      (!spec.tabSelection || this.graph.matches(targets.composed, baseKey))
        ? published
        : targets.result
    const canBarDirectPlane =
      baseResult === targets.result &&
      usesBarKernel(spec) &&
      !spec.treatment &&
      !setup.lift &&
      !setup.liftOverlay &&
      (tail === 'kernel' || !spec.tabSelection) &&
      !this.graph.publishedReadWithin(LIFT_OVERLAY_HOLD_MS) &&
      (spec.tabSelection?.lensMix ?? 0) === 0
    const barDirect = canBarDirectPlane ? this.directStaticPlane(frame, 'bar') : undefined
    const canClearDirectPlane =
      baseResult === targets.result &&
      spec.variant === 'clear' &&
      !spec.treatment &&
      !spec.tabSelection &&
      !setup.lift &&
      !setup.liftOverlay
    const clearDirect = canClearDirectPlane ? this.directStaticPlane(frame, 'clear') : undefined
    let material: Values
    let directTextures: { uTexture: Target } | undefined
    let directInputKeys: (readonly [Target, string])[] | undefined
    let directSourceDraw: PassDraw | undefined
    let clearSource: ClearDirectSource | undefined
    if (barDirect) {
      const { source, pyramid, content } = frame.backdrop.areaPyramid(
        barDirect.plane,
        encoder,
        this.passes,
        this.device,
      )
      material = materialUniforms(layout, setup, pyramid, 0.5)
      material.__uvOffset = [
        (barDirect.offsetX * layout.resolution * 0.5) / pyramid.width,
        (barDirect.offsetY * layout.resolution * 0.5) / pyramid.height,
      ]
      material.uInputClamp = pyramidClamp(pyramid, content)
      directTextures = { uTexture: pyramid }
      directInputKeys = [[pyramid, barDirect.plane.layer.key]]
      if (
        spec.tabSelection &&
        spec.tabSelection.materialMix * (spec.tabSelection.restMix ?? 1) > 0
      ) {
        const res = layout.resolution
        const group = bindGroup(this.device, bindGroupLayoutOf(this.presentPipeline), [
          this.passes.uniform(
            new Float32Array([
              -barDirect.offsetX * res,
              -barDirect.offsetY * res,
              source.width,
              source.height,
              1,
              0,
              0,
              0,
              0,
              0,
              0,
              0,
            ]),
          ),
          this.passes.sampler,
          viewOf(source.texture),
        ])
        directSourceDraw = { pipeline: this.presentPipeline, group, vertices: 3 }
      }
    } else if (clearDirect) {
      const source = frame.backdrop.texture(clearDirect.plane)
      material = materialUniforms(layout, setup, targets.pyramid, scale)
      clearSource = {
        target: source,
        uvScale: [
          (layout.sampleWidth * layout.resolution) / source.width,
          (layout.sampleHeight * layout.resolution) / source.height,
        ],
        uvOffset: [
          (clearDirect.offsetX * layout.resolution) / source.width,
          (clearDirect.offsetY * layout.resolution) / source.height,
        ],
        logicalWidth: source.width / layout.resolution,
        logicalHeight: source.height / layout.resolution,
      }
    } else {
      this.encodeCapture(frame, scale)
      material = materialUniforms(layout, setup, targets.pyramid, scale)
      // The bar pyramid's storage runs past its content (areaMips.ts): reads stop at the content.
      if (usesAreaMips(spec))
        material.uInputClamp = pyramidClamp(targets.pyramid, [
          pyramidContent(layout.sampleWidth * layout.resolution * scale),
          pyramidContent(layout.sampleHeight * layout.resolution * scale),
        ])
    }
    if (spec.treatment === 'contextMenu') material.uMaterialShadowResponse = [1, 0, 0, 0]
    if (baseResult === targets.result && tail === 'kernel')
      this.directMaterial = this.encodeDirectInputs(
        encoder,
        layout,
        material,
        frame.sampleRect,
        baseKey,
        directTextures,
        directInputKeys,
        directSourceDraw,
      )
    else if (baseResult === targets.result && tail === 'material') {
      encodeMaterial(
        encoder,
        this.passes,
        targets,
        layout,
        material,
        directTextures,
        clearSource,
        this.sheetCapture,
      )
      // The material target holds this result until another surface writes that scratch.
      this.graph.mark(targets.material, resultKey)
      this.materialTail = {
        layout,
        key: resultKey,
        scissor: intersectRects(snapRect(this.resultPresentScissor(layout, frame.sampleRect)), [
          0,
          0,
          targets.result.width,
          targets.result.height,
        ]),
      }
    } else if (baseResult === targets.result) {
      // Ordinary menus already rasterize in result coordinates. Redirect only this
      // draw, never the leased scratch or a later tint, ink, shadow or lift pass.
      const menuInResult =
        spec.materialProfile === 'menu' &&
        spec.variant !== 'clear' &&
        !spec.treatment &&
        !spec.ink &&
        !spec.tabSelection &&
        !encodesTint(spec) &&
        !drawsMemberHighlight(spec) &&
        !setup.lift &&
        !setup.liftOverlay &&
        !this.timing &&
        !this.lensDebug &&
        !resultPathForced() &&
        targets.material.width === targets.result.width &&
        targets.material.height === targets.result.height
      encodeMaterial(
        encoder,
        this.passes,
        menuInResult ? { ...targets, material: targets.result } : targets,
        layout,
        material,
        directTextures,
        clearSource,
        this.sheetCapture,
      )
      this.menuInResult = menuInResult
      if (!menuInResult) this.encodeResultPresent(encoder, layout, frame.sampleRect)
      if (spec.tabSelection)
        encodeTabSelection(encoder, this.passes, targets, this.graph, layout, baseKey, !!setup.lift)
    }
    const lift = setup.lift
    // Only a result that is exactly the base (no lift drawn into it) may be shared; a material
    // drawn straight into its canvas leaves no result to share.
    if (baseResult === targets.result && !lift && tail === 'result')
      this.graph.publish(baseKey, targets.result)
    else if (baseResult === targets.result) this.graph.unpublish(targets.result)
    const lensAmount = liftVisibleAmount(lift, appearance)
    if (lift && !spec.tabSelection && lift.source === 'composed') {
      this.graph.mark(targets.composed, 'lift-composed')
      this.passes.copy(encoder, viewOf(targets.source.texture), viewOf(targets.composed.texture))
      this.custom(
        encoder,
        this.presentPipeline,
        viewOf(targets.composed.texture),
        this.layerPresentOrigin(layout),
        [targets.material],
        true,
      )
    }
    if (lift && lensAmount > 0) this.encodeLift(encoder, layout, lift, lensAmount, baseResult)
    if (setup.liftOverlay && !(lift && lensAmount > 0)) {
      this.passes.clear(encoder, targets.result)
      this.resultEmpty = true
    }
    if (lagTraceEnabled())
      traceResult(targets.result.texture, this.resultEmpty ? null : targets.source.texture)
  }
  /** Region backdrop and preview use source or glyphs directly (contextComposite).
   * Keep the base dimensions for material uniforms, but never build an unread chain.
   * A contextMenu still runs the menu shader and needs its complete pyramid. */
  private pyramidLevels(spec: SurfaceRenderSpec, resolution: number): number | true {
    if (!this.regionPresenter) return true
    switch (spec.treatment) {
      case 'contextBackdrop':
      case 'contextPreview':
        return 0
      case 'sheet':
      case 'alert':
      case 'confirmation':
        return 1 + Math.ceil(presentationMip(resolution))
      default:
        return true
    }
  }

  /** The composited backdrop under the surface (source target) and its blur pyramid, re-encoded
   * only when the capture, pose, scroll or backdrop under it changed. */
  private encodeCapture(frame: ResultFrame, scale: number) {
    const { encoder, x, layout, backdrop, backdropRect, backdropKey, background } = frame
    const { spec, appearance, resolution, sampleWidth, sampleHeight } = layout
    const setup = this.setup!
    const targets = this.targets
    const passes = this.passes
    const captureKey = JSON.stringify([
      this.imageLeases.slice(0, 2).map(lease => lease.key),
      setup.sourceWidth,
      setup.sourceOrigin,
      appearance,
      resolution,
      layout.width,
      sampleWidth,
      sampleHeight,
      spec.frameX - spec.sampleInsetX,
      spec.frameY - spec.sampleInsetY,
      spec.materialProfile,
      spec.treatment,
      usesAreaMips(spec),
      this.scrollY,
      this.navigation,
      x,
      setup.navigationAtlas,
      backdropKey,
    ])
    const needsPyramid =
      (spec.variant !== 'clear' || !!spec.treatment) && this.pyramidLevels(spec, resolution) !== 0
    const captured =
      !this.timing &&
      this.graph.matches(targets.source, captureKey) &&
      (!needsPyramid || this.graph.matches(targets.pyramid, captureKey))
    // Only this raster may reuse its own diffusion, and only while its capture
    // still matches. Rebuilding either input (even at the same key) starts afresh.
    if (spec.treatment !== 'sheet' || this.timing) this.sheetCapture = undefined
    else if (!captured || this.captureKey !== captureKey || !this.sheetCapture)
      this.sheetCapture = {}
    this.captureKey = captureKey
    if (captured) return
    if (lagTraceEnabled()) traceCapture(targets.source.texture)
    const composite = compositeUniforms(
      setup,
      this.navigation,
      this.scrollY,
      x,
      background,
      targets.front.height,
      targets.rear.height,
    )
    if (backdrop.installed)
      this.composeBackdrop(encoder, backdrop, backdropRect, composite, background)
    else {
      if (lagTraceEnabled())
        traceSourcePlane(
          targets.source.texture,
          {
            raster: this.resultOwner,
            region: spec.id,
            plane: setup.contentLayer ?? 'own-capture',
            key: setup.sourceKey ?? 'own-capture',
          },
          new Float32Array(composite),
          [0, 0, targets.source.width, targets.source.height],
          { viewport: JSON.stringify(backdropRect), scrollY: this.scrollY },
        )
      this.custom(encoder, this.compositePipeline, viewOf(targets.source.texture), composite, [
        targets.front,
        targets.rear,
      ])
    }
    if (spec.treatment === 'contextMenu') {
      const fit = contextBackdropFit[appearance]
      passes.kernel(
        encoder,
        'contextComposite',
        targets.composed,
        {
          uResolution: [sampleWidth, sampleHeight],
          uShape: [sampleWidth / 2, sampleHeight / 2, sampleWidth / 2, sampleHeight / 2],
          uRadius: 0,
          uFilter: [0, fit.gain, fit.bias, 0],
          uAxis: [0, 0],
          uShadow: [0, 0, 0],
        },
        { uTexture: targets.source },
      )
      passes.copy(encoder, viewOf(targets.composed.texture), viewOf(targets.source.texture))
    }
    if (needsPyramid) {
      const pyramidViewport = [
        0,
        0,
        sampleWidth * resolution * scale,
        sampleHeight * resolution * scale,
      ]
      if (usesAreaMips(spec)) {
        // The bar's wide diffusion reads coarse levels: they must weigh the backdrop evenly and
        // must not follow the surface's size (areaMips.ts).
        const levelZero = areaMipLevels(targets.pyramid)[0].view
        passes.copy(
          encoder,
          viewOf(targets.source.texture),
          levelZero,
          'rgba8unorm',
          false,
          false,
          pyramidViewport,
        )
        encodeAreaMips(
          encoder,
          this.device,
          targets.pyramid,
          [pyramidContent(pyramidViewport[2]), pyramidContent(pyramidViewport[3])],
          values => passes.uniform(values),
        )
      } else passes.pyramid(encoder, targets.source, targets.pyramid, pyramidViewport)
      this.graph.mark(targets.pyramid, captureKey)
    }
    this.graph.mark(targets.source, captureKey)
  }
  /** The material into the result: a menu copies its padded material; any other surface presents
   * it inside its sample rectangle (the present shader is zero outside it, which the clear wrote). */
  private encodeResultPresent(
    encoder: GPUCommandEncoder,
    layout: ResultLayout,
    sampleRect: readonly number[],
  ) {
    const { spec, resolution, sampleWidth, sampleHeight, resultSampleX, resultSampleY } = layout
    const targets = this.targets
    if (spec.materialProfile === 'menu') {
      this.passes.copy(encoder, viewOf(targets.material.texture), viewOf(targets.result.texture))
      return
    }
    this.custom(
      encoder,
      this.presentPipeline,
      viewOf(targets.result.texture),
      [resultSampleX, resultSampleY, sampleWidth * resolution, sampleHeight * resolution],
      [targets.material],
      false,
      this.resultPresentScissor(layout, sampleRect),
      [targets.result.width, targets.result.height],
    )
  }
  /** Where the copy of the material into the result writes (result pixels). */
  private resultPresentScissor(layout: ResultLayout, sampleRect: readonly number[]) {
    const { spec, resolution, sampleWidth, sampleHeight, resultSampleX, resultSampleY } = layout
    const sample = [
      resultSampleX,
      resultSampleY,
      sampleWidth * resolution,
      sampleHeight * resolution,
    ]
    const whole =
      layout.local && spec.shape?.members?.length
        ? [
            sampleRect[0] - this.resultOrigin[0],
            sampleRect[1] - this.resultOrigin[1],
            sampleRect[2],
            sampleRect[3],
          ]
        : layout.local
          ? sample
          : sampleRect
    // The bar kernel's material is copied only where it can be non-zero (outputBounds.ts).
    const presented = presentedMaterialBounds(
      spec,
      layout.appearance,
      resolution,
      this.sampleSpaceRectangle(),
    )
    return presented ? sampleRectPixels(presented, resolution, resultSampleOrigin(layout)) : whole
  }

  /** The material that draws straight into the canvas when it is next presented, if any
   * (see DirectMaterial). Cleared whenever the result is encoded or resolved instead. */
  private directMaterial?: DirectMaterial
  /** What the last backdrop capture encoded or kept (the source and pyramid's FrameGraph key). */
  private captureKey = ''
  private sheetCapture?: object
  /** Whether the direct material's inputs still hold what it was encoded from. Another surface
   * of the same region (its lift overlay) captures the same backdrop into them; anything else
   * means the material must be encoded again before it is drawn. */
  private directInputsHeld() {
    const direct = this.directMaterial
    return !direct || direct.inputs.every(([target, key]) => this.graph.matches(target, key))
  }
  /** The material placed on the canvas straight from the material target, if any (MaterialTail). */
  private materialTail?: MaterialTail

  /** Whether this frame's material may draw straight into the canvas: a bar surface whose result
   * would hold nothing but its material (with its tint, opacity and occluder, or its resting tab
   * selection pill when unoccluded at full opacity), texel for texel, with no lift overlay reading
   * the result. */
  private drawsDirect() {
    const setup = this.setup!
    const { spec } = setup
    if (this.timing || this.lensDebug || setup.lift || setup.liftOverlay) return false
    if (resultPathForced()) return false
    if (!usesBarKernel(spec) || spec.treatment || spec.ink || drawsMemberHighlight(spec))
      return false
    if ((spec.tabSelection?.lensMix ?? 0) > 0) return false
    const hasPill =
      !!spec.tabSelection && spec.tabSelection.materialMix * (spec.tabSelection.restMix ?? 1) > 0
    if (hasPill && (this.presentAlpha() !== 1 || this.presentOccluder()[3] > 0)) return false
    // A lift overlay reuses its surface's published result while it is lifted.
    if (this.graph.publishedReadWithin(LIFT_OVERLAY_HOLD_MS)) return false
    // Exact kernels evaluate at float pixel frames, so fractional positions draw directly
    // whenever the surface is unscaled (1:1 device pixels on its canvas).
    const [, , width, height] = this.presentOrigin()
    const result = this.targets.result
    return Math.abs(width - result.width) < 1e-4 && Math.abs(height - result.height) < 1e-4
  }

  /** Whether this frame's material target may be placed straight onto the surface's own canvas
   * (MaterialTail): its result would hold nothing but the material's copy, presented at full
   * opacity and texel for texel, with no lift overlay reading the result. */
  private presentsMaterial(layout: ResultLayout) {
    const setup = this.setup!
    const { spec } = setup
    if (this.timing || this.lensDebug || setup.lift || setup.liftOverlay) return false
    if (resultPathForced()) return false
    if (spec.materialProfile === 'menu' || spec.tabSelection) return false
    if (this.presentAlpha() !== 1 || this.presentOccluder()[3] > 0) return false
    if (this.graph.publishedReadWithin(LIFT_OVERLAY_HOLD_MS)) return false
    const [x, y, width, height] = this.presentOrigin()
    return (
      wholePixel(x) &&
      wholePixel(y) &&
      Math.abs(width - layout.result.width) < 1e-4 &&
      Math.abs(height - layout.result.height) < 1e-4
    )
  }

  /** The direct path's encode: keeps the bar kernel ready to draw straight into the canvas pass
   * and, for a tab bar with a visible resting pill, encodes the pill's blurred scratch (sharing
   * the static plane's source when available) and returns the pill draw for the same canvas pass. */
  private encodeDirectInputs(
    encoder: GPUCommandEncoder,
    layout: ResultLayout,
    material: Values,
    sampleRect: readonly number[],
    baseKey: string,
    directTextures?: { uTexture: Target },
    directInputKeys?: (readonly [Target, string])[],
    directSourceDraw?: PassDraw,
  ): DirectMaterial {
    const { resolution, sampleWidth, sampleHeight } = layout
    const targets = this.targets
    const [x, y] = resultSampleOrigin(layout)
    const width = sampleWidth * resolution
    const height = sampleHeight * resolution
    const scissor = materialScissor(layout)
    // The bar pass's scissor (in the material target) and the copy into the result's scissor,
    // both moved into result pixels, inside the material's frame and the result.
    const frame = [x, y, width, height] as const
    const inResult = scissor && [scissor[0] + x, scissor[1] + y, scissor[2], scissor[3]]
    const presented = this.resultPresentScissor(layout, sampleRect)
    const bounds = [0, 0, targets.result.width, targets.result.height]
    const textures = directTextures ?? { uTexture: targets.pyramid }
    // The bar kernel's rounded variant draws the tint pass too, when the surface encodes one.
    material = { ...material, __roundedTint: barTint(layout.spec) }
    const hasPill =
      !!layout.spec.tabSelection &&
      layout.spec.tabSelection.materialMix * (layout.spec.tabSelection.restMix ?? 1) > 0
    const selection = hasPill
      ? encodeTabSelection(
          encoder,
          this.passes,
          targets,
          this.graph,
          layout,
          baseKey,
          false,
          { values: material, textures, scissor },
          directSourceDraw,
        )
      : undefined
    const pill = selection?.pill
    const clipped = [inResult, presented, bounds].reduce(
      (rect, next) => intersectRects(rect, snapRect(next)),
      snapRect(frame),
    )
    // Snapped outward to whole pixels, two parts can share a column: those are merged again. The
    // canvas draw still moves each part by the fractional present origin and rounds its scissor
    // outward, so two parts that touch can both draw one column; the kernel's output is exactly
    // zero there (outside every member's support), so blending it twice changes nothing.
    const parts = disjointRects(
      (materialScissorParts(layout) ?? []).flatMap(part => {
        const rect = intersectRects(
          snapRect([part[0]! + x, part[1]! + y, part[2]!, part[3]!]),
          clipped,
        )
        return rect && rect[2]! > 0 && rect[3]! > 0 ? [rect] : []
      }),
    )
    const inputs: (readonly [Target, string])[] = directInputKeys
      ? [...directInputKeys]
      : [[targets.pyramid, this.captureKey]]
    if (selection) inputs.push([targets.composed, selection.composedKey])
    return {
      layout,
      material,
      textures,
      sampleRect,
      frame,
      scissor: clipped,
      ...(parts.length > 1 ? { parts } : {}),
      pill: pill && { ...pill, scissor: intersectRects(snapRect(pill.scissor), bounds) },
      inputs,
    }
  }

  /** The direct material's draws for a canvas pass: the bar kernel, then the pill if present,
   * with their frames moved by `shift` (result to canvas) and clipped to `clip` (canvas px). */
  private directDraws(
    direct: DirectMaterial,
    shift: readonly [number, number],
    canvas: readonly [number, number],
    clip: readonly number[] | undefined,
    uniform: readonly number[] = this.presentUniform(),
  ): PassDraw[] {
    const { frame } = direct
    const moved = (rect: readonly number[]) => [
      rect[0] + shift[0],
      rect[1] + shift[1],
      rect[2],
      rect[3],
    ]
    // The bar kernel keeps its result-path pixel frame and the quad pairing of the target it drew
    // into there (exactKernels.ts), moved onto the canvas.
    const textures = direct.textures
    if (passLedgerEnabled())
      recordDirectOrigin(direct.layout.spec.id, frame[0] + shift[0], frame[1] + shift[1])
    const movedFrame = moved(frame)
    const bar = {
      ...direct.material,
      __outputFrame: movedFrame,
      __outputTexture: [canvas[0], canvas[1], 1, 1],
      __pixelFrame: movedFrame,
      __quadOrigin: [Math.floor(movedFrame[0]), Math.floor(movedFrame[1])],
      __occluderParams: [1 - uniform[4]!, uniform[5]!, 0, 0],
      __occluderShape: [uniform[8]!, uniform[9]!, uniform[10]!, uniform[11]!],
    }
    const kernel = this.passes.kernelDraw('bar', bar, textures, true, true, canvas)
    const draws: PassDraw[] = direct.parts
      ? direct.parts.map(part => ({ ...kernel, scissor: intersectRects(moved(part), clip) }))
      : [{ ...kernel, scissor: intersectRects(direct.scissor && moved(direct.scissor), clip) }]
    const pill = direct.pill
    if (pill) {
      const movedPill = moved(pill.values.__pixelFrame as readonly number[])
      const values = {
        ...pill.values,
        __outputFrame: movedPill,
        __outputTexture: [canvas[0], canvas[1], 1, 1],
        __pixelFrame: movedPill,
        __quadOrigin: [Math.floor(shift[0]), Math.floor(shift[1])],
      }
      draws.push({
        ...this.passes.kernelDraw('pill', values, pill.textures, true, false, canvas),
        scissor: intersectRects(pill.scissor && moved(pill.scissor), clip),
      })
    }
    return draws
  }

  /** Encode the direct material into the result after all: the material target, the copy into
   * the result and the pill, as the result path would have. For a canvas the surface is not at the
   * bottom of, a rescaled present, or a diagnostic read of the result. */
  private resolveDirect(encoder: GPUCommandEncoder) {
    const direct = this.directMaterial
    if (!direct) return
    this.directMaterial = undefined
    encodeMaterial(
      encoder,
      this.passes,
      this.targets,
      direct.layout,
      direct.material,
      direct.textures,
    )
    this.encodeResultPresent(encoder, direct.layout, direct.sampleRect)
    if (direct.pill)
      this.passes.kernel(
        encoder,
        'pill',
        this.targets.result,
        direct.pill.values,
        direct.pill.textures,
        true,
        direct.pill.scissor,
      )
  }
  /** A pressed control's lift: with fitted optics, the shared-lift lens over the unchanged
   * result underneath (optionally diffused); without, the plain lens kernel. */
  private encodeLift(
    encoder: GPUCommandEncoder,
    layout: ResultLayout,
    lift: NonNullable<RasterSetup['lift']>,
    lensAmount: number,
    baseResult: Target,
  ) {
    const { spec, appearance, resolution, sampleWidth, sampleHeight } = layout
    const targets = this.targets
    const passes = this.passes
    const capsule = lift.capsule ?? spec.tabSelection?.capsule ?? spec.shape.first
    if (!lift.optics) {
      passes.kernel(
        encoder,
        'lens',
        targets.result,
        lensLiftUniforms(layout, lift, capsule, targets.source),
        {
          uTexture: targets.source,
          uClearSource: lift.source === 'transmissive' ? targets.source : targets.composed,
          uGlyphSource: targets.glyphs,
        },
        true,
      )
      return
    }
    // Capture the unchanged reference result underneath the moving aperture. One
    // foreground image is composited by sharedLift, never a faded duplicate.
    passes.copy(encoder, viewOf(targets.source.texture), viewOf(targets.liftRest.texture))
    this.custom(
      encoder,
      this.presentPipeline,
      viewOf(targets.liftRest.texture),
      layout.local
        ? [
            -layout.resultSampleX,
            -layout.resultSampleY,
            targets.result.width,
            targets.result.height,
          ]
        : this.layerPresentOrigin(layout),
      [baseResult],
      true,
    )
    if (this.setup!.liftOverlay) passes.clear(encoder, targets.result)
    const optics = lift.optics
    const lighting = liftLighting(lift, spec, appearance)
    const clocks = liftLightingClocks(lift, optics, appearance)
    let lensSource = lift.source === 'transmissive' ? targets.source : targets.composed
    if (lighting.diffusionSigmaPt > 0 && clocks[0] > 0) {
      const sigma = lighting.diffusionSigmaPt * clocks[0] * resolution * 0.25
      passes.kernel(
        encoder,
        'lensDiffusion',
        targets.horizontal,
        { uSigma: sigma, uStep: [1 / (sampleWidth * resolution * 0.25), 0] },
        { uTexture: lensSource },
      )
      passes.kernel(
        encoder,
        'lensDiffusion',
        targets.vertical,
        { uSigma: sigma, uStep: [0, 1 / (sampleHeight * resolution * 0.25)] },
        { uTexture: targets.horizontal },
      )
      lensSource = targets.vertical
    }
    // Scope ink already went through the bar's growth and opacity
    // transforms in baseResult. Refract that exact image, with no second
    // glyph pass. The horizontal blur scratch is dead after composition.
    let glyphSource = targets.glyphs
    if (lift.profile === 'scope') {
      lensSource = targets.liftRest
      glyphSource = targets.horizontal
      passes.clear(encoder, glyphSource)
    }
    passes.kernel(
      encoder,
      'sharedLift',
      targets.result,
      sharedLiftUniforms(layout, lift, optics, capsule, this.lensDebug, lensAmount),
      { uRestSource: targets.liftRest, uClearSource: lensSource, uGlyphSource: glyphSource },
      true,
    )
  }
  async settled() {
    await glassTimedAsync('gpu-queue-complete', () => this.device.queue.onSubmittedWorkDone())
    await drainGPUErrors(this.device)
    if (this.owner.faults.length) throw Error(this.owner.faults.splice(0).join('\n'))
  }
  async stageSnapshot(
    stage: 'source' | 'pyramid' | 'material' | 'composed' | 'vertical',
    level: number,
  ) {
    // 'source' and 'composed' are the pre-12o names of the front source and result targets.
    // A suspended (hidden) or lost raster holds no targets: the diagnostic is a no-op.
    if (this.suspended || this.lost || !this.setup)
      return {
        width: 0,
        height: 0,
        pixels: new Uint8Array(0),
        unavailable: this.lost ? 'lost' : this.suspended ? 'suspended' : 'not-installed',
      }
    const name = stage === 'source' ? 'front' : stage === 'composed' ? 'result' : stage
    // A material drawn straight into the canvas wrote neither target, and one placed on it from
    // the material target did not write the result: encode them for the read.
    const tail = this.materialTail
    if (this.directMaterial && (name === 'result' || name === 'material')) {
      const encoder = this.device.createCommandEncoder()
      this.resolveDirect(encoder)
      submitCanvasCommands(this.device, encoder, encoder.finish())
    } else if (tail && name === 'result' && this.graph.matches(this.targets.material, tail.key)) {
      const encoder = this.device.createCommandEncoder()
      this.materialTail = undefined
      this.encodeResultPresent(encoder, tail.layout, this.sampleRectangle())
      submitCanvasCommands(this.device, encoder, encoder.finish())
    }
    const target = this.targets[name === 'material' && this.menuInResult ? 'result' : name]
    if (!target) throw Error(`Glass stage "${stage}" is not materialized on this raster`)
    const width = Math.max(1, target.width >> level)
    const height = Math.max(1, target.height >> level)
    const stride = Math.ceil((width * 4) / 256) * 256
    const buffer = gpuScope(this.device, 'readback allocation', () =>
      this.device.createBuffer({
        size: stride * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    )
    const encoder = this.device.createCommandEncoder()
    encoder.copyTextureToBuffer(
      { texture: target.texture, mipLevel: level },
      { buffer, bytesPerRow: stride },
      [width, height],
    )
    submitCanvasCommands(this.device, encoder, encoder.finish())
    await buffer.mapAsync(GPUMapMode.READ)
    const mapped = new Uint8Array(buffer.getMappedRange())
    const pixels = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++)
      pixels.set(mapped.subarray(y * stride, y * stride + width * 4), y * width * 4)
    buffer.unmap()
    buffer.destroy()
    return { width, height, pixels }
  }
  async snapshot() {
    const width = this.canvas.width
    const height = this.canvas.height
    const stride = Math.ceil((width * 4) / 256) * 256
    const buffer = gpuScope(this.device, 'readback allocation', () =>
      this.device.createBuffer({
        size: stride * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    )
    this.draw(this.lastX)
    const encoder = this.device.createCommandEncoder()
    encoder.copyTextureToBuffer(
      { texture: this.context.getCurrentTexture() },
      { buffer, bytesPerRow: stride },
      [width, height],
    )
    submitCanvasCommands(this.device, encoder, encoder.finish())
    await buffer.mapAsync(GPUMapMode.READ)
    const mapped = new Uint8Array(buffer.getMappedRange())
    const pixels = new Uint8Array(width * height * 4)
    // Match WebGL readPixels' bottom-up rows for the 12u pair method.
    for (let y = 0; y < height; y++)
      pixels.set(mapped.subarray(y * stride, y * stride + width * 4), (height - 1 - y) * width * 4)
    buffer.unmap()
    buffer.destroy()
    return { width, height, pixels }
  }
  /** What this surface currently presents (diagnostics and the menu-close regression check). */
  presentation() {
    const spec = this.setup?.spec
    const first = spec?.shape.first
    return spec
      ? {
          id: spec.id,
          restHidden: !!spec.restHidden,
          opacity: spec.opacity ?? 1,
          empty: this.resultEmpty,
          covered: this.covered,
          lift: this.setup?.lift?.amount ?? 0,
          centre: first
            ? [+(spec.frameX + first.centerX).toFixed(2), +(spec.frameY + first.centerY).toFixed(2)]
            : null,
          radius: first?.radius ?? null,
        }
      : null
  }
  report() {
    return {
      ...this.stats,
      appearance: this.setup?.appearance ?? null,
      gpuBackingBytes: this.graph.report().gpuBytes,
      sharedGraph: this.graph.report(),
      ...this.owner.report(),
      lost: this.lost,
      suspended: this.suspended,
      covered: this.covered,
    }
  }
}
