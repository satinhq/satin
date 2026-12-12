import type { PressBounds } from '../stateMachine.ts'
import {
  beginPressSession as begin,
  stepPressSession,
  type PressClaimOwner,
  type PressClearReason,
  type PressInput,
  type PressSessionState,
  type PressTransition,
} from './pressSession.ts'

/**
 * The live press sessions of a document, one per primary pointer.
 *
 * The registry turns a touch's events into `PressInput`s for its session and hands the
 * transitions to the session's views. All sessions share one set of document and window
 * listeners, added when the first session starts and removed when the last one ends (the
 * "Listeners" table). Each live session also watches its target for `disabled`.
 */

/** A view of one session: hears every transition after it subscribed, in order. */
export type PressView = (transition: PressTransition, state: PressSessionState) => void

/** A claim that hands the touch to the platform: the session follows the touch with this
 * identifier until it ends or `retired` aborts (the gesture gave the touch up). */
export type PressClaimHandoff = Readonly<{ touchIdentifier: number; retired?: AbortSignal }>

export type LivePressSession = Readonly<{
  pointerId: number
  /** The activatable control the touch presses, when there is one (a Pressable). */
  control: Element | undefined
  state: () => PressSessionState
  subscribe: (view: PressView) => () => void
}>

type Session = {
  readonly pointerId: number
  /** `touch`, `pen` or `mouse`: a new primary down supersedes only sessions of its own type. */
  readonly pointerType: string
  readonly document: Document
  /** The element that must stay in the document (the target's own element). */
  readonly target: Element
  /** The control whose `disabled` ends the session, when there is one. */
  readonly control: Element | undefined
  readonly views: Set<PressView>
  state: PressSessionState
  observer: MutationObserver | undefined
  retired: AbortSignal | undefined
  retire: (() => void) | undefined
}

const live = new Map<number, Session>()
/** Live sessions per document: each document with one has the shared listeners. */
const documents = new WeakMap<Document, number>()
/** Activatable controls (Pressables) and the retention each declares (px past its bounds). */
const declared = new WeakMap<Element, { retention: number }>()
/** The touch-down event that started each session: one session per touch-down. */
const started = new WeakMap<Event, Session>()

const epochNow = () => performance.timeOrigin + performance.now()
/** An event's own time on the epoch clock, if it has one. */
const eventTime = (event: Event) =>
  event.timeStamp > 0 ? performance.timeOrigin + event.timeStamp : undefined
const pointOf = (event: { clientX: number; clientY: number }) => ({
  x: event.clientX,
  y: event.clientY,
})

function boundsOf(element: Element): PressBounds {
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
}

