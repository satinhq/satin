import { observeProgrammaticScroll, type NativeScrollSnapshot } from '../scroll/nativeScroll.ts'
import { SCROLL_PRESS_SLOP_PX } from '../scroll/pressOwnership.ts'
import type { MinimizeDirection } from '../glass/lens/tabMinimizeMotion.ts'

/** When the bottom tab bar minimizes. `automatic` (the default) uses the platform's default: the
 * bar stays expanded. `never` keeps it expanded too. `onScrollDown` shrinks it to the selected
 * tab after 64 pt of downward travel in one touch scroll; tapping that tab brings the full bar
 * back. */
export type TabBarMinimizeBehavior = 'onScrollDown' | 'automatic' | 'never'
type Mode = TabBarMinimizeBehavior
type Placement = 'top' | 'bottom'

const MINIMIZE_TRAVEL = 64
// The longest measured lift-to-scroll gaps were 51 ms in WebKit and 56 ms
// in the reference. Allow about one extra phone frame and clock rounding.
const MAX_MOMENTUM_GAP_MS = 80

function resolveMode(mode?: Mode): Mode {
  return mode ?? 'automatic'
}

function legalOffset(offset: number, range: number) {
  return Math.max(0, Math.min(Math.max(0, range), offset))
}

/** The trigger depends on net content travel from the owned drag origin. */
export function nextTabBarMinimization(
  mode: Mode,
  compact: boolean,
  placement: Placement,
  offset: number,
  origin: number | undefined,
): MinimizeDirection | undefined {
  if (placement === 'top' || mode !== 'onScrollDown') return compact ? 'restore' : undefined
  if (!compact && origin !== undefined && offset - origin >= MINIMIZE_TRAVEL) return 'collapse'
}

type Contact = {
  id: number
  target: Node
  x: number
  y: number
  origin: number
  startedAt: number
  vertical: boolean
  lastOffset: number
  lastScrollAt?: number
  settled: boolean
}

type Drag =
  | { phase: 'contact'; contact: Contact }
  | { phase: 'decelerating'; contact: Contact; releasedAt: number }

/** One bottom bar keeps its compact state when the elected scroller changes.
 * Only the currently bound scroller and touch can authorize further collapse. */
export class TabBarMinimization {
  private mode: Mode
  private bound?: HTMLElement
  private unbindEvents?: () => void
  private drag?: Drag
  private isCompact = false

  constructor(mode?: Mode) {
    this.mode = resolveMode(mode)
  }

  get compact() {
    return this.isCompact
  }

  bind(scroller: HTMLElement) {
    this.unbind()
    this.bound = scroller
    const document = scroller.ownerDocument
    const listeners = new AbortController()
    const options = { passive: true, capture: true, signal: listeners.signal }
    document.addEventListener('touchstart', this.begin, options)
    document.addEventListener('touchmove', this.move, options)
    document.addEventListener('touchend', this.release, options)
    document.addEventListener('touchcancel', this.cancel, options)
    scroller.addEventListener('scrollend', this.settle, options)
    const stopProgrammatic = observeProgrammaticScroll(scroller, this.retire)
    this.unbindEvents = () => {
      listeners.abort()
      stopProgrammatic()
    }
  }

  unbind() {
    this.unbindEvents?.()
    this.unbindEvents = undefined
    this.bound = undefined
    this.retire()
  }

  observe(
    scroller: HTMLElement,
    snapshot: NativeScrollSnapshot,
    placement: Placement = 'bottom',
  ): MinimizeDirection | undefined {
    if (this.bound !== scroller) return
    const offset = legalOffset(snapshot.top, snapshot.contentHeight - snapshot.height)
    return this.apply(
      nextTabBarMinimization(
        this.mode,
        this.compact,
        placement,
        offset,
        this.scrollOrigin(offset, snapshot.event.timeStamp),
      ),
    )
  }

  get behavior() {
    return this.mode
  }

  /** The app changed its TabView option. A bar that may no longer be minimized comes back now;
   * a running drag never carries authority across the change. */
  setBehavior(mode?: Mode) {
    const next = resolveMode(mode)
    if (next === this.mode) return
    this.mode = next
    this.retire()
    return next === 'onScrollDown' ? undefined : this.apply(this.compact ? 'restore' : undefined)
  }

