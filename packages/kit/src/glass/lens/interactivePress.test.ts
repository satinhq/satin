import { describe, expect, it } from 'vitest'
import {
  InteractivePress,
  interactivePressScale,
} from '../../../../glass/dist/lens/interactivePress.js'

const run = (press: InteractivePress, from: number, to: number) => {
  const out: number[] = []
  for (let t = from; t <= to; t += 1000 / 60) out.push(press.sample(t))
  return out
}

describe('interactive glass press (native fit)', () => {
  it('grows buttons 16 pt and surfaces 4 pt at full press', () => {
    expect(interactivePressScale('button', 80, 1) * 34).toBeCloseTo(40.8, 1)
    expect(interactivePressScale('button', 44, 1) * 44).toBeCloseTo(60, 5)
    expect(interactivePressScale('surface', 160, 1) * 160).toBeCloseTo(164, 5)
  })
  it('holds: starts after 50 ms, peaks near 135 ms with a small overshoot, then settles', () => {
    const p = new InteractivePress()
    p.down(0)
    expect(p.sample(45)).toBe(0)
    const s = run(p, 45, 600),
      peak = Math.max(...s)
    expect(peak).toBeGreaterThan(1.02)
    expect(peak).toBeLessThan(1.1)
    expect(p.amount).toBeCloseTo(1, 2)
  })
  it('releases with an undershoot of about 30% of the press and settles by ~350 ms', () => {
    const p = new InteractivePress()
    p.down(0)
    run(p, 0, 600)
    p.up(600)
    const s = run(p, 600, 1200),
      low = Math.min(...s)
    expect(low).toBeLessThan(-0.2)
    expect(low).toBeGreaterThan(-0.4)
    expect(Math.abs(p.sample(950))).toBeLessThan(0.08)
    expect(p.needsFrame).toBe(p.amount !== 0)
  })
  it('keeps a lens grabbed during its release inside its pressed pixel dimensions', () => {
    const press = new InteractivePress()
    press.down(0)
    press.sample(240)
    press.up(240)
    const start = press.sample(292)
    press.down(292)
    const box = (amount: number) => {
      const scale = interactivePressScale('surface', 232, amount)
      return [Math.round(232 * scale), Math.round(156 * scale)]
    }
    const limit = box(1).map((size, i) => Math.max(size, box(start)[i]))
    for (let ms = 292; ms <= 1300; ms += 4) {
      const [width, height] = box(press.sample(ms))
      expect(width).toBeLessThanOrEqual(limit[0])
      expect(height).toBeLessThanOrEqual(limit[1])
    }
  })
  it('Reduce Motion keeps the resting size', () => {
    const p = new InteractivePress()
    p.down(0)
    expect(p.sample(300, true)).toBe(0)
  })
})

import { glassMenuMorphProgress } from '../../../../glass/dist/lens/interactivePress.js'
describe('glass Menu morph (from its trigger)', () => {
  it('follows the native opening overshoot and closing undershoot', () => {
    const open = Array.from({ length: 43 }, (_, i) => glassMenuMorphProgress('open', i * 10))
    expect(open[0]).toBe(0)
    expect(Math.max(...open)).toBeGreaterThan(1)
    expect(Math.max(...open)).toBeLessThan(1.05)
    expect(glassMenuMorphProgress('open', 550)).toBe(1)
    const close = Array.from({ length: 33 }, (_, i) => glassMenuMorphProgress('close', i * 10))
    expect(Math.max(...close)).toBeGreaterThan(1)
    expect(Math.max(...close)).toBeLessThan(1.03)
    expect(glassMenuMorphProgress('close', 700)).toBe(1)
  })
})

import {
  interactiveHighlight,
  withHighlight,
} from '../../../../glass/dist/lens/interactivePress.js'
describe('interactive glass highlight (GPU tint of the pressed shape)', () => {
  it('holds the native iPad plateau without a flash and clears on release', () => {
    // Dark: no flash above the held plateau (native: +51 of 223 sRGB, steady from ~170 ms).
    const dark = [17, 50, 120, 167, 600, 900].map(ms =>
      interactiveHighlight('button', 'dark', 0, undefined, ms),
    )
    expect(Math.max(...dark)).toBeCloseTo(0.25)
    expect(interactiveHighlight('button', 'dark', 0, undefined, 900)).toBeCloseTo(0.25)
    // Light: white from the first pressed frames and still white while held.
    expect(interactiveHighlight('bar', 'light', 0, undefined, 900)).toBeCloseTo(0.9)
    expect(interactiveHighlight('button', 'dark', 0, 900, 1020)).toBeCloseTo(0.125)
    expect(interactiveHighlight('button', 'dark', 0, 900, 1200)).toBe(0)
    // A surface lights at the finger instead (the menu field), never across its whole shape.
    expect(interactiveHighlight('surface', 'dark', 0, undefined, 300)).toBe(0)
  })
  it('composes a material tint with the white highlight as one tint', () => {
    expect(withHighlight(undefined, 0.5)).toEqual([1, 1, 1, 0.5])
    const [r, , b, a] = withHighlight([0, 0.48, 1, 0.65], 0.5)
    expect(a).toBeCloseTo(0.825)
    expect(b).toBeCloseTo(1)
    expect(r).toBeCloseTo(0.5 / 0.825)
  })
  it('a release before any frame drawn past the lift samples exactly as before (no hand-over)', () => {
    const frames = (drawnAt?: number) => {
      const p = new InteractivePress()
      p.down(0)
      for (let t = 0; t < 60; t += 1000 / 60) p.copy().sample(t + 1000 / 60)
      p.sample(50)
      p.up(60, drawnAt)
      expect(p.seam).toBeUndefined()
      return run(p, 50, 600)
    }
    const plain = frames()
    expect(frames(60)).toEqual(plain)
    expect(frames(55)).toEqual(plain)
  })
  it('a late release hands over from the drawn growth to the release curve, then is the curve', () => {
    const p = new InteractivePress()
    p.down(0)
    p.sample(100)
    const drawn = p.copy().sample(116.7)
    const curve = new InteractivePress()
    curve.down(0)
    curve.up(60)
    p.up(60, 116.7)
    const seam = p.seam!
    expect(seam.at).toBe(116.7)
    expect(seam.offset).toBeCloseTo(drawn - curve.copy().sample(116.7), 9)
    // Continuous with what was drawn, then the curve once the hand-over ends.
    expect(p.copy().sample(116.7)).toBeCloseTo(drawn, 9)
    const after = seam.at + seam.ms
    expect(p.copy().sample(after + 1)).toBe(curve.copy().sample(after + 1))
  })
})
