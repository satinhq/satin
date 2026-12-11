import type { NavigationReleaseDecision } from './releaseDecision.ts'
/* iOS 27 UIPanGestureRecognizer velocityInView:, recorded in measured-reference. */
export const NAVIGATION_PREVIOUS_SEGMENT_WEIGHT = 0.8
export const NAVIGATION_CURRENT_SEGMENT_WEIGHT = 0.2

export type ReleaseVelocityTracker = Readonly<{
  record(position: number, time: number): number
  release(time: number): number
}>

/** Blend two consecutive movement segments, not the whole gesture or an OLS
 * window. UIKit retains this velocity until another movement updates it. */
export function createReleaseVelocityTracker(): ReleaseVelocityTracker {
  let previousPosition: number | undefined
  let previousTime = 0
  let previousSegment: number | undefined
  let velocity = 0
  return Object.freeze({
    release() {
      return velocity
    },
    record(position, time) {
      if (!Number.isFinite(position) || !Number.isFinite(time)) return velocity
      if (previousPosition === undefined) {
        previousPosition = position
        previousTime = time
        return velocity
      }
      const seconds = (time - previousTime) / 1_000
      if (seconds <= 0) return velocity
      const segment = (position - previousPosition) / seconds
      velocity =
        previousSegment === undefined
          ? segment
          : NAVIGATION_CURRENT_SEGMENT_WEIGHT * segment +
            NAVIGATION_PREVIOUS_SEGMENT_WEIGHT * previousSegment
      previousPosition = position
      previousTime = time
      previousSegment = segment
      return velocity
    },
  })
}

/** A finger that rests before lifting keeps its full speed for one touch-sample interval, then
 * loses it linearly until none is left after NAVIGATION_RESTED_SAMPLES intervals, and never
 * sooner than NAVIGATION_RESTED_MIN_MS. UIKit's two-segment velocity (above) is zero after two
 * stationary samples; the third absorbs the error in when the lift arrives, measured as about
 * one 16.7 ms frame on iPhone 16e. Nothing shows that error shrinks at higher touch rates, so the
 * 50 ms of that measurement is a floor (higher rates are unverified). */
export const NAVIGATION_RESTED_SAMPLES = 3
export const NAVIGATION_RESTED_MIN_MS = 50
/** The 60 Hz touch-sample interval of iPhone 16e: the calibration used until a gesture has
 * measured its own (median touchmove gap, 4-34 ms). */
export const NAVIGATION_TOUCH_SAMPLE_MS = 1000 / 60
/** Below this speed a back-swipe release settles anyway (motion.ts): a resting finger's speed
 * reference never relaxes under it, so a sub-point shift after a long rest stays a rest. */
export const NAVIGATION_SETTLE_SPEED_PX_PER_SECOND = 150

/** The touch-sample interval: a measured one when plausible, else the 60 Hz calibration. */
export function touchSampleInterval(measured: number | undefined) {
  return measured !== undefined && Number.isFinite(measured) && measured >= 4 && measured <= 34
    ? measured
    : NAVIGATION_TOUCH_SAMPLE_MS
}

/** The share of its speed a finger keeps after resting `stillMs` (an endless rest keeps none). */
export function restRemaining(stillMs: number, interval: number) {
  if (Number.isNaN(stillMs)) return 1
  const rested = Math.max(NAVIGATION_RESTED_MIN_MS, NAVIGATION_RESTED_SAMPLES * interval)
  return Math.min(1, Math.max(0, (rested - stillMs) / (rested - interval)))
}

/** The speed a release starts at after the finger rested before lifting. UIKit keeps sampling a
 * resting finger and its velocity decays to zero; WebKit delivers no touchmove without movement,
 * so the lift still carries the last moving velocity. Continuous in the rest, so neighbouring
 * lifts start alike; an endless rest has no speed and a non-finite speed counts as none. */
export function restedVelocity(
  velocity: number,
  decision?: Pick<NavigationReleaseDecision, 'stillMs' | 'touchSampleMs' | 'movingSpeed'>,
) {
  if (!Number.isFinite(velocity)) return 0
  const interval = touchSampleInterval(decision?.touchSampleMs)
  // Never faster than the finger really moved last: a lift a point away after a rest, or a slow
  // resume after a pause, keeps the recognizer's blend near the old speed.
  const moving = decision?.movingSpeed
  const speed =
    moving !== undefined && Number.isFinite(moving)
      ? Math.sign(velocity) * Math.min(Math.abs(velocity), moving)
      : velocity
  return speed * restRemaining(decision?.stillMs ?? 0, interval)
}

/** Where a finger's current rest began, how fast it was moving, and its touch-sample gaps: kept
 * per contact by the touch and pointer back gestures. */
export type RestState = {
  movedAt?: number
  sampledAt?: number
  movingSpeed?: number
  sampleGaps?: number[]
}

/** Advances where the finger's rest began by the share of its earlier speed this sample carried:
 * a sample as fast as before ends the rest; a sub-point shift after a long rest (a lift landing a
 * point away) barely shortens it. Continuous in the sample's distance, so a lift 0.99 and 1 pt
 * away read alike. WebKit sends nothing while the finger rests, so a sample's speed is measured
 * over at most one sample interval (the finger cannot have started moving earlier than that), and
 * the reference speed relaxes as the rest lengthens, never below the speed at which a release
 * settles anyway. A moving touchmove's gap also measures the touch-sample interval. */
export function advanceRest(
  arbitration: RestState,
  previousX: number,
  x: number,
  time: number,
  move: boolean,
) {
  const last = arbitration.sampledAt
  if (arbitration.movedAt === undefined || last === undefined) arbitration.movedAt = time
  else if (time > last) {
    const interval = touchSampleInterval(medianGap(arbitration.sampleGaps))
    const gap = time - last
    const speed = (Math.abs(x - previousX) / Math.min(gap, interval)) * 1000
    const reference = Math.max(
      NAVIGATION_SETTLE_SPEED_PX_PER_SECOND,
      (arbitration.movingSpeed ?? 0) * restRemaining(time - arbitration.movedAt, interval),
    )
    const share = Math.min(1, speed / reference)
    arbitration.movedAt += (time - arbitration.movedAt) * share
    arbitration.movingSpeed = reference + (speed - reference) * share
    // Only a moving touchmove delivered at the sampling rate measures the interval: a resting
    // finger is not sampled, and the first move after a pause spans the pause.
    if (move && share > 0.5 && gap < 2 * interval) {
      const gaps = (arbitration.sampleGaps ??= [])
      gaps.push(gap)
      if (gaps.length > 9) gaps.shift()
    }
  }
  arbitration.sampledAt = Math.max(last ?? time, time)
}

/** How the finger rested before lifting at `time`: what restedVelocity needs. */
export function restOf(arbitration: RestState, time: number) {
  return {
    stillMs: arbitration.movedAt === undefined ? undefined : time - arbitration.movedAt,
    touchSampleMs: medianGap(arbitration.sampleGaps),
    movingSpeed: arbitration.movingSpeed,
  }
}

/** The median touchmove gap, once there are enough to trust (undefined before). */
export function medianGap(gaps: readonly number[] | undefined) {
  if (!gaps || gaps.length < 3) return undefined
  const sorted = [...gaps].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}