  setPlacement(placement: Placement) {
    this.retire()
    return this.apply(nextTabBarMinimization(this.mode, this.compact, placement, 0, undefined))
  }

  restore() {
    if (!this.compact) return false
    this.apply('restore')
    return true
  }

  private apply(direction: MinimizeDirection | undefined) {
    if (direction) {
      this.isCompact = direction === 'collapse'
      this.retire()
    }
    return direction
  }

  private retire = () => {
    this.unlistenForLift()
    this.drag = undefined
  }

  private unlistenForLift() {
    if (this.drag?.phase !== 'contact') return
    const { target } = this.drag.contact
    target.removeEventListener('touchend', this.release, true)
    target.removeEventListener('touchcancel', this.cancel, true)
  }

  private scrollOrigin(offset: number, at: number) {
    const drag = this.drag
    if (!drag?.contact.vertical || at < drag.contact.startedAt) return
    const { contact } = drag
    if (
      drag.phase === 'decelerating' &&
      at - Math.max(drag.releasedAt, contact.lastScrollAt ?? 0) > MAX_MOMENTUM_GAP_MS
    ) {
      this.retire()
      return
    }
    if (offset === contact.lastOffset) return
    contact.lastOffset = offset
    contact.lastScrollAt = at
    contact.settled = false
    return contact.origin
  }

  private begin = (event: TouchEvent) => {
    this.retire()
    const scroller = this.bound
    const touch = event.changedTouches[0]
    if (!scroller || !touch || this.compact || event.touches.length !== 1) return
    if (!event.composedPath().includes(scroller)) return
    const nearest = (event.target as Element | null)?.closest?.('[data-satin-scroll]')
    if (nearest && nearest !== scroller) return
    const target = touch.target as Node
    const origin = legalOffset(scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight)
    this.drag = {
      phase: 'contact',
      contact: {
        id: touch.identifier,
        target,
        x: touch.clientX,
        y: touch.clientY,
        origin,
        startedAt: event.timeStamp,
        vertical: false,
        lastOffset: origin,
        settled: false,
      },
    }
    // A detached touch target can still receive lift or cancel without bubbling to the document.
    const options = { capture: true, passive: true }
    target.addEventListener('touchend', this.release, options)
    target.addEventListener('touchcancel', this.cancel, options)
  }

  private move = (event: TouchEvent) => {
    this.qualify(event)
  }

  private qualify(event: TouchEvent) {
    if (this.drag?.phase !== 'contact') return
    const contact = this.drag.contact
    for (let index = 0; index < event.changedTouches.length; index++) {
      const touch = event.changedTouches[index]
      if (!touch || touch.identifier !== contact.id) continue
      const dy = Math.abs(touch.clientY - contact.y)
      if (dy >= SCROLL_PRESS_SLOP_PX && dy > Math.abs(touch.clientX - contact.x))
        contact.vertical = true
      return contact
    }
  }

  // WebKit may cancel the pointer when it takes over a native pan. Touch
  // Events still describe the physical contact, including very short flicks.
  private release = (event: Event) => {
    const contact = this.qualify(event as TouchEvent)
    if (!contact) return
    this.unlistenForLift()
    this.drag =
      contact.vertical && !contact.settled && contact.target.isConnected
        ? { phase: 'decelerating', contact, releasedAt: event.timeStamp }
        : undefined
  }

  private cancel = (event: Event) => {
    if (this.qualify(event as TouchEvent)) this.retire()
  }

  private settle = (event: Event) => {
    const drag = this.drag
    if (event.target !== this.bound || !drag || event.timeStamp < drag.contact.startedAt) return
    const lastScrollAt = drag.contact.lastScrollAt
    if (drag.phase === 'contact') {
      if (lastScrollAt !== undefined && event.timeStamp >= lastScrollAt) drag.contact.settled = true
    } else if (event.timeStamp >= Math.max(drag.releasedAt, lastScrollAt ?? 0)) this.retire()
  }
}
