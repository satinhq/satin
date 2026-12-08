/**
 * Starts the press of interactive glass at touch-down, before anything else sees the touch.
 *
 * Native press feedback begins in the frame after touch-down. On the web, other work can run in
 * the same pointerdown task first: React commits the updates of its capture-phase handlers in the
 * microtask after its root capture listener, before any bubble-phase handler runs. A Menu that
 * prepares itself on touch-down used to commit its whole presentation there, so its trigger's
 * glass heard about the touch 11–35 ms late, and a quick tap registered almost no hold.
 *
 * One capture-phase listener on the document runs before React's root listeners and before any
 * element listener. It offers the touch to every registered glass on the event's path, innermost
 * first. GlassContact.down lets the first glass that accepts claim the event, as bubbling did.
 *
 * This only changes when a press starts. Gesture arbitration is unchanged: a scroll, a back swipe
 * or a menu's hold still cancels the press through `cancelPointerPressForOwnedGesture`.
 */
type Down = (event: PointerEvent) => void

/** Marks a control that takes its own contact in its pointerdown handler (a Toggle's or a
 * Slider's thumb, trackThumbContact). A glass around it is offered the touch only after that
 * handler has had it, in the bubble phase, as before. */
export const OWN_CONTACT_ATTRIBUTE = 'data-satin-glass-own-contact'

const owners = new WeakMap<EventTarget, Down[]>()
const listeners = new WeakMap<Document, { count: number }>()
/** Touches left to a control's own handler first: the glass around it hears them on bubbling. */
const deferred = new WeakMap<Event, readonly EventTarget[]>()

function offer(event: PointerEvent, path: readonly EventTarget[]) {
  for (const node of path) for (const down of owners.get(node) ?? []) down(event)
}

function capture(event: Event) {
  const path = (event as PointerEvent).composedPath()
  const own = path.findIndex(
    node => node instanceof Element && node.hasAttribute(OWN_CONTACT_ATTRIBUTE),
  )
  if (own < 0) return offer(event as PointerEvent, path)
  // Glass inside the control still starts now; glass around it waits for the control.
  offer(event as PointerEvent, path.slice(0, own))
  deferred.set(event, path.slice(own))
}

function bubble(event: Event) {
  const path = deferred.get(event)
  if (!path) return
  deferred.delete(event)
  offer(event as PointerEvent, path)
}

/** Offers every touch-down on `element` (or inside it) to `down`, before other handlers run. */
export function onGlassTouchDown(element: HTMLElement, down: Down) {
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
