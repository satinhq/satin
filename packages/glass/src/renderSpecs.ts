// Render specs shared by the WebGPU renderer and GlassPresentation: surface
// shapes, per-surface specs and their CSS clip paths. Moved unchanged from the
// removed WebGL lens runtime (lens/runtime.ts, lens/directPresent.ts).
import type { GlassTint, PopoverArrow } from './regions.ts'
import type { MenuInkLayer } from './lens/menuField.ts'
import type { GlassRegionRegistry } from './regionRegistry.ts'
import type { MenuGestureFrame } from './menuGestureFrame.ts'
import type { ReferenceVariant } from './lens/referenceProfiles.ts'
import type { Appearance } from './lens/theme.ts'
import type { TabFrame } from './lens/tabMotion.ts'
import type { ScrollAnchorSummary } from './lens/scrollAnchoring.ts'
import { GLASS_OVERSCAN_X_PX, GLASS_OVERSCAN_Y_PX, type ScreenId } from './lens/geometry.ts'
import {
  stableTabSelection,
  tabSelectionCapsule,
  TAB_BAR_BLUR_SIGMA,
} from './lens/tabSelectionMaterial.ts'
import { LIQUID_ENVELOPES, sampleLiquidShape, type LiquidMotionMode } from './lens/liquidMotion.ts'
import type { MenuMotionFrame } from './lens/menuMotion.ts'

export type LensMode = 'reference-clear' | 'reference-regular'
export type SurfaceId = 'dock' | 'left' | 'right' | `region:${string}`

export type CapsuleShape = Readonly<{
  centerX: number
  centerY: number
  halfHeight: number
  halfWidth: number
  radius: number
  bottomRadius?: number
  /** Resting short side in points, preserved across interactive press growth so grouped
   * small controls do not cross the blur threshold while pressed. */
  restShortSide?: number
}>

export type SurfaceShape = Readonly<{
  blendRadius: number
  first: CapsuleShape
  members?: readonly CapsuleShape[]
  rimAlpha: number
  /** Inward source width of the rim highlight in CSS px. Frozen 7j/7l value is 0.75; only the menu asks for more. */
  rimBandCssPx?: number
  second?: CapsuleShape
  whiteMix: number
}>

export type TabSelectionShape = Readonly<{
  glyphCount?: number
  /** Production tab atlas: complete icons above complete labels, each in a full-size plane. */
  glyphLayers?: boolean
  /** The first and last glyph centres in frame points (default: the tab bar's dock layout). */
  glyphAnchors?: readonly [number, number]
  /** The lifted lens brightens the selected ink (default ink only; off for an author tint). */
  inkLift?: boolean
  lensMix?: number
  /** Resting-pill visibility while a separate lift overlay owns the selection. */
  restMix?: number
  blurSigmaCssPx: number
  capsule: CapsuleShape
  materialMix: number
}>

export type ReturningMenuTrigger = Readonly<{
  centerX: number
  centerY: number
  radius: number
  mix: number
}>

/** A sampled light field, independent of the renderer and of row selection.
 * Coordinates and radius are CSS pixels relative to the surface frame. */
export type GlassTouchLight = Readonly<{
  x: number
  y: number
  radius: number
  intensity: number
  colour: readonly [number, number, number]
}>

