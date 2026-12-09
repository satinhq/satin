import { MENU_MORPH_DURATION, sampleMenuMorph } from './menuMorphMotion.ts'
import { GLASS_CONTACT_PHYSICS, type GlassContactKind } from '../contactPhysics.ts'
/**
 * The one press response of interactive glass (buttons, bar and toolbar buttons, the
 * back button, Glass.interactive() surfaces). Fitted 2026-09-25 to native controls on the iOS
 * 27.0 Simulator (ParityReference `--glass-press`, idb presses at human speed: 0.6 s holds and
 * 0.12 s taps, light and dark; glass edges measured on the centre row and column):
 *
 * - Growth: the glass scales uniformly by 1 + G / width. Buttons (`.glass`, `.glassProminent`,
 *   toolbar items, the back button) grow G = 16 pt wide: 80x34 → 96x40, 94x35 → 110x41,
 *   109x48 → 125x54, a 44 pt circle → 60 pt. An interactive glassEffect surface grows G = 4 pt
 *   (a 404 pt card → 408-410 pt; a 160 pt circle → 164 pt).
 * - Press: the highlight answers at touch-down; growth starts ~50 ms later and peaks ~85 ms after
 *   that with a ~6% overshoot (ζ ≈ 0.67).
 * - Release: halves in ~40 ms, crosses rest at ~100 ms, undershoots to ~0.95 of rest at ~180 ms
 *   and settles by ~300 ms (ζ ≈ 0.34, ωn ≈ 18 rad/s).
 */
export const INTERACTIVE_GLASS_PRESS = {
  /** Each kind's growth lives in the contact table (GLASS_CONTACT_PHYSICS). */
  growthPt: {
    button: GLASS_CONTACT_PHYSICS.button.growthPt,
    bar: GLASS_CONTACT_PHYSICS.bar.growthPt,
    menu: GLASS_CONTACT_PHYSICS.menu.growthPt,
    field: GLASS_CONTACT_PHYSICS.field.growthPt,
    surface: GLASS_CONTACT_PHYSICS.surface.growthPt,
    segmented: GLASS_CONTACT_PHYSICS.segmented.growthPt,
  },
  delayMs: 50,
  press: { stiffness: 1600, damping: 53.6 },
  release: { stiffness: 324, damping: 12.24 },
} as const

export type InteractivePressKind = GlassContactKind
/** The timing of one press response: a growth delay and its press and release springs (mass 1). */
export type InteractivePressProfile = Readonly<{
  delayMs: number
  press: Readonly<{ stiffness: number; damping: number }>
  release: Readonly<{ stiffness: number; damping: number }>
}>

/** Uniform scale of a pressed glass shape of `width` points at press `amount` (1 = held). */
export function interactivePressScale(kind: InteractivePressKind, width: number, amount: number) {
  return width > 0 ? 1 + (INTERACTIVE_GLASS_PRESS.growthPt[kind] / width) * amount : 1
}

const FRAME_MS = 1000 / 60
/** Perceptual amplitude stop threshold for `InteractivePress` (`1/512 ≈ 0.00195`). Once a spring's
 * monotonic energy envelope `sqrt(dx^2 + v^2 / k)` falls to or below this bound, future amplitude
 * never exceeds `0.047` device px per edge on a 16 pt button at 3x (measured against 60 fps iPhone
 * 16e video: preserves the final visible rim lobe near `~934 ms` and stops once the remaining
 * displacement is in the noise floor). */
export const DEFAULT_PRESS_SETTLE_AMPLITUDE = 1 / 512
/** A late release's hand-over lasts at least two 60 Hz frames (the light's shortest fade). */
export const RELEASE_SEAM_MIN_MS = 2 * FRAME_MS
/** The growth meets the release curve well inside this; a guard, not a duration. */
const SEAM_MAX_MS = 30 * FRAME_MS
const steepestRelease = new WeakMap<InteractivePressProfile, number>()
/** The release spring's fastest change (amount per ms), let go from a full hold. */
function steepestReleaseRate(profile: InteractivePressProfile) {
  let rate = steepestRelease.get(profile)
  if (rate === undefined) {
    const { stiffness, damping } = profile.release
    let x = 1,
      v = 0
    rate = 0
    for (let t = 0; t < 400; t++) {
      v += (stiffness * -x - damping * v) / 1000
      x += v / 1000
      rate = Math.max(rate, Math.abs(v) / 1000)
    }
    steepestRelease.set(profile, rate)
  }
  return rate
}

/**
 * The hand-over from what was drawn to the release curve, for a release that arrives after
 * the screen showed the press as held past the lift. The drawn value starts `offset` above the
 * curve at `at`; the window ends `ms` later. `seamOffset` closes an offset linearly over the
 * window (the light); growth falls from the drawn value at the release spring's fastest rate
 * until it meets the curve (`InteractivePress`).
 */
