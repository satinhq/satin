import { expect, it } from 'vitest'
import {
  TabMotion,
  TAB_COMPACT_PHONE_MOTION,
  TAB_INTERACTIVE_MOTION,
} from '../../../../glass/dist/lens/tabMotion.js'
import {
  NATIVE_HELD_PHONE_COMPACT,
  NATIVE_HELD_TAB,
  NATIVE_HELD_TOP_TAB,
  tabHeldGeometry,
} from '../../../../glass/dist/webgpu/interactionProfiles.js'

it('reaches the observed native held tab bounds and preserves its original rest', () => {
  const motion = new TabMotion(TAB_INTERACTIVE_MOTION, tabHeldGeometry(107.5, 54, 398))
  motion.configure([59.25, 153.75, 248.25, 342.75], 107.5, 54, 398)
  motion.reset(0)
  const rest = motion.capsule()
  motion.down(59.25, 0, 1000)
  for (let t = 1000; t <= 2200; t += 10) motion.sample(t, false)
  const c = motion.capsule()
  expect(c.centerX - c.halfWidth + 21).toBeCloseTo(9.7889447236, 3)
  expect(c.halfWidth * 2).toBeCloseTo(127.7144342402, 5)
  expect(c.halfHeight * 2).toBeCloseTo(72.486570785, 5)
  expect(motion.needsFrame).toBe(false)
  motion.reset(0)
  expect(motion.capsule()).toEqual(rest)
})

it('gates compact-phone held geometry strictly to the measured 348 pt four-tab bar', () => {
  expect(tabHeldGeometry(91.7, 54, 348)).toBe(NATIVE_HELD_PHONE_COMPACT)
  expect(tabHeldGeometry(107.5, 54, 398)).toBe(NATIVE_HELD_TAB)
  expect(tabHeldGeometry(85, 36, 320, 'top')).toBe(NATIVE_HELD_TOP_TAB)
  // Unmeasured layouts (402 pt phone, 3/5 tabs, narrowed search dock, iPad split-view) stay untouched.
  expect(tabHeldGeometry(96, 52, 360)).toBeUndefined()
  expect(tabHeldGeometry(95.5, 54, 360)).toBeUndefined()
  expect(tabHeldGeometry(120, 54, 348)).toBeUndefined()
  expect(tabHeldGeometry(74.7, 54, 348)).toBeUndefined()
  expect(tabHeldGeometry(91.7, 54, 274)).toBeUndefined()
  expect(tabHeldGeometry(91.7, 54, 320)).toBeUndefined()
})

it('keeps the compact-phone moving lens wide and flat while dragging, and contracts taller when braking', () => {
  const centres = [49.5, 132.5, 215.5, 298.5]
  const motion = new TabMotion(TAB_COMPACT_PHONE_MOTION, tabHeldGeometry(91.7, 54, 348))
  motion.configure(centres, 91.7, 54, 348, {
    selected: 0,
    parameters: TAB_COMPACT_PHONE_MOTION,
    heldGeometry: tabHeldGeometry(91.7, 54, 348),
  })
  // Hold 200 ms on Tab 0, drag smoothly across at ~275 pt/s, then hold 250 ms at Tab 3.
  motion.down(49.5, 0, 0)
  for (let t = 16; t <= 200; t += 16) motion.sample(t, false)
  const heldW = motion.frame.width
  const heldH = motion.frame.height
  let midW = 0
  let midH = 0
  for (let t = 216; t <= 1100; t += 16) {
    const x = 49.5 + ((298.5 - 49.5) * (t - 200)) / 900
    motion.move(x)
    motion.sample(t, false)
    if (t >= 600 && t <= 700 && midW === 0) {
      midW = motion.frame.width
      midH = motion.frame.height
    }
  }
  // Mid-drag is wide and flat (wider and flatter than stationary hold).
  expect(midW).toBeGreaterThan(heldW)
  expect(midH).toBeLessThan(heldH)
  expect(midW).toBeGreaterThan(112)
  expect(midH).toBeLessThan(72.5)
  // Braking to rest at Tab 3 contracts horizontally and grows taller.
  let brakeMaxH = midH
  let brakeMinW = midW
  for (let t = 1116; t <= 1350; t += 16) {
    motion.sample(t, false)
    brakeMaxH = Math.max(brakeMaxH, motion.frame.height)
    brakeMinW = Math.min(brakeMinW, motion.frame.width)
  }
  expect(brakeMaxH).toBeGreaterThan(midH + 5)
  expect(brakeMinW).toBeLessThan(midW - 5)
})

it('keeps the 440 pt bar on its slower interactive follow and default shape response', () => {
  const wideCentres = [59.25, 153.75, 248.25, 342.75]
  const wide = new TabMotion(TAB_INTERACTIVE_MOTION, tabHeldGeometry(107.5, 54, 398))
  wide.configure(wideCentres, 107.5, 54, 398, {
    selected: 0,
    parameters: TAB_INTERACTIVE_MOTION,
    heldGeometry: tabHeldGeometry(107.5, 54, 398),
  })
  const compactCentres = [49.5, 132.5, 215.5, 298.5]
  const compact = new TabMotion(TAB_COMPACT_PHONE_MOTION, tabHeldGeometry(91.7, 54, 348))
  compact.configure(compactCentres, 91.7, 54, 348, {
    selected: 0,
    parameters: TAB_COMPACT_PHONE_MOTION,
    heldGeometry: tabHeldGeometry(91.7, 54, 348),
  })
  wide.down(wideCentres[0]!, 0, 0)
  compact.down(compactCentres[0]!, 0, 0)
  for (let t = 16; t <= 160; t += 16) {
    wide.sample(t, false)
    compact.sample(t, false)
  }
  // Equal 100 pt step drag: compact phone bar tracks closer than the unchanged 440 pt bar.
  wide.move(wideCentres[0]! + 100)
  compact.move(compactCentres[0]! + 100)
  wide.sample(220, false)
  compact.sample(220, false)
  const wideTravel = wide.frame.centre - wideCentres[0]!
  const compactTravel = compact.frame.centre - compactCentres[0]!
  expect(wideTravel).toBeGreaterThan(20)
  expect(compactTravel).toBeGreaterThan(wideTravel)
  expect(NATIVE_HELD_TAB.shape).toBeUndefined()
  expect(NATIVE_HELD_TOP_TAB.shape).toBeUndefined()
})
