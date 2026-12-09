import { afterEach, expect, it, vi } from 'vitest'
import { workerAnimationFrameClock } from '../../../../glass/dist/webgpu/frameClock.js'
import { evaluateTrack } from '../../../../glass/dist/webgpu/cadence.js'

afterEach(() => vi.unstubAllGlobals())
it('samples a retained track on worker frames without waiting for a page reply', () => {
  let callback!: FrameRequestCallback
  const cancel = vi.fn()
  vi.stubGlobal('performance', { timeOrigin: 5000 })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    callback = fn
    return 17
  })
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const track = { epoch: 5100, duration: 850, from: 0, to: 1, samples: [0, 0.7, 1] }
  const poses: number[] = []
  // The page is stalled for this entire window; only the worker's callback runs.
  for (const timestamp of [200, 217, 233, 250, 267, 283]) {
    workerAnimationFrameClock.request(at => poses.push(evaluateTrack(track, at)))
    callback(timestamp)
  }
  expect(poses).toEqual([200, 217, 233, 250, 267, 283].map(t => evaluateTrack(track, 5000 + t)))
  expect(poses.every((pose, i) => i === 0 || pose > poses[i - 1])).toBe(true)
  workerAnimationFrameClock.cancel(workerAnimationFrameClock.request(vi.fn()))
  expect(cancel).toHaveBeenCalledExactlyOnceWith(17)
})