export type ReleaseSeam = Readonly<{ at: number; offset: number; ms: number }>
export function seamOffset(seam: ReleaseSeam | undefined, at: number) {
  if (!seam) return 0
  return seam.offset * Math.min(1, Math.max(0, 1 - (at - seam.at) / seam.ms))
}
/** Growth's hand-over: the value drawn at `at` (`from`) and the fall rate (amount per ms). */
type GrowthHandOver = ReleaseSeam & Readonly<{ from: number; rate: number }>
/** The drawn growth's floor during a hand-over: the line falling from the drawn value. */
function handOverLine(over: GrowthHandOver | undefined, at: number) {
  if (!over || at >= over.at + over.ms) return -Infinity
  return over.from - over.rate * Math.max(0, at - over.at)
}

/** Damped spring toward 1 (held) or 0 (rest). Times are epoch milliseconds. */
export class InteractivePress {
  private readonly profile: InteractivePressProfile
  private readonly settleAmplitude: number
  constructor(
    profile: InteractivePressProfile = INTERACTIVE_GLASS_PRESS,
    settleAmplitude = DEFAULT_PRESS_SETTLE_AMPLITUDE,
  ) {
    this.profile = profile
    this.settleAmplitude = settleAmplitude
  }
  private x = 0
  private v = 0
  private target = 0
  private startAt = 0
  private sampledAt?: number
  /** The spring as the last input left it, to replay from when a later input is stamped before
   * a frame the spring was already sampled at. */
  private checkpoint?: Readonly<{ x: number; v: number; sampledAt?: number }>
  private handOver?: GrowthHandOver
  get amount() {
    return this.x
  }
  /** The late release's hand-over, if one is running (light uses the same window). */
  get seam(): ReleaseSeam | undefined {
    return this.handOver
  }
  /** Energy-envelope stop test: for a damped mass-1 spring `a = k·dx - c·v`, the potential +
   * kinetic energy `E = dx^2 + v^2 / k` is strictly non-increasing, so `sqrt(E)` bounds `|dx|`
   * for all future times. Stopping once `E <= settleAmplitude^2` snaps cleanly to exact `target`
   * when no later overshoot can exceed `settleAmplitude`. */
  private get moving() {
    const dx = this.target - this.x
    if (dx === 0 && this.v === 0) return false
    const k = this.target === 1 ? this.profile.press.stiffness : this.profile.release.stiffness
    return dx * dx + (this.v * this.v) / k > this.settleAmplitude * this.settleAmplitude
  }
  get needsFrame() {
    return (
      this.moving ||
      (this.handOver !== undefined &&
        (this.sampledAt ?? -Infinity) < this.handOver.at + this.handOver.ms)
    )
  }
  down(at: number) {
    const over = this.handOver
    this.handOver = undefined
    this.sampleTo(at)
    // A press during a hand-over starts from what is on screen (the falling line), not from the
    // release curve under it.
    const line = handOverLine(over, at)
    if (over && line > this.x) {
      this.x = line
      this.v = at > over.at ? -over.rate * 1000 : 0
    }
    this.target = 1
    this.startAt = at + this.profile.delayMs
    this.sampledAt ??= at
    this.keep()
  }
  /**
   * `drawnAt`: the latest time the screen showed this press as held. A release stamped before it
   * arrived late. The drawn growth then falls from the held value at the release spring's own
   * fastest rate until it meets the release curve, instead of stepping to it in one frame.
   */
  up(at: number, drawnAt?: number) {
    const late = drawnAt !== undefined && drawnAt > at && this.target === 1
    const drawn = late ? this.copy().sample(drawnAt) : 0
    // Integrate the press up to the release; a release inside the growth delay never grows.
    if (this.target === 1) this.sampleTo(at)
    this.target = 0
    this.startAt = Math.max(at, this.startAt)
    this.sampledAt ??= at
    this.keep()
    this.handOver = undefined
    if (late) this.handOver = this.releaseSeam(drawn, drawnAt)
  }
  private releaseSeam(drawn: number, at: number): GrowthHandOver | undefined {
    const curve = this.copy()
    const offset = drawn - curve.sample(at)
    // The release curve is always below the held one; a drawn value on the curve needs nothing.
    if (offset < 1e-3) return undefined
    const rate = steepestReleaseRate(this.profile)
    // Where the falling line meets the curve (1 ms resolution).
    let ms = 0
    while (ms < SEAM_MAX_MS && drawn - rate * ms > curve.sample(at + ms)) ms++
    return { at, offset, ms: Math.max(RELEASE_SEAM_MIN_MS, ms), from: drawn, rate }
  }
  /**
   * Moves the spring to `at`. An input stamped before the last sample (its event waited while
   * frames were drawn) replays from the previous input instead of integrating that interval a
   * second time, so the curve stays the same however late the input arrives.
   */
  private sampleTo(at: number) {
    if (this.checkpoint && this.sampledAt !== undefined && at < this.sampledAt) {
      this.x = this.checkpoint.x
      this.v = this.checkpoint.v
      this.sampledAt = this.checkpoint.sampledAt
    }
    this.integrate(at)
  }
  private keep() {
    this.checkpoint = { x: this.x, v: this.v, sampledAt: this.sampledAt }
  }
  /** Continue from a presented value and velocity (amount per second), e.g. a dragged thumb. */
  place(amount: number, velocity: number, at: number) {
    this.handOver = undefined
    this.x = amount
    this.v = velocity
    this.target = amount
    this.startAt = at
    this.sampledAt = at
    this.keep()
  }
  /** A playback copy can sample future keyframes without advancing the live contact. */
  copy() {
    const copy = new InteractivePress(this.profile, this.settleAmplitude)
    copy.x = this.x
    copy.v = this.v
    copy.target = this.target
    copy.startAt = this.startAt
    copy.sampledAt = this.sampledAt
    copy.checkpoint = this.checkpoint
    copy.handOver = this.handOver
    return copy
  }
  reset() {
    this.x = 0
    this.v = 0
    this.target = 0
    this.sampledAt = undefined
    this.checkpoint = undefined
    this.handOver = undefined
  }
  /**
   * The growth at `at`, with a late release's hand-over. Reduce Motion keeps glass at its resting
   * size (the highlight still answers).
   */
  sample(at: number, reducedMotion = false) {
    if (reducedMotion) {
      this.x = 0
      this.v = 0
      this.sampledAt = at
      return this.x
    }
    return Math.max(this.integrate(at), handOverLine(this.handOver, at))
  }
  private integrate(at: number) {
    const from = this.sampledAt ?? at
    this.sampledAt = at
    if (at <= this.startAt || at <= from) return this.x
    const { stiffness, damping } = this.target === 1 ? this.profile.press : this.profile.release
    let t = Math.max(from, this.startAt)
    // 1 ms semi-implicit Euler steps: stable for both springs, a few hundred flops per frame.
    // A retained contact may be idle for hours. Once settled, no further integration is needed.
    while (t < at && this.moving) {
      const dt = Math.min(1, at - t) / 1000
      this.v += (stiffness * (this.target - this.x) - damping * this.v) * dt
      this.x += this.v * dt
      t += dt * 1000
    }
    if (!this.moving) {
      this.x = this.target
      this.v = 0
    }
    return this.x
  }
}

