import { expect, it } from 'vitest'
import {
  GLASS_CONTACT_PHYSICS,
  menuReturn,
  menuReturnEnvelope,
} from '../../../../glass/dist/contactPhysics.js'
import {
  CONTACT_SETTLE_PT,
  InteractiveContact,
} from '../../../../glass/dist/lens/interactiveContact.js'

it('a dragged press follows the finger, squishes along the motion and springs back on release', () => {
  const contact = new InteractiveContact()
  const regionId = 'field'
  contact.input({ regionId, phase: 'pressed', epoch: 1000, contact: { x: 50, y: 20 } })
  // A 60 pt drag to the right over 100 ms.
  for (let step = 1; step <= 6; step++)
    contact.input({
      regionId,
      phase: 'dragging',
      epoch: 1000 + step * (100 / 6),
      contact: { x: 50 + step * 10, y: 20 },
    })
  const dragging = contact.pose(1100)
  // The shape trails the finger a little and stretches along the drag, narrowing across it.
  expect(dragging.x).toBeGreaterThan(0)
  expect(dragging.x).toBeLessThanOrEqual(8)
  expect(Math.abs(dragging.y)).toBeLessThan(0.01)
  expect(dragging.width).toBeGreaterThan(0)
  expect(dragging.height).toBeLessThan(0)
  // The light is under the finger, not spread over the whole shape.
  expect(contact.light.sample('dark', 1100)).toMatchObject({ x: 110, y: 20 })
  // Reduce Motion keeps the glass at rest; the light still answers the finger.
  expect(contact.pose(1100, true)).toEqual({ x: 0, y: 0, width: 0, height: 0 })

  contact.input({ regionId, phase: 'releasing', epoch: 1100, contact: { x: 110, y: 20 } })
  expect(contact.needsFrame(1200)).toBe(true)
  const settled = contact.pose(2000)
  for (const value of Object.values(settled)) expect(Math.abs(value)).toBeLessThan(0.05)
})

it('menuReturnEnvelope strictly upper-bounds |menuReturn| for all future times', () => {
  // At ms = 0 the envelope includes the hypot(1, a/w) overshoot factor (> 1).
  expect(menuReturnEnvelope(0)).toBeGreaterThan(1.05)
  let violations = 0
  for (let ms = 0; ms < 850; ms += 5) {
    const env = menuReturnEnvelope(ms)
    for (let later = ms; later < 900; later += 5) {
      if (Math.abs(menuReturn(later)) > env + 1e-12) violations++
    }
  }
  expect(violations).toBe(0)
  expect(menuReturnEnvelope(850)).toBe(0)
})

