import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  startTransition,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { flushSync } from 'react-dom'
import {
  armPointerClickSuppression,
  beginKeyboardActivation,
  releaseKeyboardActivation,
  resolveClickActivation,
  type KeyboardActivationSession,
  type PressKey,
} from './activation.ts'
import {
  transitionRowFeedback,
  type RowFeedbackState,
  type RowFeedbackEvent,
  type PressState,
} from './stateMachine.ts'
import { ROW_HIGHLIGHT_DELAY_MS, PRESSABLE_RETENTION_OFFSET_PX } from './tokens.ts'
import { afterPressFrame } from './afterPressFrame.ts'
import { onPressTouchDown } from './session/dispatcher.ts'
import {
  beginPressSession,
  clearPress,
  declarePressTarget,
  pressSessionFor,
  type LivePressSession,
} from './session/registry.ts'
import type { PressTransition } from './session/pressSession.ts'
import { PushHighlightContext } from './pushHighlight.ts'

const PRESS_KEYS = new Set<PressKey>(['Enter', ' '])
/** Controls that activate on their own: the click of a focused one inside a pressable is that
 * control's. */
const NESTED_CONTROL =
  'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], ' +
  '[role="checkbox"], [role="switch"], [role="radio"], [role="menuitem"], ' +
  '[role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="slider"], ' +
  '[role="tab"], [contenteditable]:not([contenteditable="false"]), [data-satin-pressable]'
const CLICK_SESSION_TIMEOUT_MS = 1_000
/** A row that pushes stays lit until the pushed screen covers it; a push that never does (it was
 * not accepted, or it lands elsewhere) lets the highlight go after this. */
const PUSH_COVER_TIMEOUT_MS = 2_000
/** A quick tap's highlight waits for the pushed screen to start moving. With no pushed screen
 * after this many frames, or a pushed screen that has not moved after PUSH_COVER_TIMEOUT_MS (a
 * push without motion), it lights then. A push can prepare for more than a second. */
const PUSH_MOTION_FRAMES = 60

const SCREEN = '[data-satin-screen-container="true"]'
const navigatorOf = (element: Element | null | undefined) =>
  element?.closest<HTMLElement>('[data-satin-navigator-host="true"]') ?? null
/** The screens of `screen`'s own navigator other than it (nested navigators' screens excluded),
 * in stack order. */
function otherScreens(screen: Element | null | undefined) {
  const host = navigatorOf(screen)
  if (!screen || !host) return []
  return [...host.querySelectorAll(SCREEN)].filter(
    other =>
      other !== screen &&
      !other.contains(screen) &&
      !screen.contains(other) &&
      navigatorOf(other) === host,
  )
}
/** How a screen's motion layer is drawn now: a pushed screen moves (or fades) in by it. */
function motionOf(screen: Element) {
  const layer = screen.firstElementChild
  if (!layer) return ''
  const style = getComputedStyle(layer)
  return `${style.transform}|${style.opacity}`
}

const epochNow = () => performance.timeOrigin + performance.now()

/**
 * Shared contact feedback. Native inputs keep their own browser activation.
 *
 * A pointer press is a view of the touch's press session (one owner per touch, from touch-down to
 * its end): the control declares itself and its retention to the session registry, and its
 * pressed state, activation and row highlight follow the session's transitions. The session owns
 * the clock, the retention, the claims and the end; this view keeps none of its own. Keyboard and
 * click activation do not go through a session.
 */
