import { describe, expect, it } from 'vitest'
import { measuredMinimizeProgress, minimizePlacement } from './tabMinimizeMotion.ts'

describe('tab minimize motion', () => {
  it('retains measured overshoot and lands on the native compact geometry', () => {
    expect(measuredMinimizeProgress('collapse', 240)).toBeGreaterThan(1)
    expect(measuredMinimizeProgress('collapse', 900)).toBe(1)
    expect(minimizePlacement(1)).toEqual({ x: 7, y: 7, width: 48, height: 48, progress: 1 })
    for (const direction of ['collapse', 'restore'] as const) {
      for (let t = 0; t <= 850; t++)
        expect(Number.isFinite(measuredMinimizeProgress(direction, t))).toBe(true)
    }
  })
})
