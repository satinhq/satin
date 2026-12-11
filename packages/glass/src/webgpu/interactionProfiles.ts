import type { TabHeldGeometry } from '../lens/tabMotion.ts'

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
/** A full-height bottom bar's resting selection height: 4.25 pt clear of the 62 pt bar's top
 * and bottom (iPhone 16e, iOS 27; every tab count; native's 54 pt button frame measures 53.3 pt
 * to its visible edge). */
export const PHONE_TAB_SELECTION_HEIGHT = 53.5
// Every full-height bottom bar, at any width. On iPhone 16e (390 pt) a held lens's outer edge
// spans 74-74.7 pt (3 and 4 tabs, dark, flat backdrop); on 402, 420 and 440 pt iPhones the held
// lens is its selection plus 20.2-20.4 pt wide and 72.5-72.8 pt tall in native's own frames at
// every width, so one profile serves all,
// and it comes back to that height after a drag or a press on another tab, after rising about
// 2 pt for a moment as it stops. A slow drag flattens it by about 2 pt, a fast one to the bar.
export const NATIVE_HELD_PHONE_COMPACT: TabHeldGeometry = Object.freeze({
  widthDelta: 21.0,
  height: 74.5,
  edgeShift: 5.0,
  edgeOverflow: 14.0,
  shape: Object.freeze({
    threshold: 60,
    range: 200,
    stretchGain: 26,
    brakeGain: 0,
    attackSeconds: 0.12,
    adaptSeconds: 0.15,
    strainSeconds: 0.09,
    flattenOnly: true,
  }),
  // A release (drag or tap) stays with the selected tab until the finger is 3-6 pt past a midpoint.
  releaseHysteresisPt: 4.5,
  // A tap on another tab lifts a lens about 24 pt above its resting pill that settles as it arrives.
  tap: Object.freeze({ lift: 24, holdSeconds: 0.21, fadeSeconds: 0.07 }),
  travelledHeight: 76.5,
})
/** The held lens for a tab bar: the pill's size no longer decides it (one profile per bar kind);
 * the leading arguments stay for callers that pass the pill and bar. */
export function tabHeldGeometry(
  _width?: number,
  _height?: number,
  _dockWidth?: number,
  placement: 'bottom' | 'top' = 'bottom',
  /** A full-height bottom bar following the native layout rule (any width and tab count). */
  phone = false,
) {
  if (placement === 'top') return NATIVE_HELD_TOP_TAB
  if (phone) return NATIVE_HELD_PHONE_COMPACT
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
