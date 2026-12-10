import type { TabHeldGeometry } from '../lens/tabMotion.ts'

// Native lossless fitting set, 12v/native-stills: all 13 observed tab holds
// have [9.7889447,867.7567146,127.7144342,72.4865708] presentation bounds.
// This corrects only the measured 440pt, four-tab baseline. No timing fit.
export const NATIVE_HELD_TAB: TabHeldGeometry = Object.freeze({
  widthDelta: 20.21443424016636,
  height: 72.48657078495921,
  edgeShift: 6.60383815629875,
  edgeOverflow: 11.211055276381925,
})
// iPadOS 27 regular-width top tab bar, iPad ReplayKit (Oct 11, fit-only cadence): a held
// 85 pt Menus pill becomes a 109.4 pt × 55.5 pt lens centred on its tab, over a 44 pt bar whose
// pills rest at 36 pt. Edge shift and overflow are not yet measured; they keep the phone defaults.
// Evidence: the implementation contract
export const NATIVE_HELD_TOP_TAB: TabHeldGeometry = Object.freeze({
  widthDelta: 24.4,
  height: 55.5,
  edgeShift: 5,
  edgeOverflow: 11,
  minHeight: 36,
})
// Measured 390 pt portrait phone four-tab bar (348 pt dock, 91.7 x 54 pt resting pill):
// base lifted hold sits near 112 x 73.5 pt. Once a drag gets going the lens flattens to about
// 67 pt tall within ~0.25 s, then recovers to its held height while the finger keeps a steady
// pace. Once it comes to rest after travelling it settles taller (~80-83 pt).
export const NATIVE_HELD_PHONE_COMPACT: TabHeldGeometry = Object.freeze({
  widthDelta: 20.0,
  height: 73.5,
  edgeShift: 5.0,
  edgeOverflow: 14.0,
  shape: Object.freeze({
    threshold: 60,
    range: 200,
    stretchGain: 21,
    brakeGain: 0,
    attackSeconds: 0.12,
    adaptSeconds: 0.15,
    strainSeconds: 0.09,
    flattenOnly: true,
  }),
  // A release (drag or tap) stays with the selected tab until the finger is 3-6 pt past a midpoint.
  releaseHysteresisPt: 4.5,
  // A tap on another tab lifts a lens to ~71 pt that settles as it arrives.
  tap: Object.freeze({ lift: 24, holdSeconds: 0.21, fadeSeconds: 0.07 }),
  // After travelling (a press on another tab, the end of a drag) the held lens settles taller.
  travelledHeight: 81.5,
})
export function tabHeldGeometry(
  width?: number,
  height?: number,
  dockWidth?: number,
  placement: 'bottom' | 'top' = 'bottom',
) {
  if (placement === 'top') return NATIVE_HELD_TOP_TAB
  if (width === 107.5 && height === 54 && dockWidth === 398) return NATIVE_HELD_TAB
  if (width === 91.7 && height === 54 && dockWidth === 348) return NATIVE_HELD_PHONE_COMPACT
  return undefined
}

/** Compose a white press glow over an existing dock tint without replacing the tint hue. */
export function composePressGlowTint(
  restTint: readonly [number, number, number, number] | undefined,
  glowAlpha: number,
): readonly [number, number, number, number] | undefined {
  if (glowAlpha <= 0) return restTint
  if (!restTint || restTint[3] <= 0) return [1, 1, 1, glowAlpha] as const
  const [r, g, b, a] = restTint
  const outA = glowAlpha + a * (1 - glowAlpha)
  if (outA <= 0) return restTint
  const inv = 1 / outA
  return [
    (glowAlpha + r * a * (1 - glowAlpha)) * inv,
    (glowAlpha + g * a * (1 - glowAlpha)) * inv,
    (glowAlpha + b * a * (1 - glowAlpha)) * inv,
    outA,
  ] as const
}
