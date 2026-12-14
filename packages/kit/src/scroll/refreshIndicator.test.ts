import { expect, it } from 'vitest'
import {
  refreshArmDuration,
  refreshArmLeadInMs,
  refreshArmOmega,
  refreshArmProgress,
  refreshArmSpokeTrack,
  refreshArmTrack,
  refreshArmTravel,
  refreshSpokeOpacity,
  refreshSpokeRamps,
  refreshStepCycle,
  refreshStepLevel,
  refreshStepLevels,
  refreshVisibleSpokes,
} from './refreshIndicator.ts'

/** The finger travel at which a spoke reaches half brightness in its ramp. */
const half = (spoke: number) => {
  const [start, end] = refreshSpokeRamps[spoke]!
  return (start + end) / 2
}

it('puts each spoke on screen at half brightness where a native list does, for the same finger', () => {
  // iPhone 16e, the same 300 and 420 pt pulls. Each spoke's half-brightness point in finger travel:
  // native (median of three takes per pull), and where the previous ramps put it on screen with this
  // indicator (median of four takes on the 300 pt pull, one on the 420 pt pull). The lag between a
  // ramp's half point and the screen carries over to the new ramps.
  const previousHalf = [117, 163, 190.5, 207, 220.5, 227, 241, 251.5]
  const pulls = [
    {
      native: [157, 199, 225, 239, 250, 257, 262, 266],
      onScreen: [160.5, 210, 231.5, 246.5, 257, 266.5, 271, 280],
    },
    {
      native: [155, 210, 236, 251, 262, 269, 275, 278],
      onScreen: [161, 210, 237, 253, 265, 271, 284, 296],
    },
  ]
  for (const { native, onScreen } of pulls)
    native.forEach((nativeHalf, spoke) => {
      const lag = onScreen[spoke]! - previousHalf[spoke]!
      expect(Math.abs(half(spoke) + lag - nativeHalf)).toBeLessThanOrEqual(6)
    })
})

it('draws the spokes one by one, clockwise, fully drawn only at the arm', () => {
  expect(refreshVisibleSpokes(0)).toBe(0)
  expect(refreshVisibleSpokes(refreshArmTravel)).toBe(8)
  for (let travel = 0; travel <= refreshArmTravel; travel += 5)
    for (let spoke = 1; spoke < 8; spoke += 1)
      expect(refreshSpokeOpacity(spoke, travel)).toBeLessThanOrEqual(
        refreshSpokeOpacity(spoke - 1, travel),
      )
  // Native is fully drawn at its arm; so is this control, and not before.
  for (let spoke = 0; spoke < 8; spoke += 1)
    expect(refreshSpokeOpacity(spoke, refreshArmTravel)).toBe(1)
  expect(refreshSpokeOpacity(7, refreshArmTravel - 5)).toBeLessThan(1)
  // A fixed function of travel: a pull that pauses or reverses shows the same spokes at the same
  // travel, never more than it showed on the way down.
  for (let spoke = 0; spoke < 8; spoke += 1)
    for (let travel = 0; travel < refreshArmTravel; travel += 1)
      expect(refreshSpokeOpacity(spoke, travel)).toBeLessThanOrEqual(
        refreshSpokeOpacity(spoke, travel + 1),
      )
})

it('turns half a revolution at the native pace for the finger speed this control reads at its arm', () => {
  // This control's finger-speed estimate at its arm: about 290 pt/s on the eased 300 pt pull and
  // 900 pt/s on the 420 pt pull. Native turned at 3.3-3.4 /s and 6.3-6.5 /s on those pulls.
  expect(refreshArmOmega(290)).toBeCloseTo(3.4, 2)
  expect(refreshArmOmega(250)).toBeCloseTo(3.4, 2)
  expect(refreshArmOmega(330)).toBeLessThan(3.65)
  expect(refreshArmOmega(895)).toBeGreaterThanOrEqual(6.4)
  expect(refreshArmOmega(895)).toBeLessThanOrEqual(6.5)
  expect(refreshArmOmega(5000)).toBe(6.5)
  // Native: 90 degrees about 500 ms after a slow arm, about 262 ms after a fast one.
  const quarter = (omega: number) => {
    let ms = 0
    while (refreshArmProgress(omega, ms) < 0.5) ms += 1
    return ms
  }
  expect(quarter(refreshArmOmega(290))).toBeGreaterThan(470)
  expect(quarter(refreshArmOmega(290))).toBeLessThan(510)
  expect(quarter(refreshArmOmega(900))).toBeGreaterThan(245)
  expect(quarter(refreshArmOmega(900))).toBeLessThan(275)
  const omega = refreshArmOmega(400)
  expect(180 * (1 - refreshArmProgress(omega, refreshArmDuration(omega)))).toBeLessThan(0.2)
})

