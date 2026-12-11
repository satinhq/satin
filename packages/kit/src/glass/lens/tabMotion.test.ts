import { describe, expect, it } from 'vitest'
import {
  TabMotion,
  TAB_COMPACT_PHONE_MOTION,
  TAB_INTERACTIVE_MOTION,
  TAB_MOTION,
  nearestTab,
  tabVerticalPull,
} from '../../../../glass/dist/lens/tabMotion.js'
import {
  NATIVE_HELD_PHONE_COMPACT,
  NATIVE_HELD_TOP_TAB,
} from '../../../../glass/dist/webgpu/interactionProfiles.js'

describe('tab interaction lifecycle', () => {
  it('starts an unselected-tab press on down and preserves its trajectory on up', () => {
    const held = new TabMotion()
    const tapped = new TabMotion()
    for (const motion of [held, tapped]) {
      motion.down(223, 2, 100)
      motion.sample(150, false)
      expect(motion.frame.centre).toBeGreaterThan(53)
      expect(motion.selected).toBe(0)
    }
    const releaseFrame = { ...tapped.frame }
    const releaseMix = tapped.lensMix
    tapped.up(150)
    tapped.sample(150, false)
    expect(tapped.frame).toEqual(releaseFrame)
    expect(tapped.lensMix).toBe(releaseMix)
    held.sample(200, false)
    tapped.sample(200, false)
    expect(tapped.frame.centre).toBeCloseTo(held.frame.centre, 8)
    expect(tapped.frame.height).toBeGreaterThan(52)
    held.sample(1100, false)
    expect(held.active).toBe(true)
    expect(held.lensMix).toBe(1)
    held.up(1100)
    held.sample(1100, false)
    expect(held.lensMix).toBe(1)
    held.sample(1800, false)
    expect(held.selected).toBe(2)
    expect(held.active).toBe(false)
  })
  it('keeps selection until release settles, including the native halfway destination', () => {
    const motion = new TabMotion()
    motion.down(53, 0, 0)
    motion.move(179)
    motion.sample(600, false)
    expect(motion.selected).toBe(0)
    motion.up(600)
    motion.sample(900, false)
    expect(motion.selected).toBe(0)
    expect(motion.sample(1300, false)).toBe(1)
    expect(motion.frame).toEqual({ centre: 138, width: 96, height: 52 })
    expect(nearestTab(180.5)).toBe(1)
  })

  it('cancels a drag back to the committed tab and permits the next gesture', () => {
    const motion = new TabMotion()
    motion.reset(1)
    motion.down(138, 1, 100)
    motion.move(308)
    motion.sample(300, false)
    motion.up(300, true)
    motion.sample(1000, false)
    expect(motion.selected).toBe(1)
    expect(motion.active).toBe(false)
    expect(motion.down(138, 1, 1100)).toBe(true)
    expect(motion.down(223, 2, 1110)).toBe(false)
  })

  it('jumps to the selected endpoint when Reduced Motion changes during travel', () => {
    const motion = new TabMotion()
    motion.select(3, 100)
    motion.sample(200, false)
    expect(motion.selected).toBe(0)
    expect(motion.sample(201, true)).toBe(3)
    expect(motion.frame).toEqual({ centre: 308, width: 96, height: 52 })
    expect(motion.active).toBe(false)
  })

  it('retargets from the presented position without a discontinuity', () => {
    const motion = new TabMotion()
    motion.select(3, 100)
    motion.sample(200, false)
    const before = { ...motion.frame }
    motion.select(0, 200)
    motion.sample(200, false)
    expect(motion.frame).toEqual(before)
    motion.sample(900, false)
    expect(motion.frame.centre).toBe(53)
  })

  it('preserves the presented lens when a second finger-down interrupts travel', () => {
    const motion = new TabMotion()
    motion.select(3, 100)
    motion.sample(200, false)
    const before = { ...motion.frame }
    const lens = motion.lensMix
    motion.down(53, 0, 200)
    motion.sample(200, false)
    expect(motion.frame).toEqual(before)
    expect(motion.lensMix).toBe(lens)
  })

  it('keeps a held clear lens continuous when a drag releases onto another tab', () => {
    const motion = new TabMotion()
    motion.down(53, 0, 100)
    motion.move(179)
    motion.sample(700, false)
    expect(motion.lensMix).toBe(1)
    motion.up(700)
    motion.sample(700, false)
    expect(motion.lensMix).toBe(1)
    motion.sample(750, false)
    expect(motion.lensMix).toBeGreaterThan(0)
    expect(motion.lensMix).toBeLessThan(1)
    motion.sample(1000, false)
    expect(motion.lensMix).toBe(0)
    motion.sample(1400, false)
    expect(motion.lensMix).toBe(0)
    expect(motion.selected).toBe(1)
  })
})

it('clear lens follows contact, returns to frost and skips Reduced Motion', () => {
  const motion = new TabMotion()
  motion.down(53, 0, 100)
  motion.sample(400, false)
  expect(motion.lensMix).toBe(1)
  motion.up(400)
  motion.sample(450, false)
  expect(motion.lensMix).toBeGreaterThan(0)
  expect(motion.lensMix).toBeLessThan(1)
  motion.sample(1100, false)
  expect(motion.lensMix).toBe(0)
  motion.down(53, 0, 1200)
  motion.sample(1600, true)
  expect(motion.lensMix).toBe(0)
})

