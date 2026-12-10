// Threshold-triggered large-title collapse and reveal animations for scrolling navigation screens.
// Timings and thresholds are measured on iPhone 16e / iOS 27 across light and dark appearances.

/** Default scroll distance (pt) from rest until content below a single-line large title reaches
 * the bottom of the navigation bar row (106 - 54 = 52 pt). */
export const DEFAULT_LARGE_TITLE_COLLAPSE_PX = 52

/** Downward hysteresis (pt) past the bar bottom before triggering collapse. */
export const LARGE_TITLE_COLLAPSE_HYSTERESIS_PX = 2

export const LARGE_TITLE_MOTION = Object.freeze({
  largeFadeOutMs: 167,
  largeFadeOutEasing: 'cubic-bezier(0.20, 0.10, 0.45, 0.95)',
  largeFadeInMs: 210,
  largeFadeInEasing: 'cubic-bezier(0.50, 0.20, 0.50, 0.90)',
  inlineRevealMs: 420,
  inlineRevealEasing: 'cubic-bezier(0.20, 0.08, 0.32, 0.95)',
  inlineHideMs: 480,
  inlineHideEasing: 'cubic-bezier(0.40, 0.30, 0.20, 0.70)',
  inlineOffsetPx: 14,
  inlineBlurPx: 5,
  reducedMotionMs: 120,
})

/** Determine the next collapsed state with a 2 pt hysteresis band matching native iOS 27.
 * `upwardLeadPx` (from `createUpwardScrollLead`) expands early by the distance upward scrolling
 * covers before the change reaches the screen. While that lead is above 0 the content is moving
 * up, so an expanded title does not collapse. `expandedAtPx` is the offset a title expanded at
 * while scrolling: an early (lead) expand collapses again only after the content has travelled
 * the hysteresis band back down from there, so a fraction-of-a-point wobble cannot flip it.
 * Once scrolling has stopped, callers pass neither and the plain band applies. */
export function nextLargeTitleCollapsed(
  scrollTop: number,
  thresholdPx: number,
  currentlyCollapsed: boolean,
  upwardLeadPx = 0,
  expandedAtPx?: number,
): boolean {
  const base = thresholdPx > 0 ? thresholdPx : DEFAULT_LARGE_TITLE_COLLAPSE_PX
  if (currentlyCollapsed) return scrollTop - upwardLeadPx > base
  const from = expandedAtPx === undefined ? base : Math.max(base, expandedAtPx)
  return upwardLeadPx <= 0 && scrollTop >= from + LARGE_TITLE_COLLAPSE_HYSTERESIS_PX
}

/** Run `settle` once scrolling has stopped: no scroll event for `UPWARD_SCROLL_SETTLE_MS` and the
 * scroller still at the last event's offset (a long main-thread task can delay queued scroll
 * events past the timer while the content keeps moving; then it waits again). */
export function createScrollSettle(scroller: { scrollTop: number }, settle: () => void) {
  let timer = 0
  let lastTop = 0
  const check = () => {
    timer = 0
    if (scroller.scrollTop !== lastTop) {
      lastTop = scroller.scrollTop
      timer = setTimeout(check, UPWARD_SCROLL_SETTLE_MS) as unknown as number
      return
    }
    settle()
  }
  return {
    arm(top: number) {
      clearTimeout(timer)
      lastTop = top
      timer = setTimeout(check, UPWARD_SCROLL_SETTLE_MS) as unknown as number
    },
    cancel() {
      clearTimeout(timer)
      timer = 0
    },
  }
}

/** A state change made from a scroll event reaches the screen about one frame after the frame
 * that showed the offset, while iOS 27 removes the top edge on that same frame and starts the large
 * title on the next one (iPhone 16e at 60 Hz, upward passes at 42 and 130 pt/s). */
export const UPWARD_SCROLL_LEAD_MS = 17
const UPWARD_SCROLL_LEAD_MAX_PX = 24
/** With no scroll event for this long, scrolling has stopped: callers re-check without a lead. */
export const UPWARD_SCROLL_SETTLE_MS = 100

/** Track upward scroll speed from successive scroll events (timed by `event.timeStamp`, averaged
 * over the last two frame intervals) and return how far (pt) the content moves during
 * `UPWARD_SCROLL_LEAD_MS`. Downward, stalled or newly started scrolling returns 0. */
export function createUpwardScrollLead() {
  const tops: number[] = []
  const times: number[] = []
  const lead = () => {
    const last = tops.length - 1
    if (last < 1 || tops[last]! > tops[last - 1]!) return 0
    const elapsed = times[last]! - times[0]!
    return elapsed > 0 ? leadFor((tops[0]! - tops[last]!) / elapsed) : 0
  }
  return (scrollTop: number, at: number): number => {
    const previous = times.length ? times[times.length - 1]! : undefined
    if (previous !== undefined && at - previous >= 0 && at - previous < 4) {
      // A second event inside the same frame carries no new timing; take its offset.
      tops[tops.length - 1] = scrollTop
      return lead()
    }
    if (previous !== undefined && (at < previous || at - previous > 100)) {
      tops.length = 0
      times.length = 0
    }
    tops.push(scrollTop)
    times.push(at)
    if (tops.length > 3) {
      tops.shift()
      times.shift()
    }
    return lead()
  }
}

/** A scroll event's own time (when the frame dispatched it), falling back to now. */
export function scrollEventTime(event: Event) {
  return event.timeStamp > 0 ? event.timeStamp : performance.now()
}

