import { describe, expect, it } from 'vitest'
import { transitionRowFeedback } from './stateMachine.ts'

describe('row feedback state machine', () => {
  it('keeps an accepted quick tap unhighlighted on lift', () => {
    const pending = transitionRowFeedback('idle', 'down')
    expect(pending).toBe('pending')
    expect(transitionRowFeedback(pending, 'release')).toBe('idle')
  })
  it('shows a hold only after the scroll-intent deadline', () => {
    expect(transitionRowFeedback('pending', 'hold')).toBe('pressed')
    expect(transitionRowFeedback('pressed', 'release')).toBe('releasing')
  })
  it('cancels a scroll without a release flash or late hold', () => {
    expect(transitionRowFeedback('pending', 'cancel')).toBe('idle')
    expect(transitionRowFeedback('pressed', 'cancel')).toBe('idle')
    expect(transitionRowFeedback('idle', 'hold')).toBe('idle')
    expect(transitionRowFeedback('idle', 'release')).toBe('idle')
  })
})