// The stationary endpoint is delivered repeatedly by the Simulator HID path.
// Its displayed centre has stopped; pressure against a clamp is not velocity.
it.each([
  [-16, 0, 53],
  [376, 3, 308],
])('relaxes strain while held past end %s', (edge, selected, centre) => {
  const motion = new TabMotion()
  motion.reset(selected)
  motion.down(centre, selected, 100)
  for (let now = 116; now <= 2100; now += 16) {
    motion.move(edge)
    motion.sample(now, false)
  }
  expect(motion.lensMix).toBe(1)
  expect(motion.frame.width).toBeCloseTo(119, 2)
  expect(motion.frame.height).toBeCloseTo(73, 2)
})

it('always submits the exact resting capsule after completed and cancelled boundary gestures', () => {
  for (const hz of [30, 60, 120])
    for (const initial of [0, 1, 2, 3]) {
      for (const edge of [-100, -16, 0, 53, 308, 360, 500]) {
        for (const duration of [16, 100, 200, 1600])
          for (const hold of [0, 800]) {
            for (const cancelled of [false, true])
              for (const reduced of [false, true]) {
                const motion = new TabMotion(),
                  centres = [53, 138, 223, 308]
                motion.reset(initial)
                motion.down(centres[initial], initial, 100)
                let now = 100
                for (; now < 100 + duration; now += 1000 / hz) {
                  motion.move(
                    centres[initial] + ((edge - centres[initial]) * (now - 100)) / duration,
                  )
                  motion.sample(now, reduced)
                }
                motion.move(edge)
                motion.sample(now, reduced)
                const arrival = now
                for (; now < arrival + hold; now += 1000 / hz) motion.sample(now, reduced)
                motion.up(now, cancelled)
                const target = cancelled ? initial : nearestTab(edge)
                motion.sample(now + 651, reduced)
                expect(motion.active).toBe(false)
                expect(motion.lensMix).toBe(0)
                expect(motion.selected).toBe(target)
                expect(motion.frame).toEqual({ centre: centres[target], width: 96, height: 52 })
                expect(motion.capsule()).toEqual({
                  centerX: centres[target],
                  centerY: 31,
                  halfWidth: 48,
                  halfHeight: 26,
                  radius: 26,
                })
                motion.sample(now + 2000, reduced)
                expect(motion.frame).toEqual({ centre: centres[target], width: 96, height: 52 })
              }
          }
      }
    }
})

it('carries flick velocity and dimensions across finger-up, including after frost', () => {
  const motion = new TabMotion()
  motion.down(53, 0, 100)
  for (let t = 110; t <= 400; t += 10) motion.sample(t, false)
  for (let t = 410; t <= 500; t += 10) {
    motion.move(53 + (t - 400) * 1.7)
    motion.sample(t, false)
  }
  const before = { ...motion.frame }
  motion.up(500)
  motion.sample(500, false)
  expect(motion.frame).toEqual(before)
  motion.sample(501, false)
  expect(motion.frame.centre - before.centre).toBeGreaterThan(1)
  for (let t = 510; t <= 640; t += 10) motion.sample(t, false)
  expect(motion.lensMix).toBe(0)
  expect(motion.active).toBe(true)
  expect(motion.frame.height).not.toBe(52)
  motion.sample(1151, false)
  expect(motion.frame).toEqual({ centre: 223, width: 96, height: 52 })
})

it('keeps a frosted release alive through its small size rebound', () => {
  const motion = new TabMotion()
  motion.down(223, 2, 100)
  for (let t = 110; t <= 1000; t += 10) motion.sample(t, false)
  motion.up(1000)
  for (let t = 1010; t <= 1240; t += 10) motion.sample(t, false)
  expect(motion.lensMix).toBe(0)
  expect(motion.frame.height).toBeLessThan(52)
  expect(motion.active).toBe(true)
  motion.sample(1651, false)
  expect(motion.frame).toEqual({ centre: 223, width: 96, height: 52 })
})

it('preserves the frosted deformed frame when another contact interrupts release', () => {
  const motion = new TabMotion()
  motion.down(53, 0, 100)
  for (let t = 110; t <= 400; t += 10) motion.sample(t, false)
  for (let t = 410; t <= 500; t += 10) {
    motion.move(53 + (t - 400) * 1.7)
    motion.sample(t, false)
  }
  motion.up(500)
  for (let t = 510; t <= 700; t += 10) motion.sample(t, false)
  const before = { ...motion.frame }
  expect(motion.lensMix).toBe(0)
  motion.down(138, 1, 700)
  motion.sample(700, false)
  expect(motion.frame).toEqual(before)
})

it('preserves the configured two-tab endpoint through the final sample', () => {
  const motion = new TabMotion()
  motion.configure([105.5, 294.5], 184, 52, 398)
  motion.down(294.5, 1, 100)
  motion.sample(117, false)
  motion.up(130)
  for (let at = 134; at < 1200; at += 17) motion.sample(at, false)
  expect(motion.active).toBe(false)
  expect(motion.frame).toEqual({ centre: 294.5, width: 184, height: 52 })
  expect(motion.lensMix).toBe(0)
})