export type SurfaceRenderSpec = Readonly<{
  touchLight?: GlassTouchLight
  excludeRegionIds?: readonly string[]
  /** A resting menu trigger drawn by bar glass elsewhere: this surface presents nothing. */
  restHidden?: boolean
  /** Opacity of this surface on its layer (fades the bar trigger into the menu morph). */
  opacity?: number
  /** Glass drawn above this surface, in frame points: this surface presents nothing inside it.
   * The tab bar carries the bottom accessory's capsule while the accessory moves between its
   * rows. Native draws the accessory over the bar wherever the two overlap; Satin draws the
   * accessory in the page, below the bar's layer, so the bar leaves that capsule empty. */
  occluder?: CapsuleShape
  /** Prepare the material of a zero-opacity held pose before its visible timeline starts.
   * Presentation still multiplies by opacity; this only bypasses the empty-result shortcut. */
  prewarmTransparent?: boolean
  /** Menu kernel only: material between the bar recipe (0) and the menu recipe (1), replacing
   * the regular-trigger material regime (the kernel draws the recipe material alone). */
  recipeMix?: number
  /** Sheet material opacity, sampled on the CPU independently of its position. */
  sheetOpaqueMix?: number
  /** A confirmation popover's arrow, drawn in the same field as its body. */
  popoverArrow?: PopoverArrow
  variant?: ReferenceVariant
  treatment?:
    | 'sheet'
    | 'expandedSheet'
    | 'alert'
    | 'confirmation'
    | 'contextBackdrop'
    | 'contextPreview'
    | 'contextMenu'
  tint?: GlassTint
  /** A field member's white press response, over the unchanged shared material tint, and its
   * touch light (surface frame CSS px), both kept inside the member's aperture. */
  memberHighlight?: Readonly<{ member: number; amount: number; light?: GlassTouchLight }>
  backdropExclusions?: readonly string[]
  /** Menu glass samples owned dimming above the scene without dimming underlying bars twice. */
  backdropMenuOverlay?: boolean
  blurSigmaCssPx?: number
  frameHeight: number
  frameWidth: number
  frameX: number
  frameY: number
  id: SurfaceId
  materialMix: number
  /** Which material parameter row the material reads: bar glass ('chrome'), the search
   * field's more transparent row, or the frosted menu. */
  materialProfile: 'chrome' | 'searchField' | 'menu'
  menuTintMix?: number
  returningTrigger?: ReturningMenuTrigger
  radius: number
  sampleHeight: number
  sampleInsetX: number
  sampleInsetY: number
  sampleWidth: number
  shaderAperture: boolean
  shape: SurfaceShape
  tabSelection?: TabSelectionShape
  /** Ink drawn inside the glass field (a menu's rows and its trigger's glyph): regions of the
   * region's foreground atlas, `atlas` points in size. Rectangles are in field-member points. */
  ink?: Readonly<{
    atlas: Readonly<{ width: number; height: number }>
    layers: readonly MenuInkLayer[]
  }>
}>

export type ChromeBandSpec = Readonly<{
  height: number
  width: number
  x: number
  y: number
}>

export type Scenario = 'idle' | 'scroll-bridge-off' | 'scroll-bridge-on' | 'scroll-glass-off'

export type ScenarioMetrics = Readonly<{
  droppedPresentations: number
  copyP95Ms: number
  copiesPerFrame: number
  drawCallsPerFrame: number
  drawCallsPerGlassFrame: number
  finalCompositePassesPerGlassFrame: number
  fps: number
  frameCount: number
  glassFrameCount: number
  glassJsP95Ms: number
  maxRafScrollDeltaPx: number
  p95Ms: number
  presenterCopiesPerFrame: number
  renderTexturePassesPerGlassFrame: number
  textureUploadsPerFrame: number
  textureUploadsPerGlassFrame: number
}>

export type BridgeMode =
  'fixed-tab-glass' | 'css-scroll-timeline' | 'main-thread-fallback' | 'waapi-scroll-timeline'

export type DirectCanvasElements = Readonly<{
  base: HTMLDivElement
  canvas: HTMLCanvasElement
  clip: HTMLDivElement
  frame: HTMLDivElement
  rimCanvas: HTMLCanvasElement
  rimClip: HTMLDivElement
  track: HTMLDivElement
}>

export type RuntimeElements = Readonly<{
  band: DirectCanvasElements
  chrome: Readonly<{
    dock: HTMLDivElement
    left: HTMLDivElement
    right: HTMLDivElement
  }>
  contentHost: HTMLDivElement
  scroller: HTMLDivElement
  syncMarkers: HTMLDivElement
}>

