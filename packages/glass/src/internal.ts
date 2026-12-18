// Version-coupled integration used by the Satin adapter and compatibility exports.
export { shareRequest } from './async/sharedRequest.ts'
export {
  type GlassCapabilityState,
  type GlassRenderTestState,
  type GlassAccessibilityPreferences,
  type GlassCapabilityDecision,
} from './capability.ts'
export {
  type CaptureWindow,
  filterCaptureNodes,
  LENS_REACH_POINTS,
  ACCELERATED_CANVAS_PIXELS,
  texelCount,
  grownExtent,
  windowCoversScrollport,
  captureWindowExhausted,
  planCaptureWindow,
  CAPTURE_TILE_PIXELS,
  tilePoints,
} from './captureWindow.ts'
export {
  menuPull,
  MENU_RELEASE_SPRING,
  menuReturn,
  MENU_STRAIN_RESPONSE_MS,
  MENU_TRIGGER_FOLLOW,
  MENU_STRAIN,
  type GlassContactKind,
  type GlassPressKind,
  GLASS_BACK_SWIPE,
  GLASS_CONTACT_PHYSICS,
} from './contactPhysics.ts'
export {
  configureGlassErrorPolicy,
  type GlassErrorPolicy,
  type GlassErrorCode,
  type GlassError,
  subscribeGlassFallback,
  setGlassAdapterRecovery,
  glassFallbackRequired,
  reportGlassError,
  subscribeGlassErrors,
  getGlassErrors,
  completeGlassFallbackRecovery,
  watchGlassTransportRecovery,
} from './errors.ts'
export { FallbackCanvasOwnership } from './fallback/canvasOwnership.ts'
export { FallbackMaterial } from './fallback/material.ts'

export {
  type GlassFieldMember as fieldGeometry_GlassFieldMember,
  type GlassUnionFrame as fieldGeometry_GlassUnionFrame,
  glassBlendRadius as fieldGeometry_glassBlendRadius,
  glassFieldDistance as fieldGeometry_glassFieldDistance,
} from './fieldGeometry.ts'
export { type FieldSpring, sampleFieldAxis } from './fieldMotion.ts'
export { loadingFaces, waitForLoadingFonts } from './fontsReady.ts'
export { configureContentReadiness } from './image/readinessHost.ts'
export {
  SupersededImage as image_resource_SupersededImage,
  emptyImageSource,
  type ImageRequest,
  imageRequestKey,
  absoluteImageSource,
  peekDecodedImage,
  imageDecodeFailed,
  retryFailedImage,
  decodedImage,
  retainDecodedImage,
  type ImageCapture,
  imageCapture,
  settleContentImage,
  paintedImage,
  imageCaptureRevision,
  registerImageCapture,
  DESTINATION_IMAGE_BUDGET_MS,
  prepareDestinationImages,
  hasDestinationImages,
  subscribeImageViewport,
  imageViewport,
} from './image/resource.ts'
export {
  type KeyboardTranslation,
  sampleKeyboardTranslation,
  keyboardTranslationStops,
} from './keyboard/translation.ts'
export {
  CONTROL_LIFT,
  type ControlLiftKind,
  controlLiftProfile,
  CONTROL_THUMB_POSITION,
  controlLensSize,
} from './lens/controlLift.ts'
export { lowerShapeTop } from './lens/drawableTop.ts'
export {
  type ScreenId,
  GLASS_DOCK_HEIGHT_PX,
  glassDockHeight,
  GLASS_DOCK_MAX_WIDTH_PX,
  GLASS_DOCK_SIDE_INSET_PX,
  GLASS_DOCK_BOTTOM_GAP_PX,
  isCalibratedMaxLayout,
  glassDockWidth,
  GLASS_DOCK_RADIUS_PX,
  GLASS_CIRCLE_SIZE_PX,
  GLASS_CIRCLE_INLINE_INSET_PX,
  GLASS_CIRCLE_TOP_PX,
  GLASS_OVERSCAN_X_PX,
  GLASS_OVERSCAN_Y_PX,
  MARKER_INTERVAL_PX as lens_geometry_MARKER_INTERVAL_PX,
} from './lens/geometry.ts'
export { type IconTone } from './lens/iconTone.ts'

export {
  interactivePressScale,
  INTERACTIVE_GLASS_PRESS,
  InteractivePress,
  GLASS_MENU_MORPH,
} from './lens/interactivePress.ts'

export {
  type LiquidMotionMode,
  LIQUID_SCRIPT,
  LIQUID_ENVELOPES,
  LIQUID_PILL_BAR,
  springStep,
  evaluateTemporalSpline,
  liquidScriptDuration,
  liquidAnimationActive,
  sampleLiquidShape,
} from './lens/liquidMotion.ts'
export { CONTEXT_DISMISSAL_MS, contextDismissal } from './lens/menuContextPresentation.ts'
export { sampleMenuCorner } from './lens/menuCornerMotion.ts'
export { keyed } from './lens/menuField.ts'
export {
  menuMotionProfile,
  menuMorphDuration,
  sampleMenuMorph,
  transitionMenuMorph,
} from './lens/menuMorphMotion.ts'
export { menuMaterialProgress, type MenuMotionFrame, sampleMenuMotion } from './lens/menuMotion.ts'