it('returns the released selection while preserving the in-flight pill', () => {
  const motion = new TabMotion()
  motion.down(138, 1, 100)
  motion.sample(150, false)
  const before = { ...motion.frame }
  expect(motion.up(150)).toBe(1)
  expect(motion.active).toBe(true)
  expect(motion.frame).toEqual(before)
  expect(motion.up(160)).toBeUndefined()
  motion.sample(200, false)
  motion.down(223, 2, 210)
  expect(motion.up(220, true, 1)).toBe(1)
  motion.sample(1000, false)
  expect(motion.selected).toBe(1)
})

it('uses the native tab attack and releases continuously from an interrupted press', () => {
  const motion = new TabMotion(TAB_INTERACTIVE_MOTION, { widthDelta: 23, height: 73, edgeShift: 0 })
  motion.configure([100, 250], 107.5, 54, 360)
  motion.down(100, 0, 1000)
  motion.sample(1048, false)
  expect((motion.frame.height - 54) / 19).toBeGreaterThan(0.18)
  motion.sample(1165, false)
  expect((motion.frame.height - 54) / 19).toBeGreaterThan(0.9)
  expect((motion.frame.height - 54) / 19).toBeLessThan(0.94)
  const height = motion.frame.height
  motion.up(1165)
  motion.sample(1165, false)
  expect(motion.frame.height).toBe(height)
  motion.sample(2000, false)
  expect(motion.frame.height).toBe(54)
  expect(motion.needsFrame).toBe(false)
})

it('shares native attack timing with consumer tab geometries', () => {
  const motion = new TabMotion(TAB_INTERACTIVE_MOTION)
  motion.configure([100, 300], 180, 54, 400)
  motion.down(100, 0, 1000)
  motion.sample(1165, false)
  expect(motion.lensMix).toBeGreaterThan(0.9)
  expect(motion.lensMix).toBeLessThan(0.94)
})

it('snaps the first configuration and an unrelated idle selection', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 80, 52, 300, { selected: 2 })
  expect(motion.frame.centre).toBe(250)
  expect(motion.active).toBe(false)
  motion.configure([50, 150, 250], 80, 52, 300, { selected: 1 })
  expect(motion.frame.centre).toBe(150)
  expect(motion.active).toBe(false)
})

it('ignores an identical configuration during selection travel', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 80, 52, 300, { selected: 0 })
  motion.select(2, 100)
  motion.sample(150, false)
  const before = { ...motion.frame }
  motion.configure([50, 150, 250], 80, 52, 300, { selected: 2 })
  expect(motion.frame).toEqual(before)
  expect(motion.active).toBe(true)
  for (const at of [166, 183, 200]) {
    motion.sample(at, false)
    expect(motion.frame.centre).toBeGreaterThan(50)
    expect(motion.frame.centre).toBeLessThan(250)
  }
  motion.sample(1000, false)
  expect(motion.frame.centre).toBe(250)
})

it('retargets changed geometry from the current position and velocity', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 80, 52, 400, { selected: 0 })
  motion.select(2, 100)
  motion.sample(140, false)
  motion.sample(150, false)
  const centre = motion.frame.centre
  motion.configure([60, 180, 320], 80, 52, 400, { selected: 2 })
  expect(motion.frame.centre).toBe(centre)
  motion.sample(150, false)
  expect(motion.frame.centre).toBeCloseTo(centre, 10)
  motion.sample(166, false)
  expect(motion.frame.centre).toBeGreaterThan(centre)
  expect(motion.frame.centre).toBeLessThan(320)
  motion.sample(1000, false)
  expect(motion.frame.centre).toBe(320)
})

it('keeps a held drag alive through geometry and option reconfiguration', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 80, 52, 400, { selected: 0 })
  motion.down(50, 0, 100)
  motion.move(180)
  motion.sample(150, false)
  motion.configure([60, 180, 320], 80, 52, 400, { selected: 0, parameters: TAB_INTERACTIVE_MOTION })
  expect(motion.active).toBe(true)
  motion.move(320)
  expect(motion.up(170)).toBe(2)
  motion.sample(1000, false)
  expect(motion.frame.centre).toBe(320)
})

it('lets a late geometry retarget settle on its own clock', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 96, 52, 360, { selected: 0 })
  motion.select(2, 100)
  motion.sample(700, false)
  const previousCentre = motion.frame.centre
  motion.configure([60, 180, 400], 96, 52, 440, { selected: 2 })
  motion.sample(700, false)
  expect(motion.frame.centre).toBe(previousCentre)
  motion.sample(770, false)
  expect(motion.frame.centre).toBeGreaterThan(previousCentre)
  expect(motion.frame.centre).toBeLessThan(400)
  motion.sample(1400, false)
  expect(motion.frame.centre).toBe(400)
})

it('keeps reduced-motion selection immediate after reconfiguration', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 96, 52, 360, { selected: 0 })
  motion.select(2, 100)
  motion.sample(150, false)
  motion.configure([60, 180, 320], 96, 52, 400, { selected: 2 })
  motion.sample(166, true)
  expect(motion.frame.centre).toBe(320)
  expect(motion.needsFrame).toBe(false)
})