export type RuntimeGeometry = Readonly<{
  bottomInset: number
  circleSize: number
  circleY: number
  dockHeight: number
  dockRadius: number
  dockWidth: number
  dockX: number
  dockY: number
  height: number
  leftX: number
  physicalTopInset: number
  rightX: number
  surfaceMode: 'chrome' | 'drag'
  /** Collapsed button left edge in dock-local points. Full-width docks use 7. */
  tabBarMinimizedOffsetX?: number
  /** Collapsed trailing circle (Search) left edge in dock-local points. */
  tabBarMinimizedTrailingX?: number
  tabBarBackground?: string
  tabBarSelectedIndex?: number
  tabBarPillWidth?: number
  /** Per-tab pill widths when items are sized by their labels (the iPad top bar). */
  tabBarPillWidths?: readonly number[]
  /** 'top' is the regular-width iPad tab bar; the phone dock is 'bottom' (the default). */
  tabBarPlacement?: 'bottom' | 'top'
  tabBarOpacity?: number
  tabBarPillHeight?: number
  /** The bar follows the measured portrait phone layout and its held lens profile. */
  tabBarPhone?: boolean
  /** The tabs' ink uses an author tint instead of the system colour. */
  tabBarTinted?: boolean
  tabBarPillCenterY?: number
  tabBarCentres?: readonly number[]
  width: number
}>

export type RuntimeOptions = Readonly<{
  regions?: GlassRegionRegistry
  consumerMode?: boolean
  /** A replacement may prepare frames while CSS retains material and input ownership. */
  recovery?: boolean
  appearance: Appearance
  bridgeEnabled: boolean
  elements: RuntimeElements
  geometry: RuntimeGeometry
  glassEnabled: boolean
  lensMode: LensMode
  liquidMotion: LiquidMotionMode
  markers: boolean
  onSnapshot: (snapshot: RuntimeSnapshot) => void
  onSourceReady?: (source: HTMLDivElement) => void
  onPresented?: (ready: boolean) => void
  /** Resolves once the launch screen's initial above-the-fold images and fonts have settled
   * (independent of update checks/downloads), so the first capture does not race launch images. */
  launchContentReady?: Promise<void>
  /** `rebuilding`: the renderer is rebuilding its sources once after this error (bounded). */
  onPresentationError?: (error: unknown, rebuilding?: boolean) => void
  /** The material owner may fulfill an interrupted readiness request with its replacement. */
  onMaterialReplacement?: (error: unknown) => Promise<void>
  subscribeAppearance?: (listener: () => void) => () => void
  currentAppearance?: () => Appearance
  onTabActivated?: (index: number) => boolean | void
  onTabSelected?: (index: number) => void
  screen: ScreenId
  velocityFadeEnabled: boolean
}>

export type GlassFrameTrace = Readonly<{
  menu: Readonly<{
    domSubmissions: number
    direction?: 'open' | 'close'
    transitioning: boolean
    elapsed: number
    frame?: MenuMotionFrame
  }>
  allocations: number
  unavailableCounters: readonly string[]
  id: number
  at: number
  interval: number
  scroll: number
  delta: number
  active: boolean
  lensMix: number
  selected: number | undefined
  domSelected: number
  pill: TabFrame
  path: string
  rendered: boolean
  draws: number
  passes: number
  uploads: number
  copies: number
  jsMs: number
  updateMs: number
  callbackJsMs: number
  diagnosticsMs: number
  layoutMs: number
  mirrorRebuilds: number
  lost: boolean
  restored: number
  baseY: string
}>

/** Probe telemetry shape. The WebGPU runtime does not emit snapshots; GlassPresentation's
 * probe panel still types against it. Fields typed by removed WebGL classes are `unknown`. */
