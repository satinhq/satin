export type GlassCapabilityState = 'baseline' | 'displacement'
export type GlassRenderTestState = 'pending' | 'passed' | 'failed'

export type GlassAccessibilityPreferences = Readonly<{
  increasedContrast: boolean
  reducedMotion: boolean
  reducedTransparency: boolean
}>

export type GlassCapabilityDecision = Readonly<{
  reason:
    | 'renderer-required'
    | 'forced-baseline'
    | 'render-test-failed'
    | 'render-test-pending'
    | 'reduced-transparency'
    | 'raster-probe-passed'
  state: GlassCapabilityState
}>
