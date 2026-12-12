// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { runPresentationMotion } from './presentationMotion.ts'

it.each([false, true])(
  'retires cancelled presentation sampling (owner cancellation %s)',
  async owned => {
    vi.useFakeTimers()
    const dialog = document.createElement('dialog')
    const layer = document.createElement('div')
    dialog.append(layer)
    const effect = () => {
      let cancel!: () => void
      let finish!: () => void
      const finished = new Promise<void>((resolve, reject) => {
        cancel = () => reject(new DOMException('Cancelled', 'AbortError'))
        finish = resolve
      })
      return { finished, cancel, finish } as unknown as Animation
    }
    const movement = effect()
    const dimming = effect()
    const complete = vi.fn()
    const invalidate = vi.fn()
    try {
      const retire = runPresentationMotion({
        layer,
        movement,
        dimming,
        tracksGlass: false,
        phase: 'dismissal',
        invalidate,
        complete,
      })
      if (owned) retire()
      else movement.cancel()
      await vi.advanceTimersByTimeAsync(32)
      expect(invalidate.mock.calls.length > 0).toBe(!owned)
      dimming.finish()
      invalidate.mockClear()
      await vi.advanceTimersByTimeAsync(10000)
      expect(invalidate.mock.calls.length).toBe(0)
      expect(complete.mock.calls.length).toBe(owned ? 0 : 1)
    } finally {
      vi.useRealTimers()
    }
  },
)
