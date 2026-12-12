// WAAPI has finish/cancel events, but no event for play or for editing a
// running effect. Observe these calls once per realm while providers are live.
// Don't touch the animation clock, promises, keyframes, or native return value.
type Listener = () => void
const observers = new WeakMap<Window, { listeners: Set<Listener>; restore: Listener[] }>()

// Framework-owned horizontal animations can include text, shadows and
// pseudo-elements whose bounds cannot be inferred from a CSS transform.
// The declared band covers all x positions, including spring overshoot.
export const horizontalPaint = new WeakMap<AnimationEffect, { host: Element; outset: number }>()

export function boundHorizontalPaint(animation: Animation, host: Element, outset: number) {
  if (observers.has(host.ownerDocument.defaultView!) && animation.effect)
    horizontalPaint.set(animation.effect, { host, outset })
}

export function observeAnimationChanges(document: Document, wake: Listener) {
  const view = document.defaultView!
  let group = observers.get(view)
  if (!group) {
    const listeners = new Set<Listener>()
    const restore: Listener[] = []
    group = { listeners, restore }
    observers.set(view, group)
    const observe = (prototype: object | undefined, key: string, setter = false) => {
      if (!prototype) return
      const descriptor = Object.getOwnPropertyDescriptor(prototype, key)
      const slot = setter ? 'set' : 'value'
      const original = descriptor?.[slot]
      if (!descriptor?.configurable || typeof original !== 'function') return
      const wrapped = new Proxy(original, {
        apply(method, receiver, args) {
          const target = () =>
            receiver instanceof view.Element
              ? receiver
              : receiver instanceof view.Animation
                ? (receiver.effect as KeyframeEffect | null)?.target
                : (receiver as KeyframeEffect).target
          const previous = setter && target()
          const result = Reflect.apply(method, receiver, args)
          // An edited or retargeted effect no longer has its original sweep.
          horizontalPaint.delete(receiver)
          // The consumer's call has already succeeded: never throw from it.
          try {
            if ((previous && previous.isConnected) || target()?.isConnected)
              for (const listener of listeners) listener()
          } catch (error) {
            queueMicrotask(() => {
              throw error
            })
          }
          return result
        },
      })
      Object.defineProperty(prototype, key, { ...descriptor, [slot]: wrapped })
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(prototype, key)?.[slot] === wrapped)
          Object.defineProperty(prototype, key, descriptor)
      })
    }
    observe(view.Element.prototype, 'animate')
    for (const key of ['play', 'reverse', 'pause', 'cancel'])
      observe(view.Animation?.prototype, key)
    observe(view.Animation?.prototype, 'effect', true)
    observe(view.KeyframeEffect?.prototype, 'setKeyframes')
    observe(view.KeyframeEffect?.prototype, 'target', true)
    observe(view.KeyframeEffect?.prototype, 'composite', true)
    observe(view.KeyframeEffect?.prototype, 'iterationComposite', true)
    observe(view.AnimationEffect?.prototype, 'updateTiming')
  }
  group.listeners.add(wake)
  return () => {
    group.listeners.delete(wake)
    if (group.listeners.size) return
    for (const restore of group.restore) restore()
    observers.delete(view)
  }
}