export { type MenuSpring, menuSpring, menuSpringSettle } from './lens/menuSpring.ts'

export { type MirrorNode, type MirrorLayout, type MirrorCaptureRange } from './lens/mirrorTypes.ts'

export { boundHorizontalPaint } from './page/animationChanges.ts'
export { nearestSegment } from './lens/scopeSegments.ts'

export { tabGlyphContextStyle } from './lens/tabGlyphColours.ts'

export {
  TAB_INTERACTIVE_MOTION,
  TAB_COMPACT_PHONE_MOTION,
  TAB_BAR_PRESS_SCALE,
  tabVerticalPull,
  tabBarScaleForPress,
  nearestTab,
  releaseTab,
  TabMotion,
} from './lens/tabMotion.ts'
export { type TabShapeParameters } from './lens/tabShapeResponse.ts'

export {
  tabGlyphStyle as lens_tabSelectionMaterial_tabGlyphStyle,
  TAB_BAR_LOCAL_CENTRES,
  TAB_BAR_BLUR_SIGMA,
  TAB_SELECTION_HEIGHT,
  TAB_SELECTION_WIDTH,
  stableTabSelection,
  tabSelectionCapsule,
} from './lens/tabSelectionMaterial.ts'

export { type Appearance, type SettingsPalette, PALETTES, ICON_GRADIENTS } from './lens/theme.ts'
export { toolbarGlassMetrics } from './lens/toolbarMetrics.ts'
export { type MenuGestureFrame } from './menuGestureFrame.ts'
export { glassFieldKey, glassUnionDiagnostics } from './morphField.ts'
export {
  hasLayoutAnimation,
  observeAnimations,
  announceAnimation,
  animateElement,
  animateLayout,
  timelineOffset,
  timelineStart,
} from './motion/animate.ts'
export {
  type ComposedPositions,
  type TrackReader,
  simplifySampledKeyframes,
  simplifySampledTracks,
} from './motion/sampledKeyframes.ts'
export { type NamespaceID, useNamespace, defineNamespace } from './namespace.ts'
export { glassNamespaceKey } from './namespaceKey.ts'
export { Glass as public_glassValue_Glass, resolveGlass } from './public/glassValue.ts'
export { type GlassRegionRegistration, GlassRegionRegistry } from './regionRegistry.ts'
export {
  type GlassLayer as regions_GlassLayer,
  type GlassScrollSnapshot,
  type GlassSceneSnapshot,
  type GlassShape,
  type GlassTint,
  type GlassMaterial,
  type MenuSourceKind,
  isPlainMenuSource,
  POPOVER_ARROW_HEIGHT,
  POPOVER_ARROW_HALF_BASE,
  type PopoverArrow,
  type GlassRegion,
  frameUnion,
  glassPresenterBounds,
  GLASS_REGION_LIMIT,
  GLASS_REGION_PIXEL_LIMIT,
  Glass as regions_Glass,
  glassRadius,
} from './regions.ts'
export {
  type LensMode,
  type SurfaceId,
  type CapsuleShape,
  type SurfaceShape,
  type TabSelectionShape,
  type ReturningMenuTrigger,
  type GlassTouchLight,
  type SurfaceRenderSpec,
  type ChromeBandSpec,
  type Scenario,
  type ScenarioMetrics,
  type BridgeMode,
  type DirectCanvasElements,
  type RuntimeElements,
  type RuntimeGeometry,
  type RuntimeOptions,
  type GlassFrameTrace,
  type RuntimeSnapshot,
  createRenderSpecs,
} from './renderSpecs.ts'
export {
  type GlassViewport,
  type GlassInteraction,
  type GlassPresenter,
  type GlassMaterialResponse,
  type GlassSource,
  type GlassRendererRequest,
  type GlassRendererOperation,
  type GlassRendererDiagnostics,
  type GlassRendererReply,
} from './rendererContract.ts'
export {
  type GlassShapeTrack,
  type ShapeFrame,
  shapeTrackClock,
  shapeTrackOpacity,
  shapeTrackFrame,
  shapeTrackRadius,
  shapeTrackEnvelope,
  trackedShapeSpec,
} from './shapeTrack.ts'

export {
  type GlassVariant,
  GLASS_BAR_HEIGHT_PX,
  GLASS_TAB_BAR_HEIGHT_PX,
  GLASS_TAB_BAR_INLINE_INSET_PX,
  GLASS_TAB_BAR_BOTTOM_GAP_PX,
  GLASS_COMPACT_TAB_BAR_HEIGHT_PX,
  GLASS_COMPACT_TAB_BAR_BOTTOM_GAP_PX,
  GLASS_CONTROL_SIZE_PX,
  GLASS_REGULAR_SATURATION,
  GLASS_CLEAR_SATURATION,
  GLASS_REGULAR_BRIGHTNESS,
  GLASS_CLEAR_BRIGHTNESS,
  GLASS_TINT_RGB,
  GLASS_REGULAR_TINT_ALPHA,
  GLASS_CLEAR_TINT_ALPHA,
  GLASS_BAR_EDGE_HIGHLIGHT_ALPHA,
  GLASS_BAR_SHADOW_ALPHA,
  GLASS_SELECTION_DURATION_MS,
  GLASS_SELECTION_EASING,
  glassTokens,
} from './tokens.ts'
export { glassWebGPUWasCapable, markGlassWebGPUCapable } from './transportCapability.ts'
export { GLASS_READINESS_BUDGET_MS, VisibleDeadline } from './visibleDeadline.ts'
export { type AccessoryTrack, type AccessoryViewportTrack } from './webgpu/accessoryTrack.ts'