function isDisabled(control: Element | undefined) {
  return (
    !!control && (control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true')
  )
}

/**
 * Declares `element` an activatable control (a Pressable) with its retention: a session whose
 * touch-down lands on it, or inside it, follows its bounds, its `disabled` and this retention,
 * whichever view starts the session. Returns the undo.
 */
export function declarePressTarget(element: Element, retention: number) {
  const declaration = { retention }
  declared.set(element, declaration)
  return () => {
    if (declared.get(element) === declaration) declared.delete(element)
  }
}

/** The innermost declared control on the touch-down's path. */
function declaredControl(event: Event) {
  for (const node of event.composedPath())
    if (node instanceof Element && declared.has(node)) return node
  return undefined
}

/**
 * Starts the session of a primary touch-down on `target`. Its control is `control` when given,
 * otherwise the innermost declared control on the event's path (a glass around or inside a
 * Pressable presses that Pressable); a declared control's retention replaces `retention`.
 * Returns undefined when the event is not a primary press, the control is disabled, or a session
 * already took this touch-down (join it with `pressSessionFor`).
 */
export function beginPressSession(
  event: PointerEvent,
  options: Readonly<{ target: Element; control?: Element; retention: number }>,
): LivePressSession | undefined {
  if (!event.isPrimary || event.button !== 0 || event.defaultPrevented) return undefined
  const control = options.control ?? declaredControl(event)
  if (started.has(event) || isDisabled(control)) return undefined
  const document = options.target.ownerDocument
  // A touch-down for a pointer that still has a session: its lift was never seen.
  const stale = live.get(event.pointerId)
  if (stale) clear(stale, 'superseded')
  // A session whose document lost its window (a removed iframe) heard its last event.
  for (const session of [...live.values()]) check(session)
  const step = begin({
    pointerId: event.pointerId,
    point: pointOf(event),
    bounds: boundsOf(control ?? options.target),
    retention: (control && declared.get(control)?.retention) ?? options.retention,
    stamp: eventTime(event),
    now: epochNow(),
  })
  const session: Session = {
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    document,
    target: options.target,
    control,
    views: new Set(),
    state: step.state,
    observer: undefined,
    retired: undefined,
    retire: undefined,
  }
  if (control) {
    session.observer = new MutationObserver(() => check(session))
    session.observer.observe(control, {
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled'],
    })
  }
  const count = documents.get(document) ?? 0
  if (!count) listen(document)
  documents.set(document, count + 1)
  live.set(event.pointerId, session)
  started.set(event, session)
  return handle(session)
}

/** The session the touch-down `event` started, if any. */
export function pressSessionFor(event: Event): LivePressSession | undefined {
  const session = started.get(event)
  return session && live.get(session.pointerId) === session ? handle(session) : undefined
}

function handle(session: Session): LivePressSession {
  return {
    pointerId: session.pointerId,
    control: session.control,
    state: () => session.state,
    subscribe(view) {
      if (session.state.end) return () => {}
      session.views.add(view)
      return () => session.views.delete(view)
    },
  }
}

/**
 * A gesture takes the touch of `pointerId`: the first claim wins, the press can no longer
 * activate, and views that yield to `owner` let go. With a `handoff` the session follows the
 * touch through touch events from here on. Returns whether a live session heard the claim.
 */
export function claimPress(pointerId: number, owner: PressClaimOwner, handoff?: PressClaimHandoff) {
  const session = live.get(pointerId)
  if (!session) return false
  const takes = !session.state.claim
  const handsOff = takes && !!handoff && !handoff.retired?.aborted
  step(session, {
    type: 'claim',
    owner,
    handoff: handsOff ? { touchIdentifier: handoff.touchIdentifier } : undefined,
    now: epochNow(),
  })
  if (handsOff && live.get(pointerId) === session) {
    if (!handedOff(session.document))
      session.document.addEventListener('touchmove', onTouchMove, touchOptions)
    session.retired = handoff.retired
    session.retire = () => step(session, { type: 'retire', now: epochNow() })
    handoff.retired?.addEventListener('abort', session.retire, { once: true })
  }
  return true
}

const liftChecks = new Set<(event: PointerEvent) => void>()

/**
 * Runs `check` on every lift (`pointerup`) of a live session before the lift is decided: a
 * recognizer whose last sample can only arrive with the lift (the scroll's slop) claims the
 * touch there, so the press does not activate. Returns the undo.
 */
export function beforePressLift(check: (event: PointerEvent) => void) {
  liftChecks.add(check)
  return () => {
    liftChecks.delete(check)
  }
}

/** The pointers that have a live session, or only those whose target is inside `within`. */
export function livePressPointerIds(within?: Element) {
  return [...live.values()]
    .filter(session => !within || within.contains(session.target))
    .map(session => session.pointerId)
}

/** Ends the session of `pointerId` at once, without a release. */
export function clearPress(pointerId: number, reason: PressClearReason) {
  const session = live.get(pointerId)
  if (session) clear(session, reason)
}

/**
 * A new primary down of `pointerType`: every live session of that type missed its lift (a type
 * has one primary pointer at a time). A pen held while a finger lands keeps its session.
 */
export function supersedeLivePresses(pointerType: string) {
  for (const session of [...live.values()])
    if (session.pointerType === pointerType) clear(session, 'superseded')
}

function clear(session: Session, reason: PressClearReason) {
  step(session, { type: 'clear', reason, now: epochNow() })
}

/** Whether a session in `document` follows its touch through touch events. */
function handedOff(document: Document) {
  for (const session of live.values())
    if (session.retire && session.document === document) return true
  return false
}

/** The target left the document or its control became disabled: the session clears. */
function check(session: Session) {
  if (!session.target.isConnected || !session.document.defaultView) clear(session, 'detached')
  else if (isDisabled(session.control)) clear(session, 'disabled')
  return live.get(session.pointerId) === session
}

function step(session: Session, input: PressInput) {
  if (live.get(session.pointerId) !== session) return
  const next = stepPressSession(session.state, input)
  session.state = next.state
  if (next.state.end) finish(session)
  // Every view hears every transition, even when another one throws (an app's action runs in a
  // Pressable's view): a view that unsubscribed meanwhile hears nothing more.
  const errors: unknown[] = []
  for (const transition of next.transitions)
    for (const view of [...session.views]) {
      if (!session.views.has(view)) continue
      try {
        view(transition, next.state)
      } catch (error) {
        errors.push(error)
      }
    }
  if (next.state.end) session.views.clear()
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, 'Press views failed.')
}

function finish(session: Session) {
  live.delete(session.pointerId)
  session.observer?.disconnect()
  if (session.retire) session.retired?.removeEventListener('abort', session.retire)
  const handOff = !!session.retire
  session.retire = undefined
  session.retired = undefined
  if (handOff && !handedOff(session.document))
    session.document.removeEventListener('touchmove', onTouchMove, touchOptions)
  const count = (documents.get(session.document) ?? 1) - 1
  if (count > 0) documents.set(session.document, count)
  else {
    documents.delete(session.document)
    unlisten(session.document)
  }
}