it('keeps an undragged press alive through geometry reconfiguration', () => {
  const motion = new TabMotion()
  motion.configure([50, 150, 250], 80, 52, 400, { selected: 0 })
  motion.down(250, 2, 100)
  motion.sample(150, false)
  const previousCentre = motion.frame.centre
  motion.configure([60, 180, 320], 80, 52, 400, { selected: 2 })
  motion.sample(150, false)
  expect(motion.frame.centre).toBeCloseTo(previousCentre, 10)
  motion.sample(166, false)
  expect(motion.frame.centre).toBeGreaterThan(previousCentre)
  expect(motion.frame.centre).toBeLessThan(320)
  expect(motion.frame.height).toBeGreaterThan(52)
  expect(motion.up(180)).toBe(2)
})

it('treats equal parameter values from separate config messages as unchanged', () => {
  const motion = new TabMotion()
  const control = new TabMotion()
  for (const current of [motion, control]) {
    current.configure([50, 150, 250], 80, 52, 300, { selected: 0, parameters: { ...TAB_MOTION } })
    current.select(2, 1000)
    current.sample(1080, false)
  }
  motion.configure([50, 150, 250], 80, 52, 300, { selected: 2, parameters: { ...TAB_MOTION } })
  for (const time of [1080, 1120, 1180, 1300]) {
    motion.sample(time, false)
    control.sample(time, false)
    expect(motion.frame.centre).toBeCloseTo(control.frame.centre, 10)
  }
})

it('rests on, and releases a drag into, each tab of an unequal-width iPad top bar', () => {
  // iPad native iPadOS 27 bar: label-width items (83, 85, 77 pt), 36 pt pills, 44 pt bar.
  const motion = new TabMotion(TAB_INTERACTIVE_MOTION)
  const centres = [45.5, 129.5, 210.5]
  const widths = [83, 85, 77]
  motion.configure(centres, 83, 36, 253, {
    selected: 0,
    centerY: 22,
    parameters: TAB_INTERACTIVE_MOTION,
    heldGeometry: NATIVE_HELD_TOP_TAB,
    widths,
  })
  motion.sample(0, false)
  expect(motion.frame).toEqual({ centre: 45.5, width: 83, height: 36 })
  // Native: dragging down off the bar does not cancel; release selects the tab under the lens.
  motion.down(45.5, 0, 100)
  motion.move(210)
  for (let at = 116; at <= 900; at += 16) motion.sample(at, false)
  // Held: the measured 55.5 pt lens, 24.4 pt wider than the 77 pt pill under the finger.
  expect(motion.frame.height).toBeCloseTo(55.5, 0)
  expect(motion.frame.width).toBeCloseTo(77 + 24.4, 0)
  expect(motion.up(900)).toBe(2)
  for (let at = 916; at <= 2500; at += 16) motion.sample(at, false)
  expect(motion.selected).toBe(2)
  expect(motion.frame).toEqual({ centre: 210.5, width: 77, height: 36 })
})

it('bounds the presented selection when a second tab switch interrupts the first', () => {
  for (const interruption of [16, 50, 100, 200]) {
    const motion = new TabMotion()
    motion.configure([60, 180, 300], 92, 52, 360, { selected: 0 })
    motion.select(2, 100)
    for (let at = 100; at <= 100 + interruption; at += 2) motion.sample(at, false)
    const start = motion.capsule()
    motion.select(1, 100 + interruption)
    for (let at = 100 + interruption; at < 1200; at += 2) {
      motion.sample(at, false)
      const shape = motion.capsule()
      expect(shape.halfWidth).toBeLessThanOrEqual(Math.max(start.halfWidth, 46))
      expect(shape.halfHeight).toBeLessThanOrEqual(Math.max(start.halfHeight, 26))
    }
    expect(motion.selected).toBe(1)
  }
})

it('pops the clear lens and pulses the bar when tapping the already-selected tab, and stays idle under Reduced Motion', () => {
  const motion = new TabMotion(TAB_INTERACTIVE_MOTION)
  motion.configure([49.5, 132.5, 215.5, 298.5], 91.7, 54, 348, { selected: 0 })
  motion.down(49.5, 0, 100)
  motion.sample(133, false)
  motion.up(133)
  let peakLens = 0
  let peakHeight = 54
  let peakBarScale = 1
  let peakGlow = 0
  for (let at = 150; at <= 500; at += 16) {
    motion.sample(at, false)
    peakLens = Math.max(peakLens, motion.lensMix)
    peakHeight = Math.max(peakHeight, motion.frame.height)
    peakBarScale = Math.max(peakBarScale, motion.barScale().scaleX)
    peakGlow = Math.max(peakGlow, motion.barScale().glow)
  }
  expect(peakLens).toBeGreaterThan(0.5)
  expect(peakHeight).toBeGreaterThan(64)
  expect(peakBarScale).toBeGreaterThan(1.005)
  // Native (3 runs): the bar away from the lens does not brighten on this pop.
  expect(peakGlow).toBeLessThan(0.1)
  motion.sample(1100, false)
  expect(motion.active).toBe(false)
  expect(motion.barScale()).toEqual({ scaleX: 1, scaleY: 1, glow: 0 })

  // Reduced Motion skips lens pop and bar scale.
  motion.down(49.5, 0, 1200)
  motion.sample(1233, true)
  motion.up(1233)
  motion.sample(1300, true)
  expect(motion.lensMix).toBe(0)
  expect(motion.barScale()).toEqual({ scaleX: 1, scaleY: 1, glow: 0 })
})