function leadFor(speed: number) {
  return speed > 0 ? Math.min(UPWARD_SCROLL_LEAD_MAX_PX, speed * UPWARD_SCROLL_LEAD_MS) : 0
}

export type LargeTitleAnimationHandles = {
  cancel: () => void
  readonly active: boolean
}

function prefersReducedMotion(element: Element): boolean {
  return (
    element.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ??
    false
  )
}

function readOpacity(element: HTMLElement, fallback: number): number {
  const view = element.ownerDocument.defaultView
  if (!view?.getComputedStyle) return fallback
  const raw = view.getComputedStyle(element).opacity
  if (raw === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) ? value : fallback
}

/** Run compositor-only WAAPI animations for a large-to-inline (or reverse) title transition.
 * Animations run only when crossing the breakpoint and clear on completion so rest has zero cost. */
export function animateLargeTitleTransition(
  largeTitle: HTMLElement | null,
  inlineTargets: readonly HTMLElement[],
  collapsed: boolean,
  previous?: LargeTitleAnimationHandles,
): LargeTitleAnimationHandles {
  // Only sample live opacities when interrupting an in-flight animation; otherwise start from the
  // known prior steady state (avoiding stale reads after target attributes/vars are already toggled).
  const interrupting = Boolean(previous?.active)
  const startLargeOpacity =
    interrupting && largeTitle ? readOpacity(largeTitle, collapsed ? 1 : 0) : collapsed ? 1 : 0
  const startInlineOpacities = inlineTargets.map(target =>
    interrupting ? readOpacity(target, collapsed ? 0 : 1) : collapsed ? 0 : 1,
  )
  previous?.cancel()

  const activeAnimations: Animation[] = []
  const sampleElement = largeTitle ?? inlineTargets[0]
  if (!sampleElement || typeof sampleElement.animate !== 'function') {
    return { cancel: () => {}, active: false }
  }
  const reduced = prefersReducedMotion(sampleElement)

  const start = (element: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) => {
    const animation = element.animate(frames, options)
    activeAnimations.push(animation)
    const done = () => {
      const index = activeAnimations.indexOf(animation)
      if (index >= 0) activeAnimations.splice(index, 1)
    }
    animation.finished?.then(done, done)
  }

  if (largeTitle && typeof largeTitle.animate === 'function') {
    const targetOpacity = collapsed ? 0 : 1
    if (Math.abs(startLargeOpacity - targetOpacity) > 0.005) {
      start(largeTitle, [{ opacity: startLargeOpacity }, { opacity: targetOpacity }], {
        duration: reduced
          ? LARGE_TITLE_MOTION.reducedMotionMs
          : collapsed
            ? LARGE_TITLE_MOTION.largeFadeOutMs
            : LARGE_TITLE_MOTION.largeFadeInMs,
        easing: reduced
          ? 'ease-out'
          : collapsed
            ? LARGE_TITLE_MOTION.largeFadeOutEasing
            : LARGE_TITLE_MOTION.largeFadeInEasing,
        fill: 'backwards',
      })
    }
  }

  for (let index = 0; index < inlineTargets.length; index += 1) {
    const target = inlineTargets[index]!
    if (typeof target.animate !== 'function') continue
    const fromOpacity = startInlineOpacities[index]!
    const toOpacity = collapsed ? 1 : 0
    if (Math.abs(fromOpacity - toOpacity) <= 0.005) continue
    if (reduced) {
      start(target, [{ opacity: fromOpacity }, { opacity: toOpacity }], {
        duration: LARGE_TITLE_MOTION.reducedMotionMs,
        easing: 'ease-out',
        fill: 'backwards',
      })
      continue
    }
    const hiddenProgress = 1 - fromOpacity
    const fromOffset = Number((LARGE_TITLE_MOTION.inlineOffsetPx * hiddenProgress).toFixed(2))
    const fromBlur = Number((LARGE_TITLE_MOTION.inlineBlurPx * hiddenProgress).toFixed(2))
    const fromFrame: Keyframe = {
      opacity: fromOpacity,
      transform: fromOffset > 0.05 ? `translate3d(0, ${fromOffset}px, 0)` : 'translate3d(0, 0, 0)',
      filter: fromBlur > 0.05 ? `blur(${fromBlur}px)` : 'blur(0px)',
    }
    const toFrame: Keyframe = collapsed
      ? { opacity: 1, transform: 'translate3d(0, 0, 0)', filter: 'blur(0px)' }
      : {
          opacity: 0,
          transform: `translate3d(0, ${LARGE_TITLE_MOTION.inlineOffsetPx}px, 0)`,
          filter: `blur(${LARGE_TITLE_MOTION.inlineBlurPx}px)`,
        }
    start(target, [fromFrame, toFrame], {
      duration: collapsed ? LARGE_TITLE_MOTION.inlineRevealMs : LARGE_TITLE_MOTION.inlineHideMs,
      easing: collapsed
        ? LARGE_TITLE_MOTION.inlineRevealEasing
        : LARGE_TITLE_MOTION.inlineHideEasing,
      fill: 'backwards',
    })
  }

  return {
    get active() {
      return activeAnimations.some(
        animation =>
          animation.playState === undefined ||
          animation.playState === 'running' ||
          animation.pending === true,
      )
    },
    cancel() {
      for (const animation of activeAnimations) animation.cancel()
      activeAnimations.length = 0
    },
  }
}