it('settles released drag at 1/16 pt envelope, requests one final exact-rest frame, and gates finger light by kind', () => {
  expect(CONTACT_SETTLE_PT).toBe(1 / 16)

  // Non-finger kind ('button'): stationary tap never requests MenuTouchLight frames.
  const stationary = new InteractiveContact(GLASS_CONTACT_PHYSICS.button)
  stationary.input({ regionId: 'btn', phase: 'pressed', epoch: 1000, contact: { x: 22, y: 22 } })
  stationary.input({ regionId: 'btn', phase: 'releasing', epoch: 1100, contact: { x: 22, y: 22 } })
  expect(stationary.needsFrame(1150)).toBe(false)

  // Dragged non-finger contact ('button') isolates pose settling without finger light masking it.
  const contact = new InteractiveContact(GLASS_CONTACT_PHYSICS.button)
  contact.input({ regionId: 'btn', phase: 'pressed', epoch: 1000, contact: { x: 22, y: 22 } })
  const F = 1000 / 60
  for (let t = 1000 + F; t <= 1100; t += F) {
    contact.input({
      regionId: 'btn',
      phase: 'dragging',
      epoch: t,
      contact: { x: 22 + (t - 1000) * 0.6, y: 22 },
    })
    contact.pose(t)
  }
  contact.input({ regionId: 'btn', phase: 'releasing', epoch: 1100, contact: { x: 82, y: 22 } })
  // Draw one non-zero frame during release, then jump past cutoff WITHOUT drawing rest yet.
  const mid = contact.pose(1150)
  expect(Math.max(...Object.values(mid).map(Math.abs))).toBeGreaterThan(0.5)
  // Must still request one final exact-rest frame so the shape never freezes off rest!
  expect(contact.needsFrame(2000)).toBe(true)
  expect(contact.pose(2000)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  expect(contact.needsFrame(2016)).toBe(false)

  // Verify the exact 1/16 pt cutoff timing and snap size on a dragged surface (not 1 pt).
  const surface = new InteractiveContact(GLASS_CONTACT_PHYSICS.surface)
  surface.input({ regionId: 'card', phase: 'pressed', epoch: 1000, contact: { x: 50, y: 20 } })
  for (let t = 1000 + F; t <= 1100; t += F) {
    surface.input({
      regionId: 'card',
      phase: 'dragging',
      epoch: t,
      contact: { x: 50 + (t - 1000) * 0.6, y: 20 },
    })
    surface.pose(t)
  }
  surface.input({ regionId: 'card', phase: 'releasing', epoch: 1100, contact: { x: 110, y: 20 } })
  let lastPeak = 0
  let cutElapsed = -1
  for (let t = 1100 + F; t < 2200; t += F) {
    const p = surface.pose(t)
    const peak = Math.max(...Object.values(p).map(Math.abs))
    if (peak === 0) {
      cutElapsed = t - 1100
      break
    }
    lastPeak = peak
  }
  // At 1/16 pt threshold, an ~8 pt drag stops around ~650–800 ms with a sub-0.12 pt final step
  // (a 1 pt threshold would cut off < 400 ms with a ~0.8–1.0 pt snap).
  expect(cutElapsed).toBeGreaterThan(550)
  expect(cutElapsed).toBeLessThan(830)
  expect(lastPeak).toBeLessThan(0.15)
})

it('does not loop forever when Reduce Motion turns on mid-release', () => {
  const contact = new InteractiveContact(GLASS_CONTACT_PHYSICS.surface)
  const F = 1000 / 60
  contact.input({ regionId: 'card', phase: 'pressed', epoch: 1000, contact: { x: 50, y: 20 } })
  for (let t = 1000 + F; t <= 1100; t += F) {
    contact.input({
      regionId: 'card',
      phase: 'dragging',
      epoch: t,
      contact: { x: 50 + (t - 1000) * 0.6, y: 20 },
    })
    contact.pose(t)
  }
  contact.input({ regionId: 'card', phase: 'releasing', epoch: 1100, contact: { x: 110, y: 20 } })
  // Present one non-zero frame normally, then turn Reduce Motion on for all subsequent frames.
  contact.pose(1150, false)
  for (let t = 1150 + F; t < 4000; t += F) {
    expect(contact.pose(t, true)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  }
  contact.light.sample('dark', 6100)
  expect(contact.needsFrame(6100)).toBe(false)
})

it('a copy samples the pose a frame ahead (its presentation) without moving the live contact', () => {
  const drag = (contact: InteractiveContact) => {
    contact.input({ regionId: 'b', phase: 'pressed', epoch: 0, contact: { x: 20, y: 20 } })
    for (let step = 1; step <= 6; step++)
      contact.input({
        regionId: 'b',
        phase: 'dragging',
        epoch: step * 16,
        contact: { x: 20 + step * 8, y: 20 },
      })
  }
  const F = 1000 / 60
  const same = (a: Record<string, number>, b: Record<string, number>) => {
    for (const key of Object.keys(b)) expect(a[key]).toBeCloseTo(b[key]!, 9)
  }
  const live = new InteractiveContact(GLASS_CONTACT_PHYSICS.button)
  const reference = new InteractiveContact(GLASS_CONTACT_PHYSICS.button)
  drag(live)
  drag(reference)
  let ahead = false
  for (let at = 0; at <= 100; at += F) {
    // A frame at `at`: the live contact at the frame's own time, then what it shows, the pose at
    // its presentation one frame later, from a copy.
    const own = live.pose(at)
    const shown = live.copy().pose(at + F)
    // Sampling the copy never moves the live contact.
    same(own, reference.pose(at))
    if (Math.abs(shown.x - own.x) > 1e-6) ahead = true
  }
  // While the finger moves, the presented pose is a frame ahead of the frame's own.
  expect(ahead).toBe(true)
  same(live.pose(100 + F), reference.pose(100 + F))
  // A release stamped between a frame and its presentation still lands where it happened.
  live.input({ regionId: 'b', phase: 'releasing', epoch: 110, contact: { x: 68, y: 20 } })
  reference.input({ regionId: 'b', phase: 'releasing', epoch: 110, contact: { x: 68, y: 20 } })
  same(live.pose(300), reference.pose(300))
})
