import { claimPress, livePressPointerIds } from './session/registry.ts'
import type { PressClaimOwner } from './session/pressSession.ts'

/** The gesture that claimed a touch (the press session's claim owners). */
export type OwnedGesture = PressClaimOwner

export type OwnedTouchHandoff = Readonly<{ touchIdentifier: number; retired: AbortSignal }>
type CancellationObserver = (owner: OwnedGesture, handoff?: OwnedTouchHandoff) => boolean | void

const cancellationObservers = new Map<number, Set<CancellationObserver>>()
/** Where each observer's touch landed: a navigation claim reaches only those inside its
 * navigator. */
const registeredElements = new WeakMap<object, Element>()

/** Resources prepared by a press share its cancellation without replacing its activation owner.
 * `element` is where the touch landed (the gesture view, the menu's trigger). */
export function observePointerPressCancellation(
  pointerId: number,
  cancel: CancellationObserver,
  element?: Element,
) {
  if (element) registeredElements.set(cancel, element)
  const observers = cancellationObservers.get(pointerId) ?? new Set<CancellationObserver>()
  observers.add(cancel)
  cancellationObservers.set(pointerId, observers)
  return () => {
    observers.delete(cancel)
    if (!observers.size && cancellationObservers.get(pointerId) === observers)
      cancellationObservers.delete(pointerId)
  }
}

export function cancelPointerPressForOwnedGesture(
  pointerId: number,
  owner: OwnedGesture = 'other',
  handoff?: OwnedTouchHandoff,
) {
  // The press session hears every claim first; the owners that are not session views yet (the
  // gesture views, the menu presenter) still hear it below.
  const claimed = claimPress(pointerId, owner, handoff)
  const observers = cancellationObservers.get(pointerId)
  if (!observers?.size) return claimed
  // An observer may keep the physical contact after activation has yielded. A later owner must
  // still reach it. Existing observers remain one-shot unless they explicitly decline.
  for (const observer of [...(observers ?? [])]) {
    if (observer(owner, handoff) !== false) observers?.delete(observer)
  }
  if (!observers?.size && cancellationObservers.get(pointerId) === observers)
    cancellationObservers.delete(pointerId)
  return true
}

/**
 * A navigation transition takes every live press inside its navigator (`within`): each live
 * session there is claimed by `owner` (first claim wins), and every press there that is not on a
 * session yet (gesture views, a preparing menu) is cancelled, so the glass and the control agree
 * that the press cannot activate. A press held elsewhere (another column, a
 * sheet's own stack, the tab bar) is not the transition's and keeps its touch, as a push in one
 * navigation controller leaves touches in other views alone.
 */
export function cancelLivePressesForOwnedGesture(owner: OwnedGesture, within: Element) {
  const inside = (registration: object) => {
    const element = registeredElements.get(registration)
    return !!element && within.contains(element)
  }
  const pointers = new Set(livePressPointerIds(within))
  for (const [pointerId, observers] of cancellationObservers)
    if ([...observers].some(inside)) pointers.add(pointerId)
  for (const pointerId of pointers) cancelPointerPressForOwnedGesture(pointerId, owner)
}