it('tracks horizontal position with vertical rubber-band pull when leaving the bar vertically and commits on lift', () => {
  const motion = new TabMotion(TAB_INTERACTIVE_MOTION)
  motion.configure([49.5, 132.5, 215.5, 298.5], 91.7, 54, 348, { selected: 0 })
  motion.down(49.5, 0, 100, 31)
  motion.move(215.5, 31)
  for (let at = 116; at <= 900; at += 16) motion.sample(at, false)
  const insideBar = motion.barScale()
  const insideCapsule = motion.capsule()
  expect(insideBar.scaleX).toBeGreaterThan(1.035)
  expect(insideCapsule.centerY).toBeCloseTo(31, 2)

  // Drag well above the bar (y = -140 local -> 171 pt above centerY): x stays tracked,
  // lens shifts slightly upward and stretches vertically while bar narrows horizontally.
  motion.move(215.5, -140)
  for (let at = 916; at <= 1300; at += 16) motion.sample(at, false)
  const outsideBar = motion.barScale()
  const outsideCapsule = motion.capsule()
  expect(outsideCapsule.centerY).toBeLessThan(insideCapsule.centerY - 0.5)
  expect(outsideCapsule.halfHeight).toBeGreaterThan(insideCapsule.halfHeight + 1)
  expect(outsideBar.scaleX).toBeLessThan(insideBar.scaleX - 0.01)
  expect(outsideBar.scaleY).toBeGreaterThan(insideBar.scaleY + 0.005)

  // Lifting while outside commits the tab at the finger's x and restores bar scale to 1.
  expect(motion.up(1300)).toBe(2)
  motion.sample(2100, false)
  expect(motion.selected).toBe(2)
  expect(motion.active).toBe(false)
  expect(motion.barScale()).toEqual({ scaleX: 1, scaleY: 1, glow: 0 })
})

it('computes vertical pull threshold from dockHeight / 2 rather than assuming a 62 pt bar', () => {
  // Inside a 44 pt bar (halfHeight = 22): y = 0 (22 pt above centerY=22) has zero pull,
  // while y = -8 (30 pt above centerY) already pulls even though 30 < 31.
  expect(tabVerticalPull(0, 22, 22)).toBe(0)
  expect(tabVerticalPull(-8, 22, 22)).toBeLessThan(0)
  expect(tabVerticalPull(1, 31, 31)).toBe(0)

  const compact = new TabMotion(TAB_INTERACTIVE_MOTION)
  compact.configure([49.5, 132.5, 215.5, 298.5], 80, 36, 348, {
    selected: 0,
    centerY: 22,
    dockHeight: 44,
  })
  compact.down(49.5, 0, 0, 22)
  compact.move(49.5, -8)
  for (let at = 16; at <= 400; at += 16) compact.sample(at, false)
  expect(compact.capsule().centerY).toBeLessThan(21.95)
})

describe('released drag near a tab boundary on the 390 pt phone bar', () => {
  const centres = [49.5, 132.5, 215.5, 298.5]
  const phoneBar = (selected: number) => {
    const motion = new TabMotion(TAB_COMPACT_PHONE_MOTION, NATIVE_HELD_PHONE_COMPACT)
    motion.configure(centres, 91.7, 54, 348, {
      selected,
      parameters: TAB_COMPACT_PHONE_MOTION,
      heldGeometry: NATIVE_HELD_PHONE_COMPACT,
    })
    return motion
  }
  const release = (motion: TabMotion, start: number, startTab: number, path: number[]) => {
    motion.down(start, startTab, 0, 31)
    let at = 0
    for (const x of path) {
      motion.move(x, 31)
      for (const end = at + 300; at < end; at += 16) motion.sample(at, false)
    }
    return motion.up(at)
  }

  it('stays with the selected tab until the finger is clearly past the midpoint', () => {
    expect(release(phoneBar(0), 49.5, 0, [93])).toBe(0)
    expect(release(phoneBar(0), 49.5, 0, [99])).toBe(1)
    // Leaving the selected tab to the left works the same way.
    expect(release(phoneBar(1), 132.5, 1, [89])).toBe(1)
    expect(release(phoneBar(1), 132.5, 1, [83])).toBe(0)
  })

  it('favours the selected tab, not the tab the drag started on or last crossed', () => {
    // Pressed on the unselected neighbour and released just on its side of the midpoint.
    expect(release(phoneBar(0), 132.5, 1, [93])).toBe(0)
    // Hovered tab 1 first, then came back to just short of its midpoint with tab 0.
    expect(release(phoneBar(0), 49.5, 0, [132.5, 93])).toBe(0)
    // A boundary between two unselected tabs also moves away from the selected tab.
    expect(release(phoneBar(0), 49.5, 0, [215.5, 176])).toBe(1)
    expect(release(phoneBar(0), 49.5, 0, [215.5, 181])).toBe(2)
  })

  it('switches exactly at the midpoint on bars without a native measurement', () => {
    const motion = new TabMotion(TAB_INTERACTIVE_MOTION)
    motion.configure(centres, 80, 36, 348, { selected: 0, centerY: 22, dockHeight: 44 })
    expect(release(motion, 49.5, 0, [93])).toBe(1)
  })
})

