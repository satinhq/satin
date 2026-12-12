// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { PageTransport } from '../../../../glass/dist/page/transport.js'

vi.mock('../../../../glass/dist/webgpu/renderer.js', () => ({
  createWebGPURenderer: () => ({ receive() {}, stop() {} }),
}))

it('pauses pending page requests through suspension and preserves each visible deadline', async () => {
  vi.useFakeTimers()
  const transport = new PageTransport(vi.fn(), window, { lost: vi.fn(), restored: vi.fn() })
  const expired: string[] = []
  const send = () => transport.request({ type: 'report' }).catch(error => expired.push(error.message))
  try {
    const first = send()
    await vi.advanceTimersByTimeAsync(4000)
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(12000)
    const second = send()
    await vi.advanceTimersByTimeAsync(12000)
    expect(expired).toEqual([])
    window.dispatchEvent(new Event('pageshow'))
    await vi.advanceTimersByTimeAsync(5999)
    expect(expired).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(expired).toEqual(['Glass worker request timed out: report'])
    await vi.advanceTimersByTimeAsync(4000)
    expect(expired).toHaveLength(2)
    await Promise.all([first, second])
  } finally {
    await transport.close()
    vi.useRealTimers()
  }
})