/** Menu timing comes from the recorded, independently fitted native contour axes. */
export const GLASS_MENU_MORPH = {
  open: { ms: MENU_MORPH_DURATION.open },
  close: { ms: MENU_MORPH_DURATION.close },
} as const

/** Legacy scalar callers use the width axis; the renderer consumes the full pose. */
export function glassMenuMorphProgress(direction: 'open' | 'close', ms: number) {
  const width = sampleMenuMorph(direction, ms).pose.width
  return direction === 'open' ? width : 1 - width
}

/** Linear interpolation of a measured scalar channel; shared by button and menu lighting. */
export function sampleHighlightCurve(
  points: readonly (readonly number[])[],
  ms: number,
  channel = 1,
) {
  if (ms <= points[0][0]) return points[0][channel]
  for (let index = 1; index < points.length; index++) {
    const before = points[index - 1]
    const after = points[index]
    if (ms <= after[0]) {
      return (
        before[channel] +
        ((after[channel] - before[channel]) * (ms - before[0])) / (after[0] - before[0])
      )
    }
  }
  return points.at(-1)![channel]
}
/** The longest whole-shape highlight release of any kind and appearance (ms). */
export const INTERACTIVE_HIGHLIGHT_RELEASE_MS = Math.max(
  ...Object.values(GLASS_CONTACT_PHYSICS).flatMap(physics =>
    physics.light.kind === 'whole'
      ? [physics.light.releaseMs.light, physics.light.releaseMs.dark]
      : [0],
  ),
)

/**
 * White amount over a pressed button-like glass (`whole` light, GLASS_CONTACT_PHYSICS) at `at`,
 * for a press down at `downAt` and released at `upAt` (epoch ms). Surfaces light at the finger
 * instead and answer 0 here.
 */
export function interactiveHighlight(
  kind: GlassContactKind,
  appearance: 'light' | 'dark',
  downAt: number,
  upAt: number | undefined,
  at: number,
) {
  const light = GLASS_CONTACT_PHYSICS[kind].light
  if (light.kind !== 'whole') return 0
  const held = sampleHighlightCurve(light[appearance], (upAt ?? at) - downAt)
  if (upAt === undefined || at <= upAt) return held
  return held * Math.max(0, 1 - (at - upAt) / light.releaseMs[appearance])
}
/** One tint from a material tint followed by a white highlight of amount `white`. */
export function withHighlight(
  tint: readonly [number, number, number, number] | undefined,
  white: number,
): [number, number, number, number] {
  const a1 = tint?.[3] ?? 0,
    a = 1 - (1 - a1) * (1 - white)
  if (a <= 0) return [1, 1, 1, 0]
  const mix = (c: number) => ((tint ? c : 1) * a1 * (1 - white) + white) / a
  return [mix(tint?.[0] ?? 1), mix(tint?.[1] ?? 1), mix(tint?.[2] ?? 1), a]
}