describe('app refuses or redirects a released tab switch', () => {
  const centres = [49.5, 132.5, 215.5, 298.5]
  for (const [label, committed] of [
    ['refused', 0],
    ['redirected to a third tab', 3],
  ] as const) {
    it(`settles the pill on the tab the app selected when the switch is ${label}`, () => {
      const motion = new TabMotion(TAB_COMPACT_PHONE_MOTION, NATIVE_HELD_PHONE_COMPACT)
      motion.configure(centres, 91.7, 54, 348, {
        selected: 0,
        parameters: TAB_COMPACT_PHONE_MOTION,
        heldGeometry: NATIVE_HELD_PHONE_COMPACT,
      })
      motion.down(49.5, 0, 0, 31)
      let at = 0
      motion.move(132.5, 31)
      for (; at < 400; at += 16) motion.sample(at, false)
      expect(motion.up(at)).toBe(1)
      for (const end = at + 80; at < end; at += 16) motion.sample(at, false)
      const before = motion.frame.centre
      motion.redirect(committed)
      motion.sample(at, false)
      // No jump on the frame the redirect arrives.
      expect(Math.abs(motion.frame.centre - before)).toBeLessThan(12)
      for (const end = at + 2000; at < end; at += 16) motion.sample(at, false)
      expect(motion.active).toBe(false)
      expect(motion.selected).toBe(committed)
      expect(motion.frame.centre).toBeCloseTo(centres[committed], 3)
    })
  }
})

const phoneCentres = [49.5, 132.5, 215.5, 298.5]
function phoneBar(selected = 0) {
  const motion = new TabMotion(TAB_COMPACT_PHONE_MOTION, NATIVE_HELD_PHONE_COMPACT)
  motion.configure(phoneCentres, 91.7, 54, 348, {
    selected,
    parameters: TAB_COMPACT_PHONE_MOTION,
    heldGeometry: NATIVE_HELD_PHONE_COMPACT,
  })
  return motion
}

it('a quick tap on another tab on the 390 pt phone bar lifts a lower lens without the held outline and shadow, gone once the pill arrives', () => {
  const held = phoneBar()
  held.down(49.5, 0, 0, 31)
  for (let at = 0; at <= 800; at += 16) held.sample(at, false)
  expect(held.optics().heldMix).toBeGreaterThan(0.9)
  const motion = phoneBar()
  motion.down(132.5, 1, 0, 31)
  motion.sample(0, false)
  motion.sample(32, false)
  motion.up(40)
  let peak = 0
  let shadow = 0
  let peakMix = 0
  let liftedAfterArrival = false
  for (let at = 48; at <= 900; at += 16) {
    motion.sample(at, false)
    peak = Math.max(peak, motion.frame.height)
    peakMix = Math.max(peakMix, motion.lensMix)
    shadow = Math.max(shadow, motion.optics().heldMix ?? 0)
    if (Math.abs(motion.frame.centre - phoneCentres[1]) < 1 && at > 350 && motion.lensMix > 0.01)
      liftedAfterArrival = true
  }
  expect(peakMix).toBeGreaterThan(0.9)
  expect(peak).toBeLessThan(held.frame.height)
  expect(peak).toBeGreaterThan(62)
  expect(shadow).toBeLessThan(0.2)
  expect(liftedAfterArrival).toBe(false)
})

it('keyboard and code-driven switches keep their own lens timing on the phone bar', () => {
  const pressed = phoneBar()
  pressed.down(132.5, 1, 0, 31)
  pressed.up(40)
  const coded = phoneBar()
  coded.select(1, 0)
  let pressedEnd = 0
  let codedEnd = 0
  for (let at = 16; at <= 1000; at += 16) {
    pressed.sample(at, false)
    coded.sample(at, false)
    if (pressed.lensMix > 0.01) pressedEnd = at
    if (coded.lensMix > 0.01) codedEnd = at
  }
  expect(codedEnd).toBeGreaterThan(pressedEnd + 100)
})