export type RuntimeSnapshot = Readonly<{
  capabilities?: unknown
  frameTrace: readonly GlassFrameTrace[]
  appearance: Appearance
  bridge: Readonly<{
    animationRebuilds: number
    animationStates: readonly string[]
    droppedAnimationSamples: number
    enabled: boolean
    canvasTransformWritesAfterInitialization: 0
    endpointCorrectionWrites: number
    layoutReadsInGlassRaf: 0
    mainThreadTrackWrites: number
    mode: BridgeMode
    parentRebaseWrites: number
  }>
  context: Readonly<{
    createdApplications: 1
    lost: boolean
    lostAtMs?: number
    restored: number
    resumes: number
  }>
  dom: Readonly<{
    accessibilityMode: 'semantic-dom'
    blankFrameChecks: number
    blankFramesObserved: number
    contentHeightCssPx: number
    layoutMeasures: number
    nodeCount: number
    textMode: 'webkit-dom'
  }>
  glassEnabled: boolean
  lensMode: LensMode
  markerIntervalCssPx: number
  markers: boolean
  presentation: Readonly<{
    backingHeightPx: number
    backingWidthPx: number
    bandXCssPx: number
    bandYCssPx: number
    cssHeightPx: number
    cssWidthPx: number
    filterPassesPerVisibleSurface: number
    tabSelectionPasses: number
    maxTextureSizePx: number
    mirrorMemoryBytes: number
    passMode:
      | 'split-content-direct-present-fixed-dom-optics'
      | 'split-content-direct-present-sdf-css-aperture'
      | 'anchored-rim-copy-predicted-direct-interior'
    anchoredRimBand: Readonly<{
      active: boolean
      copyReliable: boolean
      depthCssPx: number
    }>
    renderTextures: readonly Readonly<{
      backingHeight: number
      backingWidth: number
      cssHeight: number
      cssWidth: number
      id: SurfaceId
    }>[]
    surfaceCount: number
    surfaceMode: RuntimeGeometry['surfaceMode']
  }>
  optics: Readonly<{
    mode: 'animated-sdf-css-aperture' | 'fixed-dom-css'
    perScrollWrites: 0
    staticUploadsPerFrame: 0
  }>
  liquidMotion: Readonly<{
    active: boolean
    apertureWrites: number
    completedRepeats: number
    droppedFrames: number
    maxFrameMs: number
    mode: LiquidMotionMode
    reducedMotion: boolean
    requestedRepeats: number
    samples: number
    speed: number
  }>
  menu: Readonly<{
    case: string
    interactions: readonly { at: number; case: string; event: string; phase: string }[]
    active: boolean
    gesture: MenuGestureFrame
    selections: readonly { index: number; at: number; trusted: boolean; detail: number }[]
    inputEvents: readonly Record<string, unknown>[]
    rasterWindows?: unknown
    hybridLayer?: unknown
    contacts: readonly unknown[]
    touches: readonly { phase: string; at: number; x: number; y: number }[]
    apertureWrites: number
    completedRepeats: number
    droppedPresentations: number
    enabled: boolean
    maxFrameMs: number
    open: boolean
    requestedRepeats: number
    samples: number
    speed: number
  }>
  tabBar: Readonly<{
    motion: {
      shaderMix?: string
      active: boolean
      lensMix: number
      centre: number
      width: number
      height: number
      frames: number
      droppedPresentations: number
      maxFrameMs: number
    }
    enabled: boolean
    height: number
    selectedIndex?: number
    width: number
  }>
  renderer: string
  regularMaterial?: unknown
  resolution: number
  scenarios: Readonly<Record<Scenario, ScenarioMetrics>>
  screen: ScreenId
  scrollAnchoring: ScrollAnchorSummary
  scroll: Readonly<{
    events: number
    maximumObservedCssPx: number
    maximumCssPx: number
    minimumObservedCssPx: number
    offsetCssPx: number
  }>
  timestamp: string
  velocityAdaptation: Readonly<{
    curve: Readonly<{
      fullStrengthThroughCssPxPerFrame: number
      returnMs: number
      zeroStrengthAtCssPxPerFrame: number
    }>
    enabled: boolean
    factor: number
    minimumFactor: number
    target: number
  }>
  debug: string
}>

