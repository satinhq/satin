import type { OwnedGesture } from '../press/gestureArbitration.ts'
import { createRegionClock } from '../press/session/regionClock.ts'
import {
  beginPressSession,
  pressSessionFor,
  type LivePressSession,
} from '../press/session/registry.ts'
import type { PressTransition } from '../press/session/pressSession.ts'
import { PRESSABLE_RETENTION_OFFSET_PX } from '../press/tokens.ts'
import type { GlassInteraction } from './rendererContract.ts'
import { lagMark, lagTraceEnabled } from './webgpu/lagTrace.ts'

/**
 * The glass view of a press session: the one contact path of interactive glass in the document.
 *
 * Every interactive glass surface (glass Buttons of every shape, toolbar items and groups, the
 * back/close/sidebar chrome buttons, menu triggers, text fields, app `Glass.interactive()`
 * surfaces, the Toggle and Slider thumbs) feeds the renderer through a GlassContact: the glass
 * tracks the physical finger from down to up, and the renderer's InteractiveContact turns it into
 * light, growth, follow, squish and release with the kind's row of GLASS_CONTACT_PHYSICS.
 *
 * The touch itself belongs to its press session (press/session/): the session keeps the clock,
 * the claims and the phase, follows the pointer after it leaves the glass (as pointer capture
 * would, without calling `setPointerCapture`, which keeps WebKit's control recognizer alive after
 * a scroll view has won the pan), and ends the touch when no event of its own does. This view
 * only maps the session's transitions to the renderer's interaction phases.
 */
export type GlassContactPhase = GlassInteraction['phase']

/**
 * Why a contact ended: the finger lifted (`up`), the browser cancelled the touch (`cancel`), a
 * gesture claimed it (`gesture`: a scroll, a sheet's pan, the back swipe), or the contact was
 * cleared at once (`clear`: the page hidden, window blur, unmount, the control disabled, a new
 * touch).
 */
export type GlassContactEnd = 'up' | 'cancel' | 'gesture' | 'clear'

/**
 * How the glass answers a finger that leaves its control and comes back while still down.
 * `'hold'` keeps the press until the lift, as before the press session. Native
 * eases the press down while the finger is away and back up on its return; that curve ships
 * only with the owner's sign-off.
 */
export const GLASS_DRAG_OFF = 'hold' as const

export type GlassContactOptions = Readonly<{
  /** Sends one input: `point` is the finger in client px (absent at rest and on a cancel); `end`
   * says why a `releasing`/`rest` input ended the contact. `epoch` is on the touch's session
   * clock (its own time, or handler time for the whole touch), stamped through the region clock
   * when `region` is set. */
  send: (
    phase: GlassContactPhase,
    point: { x: number; y: number } | undefined,
    epoch: number,
    end?: GlassContactEnd,
    session?: LivePressSession,
  ) => void
  /**
   * Whether a gesture that claims this touch ends the contact. By default every claim does: the
   * glass springs back as the control's tap cancels. A glass button that lets the back swipe
   * through stays pressed while the page moves (native); a Toggle or Slider thumb that is already
   * dragging keeps its finger.
   */
  yieldsTo?: (owner: OwnedGesture) => boolean
  /** Thumb controls retain a recognized drag before WebKit cancels pointer delivery.
   * Ordinary glass never claims a native pan. The pointer stream still owns all samples. */
  ownsNativePan?: () => boolean
  /** The renderer region the inputs go to, when they go to one: its inputs are then stamped no
   * earlier than the region's previous input, whichever touch sent it. */
  region?: () => string
}>

/** Touch-downs a glass already took: the innermost glass on the path is the touch's glass. */
const glassTaken = new WeakSet<Event>()

/** One clock per renderer region, shared by every glass view and thumb lens. */
export const glassRegionClock = createRegionClock()

export class GlassContact {
  private readonly options: GlassContactOptions
  private session: LivePressSession | undefined
  private unsubscribe: (() => void) | undefined
  private document: Document | undefined
  private touchTarget: EventTarget | null = null
  /** The last touch's clock, for the lag trace. */
  private clock: 'touch' | 'handler' | undefined

