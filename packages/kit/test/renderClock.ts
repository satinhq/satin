import { setImmediate } from 'node:timers'
import { vi } from 'vitest'

export function installRenderClock() {
  let now = performance.now()
  let timersAt = now
  let sliceWork = 0
  let peakSliceWork = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })

  // React still runs real scheduler slices. Row renders charge virtual time so
  // the scheduler yields and the test can deliver urgent updates between slices.
  async function slice() {
    await new Promise<void>(resolve => setImmediate(resolve))
    sliceWork = 0
    const duration = Math.max(1, Math.ceil(now - timersAt))
    timersAt += duration
    now = timersAt
    vi.advanceTimersByTime(duration)
  }

  return {
    work(duration: number) {
      now += duration
      sliceWork += duration
      peakSliceWork = Math.max(peakSliceWork, sliceWork)
    },
    get peakSliceWork() {
      return peakSliceWork
    },
    async advance(duration: number) {
      const end = now + duration
      while (now < end) await slice()
    },
    async until(committed: () => boolean, deadline: number) {
      const started = now
      while (!committed() && now - started < deadline) await slice()
      return committed() ? now - started : -1
    },
  }
}