export function usePressInteraction<T extends HTMLButtonElement | HTMLInputElement>({
  disabled = false,
  feedback = 'opacity',
  onPress,
  prefetch,
  onPressStateChange,
  nativeActivation = false,
}: {
  disabled?: boolean
  feedback?: 'opacity' | 'row'
  prefetch?: (signal: AbortSignal) => void | Promise<unknown>
  onPress?: () => void
  onPressStateChange?: (state: PressState) => void
  nativeActivation?: boolean
}) {
  const [pressState, setRenderedPressState] = useState<PressState>('idle')
  const [pressTransition, setPressTransition] = useState<'instant' | 'return' | 'cancel'>('instant')
  /** How far past its bounds a finger keeps the press: buttons 69 px, rows none. */
  const retention = feedback === 'row' ? 0 : PRESSABLE_RETENTION_OFFSET_PX
  const [rowFeedback, setRowFeedback] = useState<RowFeedbackState>('idle')
  const rowFeedbackRef = useRef<RowFeedbackState>('idle')
  /** This row's press pushes the screen that will cover it (PushHighlightContext). */
  const holdsOnPush = useContext(PushHighlightContext) && feedback === 'row'
  const holdsOnPushRef = useRef(holdsOnPush)

  const rowDelayRef = useRef<number | undefined>(undefined)
  const rowFrameRef = useRef<number | undefined>(undefined)
  const elementRef = useRef<T | null>(null)
  const pressStateRef = useRef<PressState>('idle')
  /** The touch this control is a view of, while it is down and unclaimed. */
  const sessionRef = useRef<{ session: LivePressSession; unsubscribe: () => void } | undefined>(
    undefined,
  )
  const keyboardSessionRef = useRef<KeyboardActivationSession | undefined>(undefined)
  const keyboardCleanupRef = useRef<number | undefined>(undefined)
  const prefetchControllerRef = useRef<AbortController | undefined>(undefined)
  const prefetchRef = useRef(prefetch)
  const onPressRef = useRef(onPress)
  const onPressStateChangeRef = useRef(onPressStateChange)
  const disabledRef = useRef(disabled)

  useEffect(() => {
    prefetchRef.current = prefetch
    onPressRef.current = onPress
    onPressStateChangeRef.current = onPressStateChange
  }, [onPress, prefetch, onPressStateChange])

  const pendingPrefetchRef = useRef<(() => void) | undefined>(undefined)
  const cancelPrefetch = () => {
    pendingPrefetchRef.current?.()
    pendingPrefetchRef.current = undefined
    prefetchControllerRef.current?.abort()
    prefetchControllerRef.current = undefined
  }
  /** A touch's prefetch starts behind the press's first frame (afterPressFrame.ts). */
  const beginPrefetchAfterPressFrame = () => {
    cancelPrefetch()
    if (!prefetchRef.current) return
    pendingPrefetchRef.current = afterPressFrame(() => {
      pendingPrefetchRef.current = undefined
      beginPrefetch()
    })
  }
  const beginPrefetch = () => {
    cancelPrefetch()
    if (!prefetchRef.current) return
    const controller = new AbortController()
    prefetchControllerRef.current = controller
    try {
      // Preparation never delays or prevents the press action. The destination
      // owns error UI; a rejected speculative request must not escape its event.
      void Promise.resolve(prefetchRef.current(controller.signal)).catch(() => {})
    } catch {
      // Synchronous preparation errors also leave activation available.
    }
  }
  const acceptPrefetch = () => {
    // A release before the deferred start still hands the destination its prefetch.
    if (pendingPrefetchRef.current) beginPrefetch()
    // A successful release hands work to the destination. Do not abort it when
    // navigation unmounts the source control before the destination subscribes.
    prefetchControllerRef.current = undefined
  }

  const renderPressState = (nextState: PressState) => {
    if (pressStateRef.current === nextState) return
    const previousState = pressStateRef.current
    pressStateRef.current = nextState
    setPressTransition(
      previousState === 'deactivated' && nextState === 'pressed' ? 'return' : 'instant',
    )
    setRenderedPressState(nextState)
    // Keep app preparation from suspending live contact feedback.
    startTransition(() => onPressStateChangeRef.current?.(nextState))
  }

  const clearRowDelay = () => {
    if (rowDelayRef.current !== undefined) window.clearTimeout(rowDelayRef.current)
    if (rowFrameRef.current !== undefined) window.cancelAnimationFrame(rowFrameRef.current)
    rowDelayRef.current = undefined
    rowFrameRef.current = undefined
  }

  /**
   * The row highlight: a row lights `ROW_HIGHLIGHT_DELAY_MS` after `from` (the touch-down's own
   * time, on the session clock) unless the touch was claimed or ended first.
   *
   * The timer only asks for the next animation frame, and the highlight is written there. WebKit
   * hands the page a lift 10-25 ms after the finger left, so a tap lifted just before the delay is
   * often still waiting when the timer fires. A lift handled before that frame cancels the
   * highlight, which is then never painted. The write is committed synchronously inside the frame
   * callback (React would otherwise commit it in a later task, after the frame has painted), so a
   * highlight that stands is painted in that frame.
   */
  const updateRowFeedback = (event: RowFeedbackEvent, from?: number) => {
    if (feedback !== 'row') return
    clearRowDelay()
    rowFeedbackRef.current = transitionRowFeedback(rowFeedbackRef.current, event)
    setRowFeedback(rowFeedbackRef.current)
    if (event === 'down') {
      const delay =
        from === undefined ? ROW_HIGHLIGHT_DELAY_MS : from + ROW_HIGHLIGHT_DELAY_MS - epochNow()
      rowDelayRef.current = window.setTimeout(
        () => {
          rowDelayRef.current = undefined
          rowFrameRef.current = window.requestAnimationFrame(() => {
            rowFrameRef.current = undefined
            flushSync(() => updateRowFeedback('hold'))
          })
        },
        Math.max(0, delay),
      )
    }
  }

  /** This view lets go of its session (it ended, it was claimed, or the control left it). */
  const leaveSession = () => {
    const current = sessionRef.current
    if (!current) return undefined
    sessionRef.current = undefined
    current.unsubscribe()
    const element = elementRef.current
    if (element?.hasPointerCapture(current.session.pointerId))
      element.releasePointerCapture(current.session.pointerId)
    return current.session
  }

  /** The press ends without activating: a claim, a browser cancel, a clear. */
  const cancelPress = (pointerId: number) => {
    cancelPrefetch()
    // The click WebKit synthesizes after a cancelled contact must not activate anything.
    armPointerClickSuppression(performance.now(), pointerId)
    updateRowFeedback('cancel')
    renderPressState('idle')
    setPressTransition('cancel')
  }

  /**
   * A lift's activation, waiting for the lift's own listener: the session decides the lift, then
   * this control acts in a later listener of the same event. The glass's release (another view)
   * reaches the renderer before the app's action and its render start, as it did when the action
   * ran in React's bubble-phase handler.
   */
  const liftRef = useRef<
    { decided: boolean; fire: boolean; stop: () => void; timer: number | undefined } | undefined
  >(undefined)
  const dropLift = () => {
    const lift = liftRef.current
    if (!lift) return undefined
    liftRef.current = undefined
    lift.stop()
    if (lift.timer !== undefined) window.clearTimeout(lift.timer)
    return lift
  }
  const activateLift = () => {
    const lift = dropLift()
    if (!lift) return
    if (lift.fire) acceptPrefetch()
    else cancelPrefetch()
    // A row that pushes keeps (or, after a quick tap, gains) its highlight through the push.
    const holds = lift.fire && !nativeActivation && holdsOnPushRef.current
    if (!holds) updateRowFeedback(lift.fire ? 'release' : 'cancel')
    renderPressState('idle')
    if (!lift.fire || nativeActivation) return
    const result: unknown = onPressRef.current?.()
    if (!holds) return
    // Only a push that was accepted holds it (an edit-mode selection or a refused push does not).
    if (result !== true) updateRowFeedback('release')
    else if (rowFeedbackRef.current === 'pressed') updateRowFeedback('select')
    else {
      // A quick tap never lit: the highlight comes in the frame the pushed screen first moves (the
      // push prepares for some frames first), not on the lift.
      clearRowDelay()
      const screen = elementRef.current?.closest(SCREEN)
      const before = new Set(otherScreens(screen))
      let entering: Element | undefined
      let initial: string | undefined
      let frames = 0
      const started = performance.now()
      const step = () => {
        rowFrameRef.current = undefined
        entering ??= otherScreens(screen).find(other => !before.has(other))
        if (
          entering &&
          (!entering.isConnected || entering.getAttribute('data-satin-transition') === 'exiting')
        ) {
          updateRowFeedback('cancel')
          return
        }
        const motion = entering ? motionOf(entering) : undefined
        if (motion !== undefined && initial === undefined) initial = motion
        frames++
        const gaveUp = entering
          ? performance.now() - started >= PUSH_COVER_TIMEOUT_MS
          : frames >= PUSH_MOTION_FRAMES
        if ((initial !== undefined && motion !== initial) || gaveUp) {
          flushSync(() => updateRowFeedback('select'))
          return
        }
        rowFrameRef.current = window.requestAnimationFrame(step)
      }
      rowFrameRef.current = window.requestAnimationFrame(step)
    }
  }
  const activateLiftRef = useRef(activateLift)

  // A selected row stays lit while the screen it pushed covers it, and fades as that screen is
  // popped: its own screen is uncovered when the pop starts. Read from the screen's attribute, and
  // only while selected, so no row renders for its screen's lifecycle.
  const updateRowFeedbackRef = useRef(updateRowFeedback)
  useLayoutEffect(() => {
    holdsOnPushRef.current = holdsOnPush
    updateRowFeedbackRef.current = updateRowFeedback
  })
  /** The screen that covered this selected row: while it is still there, covering the row again
   * (a cancelled back swipe) lights it again. */
  const coverRef = useRef<Element | undefined>(undefined)
  useEffect(() => {
    if (rowFeedback !== 'selected' && rowFeedback !== 'deselecting') {
      coverRef.current = undefined
      return
    }
    const selected = rowFeedback === 'selected'
    const screen = elementRef.current?.closest<HTMLElement>(SCREEN)
    const host = navigatorOf(screen)
    if (!selected && !coverRef.current) return
    const observer = screen ? new MutationObserver(() => check()) : undefined
    const watchCoverage = () =>
      observer?.observe(screen!, { attributes: true, attributeFilter: ['data-satin-covered'] })
    let coveredSince = false
    const check = () => {
      const covered = screen?.dataset.satinCovered === 'true'
      if (!selected) {
        // The pop completed (the screen that covered the row is gone): nothing more to do.
        if (!coverRef.current?.isConnected) {
          coverRef.current = undefined
          observer?.disconnect()
        } else if (covered) updateRowFeedbackRef.current('select')
        return
      }
      if (covered) {
        if (!coveredSince) {
          // Once covered, only the screen's own coverage matters.
          observer?.disconnect()
          watchCoverage()
          coveredSince = true
        }
        // The topmost other screen of the row's own navigator: the one pushed over it.
        coverRef.current ??= otherScreens(screen).at(-1)
      } else {
        // Back can finish a push and start its pop in one React commit. In that case the
        // screen never reports coverage. Follow the entering screen through that reversal.
        if (!coveredSince)
          coverRef.current ??= otherScreens(screen).find(
            other => other.getAttribute('data-satin-transition') === 'entering',
          )
        const cover = coverRef.current
        if (
          coveredSince ||
          (cover &&
            (!cover.isConnected || cover.getAttribute('data-satin-transition') === 'exiting'))
        )
          updateRowFeedbackRef.current('deselect')
      }
    }
    watchCoverage()
    // Watch for arrival and reversal before coverage, and removal while fading.
    if (host)
      observer?.observe(host, {
        childList: true,
        subtree: true,
        ...(selected && { attributes: true, attributeFilter: ['data-satin-transition'] }),
      })
    check()
    // A push that never covers the row (it was refused, or it lands elsewhere) lets it go.
    const timer = selected
      ? window.setTimeout(() => {
          if (!coveredSince) updateRowFeedbackRef.current('release')
        }, PUSH_COVER_TIMEOUT_MS)
      : undefined
    return () => {
      observer?.disconnect()
      window.clearTimeout(timer)
    }
  }, [rowFeedback])

  const hear = (transition: PressTransition) => {
    const session = sessionRef.current?.session
    if (!session) return
    switch (transition.type) {
      case 'deactivate':
        cancelPrefetch()
        updateRowFeedback('cancel')
        renderPressState('deactivated')
        return
      case 'reactivate':
        if (rowFeedbackRef.current === 'idle') updateRowFeedback('down', transition.at)
        renderPressState('pressed')
        return
      case 'claim':
        // Every claim ends the control's press (a scroll, a swipe, a menu's hold, navigation).
        leaveSession()
        dropLift()
        cancelPress(session.pointerId)
        return
      case 'end': {
        leaveSession()
        if (transition.cause !== 'up') {
          dropLift()
          cancelPress(session.pointerId)
          return
        }
        // Arm the shared receipt for accepted AND rejected releases: WebKit's synthesized click
        // follows either, and after a navigation unmount it can retarget to a different
        // Pressable entirely. A native input's own click is its activation.
        if (!nativeActivation || !transition.fire)
          armPointerClickSuppression(performance.now(), session.pointerId)
        // The highlight lights the delay after the down's own time, but the lift is handled late
        // (WebKit delivers it 10-25 ms after the finger left). A lift that came, by its own time,
        // before the delay is a tap that never lit: the highlight the timer showed while the lift
        // waited goes out at once, with no release fade.
        if (transition.at < session.state().downAt + ROW_HIGHLIGHT_DELAY_MS)
          updateRowFeedback('cancel')
        const lift = liftRef.current
        if (!lift) {
          activateLiftRef.current()
          return
        }
        lift.decided = true
        lift.fire = transition.fire
        // The lift's own listener acts; a lift whose dispatch stopped before it acts a task later.
        lift.timer = window.setTimeout(() => activateLiftRef.current(), 0)
        return
      }
      // `press` came before this view subscribed; `move` changes nothing here.
    }
  }
  const hearRef = useRef(hear)

  /**
   * The touch this control took at touch-down, until its own pointerdown handler confirms it. The
   * dispatcher offers the touch before any element handler, so the session (its clock, a glass
   * around the control, claims) starts at once; the control becomes a view of it only when the
   * touch-down reaches its own handler. A descendant that stops the touch-down's propagation (a
   * button inside a row) keeps the row from pressing, as it would with any handler.
   */
  const reservedRef = useRef<{ event: PointerEvent; session: LivePressSession } | undefined>(
    undefined,
  )

  /** A touch-down on the control or inside it, before any element handler (the dispatcher). */
  const touchDown = (event: PointerEvent) => {
    const element = elementRef.current
    reservedRef.current = undefined
    if (!element || disabledRef.current || sessionRef.current) return
    // Join the session a glass around this control started for the touch, if it did.
    const session =
      beginPressSession(event, { target: element, control: element, retention }) ??
      pressSessionFor(event)
    // A control inside this one owns the touch (nested pressables: the innermost presses).
    if (!session || session.control !== element) return
    reservedRef.current = { event, session }
  }
  const touchDownRef = useRef(touchDown)

  /** The touch-down reached this control's own handler: it presses. */
  const handlePointerDown = (event: ReactPointerEvent<T>) => {
    const reserved = reservedRef.current
    if (!reserved || reserved.event !== event.nativeEvent) return
    reservedRef.current = undefined
    const element = elementRef.current
    const { session } = reserved
    const state = session.state()
    // Claimed or ended before it got here (an open swipe row claims at its own touch-down).
    if (!element || state.claim || state.end || sessionRef.current) return
    const unsubscribe = session.subscribe((transition, _state) => hearRef.current(transition))
    sessionRef.current = { session, unsubscribe }
    // A decided lift still waiting for its task (its dispatch stopped before this control's
    // listener) acts now, before this touch takes the control.
    if (liftRef.current?.decided) activateLiftRef.current()
    else dropLift()
    // After the registry's own lift listeners (they were added when the session began).
    const document = element.ownerDocument
    const onLift = () => {
      if (liftRef.current?.decided) activateLiftRef.current()
    }
    for (const type of ['pointerup', 'touchend'])
      document.addEventListener(type, onLift, { capture: true, passive: true })
    liftRef.current = {
      decided: false,
      fire: false,
      timer: undefined,
      stop: () => {
        for (const type of ['pointerup', 'touchend'])
          document.removeEventListener(type, onLift, { capture: true })
      },
    }
    // Direct-manipulation pointers receive implicit capture. Asking WebKit
    // for a second explicit capture can keep a control's recognizer alive
    // after a ScrollSurface has won the pan; mouse input still needs it.
    if (event.pointerType === 'mouse') element.setPointerCapture(event.pointerId)
    updateRowFeedback('down', state.downAt)
    renderPressState(state.phase === 'deactivated' ? 'deactivated' : 'pressed')
    beginPrefetchAfterPressFrame()
  }

  // The handlers the session and the dispatcher call see this render's props and state.
  useLayoutEffect(() => {
    disabledRef.current = disabled
    activateLiftRef.current = activateLift
    hearRef.current = hear
    touchDownRef.current = touchDown
  })

  useLayoutEffect(() => {
    const element = elementRef.current
    if (!element) return
    const undeclare = declarePressTarget(element, retention)
    const stop = onPressTouchDown(element, event => touchDownRef.current(event))
    return () => {
      stop()
      undeclare()
    }
  }, [retention])

  const clearKeyboardSession = () => {
    keyboardSessionRef.current = undefined
    if (keyboardCleanupRef.current !== undefined) {
      window.clearTimeout(keyboardCleanupRef.current)
      keyboardCleanupRef.current = undefined
    }
  }

  const scheduleKeyboardSessionCleanup = (session: KeyboardActivationSession) => {
    if (keyboardCleanupRef.current !== undefined) {
      window.clearTimeout(keyboardCleanupRef.current)
    }
    keyboardCleanupRef.current = window.setTimeout(() => {
      if (keyboardSessionRef.current === session) {
        keyboardSessionRef.current = undefined
      }
      keyboardCleanupRef.current = undefined
    }, CLICK_SESSION_TIMEOUT_MS)
  }

  /** A second finger's lift: its synthesized click must not activate the control. */
  const handlePointerUp = (event: ReactPointerEvent<T>) => {
    if (!event.isPrimary) armPointerClickSuppression(performance.now(), event.pointerId)
  }

  const handleKeyDown = (event: KeyboardEvent<T>) => {
    if (disabled || !PRESS_KEYS.has(event.key as PressKey)) return
    // Keys activate the focused control only: a key on a control inside this one, or on
    // content it renders through a portal, reaches it through React's tree and is not its own.
    if (event.target !== event.currentTarget) return
    const result = beginKeyboardActivation(keyboardSessionRef.current, event.key as PressKey)
    keyboardSessionRef.current = result.session
    if (!result.started) return
    beginPrefetch()
    if (result.fire) acceptPrefetch()
    updateRowFeedback('down')
    updateRowFeedback('hold')
    renderPressState('pressed')
    if (result.fire && !nativeActivation) onPressRef.current?.()
  }

  const handleKeyUp = (event: KeyboardEvent<T>) => {
    if (!PRESS_KEYS.has(event.key as PressKey) || event.target !== event.currentTarget) return
    const result = releaseKeyboardActivation(keyboardSessionRef.current, event.key as PressKey)
    if (!result) return
    keyboardSessionRef.current = result.session
    acceptPrefetch()
    updateRowFeedback('release')
    renderPressState('idle')
    if (result.fire && !nativeActivation) onPressRef.current?.()
    scheduleKeyboardSessionCleanup(result.session)
  }

  const handleClick = (event: ReactMouseEvent<T>) => {
    if (disabled) return
    // A click on content the control renders through a portal (a popover, a sheet) reaches it
    // through React's tree, not the page's: that content is not part of the control, so it does
    // not activate it, as a touch there does not press it.
    if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return
    // Nor does the click of a focused control inside it (a nested button's Enter or Space). An
    // assistive activation (VoiceOver, Switch Control) that lands on an unfocused descendant, an
    // icon or a decorative link, is still this control's.
    const control = event.target instanceof Element ? event.target.closest(NESTED_CONTROL) : null
    if (
      control &&
      control !== event.currentTarget &&
      event.currentTarget.contains(control) &&
      control.contains(control.ownerDocument.activeElement)
    )
      return
    const keyboardClick = resolveClickActivation(keyboardSessionRef.current)
    keyboardSessionRef.current = keyboardClick.session
    if (!keyboardClick.fire) {
      if (!keyboardClick.session) clearKeyboardSession()
      return
    }

    beginPrefetch()
    acceptPrefetch()
    onPressRef.current?.()
  }

  const handleBlur = () => {
    const hadKeyboardSession = !!keyboardSessionRef.current
    if (hadKeyboardSession) cancelPrefetch()
    clearKeyboardSession()
    if (!sessionRef.current) {
      // Pointer activation can blur while its release animation is still visible.
      if (hadKeyboardSession) updateRowFeedback('cancel')
      renderPressState('idle')
    }
  }

  useEffect(() => {
    if (!disabled) return
    clearKeyboardSession()
    // A control disabled without a `disabled` attribute (a covered screen's file picker) ends
    // its touch as the attribute would.
    const session = sessionRef.current?.session
    if (session) clearPress(session.pointerId, 'disabled')
  }, [disabled])

  useEffect(
    () => () => {
      dropLift()
      cancelPrefetch()
      clearKeyboardSession()
      clearRowDelay()
      // The control left the document under the finger: its touch ends (`detached`), and every
      // other view of it (its glass) lets go at once.
      const session = leaveSession()
      if (session) clearPress(session.pointerId, 'detached')
    },
    [],
  )

  return {
    elementRef,
    pressState,
    attributes: {
      'data-satin-press-state': pressState,
      'data-satin-press-feedback': feedback,
      'data-satin-row-feedback': feedback === 'row' ? rowFeedback : undefined,
      'data-satin-press-transition': pressTransition,
    },
    handlers: {
      onBlur: handleBlur,
      onKeyDown: handleKeyDown,
      onKeyUp: handleKeyUp,
      onPointerDown: handlePointerDown,
      onPointerUp: handlePointerUp,
    },
    onClick: handleClick,
  }
}