it('a held lens comes back to its held height after travelling, rising only briefly as it stops', () => {
  const held = NATIVE_HELD_PHONE_COMPACT.height
  const still = phoneBar()
  still.down(49.5, 0, 0, 31)
  const travelled = phoneBar()
  travelled.down(215.5, 2, 0, 31)
  let tallest = 0
  for (let at = 0; at <= 900; at += 16) {
    still.sample(at, false)
    travelled.sample(at, false)
    tallest = Math.max(tallest, still.frame.height, travelled.frame.height)
  }
  expect(Math.abs(travelled.frame.height - still.frame.height)).toBeLessThan(0.5)
  expect(Math.abs(still.frame.height - held)).toBeLessThan(0.5)
  // Press, a slow drag, a rest under the finger and a release: the lens flattens while it moves,
  // rises at most about 2 pt as it stops and settles back, so it never reaches far above the bar.
  const dragged = phoneBar()
  dragged.down(49.5, 0, 0, 31)
  let at = 0
  for (; at <= 300; at += 16) {
    dragged.sample(at, false)
    tallest = Math.max(tallest, dragged.frame.height)
  }
  let moving = Infinity
  for (let x = 49.5; x <= 120; x += 1.5, at += 16) {
    dragged.move(x, 31)
    dragged.sample(at, false)
    moving = Math.min(moving, dragged.frame.height)
    tallest = Math.max(tallest, dragged.frame.height)
  }
  for (const end = at + 900; at < end; at += 16) {
    dragged.sample(at, false)
    tallest = Math.max(tallest, dragged.frame.height)
  }
  expect(moving).toBeLessThan(held - 1)
  expect(Math.abs(dragged.frame.height - held)).toBeLessThan(0.5)
  dragged.up(at)
  for (const end = at + 900; at < end; at += 16) {
    dragged.sample(at, false)
    tallest = Math.max(tallest, dragged.frame.height)
  }
  expect(tallest).toBeLessThanOrEqual(held + 2.5)
  expect(tallest).toBeGreaterThan(held + 1)
})

it('a second drag during an unfinished switch measures the boundary from the tab being switched to', () => {
  for (const appRelease of [undefined, 1]) {
    const motion = phoneBar()
    motion.down(49.5, 0, 0, 31)
    let at = 0
    motion.move(132.5, 31)
    for (; at < 400; at += 16) motion.sample(at, false)
    expect(motion.up(at)).toBe(1)
    for (const end = at + 150; at < end; at += 16) motion.sample(at, false)
    // Still settling on tab 1; press it again and drag 2 pt past the first midpoint (91 pt).
    motion.down(132.5, 1, at, 31)
    motion.move(89, 31)
    for (const end = at + 300; at < end; at += 16) motion.sample(at, false)
    expect(motion.up(at, false, 1, appRelease)).toBe(1)
    for (const end = at + 2000; at < end; at += 16) motion.sample(at, false)
    expect(motion.selected).toBe(1)
    expect(motion.frame.centre).toBeCloseTo(phoneCentres[1], 3)
  }
})

it('a tap 1 pt inside the next tab keeps the selected tab on the 390 pt phone bar', () => {
  const near = phoneBar()
  near.down(92, 1, 0, 31)
  for (let at = 0; at <= 260; at += 16) near.sample(at, false)
  expect(near.up(260)).toBe(0)
  const inside = phoneBar()
  inside.down(132.5, 1, 0, 31)
  inside.sample(16, false)
  expect(inside.up(40)).toBe(1)
})

it('flashes the bar glow brighter on a tap than on a hold and fades it after the bar shrinks back', () => {
  // iPhone 16e, dark bar away from the lens (3 runs each): a tap on another tab peaks at +15
  // ~130 ms after touch and fades over ~0.4 s; a hold rises to +12 and stays while held.
  const tapped = new TabMotion(TAB_INTERACTIVE_MOTION)
  tapped.configure([49.5, 132.5, 215.5, 298.5], 91.7, 54, 348, { selected: 0 })
  tapped.down(132.5, 1, 100)
  tapped.sample(116, false)
  tapped.up(180)
  let tapPeak = 0
  for (let at = 196; at <= 600; at += 16) {
    tapped.sample(at, false)
    tapPeak = Math.max(tapPeak, tapped.barScale().glow)
  }

  const held = new TabMotion(TAB_INTERACTIVE_MOTION)
  held.configure([49.5, 132.5, 215.5, 298.5], 91.7, 54, 348, { selected: 0 })
  held.down(49.5, 0, 100)
  for (let at = 116; at <= 900; at += 16) held.sample(at, false)
  const heldGlow = held.barScale().glow
  expect(heldGlow).toBeGreaterThan(0.9)
  expect(tapPeak).toBeGreaterThan(heldGlow * 1.1)

  held.up(900)
  let glowWhenShrunk = 0
  for (let at = 916; at <= 1400; at += 16) {
    held.sample(at, false)
    const bar = held.barScale()
    if (bar.scaleX < 1.002 && !glowWhenShrunk) glowWhenShrunk = bar.glow
  }
  expect(glowWhenShrunk).toBeGreaterThan(0.1)
  held.sample(2000, false)
  expect(held.barScale().glow).toBe(0)
})

