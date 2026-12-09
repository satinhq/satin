import { expect, it, vi } from 'vitest'
import {
  cancelPointerPressForOwnedGesture,
  observePointerPressCancellation,
} from './gestureArbitration.ts'

it('an observer hears a claim once, then the touch has nothing left to cancel', () => {
  const prepared = vi.fn()
  observePointerPressCancellation(90, prepared)
  expect(cancelPointerPressForOwnedGesture(90, 'scroll')).toBe(true)
  expect(prepared).toHaveBeenCalledExactlyOnceWith('scroll', undefined)
  expect(cancelPointerPressForOwnedGesture(90)).toBe(false)
})

it('an observer that declines keeps hearing later claims of its touch', () => {
  const kept = vi.fn((_owner: string) => false)
  const stop = observePointerPressCancellation(92, kept)
  cancelPointerPressForOwnedGesture(92, 'scroll')
  cancelPointerPressForOwnedGesture(92, 'back-swipe')
  expect(kept.mock.calls.map(([owner]) => owner)).toEqual(['scroll', 'back-swipe'])
  stop()
  expect(cancelPointerPressForOwnedGesture(92)).toBe(false)
})

it('removing one observer leaves the others of the same touch', () => {
  const stale = vi.fn(),
    current = vi.fn()
  const stop = observePointerPressCancellation(91, stale)
  observePointerPressCancellation(91, current)
  stop()
  cancelPointerPressForOwnedGesture(91)
  expect(current).toHaveBeenCalledOnce()
  expect(stale).not.toHaveBeenCalled()
})