  constructor(options: GlassContactOptions) {
    this.options = options
  }

  get active() {
    return this.session !== undefined
  }

  /** The touch-down's time on the session clock, while a contact is live. */
  get downAt() {
    return this.session?.state().downAt
  }

  /**
   * A pointer went down on the glass (`target`, or `control` inside it, the activatable control
   * whose bounds and `disabled` the touch follows). Starts the touch's press session, or joins
   * the one a Pressable inside started, with this glass as its view, unless a glass nested inside
   * took the touch first, the control is disabled, or the pointer is not a primary press.
   * Returns whether it took the touch.
   */
  down(event: PointerEvent, target: Element, control?: HTMLElement) {
    if (glassTaken.has(event)) return false
    const session =
      beginPressSession(event, { target, control, retention: PRESSABLE_RETENTION_OFFSET_PX }) ??
      pressSessionFor(event)
    if (!session) return false
    glassTaken.add(event)
    this.end('rest')
    this.session = session
    this.document = target.ownerDocument
    this.touchTarget = event.target
    this.clock = session.state().clock
    if (this.options.ownsNativePan)
      this.document.addEventListener('touchmove', this.retainNativePan, {
        capture: true,
        passive: false,
      })
    this.unsubscribe = session.subscribe(this.hear)
    this.send('pressed', session.state().point, session.state().downAt)
    return true
  }

  /**
   * Ends this view's contact from outside the touch (the glass unmounted or stopped being
   * interactive, a thumb gave the touch up): `rest` puts the glass at rest at once, `releasing`
   * lets it spring back. The view stops listening; the session itself stays the touch's (it ends
   * at the lift, or clears as `detached` at its next input if its target left the document).
   */
  end(phase: 'releasing' | 'rest') {
    const session = this.session
    if (!session) return
    this.detach()
    this.send(phase, undefined, session.state().at, phase === 'rest' ? 'clear' : 'gesture')
  }

  private detach() {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.session = undefined
    this.document?.removeEventListener('touchmove', this.retainNativePan, true)
    this.document = undefined
    this.touchTarget = null
  }

  private readonly hear = (transition: PressTransition) => {
    switch (transition.type) {
      case 'move':
        this.send('dragging', transition.point, transition.at)
        return
      case 'claim':
        if (this.options.yieldsTo?.(transition.owner) ?? true) {
          // The glass springs back rather than vanishing.
          this.detach()
          this.send('releasing', undefined, transition.at, 'gesture')
        }
        return
      case 'end': {
        const session = this.session
        this.detach()
        if (transition.cause === 'clear') this.send('rest', undefined, transition.at, 'clear')
        else
          this.send(
            'releasing',
            transition.cause === 'up' ? transition.point : undefined,
            transition.at,
            transition.cause,
            session,
          )
        return
      }
      // `press` was sent at down; `deactivate` and `reactivate` change nothing while
      // GLASS_DRAG_OFF is 'hold'.
    }
  }

  private send(
    phase: GlassContactPhase,
    point: { x: number; y: number } | undefined,
    at: number,
    end?: GlassContactEnd,
    session = this.session,
  ) {
    const epoch = this.options.region ? glassRegionClock.stamp(this.options.region(), at) : at
    if (lagTraceEnabled())
      lagMark({
        stage: 'press-contact',
        at: performance.timeOrigin + performance.now(),
        values: { phase, end, eventAt: at, epoch, shift: epoch - at, clock: this.clock },
      })
    this.options.send(phase, point, epoch, end, session)
  }

  private readonly retainNativePan = (event: TouchEvent) => {
    // pan-y alone does not keep iOS WebKit's recognizer from cancelling a horizontal
    // control drag. Claim only the matching, single thumb touch once its model owns it.
    // A back-swipe handoff already belongs to WebKit's scrolling tree and stays native.
    if (
      this.session &&
      !this.session.state().claim?.handoff &&
      event.cancelable &&
      event.touches.length === 1 &&
      event.touches[0]?.target === this.touchTarget &&
      this.options.ownsNativePan?.()
    )
      event.preventDefault()
  }
}