export {
  SCRATCH_TILE_TARGET_PIXELS,
  scratchTileHeight,
  sliceCaptureRows,
  rasterProductionSourceTiles,
  type CaptureRows,
  type TiledRasterOptions,
  type TiledRasterResult,
  type MeasuredSource as webgpu_capture_MeasuredSource,
  productionSourceKey,
  productionSourceHeight,
  sameClipChain,
  type PhotoProbe,
  photoProbes,
  photoMissing,
  captureReaders,
  reportUnavailablePhotos,
  rasterNavigationAtlas,
  captureProductionGlyphs,
} from './webgpu/capture.ts'
export { configureCaptureArtwork } from './webgpu/captureArtwork.ts'
export {
  type SampleRect,
  type CaptureBand,
  snapCaptureBand,
  bandsCover,
  uncoveredRows,
  uncoveredSourceRows,
} from './webgpu/captureBands.ts'
export { CAPTURE_CONTEXT } from './webgpu/captureContext.ts'
export {
  releaseCaptureCanvas,
  releaseCaptureCanvases,
  CAPTURE_RELEASE_FALLBACK_MS,
  releaseCaptureCanvasesAfter,
} from './webgpu/captureRelease.ts'
export { settleRevealedCanvases, settleViewportCanvases } from './webgpu/canvasPresentation.ts'
export { prepareGlassPresenter, WebGPUClient } from './webgpu/client.ts'
export { configureClientHost } from './webgpu/clientHost.ts'
export { contextSampleInset } from './webgpu/contextComposite.ts'

export { glassFailureCode } from './webgpu/errorCode.ts'

export {
  foregroundGeometry,
  captureRegionForeground,
  GLASS_PRESS_OPACITY_ANIMATION,
} from './webgpu/foreground.ts'

export {
  composePressGlowTint,
  NATIVE_HELD_PHONE_COMPACT,
  NATIVE_HELD_TOP_TAB,
  PHONE_TAB_SELECTION_HEIGHT,
  tabHeldGeometry,
} from './webgpu/interactionProfiles.ts'
export {
  type KeyboardBackdropAnchor,
  type KeyboardBackdrop,
} from './webgpu/keyboardBackdropTypes.ts'
export {
  lagTraceRequested,
  lagTraceEnabled,
  setLagTrace,
  lagMark,
  lagMarks,
} from './webgpu/lagTrace.ts'
export { type GlassLayer as webgpu_layers_GlassLayer } from './webgpu/layers.ts'
export { LENS_DEBUG_VIEWS, type LensDebugView, lensDebugIndex } from './webgpu/lensDebug.ts'
export { type MeasuredSource as webgpu_measuredSource_MeasuredSource } from './webgpu/measuredSource.ts'

export {
  pixelImage,
  keepSourcePixels,
  keepSourceBands,
  takeSourceBands,
  keepSourceReuse,
  peekSourcePixels,
  bandsCoverRows,
  extractBandRows,
  type SourceBand,
  takeSourcePixels as webgpu_preparedSourcePixels_takeSourcePixels,
} from './webgpu/preparedSourcePixels.ts'

export {
  type RegionTrack,
  sampleRegion,
  type NavigationPose,
  type NavigationTrack,
} from './webgpu/productionTracks.ts'
export {
  glassNow,
  glassTiming,
  lastGlassProgressAt,
  traceStageStart,
  traceStage,
  glassTimedAsync,
  glassProfile,
} from './webgpu/profile.ts'

export { regionSpec, emergeProfile, emergeRegionSpec } from './webgpu/regionScene.ts'

export { type ScrollEdge } from './webgpu/scrollEdge.ts'

export { SourcePixels } from './webgpu/sourcePixels.ts'

export {
  type GlassLift,
  type BackdropLayer,
  type RasterSetup,
  type MotionPlan,
  poseAt,
  type FrameSample,
  type SharedSourceImage,
  type Request,
  type WebGPURequest,
  epochNow,
} from './worker/protocol.ts'
export { type ZoomGlassPose } from './zoomPose.ts'
// These types occur in the adapter's inferred public declarations.
export type { ReferenceVariant } from './lens/referenceProfiles.ts'
export type { GlassTiming } from './webgpu/profile.ts'
export {
  segmentProfile,
  segmentRest,
  segmentTravel,
  SegmentFollow,
  type SegmentFlight,
  type SegmentPose,
} from './lens/segmentMotion.ts'

export { InteractiveContact } from './lens/interactiveContact.ts'
