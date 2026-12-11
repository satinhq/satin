// The split view's sidebar sliding in and out when it is shown or hidden. One number, the
// host's `--satin-sidebar-reveal` (1 shown, 0 hidden), places both columns while it moves
// (styles.css): the sidebar slides by its whole span and the detail column's leading edge
// follows it, its trailing edge staying put, so the detail column resizes as it does natively.

/** iPadOS 27 NavigationSplitView, sidebar toggle button (iPad Pro 11-inch simulator, landscape,
 * 320 pt sidebar, hide and show): the sidebar's trailing edge follows a critically damped
 * spring of about 20 rad/s both ways, half-way at about 80 ms, 90% at about 200 ms and within
 * 1% at about 350 ms. The detail column's leading edge stays on the sidebar's trailing edge. */
export const SIDEBAR_SPRING = Object.freeze({ stiffness: 400, damping: 40 })

/** A critically damped spring from `from`, moving at `velocity` (reveal per second), toward
 * `to`: where it is and how fast it moves after `ms`. */
export function sidebarSpringAt(from: number, to: number, ms: number, velocity = 0) {
  const omega = Math.sqrt(SIDEBAR_SPRING.stiffness)
  const t = Math.max(0, ms) / 1000
  const displacement = from - to
  const rate = velocity + omega * displacement
  const decay = Math.exp(-omega * t)
  return {
    value: to + (displacement + rate * t) * decay,
    velocity: (rate - omega * (displacement + rate * t)) * decay,
  }
}

/** Where a critically damped spring from `from` (at rest) toward `to` is after `ms`. */
export function sidebarRevealAt(from: number, to: number, ms: number) {
  return sidebarSpringAt(from, to, ms).value
}

/** How long the slide runs before it is drawn at its end (within 1/1000 of the travel, and
 * nearly still). */
export function sidebarRevealDuration(from: number, to: number, velocity = 0) {
  if (from === to && velocity === 0) return 0
  const travel = Math.max(Math.abs(from - to), 0.05)
  let ms = 0
  for (;;) {
    const { value, velocity: speed } = sidebarSpringAt(from, to, ms, velocity)
    if (Math.abs(value - to) <= 0.001 * travel && Math.abs(speed) <= 0.05) return ms
    ms += 4
  }
}

export type SidebarReveal = Readonly<{
  /** The reveal drawn now (1 shown, 0 hidden). */
  value(): number
  /** How fast it moves now, in reveal per second. */
  velocity(): number
  cancel(): void
}>

/** Slides the host's sidebar reveal from `from` to `to`, one style write per display frame (no
 * React update). A slide that turns another one around passes that one's `velocity`, so it
 * decelerates before it comes back, as natively. `done` runs once it rests at `to`; a cancelled
 * slide never calls it. Reduce Motion shows the end at once, also when it is turned on
 * mid-slide. */
export function slideSidebar(
  host: HTMLElement,
  from: number,
  to: number,
  done: () => void,
  velocity = 0,
): SidebarReveal {
  let current = from
  let speed = velocity
  let frame = 0
  let cancelled = false
  // A carried velocity can run a little past either end: the columns never go beyond it.
  const write = (value: number) => {
    current = Math.min(1, Math.max(0, value))
    host.style.setProperty('--satin-sidebar-reveal', String(Number(current.toFixed(5))))
  }
  const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
  const duration = reducedMotion?.matches ? 0 : sidebarRevealDuration(from, to, velocity)
  const finish = () => {
    write(to)
    speed = 0
    frame = 0
    done()
  }
  if (duration === 0) {
    write(to)
    speed = 0
    queueMicrotask(() => {
      if (!cancelled) done()
    })
  } else {
    write(from)
    let start: number | undefined
    const step = (now: number) => {
      if (cancelled) return
      start ??= now
      const elapsed = now - start
      if (elapsed >= duration || reducedMotion?.matches) {
        finish()
        return
      }
      const state = sidebarSpringAt(from, to, elapsed, velocity)
      speed = state.velocity
      write(state.value)
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }
  return {
    value: () => current,
    velocity: () => speed,
    cancel() {
      cancelled = true
      if (frame) cancelAnimationFrame(frame)
      frame = 0
    },
  }
}
