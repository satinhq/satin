// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { bindMenuTriggerHold } from './menuTriggerHold.ts'

it('routes movement only to a pending hold, cancelling it when the page hides', () => {
  vi.useFakeTimers()
  const show = vi.fn()
  const triggers = Array.from({ length: 100 }, () => document.createElement('button'))
  const release = triggers.map(trigger => bindMenuTriggerHold(trigger, show))
  const down = () =>
    triggers[0]!.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 1, isPrimary: true, button: 0 }),
    )
  const move = new PointerEvent('pointermove', { pointerId: 1, clientX: 5 })
  const reads = vi.fn(() => 1)
  Object.defineProperty(move, 'pointerId', { get: reads })
  try {
    document.dispatchEvent(move)
    expect.soft(reads.mock.calls.length).toBe(0)
    down()
    document.dispatchEvent(move)
    vi.advanceTimersByTime(400)
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ x: 5 }))
    reads.mockClear()
    document.dispatchEvent(move)
    expect.soft(reads.mock.calls.length).toBe(0)
    down()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(10000)
    expect(show).toHaveBeenCalledOnce()
  } finally {
    release.forEach(stop => stop())
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
