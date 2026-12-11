import { expect, it } from 'vitest'
import { TabMotion, TAB_COMPACT_PHONE_MOTION } from '../../../../glass/dist/lens/tabMotion.js'
import {
  NATIVE_HELD_PHONE_COMPACT,
  NATIVE_HELD_TOP_TAB,
  PHONE_TAB_SELECTION_HEIGHT,
  tabHeldGeometry,
} from '../../../../glass/dist/webgpu/interactionProfiles.js'

it('gives every full-height bottom bar the phone held lens at any tab count, and no other bar', () => {
  for (const [width, dockWidth] of [
    [92, 348],
    [94, 274],
    [94, 188],
    [84, 348],
  ])
    expect(tabHeldGeometry(width, PHONE_TAB_SELECTION_HEIGHT, dockWidth, 'bottom', true)).toBe(
      NATIVE_HELD_PHONE_COMPACT,
    )
  expect(tabHeldGeometry(85, 36, 320, 'top')).toBe(NATIVE_HELD_TOP_TAB)
  expect(tabHeldGeometry(85, PHONE_TAB_SELECTION_HEIGHT, 320, 'top', true)).toBe(
    NATIVE_HELD_TOP_TAB,
  )
  // Bars outside the measured phone layout keep the default lens, whatever their pill size.
  expect(tabHeldGeometry(96, 52, 360)).toBeUndefined()
  expect(tabHeldGeometry(92, PHONE_TAB_SELECTION_HEIGHT, 348)).toBeUndefined()
  expect(tabHeldGeometry(80, 36, 348)).toBeUndefined()
})

it('keeps the compact-phone moving lens wide and flat while dragging, and recovers its height when braking', () => {
  const centres = [49.5, 132.5, 215.5, 298.5]
  const motion = new TabMotion(
    TAB_COMPACT_PHONE_MOTION,
    tabHeldGeometry(91.7, PHONE_TAB_SELECTION_HEIGHT, 348, 'bottom', true),
  )
  motion.configure(centres, 91.7, PHONE_TAB_SELECTION_HEIGHT, 348, {
    selected: 0,
    parameters: TAB_COMPACT_PHONE_MOTION,
    heldGeometry: tabHeldGeometry(91.7, PHONE_TAB_SELECTION_HEIGHT, 348, 'bottom', true),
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
  // Braking to rest at Tab 3 contracts horizontally and recovers its height.
  let brakeMaxH = midH
  let brakeMinW = midW
  for (let t = 1116; t <= 1350; t += 16) {
    motion.sample(t, false)
    brakeMaxH = Math.max(brakeMaxH, motion.frame.height)
    brakeMinW = Math.min(brakeMinW, motion.frame.width)
  }
  expect(brakeMaxH).toBeGreaterThan(midH + 1.5)
  expect(brakeMaxH).toBeLessThanOrEqual(NATIVE_HELD_PHONE_COMPACT.height + 2.5)
  expect(brakeMinW).toBeLessThan(midW - 5)
})

it('holds the same lens over a bar at every width: its selection plus a fixed width, one height', () => {
  // Native held lens over tab 1 on 402, 420 and 440 pt iPhones: selection + 20.2-20.4 pt wide,
  // 72.5-72.8 pt tall at every width. Selections from the bar rule: 95, 99.5, 104.5 pt.
  const held = tabHeldGeometry(95, PHONE_TAB_SELECTION_HEIGHT, 360, 'bottom', true)!
  for (const [dock, selection] of [
    [360, 95],
    [378, 99.5],
    [398, 104.5],
  ] as const) {
    const first = 4 + selection / 2
    const step = (dock - 2 * first) / 3
    const centres = [0, 1, 2, 3].map(index => first + step * index)
    const motion = new TabMotion(TAB_COMPACT_PHONE_MOTION, held)
    motion.configure(centres, selection, PHONE_TAB_SELECTION_HEIGHT, dock, {
      selected: 1,
      parameters: TAB_COMPACT_PHONE_MOTION,
      heldGeometry: held,
    })
    motion.down(centres[1]!, 1, 0, 31)
    for (let at = 16; at <= 1200; at += 16) motion.sample(at, false)
    expect(motion.frame.width - selection).toBeCloseTo(held.widthDelta, 1)
    expect(motion.frame.height).toBeCloseTo(held.height, 1)
  }
})