/** The turn's angle at a time after its start, as the keyframe track interpolates it. */
function trackAngle(omega: number, ms: number, leadIn = 0) {
  const { duration, samples } = refreshArmTrack(omega, leadIn)
  const offset = Math.min(1, Math.max(0, ms / duration))
  const next = samples.findIndex(sample => sample.offset >= offset)
  if (next <= 0) return 180 * samples[Math.max(0, next)]!.progress
  const a = samples[next - 1]!
  const b = samples[next]!
  return (
    180 * (a.progress + ((offset - a.offset) / (b.offset - a.offset)) * (b.progress - a.progress))
  )
}

it('holds flat for the lead-in, then turns from rest and faster every frame, at 60 and 120 Hz', () => {
  // The first frame rotated past 0.4° on native showed 0.5-3.6°, each following frame turning more.
  for (const omega of [refreshArmOmega(290), refreshArmOmega(900)])
    for (const hz of [60, 120]) {
      const frame = 1000 / hz
      const angles = Array.from({ length: 40 }, (_, k) =>
        trackAngle(omega, k * frame, refreshArmLeadInMs),
      )
      for (let k = 0; k * frame <= refreshArmLeadInMs; k += 1) expect(angles[k]).toBe(0)
      const first = angles.findIndex(angle => angle > 0.4)
      expect(angles[first]!).toBeGreaterThanOrEqual(0.5)
      expect(angles[first]!).toBeLessThanOrEqual(3.6)
      const moving = angles.slice(first - 1)
      for (let k = 2; k <= 8; k += 1)
        expect(moving[k]! - moving[k - 1]!).toBeGreaterThan(moving[k - 1]! - moving[k - 2]!)
    }
  const { duration } = refreshArmTrack(3.4, refreshArmLeadInMs)
  expect(trackAngle(3.4, duration, refreshArmLeadInMs)).toBe(180)
  // The hand-over holds the spokes fully drawn for the same lead-in, so it stays in step with the
  // turn: its curve at a given time after the lead-in matches the one without a lead-in.
  for (let spoke = 0; spoke < 8; spoke += 1) {
    const plain = refreshArmSpokeTrack(spoke, 3.4)
    const led = refreshArmSpokeTrack(spoke, 3.4, refreshArmLeadInMs)
    expect(led.duration).toBe(plain.duration + refreshArmLeadInMs)
    expect(led.frames[0]!.opacity).toBe(1)
    plain.frames.forEach((frame, index) => {
      const shifted = led.frames[index + 1]!
      expect(shifted.opacity).toBe(frame.opacity)
      expect(shifted.offset * led.duration).toBeCloseTo(
        frame.offset * plain.duration + refreshArmLeadInMs,
        6,
      )
    })
  }
})

it('draws the spokes as native counts them, evaluated from the ramps', () => {
  // How many spokes are drawn, and which is half bright, at points along the pull (finger travel).
  expect(refreshVisibleSpokes(5)).toBe(0)
  expect(refreshVisibleSpokes(20)).toBe(1)
  expect(refreshVisibleSpokes(100)).toBe(2)
  expect(refreshVisibleSpokes(130)).toBe(3)
  expect(refreshVisibleSpokes(160)).toBe(4)
  expect(refreshVisibleSpokes(175)).toBe(5)
  expect(refreshVisibleSpokes(182)).toBe(6)
  expect(refreshVisibleSpokes(190)).toBe(8)
  const halfway = [112, 157.5, 187, 202, 215.5, 221, 232, 238]
  halfway.forEach((travel, spoke) => {
    expect(refreshSpokeOpacity(spoke, travel)).toBeCloseTo(0.5, 2)
    expect(refreshSpokeOpacity(spoke, travel - 20)).toBeLessThan(0.5)
    expect(refreshSpokeOpacity(spoke, travel + 20)).toBeGreaterThan(0.5)
  })
})