it('keeps the bar glow within its tap flash, fades it out by the settle, and never flashes on a keyboard selection', () => {
  // Native (iPhone 16e, 3 runs each): a 100-220 ms press on the selected tab brightens the bar
  // like a short hold and fades it after release; a 40 ms tap does not reach it.
  const tapped = new TabMotion(TAB_INTERACTIVE_MOTION)
  tapped.configure([49.5, 132.5, 215.5, 298.5], 91.7, 54, 348, { selected: 0 })
  tapped.down(49.5, 0, 100)
  let peak = 0
  for (let at = 116; at <= 200; at += 16) {
    tapped.sample(at, false)
    peak = Math.max(peak, tapped.barScale().glow)
  }
  tapped.up(200)
  let lastBeforeSettle = 1
  for (let at = 216; at <= 1200; at += 16) {
    tapped.sample(at, false)
    const glow = tapped.barScale().glow
    peak = Math.max(peak, glow)
    if (tapped.active) lastBeforeSettle = glow
  }
  expect(peak).toBeGreaterThan(0.3)
  expect(peak).toBeLessThanOrEqual(1.3)
  expect(lastBeforeSettle).toBeLessThan(0.01)

  // Arrow keys, Home/End and assistive activation select without a press: no flash.
  const keyed = new TabMotion(TAB_INTERACTIVE_MOTION)
  keyed.configure([49.5, 132.5, 215.5, 298.5], 91.7, 54, 348, { selected: 0 })
  keyed.select(2, 100)
  let keyedPeak = 0
  for (let at = 116; at <= 1200; at += 16) {
    keyed.sample(at, false)
    keyedPeak = Math.max(keyedPeak, keyed.barScale().glow)
  }
  expect(keyedPeak).toBe(0)

  // A long frame gap still fades smoothly instead of jumping to the target.
  const gapped = new TabMotion(TAB_INTERACTIVE_MOTION)
  gapped.configure([49.5, 132.5, 215.5, 298.5], 91.7, 54, 348, { selected: 0 })
  gapped.down(132.5, 1, 100)
  gapped.sample(116, false)
  gapped.up(180)
  gapped.sample(196, false)
  gapped.sample(330, false)
  const afterGap = gapped.barScale().glow
  expect(afterGap).toBeGreaterThan(0)
  expect(afterGap).toBeLessThanOrEqual(1.3)
})

it('a dragged phone lens trails a steady finger by a few points, as native does', () => {
  const motion = phoneBar()
  motion.down(49.5, 0, 0, 31)
  let at = 0
  for (; at <= 300; at += 16) motion.sample(at, false)
  // 100 pt/s for half a second.
  let lag = 0
  for (let x = 49.5; x <= 99.5; x += 1.6, at += 16) {
    motion.move(x, 31)
    motion.sample(at, false)
    lag = x - motion.frame.centre
  }
  expect(lag).toBeGreaterThan(4)
  expect(lag).toBeLessThan(14)
})

it('the bounce after a drag stops is skipped under Reduce Motion, cut short by a new press and withheld while the lens is held back at the end', () => {
  const held = NATIVE_HELD_PHONE_COMPACT.height
  const dragTo = (motion: ReturnType<typeof phoneBar>, x1: number, reduced: boolean) => {
    motion.down(49.5, 0, 0, 31)
    let at = 0
    for (; at <= 300; at += 16) motion.sample(at, reduced)
    for (let x = 49.5; x <= x1; x += 2, at += 16) {
      motion.move(x, 31)
      motion.sample(at, reduced)
    }
    return at
  }
  const reduced = phoneBar()
  let at = dragTo(reduced, 120, true)
  let tallest = 0
  for (const end = at + 600; at < end; at += 16) {
    reduced.sample(at, true)
    tallest = Math.max(tallest, reduced.frame.height)
  }
  expect(tallest).toBeLessThanOrEqual(held)

  const interrupted = phoneBar()
  at = dragTo(interrupted, 120, false)
  for (const end = at + 80; at < end; at += 16) interrupted.sample(at, false)
  interrupted.up(at)
  at += 16
  interrupted.down(120, 1, at, 31)
  interrupted.sample(at, false)
  const atPress = interrupted.frame.height
  // The new press starts its own lens: the old bounce stops rising at once.
  for (const end = at + 150; at < end; at += 16) {
    interrupted.sample(at, false)
    expect(interrupted.frame.height).toBeLessThanOrEqual(atPress + 0.1)
  }

  const pinned = phoneBar()
  at = dragTo(pinned, 380, false)
  tallest = 0
  for (const end = at + 600; at < end; at += 16) {
    pinned.sample(at, false)
    tallest = Math.max(tallest, pinned.frame.height)
  }
  expect(tallest).toBeLessThanOrEqual(held + 0.5)
})

it('a lens held back at the end settles on the last tab, at rest height, once the finger lifts', () => {
  const motion = phoneBar()
  motion.down(49.5, 0, 0, 31)
  let at = 0
  for (; at <= 300; at += 16) motion.sample(at, false)
  for (let x = 49.5; x <= 380; x += 4, at += 16) {
    motion.move(x, 31)
    motion.sample(at, false)
  }
  for (const end = at + 400; at < end; at += 16) motion.sample(at, false)
  motion.up(at)
  let tallest = 0
  for (const end = at + 1500; at < end; at += 16) {
    motion.sample(at, false)
    tallest = Math.max(tallest, motion.frame.height)
  }
  expect(motion.selected).toBe(phoneCentres.length - 1)
  expect(motion.frame.centre).toBeCloseTo(phoneCentres.at(-1)!, 1)
  expect(motion.active).toBe(false)
  expect(tallest).toBeLessThanOrEqual(NATIVE_HELD_PHONE_COMPACT.height + 0.5)
})
