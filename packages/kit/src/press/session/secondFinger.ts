/**
 * What a second finger does while a press session is live. This is the only multi-touch rule of
 * the press session, and it is kept here so it can be replaced on its own.
 *
 * Native behaviour is not measured yet: the rig's two-finger replay fails closed until its touch
 * driver is re-signed. Until then both cases keep today's behaviour, where only the primary
 * pointer presses anything. Changing the rule means changing this table (and its test) once the
 * native evidence exists; nothing else in the session reads the second finger.
 */

/** Where the second finger landed, relative to the live session. */
export type SecondFingerPlace =
  /** On the glass region the live session's target draws in (the same control, or another member
   * of the same toolbar group). */
  | 'same-region'
  /** On another control, or on nothing interactive. */
  | 'elsewhere'

/**
 * - `ignore`: the second finger presses nothing; the live session carries on (today).
 * - `own-session`: the second finger starts its own session; both press.
 * - `cancel-live`: the live session is cancelled (it does not activate) and the second finger
 *   presses nothing.
 * - `take-over`: the live session is cancelled and the second finger starts its own.
 */
export type SecondFingerOutcome = 'ignore' | 'own-session' | 'cancel-live' | 'take-over'

export const SECOND_FINGER_RULE: Readonly<Record<SecondFingerPlace, SecondFingerOutcome>> = {
  'same-region': 'ignore',
  elsewhere: 'ignore',
}

export function decideSecondFinger(
  place: SecondFingerPlace,
  rule: Readonly<Record<SecondFingerPlace, SecondFingerOutcome>> = SECOND_FINGER_RULE,
): SecondFingerOutcome {
  return rule[place]
}