it('shifts each step cycle by the lead-in, so it meets the hand-over where the hand-over ends', () => {
  const cycleLevel = (spoke: number, ms: number) => {
    const at = (((ms % 1000) + 1000) % 1000) / 1000
    return refreshStepCycle(spoke, refreshArmLeadInMs)
      .filter(frame => frame.offset <= at + 1e-12)
      .at(-1)!.opacity
  }
  for (let spoke = 0; spoke < 8; spoke += 1) {
    // Mid-step after the lead-in, the cycle shows the level the unshifted steps show then.
    for (let step = 0; step < 8; step += 1)
      expect(cycleLevel(spoke, refreshArmLeadInMs + (step + 0.5) * 125)).toBe(
        refreshStepLevel(spoke, (step + 0.5) * 125),
      )
    // Where the hand-over ends, it and the cycle agree, so nothing jumps when the hand-over lets go.
    for (const omega of [3.4, 6.5]) {
      const track = refreshArmSpokeTrack(spoke, omega, refreshArmLeadInMs)
      expect(
        Math.abs(track.frames.at(-1)!.opacity - cycleLevel(spoke, track.duration - 0.02)),
      ).toBeLessThan(0.002)
    }
  }
})

it('steps a linear gradient from 0.59 at the head to a dark eighth spoke', () => {
  expect(refreshStepLevels).toHaveLength(8)
  expect(refreshStepLevels[0]).toBe(0.59)
  expect(refreshStepLevels[7]).toBe(0)
  // Native 8-bit levels over 130 for the fully drawn indicator, within two levels.
  const native = [77, 66, 56, 45, 34, 23, 12, 0]
  refreshStepLevels.forEach((level, behind) =>
    expect(Math.abs(level * 130 - native[behind]!)).toBeLessThanOrEqual(2),
  )
})

it('hands each spoke over from fully drawn to the stepping gradient as the turn settles', () => {
  for (const omega of [3.4, 6.5]) {
    for (let spoke = 0; spoke < 8; spoke += 1) {
      const { duration, frames } = refreshArmSpokeTrack(spoke, omega)
      expect(frames[0]!.opacity).toBe(1)
      // At the end the spoke is exactly where its endless cycle is, so the hand-over is seamless.
      expect(frames.at(-1)!.offset).toBe(1)
      expect(Math.abs(frames.at(-1)!.opacity - refreshStepLevel(spoke, duration))).toBeLessThan(
        0.002,
      )
      // Offsets only grow.
      for (let index = 1; index < frames.length; index += 1)
        expect(frames[index]!.offset).toBeGreaterThanOrEqual(frames[index - 1]!.offset)
    }
  }
  // Midway through a slow turn (ω 3.4 at 0.63 s: 35% of the fully drawn spoke left), native's dimmest
  // and brightest spokes read 0.38 and 0.75 of fully drawn.
  const levels = Array.from({ length: 8 }, (_, spoke) => {
    const { duration, frames } = refreshArmSpokeTrack(spoke, 3.4)
    return frames.find(frame => frame.offset * duration >= 630)!.opacity
  })
  expect(Math.min(...levels)).toBeGreaterThan(0.33)
  expect(Math.min(...levels)).toBeLessThan(0.43)
  expect(Math.max(...levels)).toBeGreaterThan(0.7)
  expect(Math.max(...levels)).toBeLessThan(0.8)
})

it('steps the head clockwise one spoke every 125 ms', () => {
  // Spoke 0 leads at the arm; 125 ms later spoke 1 does, with spoke 0 one behind.
  expect(refreshStepLevel(0, 0)).toBe(refreshStepLevels[0])
  expect(refreshStepLevel(1, 0)).toBe(refreshStepLevels[7])
  expect(refreshStepLevel(1, 125)).toBe(refreshStepLevels[0])
  expect(refreshStepLevel(0, 125)).toBe(refreshStepLevels[1])
  expect(refreshStepLevel(0, 1000)).toBe(refreshStepLevels[0])
  // Each spoke's endless cycle starts where that spoke is at the arm and holds every level for a
  // whole step, changing in 0.01 ms.
  for (let spoke = 0; spoke < 8; spoke += 1) {
    const cycle = refreshStepCycle(spoke)
    expect(cycle[0]!.opacity).toBe(refreshStepLevel(spoke, 0))
    expect(cycle.at(-1)!.opacity).toBe(refreshStepLevel(spoke, 0))
    for (let step = 0; step < 8; step += 1) {
      const at = (step + 0.5) / 8
      const frame = cycle.filter(keyframe => keyframe.offset <= at).at(-1)!
      expect(frame.opacity).toBe(refreshStepLevel(spoke, (step + 0.5) * 125))
    }
  }
})
