/** One native dispatch per scroll owner, shared by active contacts and geometry observers. */
export type NativeScrollSnapshot = Readonly<{
  event: Event
  top: number
  left: number
  height: number
  contentHeight: number
  rect: (element: Element) => DOMRect
}>
type Listener = (snapshot: NativeScrollSnapshot) => void
const owners = new WeakMap<
  HTMLElement,
  {
    gestures: Set<Listener>
    observers: Set<Listener>
    after: Set<Listener>
    dispose: () => void
  }
>()

function ownerFor(element: HTMLElement) {
  let owner = owners.get(element)
  if (owner) return owner
  const gestures = new Set<Listener>()
  const observers = new Set<Listener>()
  const after = new Set<Listener>()
  const scroll = (event: Event) => {
    if (event.target !== element) return
    const rectangles = new Map<Element, DOMRect>()
    let top: number | undefined
    let left: number | undefined
    let height: number | undefined
    let contentHeight: number | undefined
    const snapshot: NativeScrollSnapshot = {
      event,
      get top() {
        return (top ??= element.scrollTop)
      },
      get left() {
        return (left ??= element.scrollLeft)
      },
      get height() {
        return (height ??= element.clientHeight)
      },
      get contentHeight() {
        return (contentHeight ??= element.scrollHeight)
      },
      rect(target) {
        let rect = rectangles.get(target)
        if (!rect) {
          rect = target.getBoundingClientRect()
          rectangles.set(target, rect)
        }
        return rect
      },
    }
    // Cancel active row/press arenas before glass or navigation observes their resulting state,
    // and run style-writing visual followers (like the scroll indicator) last so reads never flush
    // styles dirtied earlier in the same scroll dispatch.
    for (const listener of [...gestures]) listener(snapshot)
    for (const listener of observers) listener(snapshot)
    for (const listener of after) listener(snapshot)
  }
  element.addEventListener('scroll', scroll, { passive: true })
  owner = {
    gestures,
    observers,
    after,
    dispose: () => element.removeEventListener('scroll', scroll),
  }
  owners.set(element, owner)
  return owner
}

function subscribe(
  element: HTMLElement,
  listener: Listener,
  phase: 'gestures' | 'observers' | 'after',
) {
  const owner = ownerFor(element)
  const listeners = owner[phase]
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!owner.gestures.size && !owner.observers.size && !owner.after.size) {
      owner.dispose()
      owners.delete(element)
    }
  }
}
/** Register only while an arena is active, rather than once for every rendered row. */
export function cancelOnNativeScroll(element: HTMLElement, listener: Listener) {
  return subscribe(element, listener, 'gestures')
}
export function observeNativeScroll(element: HTMLElement, listener: Listener) {
  return subscribe(element, listener, 'observers')
}
/** Style-writing scroll followers run after read-only observers to avoid forced sync style recalcs. */
export function afterNativeScroll(element: HTMLElement, listener: Listener) {
  return subscribe(element, listener, 'after')
}

// A browser dispatches the same scroll event for script and native movement.
// Give framework-owned writes a synchronous boundary at the source.
const programmaticObservers = new WeakMap<object, Set<() => void>>()

export function observeProgrammaticScroll(element: object, listener: () => void) {
  const listeners = programmaticObservers.get(element) ?? new Set()
  programmaticObservers.set(element, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) programmaticObservers.delete(element)
  }
}

export function markProgrammaticScroll(element: object) {
  for (const listener of programmaticObservers.get(element) ?? []) listener()
}

/** Identify vertical writes without retiring a drag for an unchanged offset. */
export function setProgrammaticScrollTop(element: { scrollTop: number }, top: number) {
  if (element.scrollTop !== top) markProgrammaticScroll(element)
  element.scrollTop = top
}