// ---- shared listeners ------------------------------------------------------------------------

const touchOptions = { capture: true, passive: true } as const

/**
 * The target's bounds now, before a move or lift of a touch that can still activate: a screen
 * that moves under a held finger moves its controls with it.
 */
function remeasure(session: Session) {
  if (session.state.claim) return
  step(session, { type: 'bounds', bounds: boundsOf(session.control ?? session.target) })
}

function onPointer(event: PointerEvent) {
  const session = live.get(event.pointerId)
  if (!session || !check(session)) return
  const stamp = eventTime(event)
  const now = epochNow()
  if (event.type === 'pointerup') {
    for (const check of [...liftChecks]) check(event)
    if (live.get(event.pointerId) !== session) return
  }
  if (event.type !== 'pointercancel') remeasure(session)
  if (event.type === 'pointermove')
    step(session, { type: 'move', point: pointOf(event), source: 'pointer', stamp, now })
  else if (event.type === 'pointerup')
    step(session, { type: 'up', point: pointOf(event), source: 'pointer', stamp, now })
  // A cancel's coordinates are not a finger position (WebKit can report 0, 0); its time is.
  else step(session, { type: 'cancel', source: 'pointer', stamp, now })
}

function owningTouch(session: Session, event: TouchEvent) {
  const identifier = session.state.claim?.handoff?.touchIdentifier
  if (identifier === undefined) return undefined
  return Array.from(event.changedTouches).find(touch => touch.identifier === identifier)
}

function onTouchMove(event: TouchEvent) {
  for (const session of [...live.values()]) {
    if (session.document !== event.currentTarget) continue
    const touch = owningTouch(session, event)
    if (!touch || !check(session)) continue
    step(session, {
      type: 'move',
      point: pointOf(touch),
      source: 'touch',
      stamp: eventTime(event),
      now: epochNow(),
    })
  }
}

function onTouchEnd(event: TouchEvent) {
  for (const session of [...live.values()]) {
    // Another document's touches say nothing about this session's.
    if (session.document !== event.currentTarget) continue
    const touch = owningTouch(session, event)
    if (touch) {
      if (!check(session)) continue
      const stamp = eventTime(event)
      const now = epochNow()
      if (event.type === 'touchend')
        step(session, { type: 'up', point: pointOf(touch), source: 'touch', stamp, now })
      else step(session, { type: 'cancel', source: 'touch', stamp, now })
    } else if (
      session.pointerType !== 'mouse' &&
      !session.state.claim?.handoff &&
      event.touches.length === 0
    ) {
      // No touch is left down. A session still live a task later missed its lift; the task
      // keeps this independent of the order WebKit dispatches a lift's pointer and touch events.
      // Touch events list fingers and the pencil, never a mouse: a finger's last lift says
      // nothing about a held mouse button.
      setTimeout(() => {
        if (live.get(session.pointerId) === session && !session.state.claim?.handoff)
          clear(session, 'stalled')
      }, 0)
    }
  }
}

function onVisibility(event: Event) {
  const document = event.currentTarget as Document
  if (document.visibilityState === 'hidden') clearAll('hidden', document)
}

const onPageHide = (event: Event) => clearAll('hidden', windowDocument(event))
const onBlur = (event: Event) => clearAll('blur', windowDocument(event))
const windowDocument = (event: Event) => (event.currentTarget as Window | null)?.document

/** Clears every live session of `document` (each window hides and blurs on its own). */
function clearAll(reason: PressClearReason, document: Document | undefined) {
  for (const session of [...live.values()])
    if (session.document === document) clear(session, reason)
}

function listen(document: Document) {
  document.addEventListener('pointermove', onPointer, { capture: true, passive: true })
  document.addEventListener('pointerup', onPointer, true)
  document.addEventListener('pointercancel', onPointer, true)
  document.addEventListener('touchend', onTouchEnd, true)
  document.addEventListener('touchcancel', onTouchEnd, true)
  document.addEventListener('visibilitychange', onVisibility)
  document.defaultView?.addEventListener('blur', onBlur)
  document.defaultView?.addEventListener('pagehide', onPageHide)
}

function unlisten(document: Document) {
  document.removeEventListener('pointermove', onPointer, true)
  document.removeEventListener('pointerup', onPointer, true)
  document.removeEventListener('pointercancel', onPointer, true)
  document.removeEventListener('touchend', onTouchEnd, true)
  document.removeEventListener('touchcancel', onTouchEnd, true)
  document.removeEventListener('visibilitychange', onVisibility)
  document.defaultView?.removeEventListener('blur', onBlur)
  document.defaultView?.removeEventListener('pagehide', onPageHide)
}
