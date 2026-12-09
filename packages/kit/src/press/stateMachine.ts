/** Whether a press is `idle`, held down (`pressed`) or cancelled (`deactivated`). */
export type PressState = 'idle' | 'pressed' | 'deactivated'

export interface PressBounds {
  readonly bottom: number
  readonly left: number
  readonly right: number
  readonly top: number
}

/** Visual feedback is separate from activation while a scroll still owns the touch. */
export type RowFeedbackState = 'idle' | 'pending' | 'pressed' | 'releasing'
export type RowFeedbackEvent = 'down' | 'hold' | 'release' | 'cancel'

export function transitionRowFeedback(
  state: RowFeedbackState,
  event: RowFeedbackEvent,
): RowFeedbackState {
  if (event === 'down') return 'pending'
  if (event === 'cancel') return 'idle'
  if (event === 'hold') return state === 'pending' ? 'pressed' : state
  // A release can fade an existing highlight, but must never create one.
  if (state === 'pending') return 'idle'
  return state === 'pressed' ? 'releasing' : state
}