export function createRenderSpecs(
  geometry: RuntimeGeometry,
  appearance: Appearance = 'light',
  liquidMotion: LiquidMotionMode = 'none',
  liquidShape = liquidMotion === 'none'
    ? undefined
    : sampleLiquidShape(liquidMotion, 0, appearance, false),
): readonly SurfaceRenderSpec[] {
  if (liquidMotion !== 'none' && liquidShape) {
    const envelope = LIQUID_ENVELOPES[liquidMotion]
    return [
      {
        ...envelope,
        frameY: envelope.frameY - geometry.physicalTopInset,
        id: 'dock',
        materialMix: 0,
        materialProfile: 'chrome',
        radius: liquidShape.first.radius,
        sampleHeight: envelope.frameHeight + 40,
        sampleInsetX: 20,
        sampleInsetY: 20,
        sampleWidth: envelope.frameWidth + 40,
        shaderAperture: true,
        shape: liquidShape,
      },
    ]
  }
  const definitions = [
    {
      frameHeight: geometry.dockHeight,
      frameWidth: geometry.dockWidth,
      frameX: geometry.dockX,
      frameY: geometry.dockY,
      id: 'dock' as const,
      opacity: geometry.tabBarOpacity,
      radius: geometry.dockRadius,
    },
    {
      frameHeight: geometry.circleSize,
      frameWidth: geometry.circleSize,
      frameX: geometry.leftX,
      frameY: geometry.circleY,
      id: 'left' as const,
      radius: geometry.circleSize / 2,
    },
    ...(geometry.surfaceMode === 'drag'
      ? []
      : [
          {
            frameHeight: geometry.circleSize,
            frameWidth: geometry.circleSize,
            frameX: geometry.rightX,
            frameY: geometry.circleY,
            id: 'right' as const,
            radius: geometry.circleSize / 2,
          },
        ]),
  ]
  // A minimized tab bar's circles sit at the full bar's ends, which can lie well outside a slot
  // that hugs its items (landscape without an accessory: 140-180 pt). The slot is centred on the
  // bar, so both circles overhang it equally; the dock samples and draws that far beyond its
  // frame on each side, plus the usual overscan. A full-width bar has no overhang.
  const dockReach = Math.max(0, -(geometry.tabBarMinimizedOffsetX ?? 0))
  return definitions.map(definition => {
    return {
      ...definition,
      blurSigmaCssPx:
        definition.id === 'dock' && geometry.tabBarSelectedIndex !== undefined
          ? TAB_BAR_BLUR_SIGMA[appearance]
          : undefined,
      materialMix: 0,
      materialProfile: 'chrome',
      sampleHeight: definition.frameHeight + GLASS_OVERSCAN_Y_PX * 2,
      sampleInsetX: GLASS_OVERSCAN_X_PX + (definition.id === 'dock' ? dockReach : 0),
      sampleInsetY: GLASS_OVERSCAN_Y_PX,
      sampleWidth:
        definition.frameWidth +
        (GLASS_OVERSCAN_X_PX + (definition.id === 'dock' ? dockReach : 0)) * 2,
      shaderAperture: false,
      shape: {
        blendRadius: 0,
        first: {
          centerX: definition.frameWidth / 2,
          centerY: definition.frameHeight / 2,
          halfHeight: definition.frameHeight / 2,
          halfWidth: definition.frameWidth / 2,
          radius: definition.radius,
        },
        rimAlpha: 0,
        whiteMix: 0,
      },
      tabSelection:
        definition.id === 'dock' && geometry.tabBarSelectedIndex !== undefined
          ? {
              ...stableTabSelection(appearance),
              glyphCount: geometry.tabBarCentres?.length,
              inkLift: !geometry.tabBarTinted,
              // Leftmost and rightmost tab centres, whatever order the layout lists them in.
              glyphAnchors: geometry.tabBarCentres?.length
                ? [Math.min(...geometry.tabBarCentres), Math.max(...geometry.tabBarCentres)]
                : undefined,
              capsule: tabSelectionCapsule(
                geometry.tabBarSelectedIndex,
                geometry.tabBarCentres,
                geometry.tabBarPillWidths?.[geometry.tabBarSelectedIndex] ??
                  geometry.tabBarPillWidth,
                geometry.tabBarPillHeight,
                geometry.tabBarPillCenterY,
              ),
            }
          : undefined,
    }
  })
}
