import { expect, it } from 'vitest'
import {
  refreshHeight,
  refreshRelease,
  refreshReleaseOffset,
  refreshSettle,
} from './refreshMotion.ts'

it('preserves height-animation positions even when native bottom clamping consumes the spacer', () => {
  for (const scrollTop of [0, 10, 100, 110, 130, 160]) {
    const maximumWithoutSpacer = 100
    const initialScroll = Math.min(scrollTop, maximumWithoutSpacer + refreshHeight)
    const finalScroll = Math.min(scrollTop, maximumWithoutSpacer)
    const displacement = refreshHeight - initialScroll + finalScroll
    for (const { height } of refreshRelease) {
      const oldPosition = height - Math.min(initialScroll, maximumWithoutSpacer + height)
      const compositorPosition = -finalScroll + refreshReleaseOffset(height, displacement)
      expect(compositorPosition).toBeCloseTo(oldPosition, 10)
    }
  }
})

it('settles into the gap on the native exponential: 108 pt to within 2 pt by 450 ms', () => {
  // Native, released 168 pt down with the gap at 60: within 1 pt of the gap (display-rounded) after
  // 450 ms, and 39% of the way left after 100 ms.
  const { duration, samples } = refreshSettle(108)
  const at = (ms: number) => {
    const offset = ms / duration
    const next = samples.findIndex(sample => sample.offset >= offset)
    const a = samples[next - 1]!
    const b = samples[next]!
    return a.value + ((offset - a.offset) / (b.offset - a.offset)) * (b.value - a.value)
  }
  expect(samples[0]!.value).toBe(108)
  expect(samples.at(-1)!.value).toBe(0)
  expect(at(100) / 108).toBeGreaterThan(0.35)
  expect(at(100) / 108).toBeLessThan(0.43)
  expect(at(450)).toBeLessThan(2)
  // Upward too: released above the gap, the content comes down into it.
  expect(refreshSettle(-30).samples[0]!.value).toBe(-30)
})

it('closes from farther than the gap when the content was still settling into it', () => {
  // 49 pt still to go into the gap: the close starts 109 pt from rest and ends at rest.
  expect(refreshReleaseOffset(refreshHeight, 109)).toBe(109)
  expect(refreshReleaseOffset(0, 109)).toBe(0)
  for (let index = 1; index < refreshRelease.length; index += 1)
    expect(refreshReleaseOffset(refreshRelease[index]!.height, 109)).toBeLessThanOrEqual(
      refreshReleaseOffset(refreshRelease[index - 1]!.height, 109),
    )
})
