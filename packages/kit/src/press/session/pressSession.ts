import type { PressBounds } from '../stateMachine.ts'

/**
 * One press session per touch: the single owner of a touch on a control, from touch-down to its
 * end.
 *
 * The session is a pure state machine. The press dispatcher feeds it the touch's events and
 * passes on the transitions it returns. Every view of the press (the glass, the control's own
 * pressed state, the row highlight, the tab lens, the menu hold, the thumb lenses, the labels)
 * reads those transitions. No view keeps its own clock, retention or phase.
 *
 * It owns:
 * - the clock: each input carries the touch's own time, or for the whole session the time its
 *   handler ran when the touch-down's own time cannot be trusted (`decideClock`);
 * - retention: whether the finger is within the target's bounds plus its retention offset;
 * - claims: a gesture (a scroll, the back swipe, a thumb, a tab drag, a menu's hold) that takes
 *   the touch, after which the press can no longer activate;
 * - the phase: pressed ⇄ deactivated while the finger is down, then released (it activates) or
 *   cancelled (it does not).
 */

export type PressPoint = Readonly<{ x: number; y: number }>

/** Whose time the session's inputs carry, decided once at touch-down. */
export type PressClock = 'touch' | 'handler'

/**
 * What took the touch. `thumb` is a Toggle's or Slider's recognized drag (not the touch-down on
 * the thumb, which only picks the contact's owner); `navigation` is a navigation transition that
 * starts under the finger; `other` is any claim the caller does not name.
 */
export type PressClaimOwner =
  'scroll' | 'back-swipe' | 'thumb' | 'tab-drag' | 'menu-hold' | 'sheet' | 'navigation' | 'other'

/** A claim that hands the touch to the platform (the back swipe): the pointer stream is
 * cancelled, and the session follows the touch with this identifier through touch events. */
export type PressHandoff = Readonly<{ touchIdentifier: number }>

export type PressClaim = Readonly<{ owner: PressClaimOwner; at: number; handoff?: PressHandoff }>

/** `pressed` and `deactivated` while the finger is down; `released` and `cancelled` are final. */
export type PressPhase = 'pressed' | 'deactivated' | 'released' | 'cancelled'

/**
 * Why the session ended:
 * - `up`: the finger lifted (it activates only if it was pressed and unclaimed);
 * - `cancel`: the browser cancelled the touch;
 * - `gesture`: a handed-off gesture finished with the touch (the back swipe's retirement);
 * - `clear`: ended at once, with no release, for a `PressClearReason`.
 */
export type PressEndCause = 'up' | 'cancel' | 'gesture' | 'clear'

/**
 * Why a session was cleared, when no event of its own ended it:
 * - `hidden`: the page was hidden (`visibilitychange`, `pagehide`);
 * - `blur`: the window lost focus;
 * - `detached`: the target left the document (it unmounted mid-press);
 * - `disabled`: the target became disabled;
 * - `superseded`: a new primary touch-down arrived, so this touch has lifted unseen;
 * - `stalled`: the screen reports no touches (a `touchend` or `touchcancel` with none left) but
 *   the session heard no lift or cancel of its own.
 */
export type PressClearReason =
  'hidden' | 'blur' | 'detached' | 'disabled' | 'superseded' | 'stalled'

/** Where an input came from: pointer events, or touch events once a claim has handed off. */
export type PressSource = 'pointer' | 'touch'

export type PressSessionState = Readonly<{
  pointerId: number
  clock: PressClock
  /** The target's bounds in client px (the activatable control, or the glass with none). */
  bounds: PressBounds
  /** How far past its bounds the finger may go and still activate the target (px). */
  retention: number
  phase: PressPhase
  point: PressPoint
  /** The touch-down's time on the session clock (epoch ms). */
  downAt: number
  /** The last input's time on the session clock; never decreases. */
  at: number
  claim?: PressClaim
  end?: PressEndCause
}>

/**
 * An input. `stamp` is the event's own time on the epoch clock (`performance.timeOrigin +
 * event.timeStamp`, absent when the event has none); `now` is when the handler runs.
 */
export type PressInput =
  | Readonly<{ type: 'move'; point: PressPoint; source: PressSource; stamp?: number; now: number }>
  | Readonly<{ type: 'up'; point: PressPoint; source: PressSource; stamp?: number; now: number }>
  | Readonly<{ type: 'cancel'; source: PressSource; stamp?: number; now: number }>
  | Readonly<{ type: 'claim'; owner: PressClaimOwner; handoff?: PressHandoff; now: number }>
  | Readonly<{ type: 'retire'; now: number }>
  | Readonly<{ type: 'clear'; reason: PressClearReason; now: number }>
  | Readonly<{ type: 'bounds'; bounds: PressBounds }>

/** What views hear. `at` is on the session clock. */
export type PressTransition =
  | Readonly<{ type: 'press'; at: number; point: PressPoint }>
  | Readonly<{ type: 'move'; at: number; point: PressPoint }>
  | Readonly<{ type: 'deactivate'; at: number; point: PressPoint }>
  | Readonly<{ type: 'reactivate'; at: number; point: PressPoint }>
  | Readonly<{ type: 'claim'; at: number; owner: PressClaimOwner; handoff?: PressHandoff }>
  | Readonly<{
      type: 'end'
      at: number
      /** The last finger position, absent when the end has none (a cancel, a clear). */
      point?: PressPoint
      cause: PressEndCause
      /** Set when `cause` is `clear`. */
      reason?: PressClearReason
      /** Whether the target activates. */
      fire: boolean
    }>

