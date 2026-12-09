import { supersedeLivePresses } from './registry.ts'

/**
 * Starts a press at touch-down, before anything else sees the touch.
 *
 * Native press feedback begins in the frame after touch-down. On the web, other work can run in
 * the same pointerdown task first: React commits the updates of its capture-phase handlers in the
 * microtask after its root capture listener, before any bubble-phase handler runs. A Menu that
 * prepares itself on touch-down used to commit its whole presentation there, so its trigger's
 * glass heard about the touch 11–35 ms late, and a quick tap registered almost no hold.
 *
 * One capture-phase listener on the document runs before React's root listeners and before any
 * element listener. A primary touch-down first clears every live press session (each one missed
 * its lift), then is offered to every registered press target on the event's path, innermost
 * first. The first target that starts a session for it owns the touch (`beginPressSession`).
 */
type Down = (event: PointerEvent) => void

/** Marks a control that takes its own contact in its pointerdown handler (a Toggle's or a
 * Slider's thumb, trackThumbContact). A target around it is offered the touch only after that
 * handler has had it, in the bubble phase. */
export const OWN_CONTACT_ATTRIBUTE = 'data-satin-glass-own-contact'

const owners = new WeakMap<EventTarget, Down[]>()
/** Surfaces that own some touch-downs outright (an open menu owns every one outside it). */
const touchOwners = new Set<(event: PointerEvent) => boolean>()
const listeners = new WeakMap<Document, { count: number }>()
/** Touches left to a control's own handler first: the targets around it hear them on bubbling. */
const deferred = new WeakMap<Event, readonly EventTarget[]>()

function offer(event: PointerEvent, path: readonly EventTarget[]) {
  for (const node of path) for (const down of owners.get(node) ?? []) down(event)
}

/** A surface whose check throws owns nothing: one broken surface must not stop every press. */
function owned(owns: (event: PointerEvent) => boolean, event: PointerEvent) {
  try {
    return owns(event)
  } catch (error) {
    queueMicrotask(() => {
      throw error
    })
    return false
  }
}

function capture(event: Event) {
  const pointer = event as PointerEvent
  if (pointer.isPrimary) supersedeLivePresses(pointer.pointerType)
  for (const owns of touchOwners) if (owned(owns, pointer)) return
  const path = pointer.composedPath()
  const own = path.findIndex(
    node => node instanceof Element && node.hasAttribute(OWN_CONTACT_ATTRIBUTE),
  )
  if (own < 0) return offer(pointer, path)
  // Targets inside the control still start now; targets around it wait for the control.
  offer(pointer, path.slice(0, own))
  deferred.set(event, path.slice(own))
}

function bubble(event: Event) {
  const path = deferred.get(event)
  if (!path) return
  deferred.delete(event)
  offer(event as PointerEvent, path)
}

/** Offers every touch-down on `element` (or inside it) to `down`, before other handlers run. */
export function onPressTouchDown(element: HTMLElement, down: Down) {
  const list = owners.get(element) ?? []
  list.push(down)
  owners.set(element, list)
  const document = element.ownerDocument
  const installed = listeners.get(document) ?? { count: 0 }
  if (installed.count++ === 0) {
    document.addEventListener('pointerdown', capture, { capture: true, passive: true })
    document.addEventListener('pointerdown', bubble, { passive: true })
  }
  listeners.set(document, installed)
  return () => {
    const index = list.indexOf(down)
    if (index >= 0) list.splice(index, 1)
    if (!list.length && owners.get(element) === list) owners.delete(element)
    if (--installed.count === 0) {
      document.removeEventListener('pointerdown', capture, true)
      document.removeEventListener('pointerdown', bubble)
      listeners.delete(document)
    }
  }
}

/**
 * A surface that owns some touch-downs outright takes them before any press target is offered
 * one, so no press starts under it: an open menu owns every touch outside it (the touch only
 * dismisses the menu). `owns` runs for every touch-down. Returns the undo.
 */
export function ownTouchDowns(owns: (event: PointerEvent) => boolean) {
  touchOwners.add(owns)
  return () => {
    touchOwners.delete(owns)
  }
}