export type PressStep = Readonly<{
  state: PressSessionState
  transitions: readonly PressTransition[]
}>

/** The longest a touch-down's own time may lie before its handler; older stamps are not trusted. */
export const TOUCH_TIME_WINDOW_MS = 100

/**
 * The session's clock, from the touch-down: its own time when it has one that is not in the
 * future and not older than TOUCH_TIME_WINDOW_MS, otherwise handler time. One session never
 * mixes the two.
 */
export function decideClock(stamp: number | undefined, now: number): PressClock {
  return stamp !== undefined && stamp <= now && now - stamp <= TOUCH_TIME_WINDOW_MS
    ? 'touch'
    : 'handler'
}

/** An input's time on the session clock: its own time on a touch clock (handler time if it has
 * none or it lies in the future), never earlier than the previous input. */
export function sessionTime(
  clock: PressClock,
  stamp: number | undefined,
  now: number,
  previous: number,
) {
  const own = clock === 'touch' && stamp !== undefined && stamp <= now ? stamp : now
  return Math.max(own, previous)
}

/** Whether `point` is within `bounds` grown by `retention` on every side. */
export function withinRetention(point: PressPoint, bounds: PressBounds, retention: number) {
  return (
    point.x >= bounds.left - retention &&
    point.x <= bounds.right + retention &&
    point.y >= bounds.top - retention &&
    point.y <= bounds.bottom + retention
  )
}

export function beginPressSession(
  options: Readonly<{
    pointerId: number
    point: PressPoint
    bounds: PressBounds
    retention: number
    stamp?: number
    now: number
  }>,
): PressStep {
  const clock = decideClock(options.stamp, options.now)
  const at = sessionTime(clock, options.stamp, options.now, -Infinity)
  const state: PressSessionState = {
    pointerId: options.pointerId,
    clock,
    bounds: options.bounds,
    retention: options.retention,
    phase: 'pressed',
    point: options.point,
    downAt: at,
    at,
  }
  return { state, transitions: [{ type: 'press', at, point: options.point }] }
}

const unchanged = (state: PressSessionState): PressStep => ({ state, transitions: [] })

/** Whether the session still follows this source: only touch events after a hand-off. */
function follows(state: PressSessionState, source: PressSource) {
  return state.claim?.handoff ? source === 'touch' : source === 'pointer'
}

export function stepPressSession(state: PressSessionState, input: PressInput): PressStep {
  if (state.end) return unchanged(state)
  switch (input.type) {
    case 'bounds':
      return unchanged({ ...state, bounds: input.bounds })

    case 'move': {
      if (!follows(state, input.source)) return unchanged(state)
      const at = sessionTime(state.clock, input.stamp, input.now, state.at)
      const phase = withinRetention(input.point, state.bounds, state.retention)
        ? 'pressed'
        : 'deactivated'
      const transitions: PressTransition[] = []
      if (phase !== state.phase)
        transitions.push({
          type: phase === 'pressed' ? 'reactivate' : 'deactivate',
          at,
          point: input.point,
        })
      transitions.push({ type: 'move', at, point: input.point })
      return { state: { ...state, phase, point: input.point, at }, transitions }
    }

    case 'up': {
      if (!follows(state, input.source)) return unchanged(state)
      const at = sessionTime(state.clock, input.stamp, input.now, state.at)
      // The lift's own position decides, as the last move would.
      const inside = withinRetention(input.point, state.bounds, state.retention)
      const fire = inside && !state.claim
      return finish({ ...state, point: input.point, at }, at, 'up', fire, input.point)
    }

    case 'cancel': {
      if (!follows(state, input.source)) return unchanged(state)
      const at = sessionTime(state.clock, input.stamp, input.now, state.at)
      return finish({ ...state, at }, at, 'cancel', false)
    }

    case 'claim': {
      // The first claim owns the touch; later ones change nothing.
      if (state.claim) return unchanged(state)
      const at = sessionTime(state.clock, undefined, input.now, state.at)
      const claim: PressClaim = { owner: input.owner, at, handoff: input.handoff }
      return {
        state: { ...state, claim, at },
        transitions: [{ type: 'claim', at, owner: input.owner, handoff: input.handoff }],
      }
    }

    case 'retire': {
      if (!state.claim?.handoff) return unchanged(state)
      const at = sessionTime(state.clock, undefined, input.now, state.at)
      return finish({ ...state, at }, at, 'gesture', false)
    }

    case 'clear': {
      const at = sessionTime(state.clock, undefined, input.now, state.at)
      return finish({ ...state, at }, at, 'clear', false, undefined, input.reason)
    }
  }
}

function finish(
  state: PressSessionState,
  at: number,
  cause: PressEndCause,
  fire: boolean,
  point?: PressPoint,
  reason?: PressClearReason,
): PressStep {
  const end: PressTransition = reason
    ? { type: 'end', at, point, cause, reason, fire }
    : { type: 'end', at, point, cause, fire }
  return {
    state: { ...state, phase: fire ? 'released' : 'cancelled', end: cause },
    transitions: [end],
  }
}
