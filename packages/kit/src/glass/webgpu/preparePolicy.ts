import { LENS_REACH_POINTS } from '@satinhq/glass/internal'

/** Whether a source preparation must finish unyielded (`urgent`) or may yield between tiles
 * (`background`) when it is a non-damage background recapture (window growth, post-minimize,
 * pad/search, or below-viewport decode-only photo recovery). */
export type PrepareUrgency = 'urgent' | 'background'

/** Maximum distance beyond the viewport that any glass on screen can sample its backdrop:
 * `LENS_REACH_POINTS` (`128 pt`, `packages/glass/src/captureWindow.ts`, matching
 * `GLASS_OVERSCAN_Y_PX` in `packages/glass/src/lens/geometry.ts`, and strictly larger than
 * `contextSampleInset` max `80 pt`, `controlTransmission` max `57.12 pt`, and
 * `DEMAND_MARGIN_POINTS` `24 pt`). */
export const VISIBLE_GLASS_REACH_POINTS = LENS_REACH_POINTS

/** Watchdog ceiling for an inter-tile `requestAnimationFrame` yield. If `rAF` never fires (hidden
 * page, throttled background tab, or frozen frame under a system sheet), the yielding run aborts
 * cleanly and releases all staged memory instead of holding buffers indefinitely. */
export const YIELD_WATCHDOG_MS = 250

/** Maximum consecutive `yield-watchdog` aborts before the rescheduled repair runs atomically once.
 * Prevents back-to-back `>= 250 ms` long tasks from aborting and re-measuring the same repair
 * indefinitely. Resets to 0 on any committed preparation or teardown. */
export const MAX_YIELD_WATCHDOG_ABORTS = 1

/** Maximum consecutive `touch` aborts on non-grow yielding repairs (`post-minimize`,
 * `post-pad-search`, `photo-recovery`, `coalesced-followup`) before the next retry runs atomically
 * once so rapid tapping cannot starve a pending repair indefinitely. Resets to 0 on any committed
 * preparation or teardown. */
export const MAX_YIELD_TOUCH_ABORTS = 2

/** Enumerated callers of backdrop source preparation. Every caller passes its reason rather than
 * scattered booleans, so scheduling rules and urgent-vs-background policy live in one table. */
export type PrepareReason =
  | 'attach'
  | 'content-retarget'
  | 'appearance-change'
  | 'viewport-resize'
  | 'geometry-change'
  | 'coverage-demand'
  | 'window-recentre'
  | 'scroll-to-top'
  | 'presentation-backdrop'
  | 'region-backdrop'
  | 'menu-surface'
  | 'launch-reveal'
  | 'screen-change'
  | 'post-navigation-settle'
  | 'host-resize'
  | 'dom-damage'
  | 'large-title-collapse'
  | 'large-title-idle'
  | 'window-grow'
  | 'post-minimize'
  | 'post-pad-search'
  | 'visibility-resume'
  | 'font-loaded'
  | 'photo-recovery'
  | 'covered-retry'
  | 'coalesced-followup'

export type PreparePolicy = Readonly<{
  urgency: PrepareUrgency
  /** Runs even while tab-bar minimize or iPad search-bar motion is active. */
  bypassMinimize: boolean
  /** Bypasses scroll-idle / scene-in-motion holds and synchronizes with `whenScrollDrawn`. */
  bypassScrollHold: boolean
  /** Skips only the scroll-idle debounce while still deferring during `sceneInMotion`. */
  bypassScrollIdle?: boolean
}>

/** Single source of truth for every source-preparation caller's urgency and scheduling flags.
 * DOM damage (`dom-damage`) is always `urgent` (atomic, never yields between tiles). Only
 * non-damage background recaptures (`window-grow`, `post-minimize`, `post-pad-search`,
 * decode-only below-viewport `photo-recovery`, and `coalesced-followup` when no DOM damage is
 * pending) are eligible to yield between tiles. */
export const PREPARE_POLICY: Readonly<Record<PrepareReason, PreparePolicy>> = {
  // Urgent callers: always atomic, never yield between tiles.
  attach: { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'content-retarget': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'appearance-change': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'viewport-resize': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'geometry-change': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'coverage-demand': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: true },
  'window-recentre': { urgency: 'urgent', bypassMinimize: true, bypassScrollHold: true },
  'scroll-to-top': { urgency: 'urgent', bypassMinimize: true, bypassScrollHold: true },
  'presentation-backdrop': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'region-backdrop': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'menu-surface': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'launch-reveal': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'screen-change': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'post-navigation-settle': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'host-resize': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  'covered-retry': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  // DOM damage always repairs atomically so no app CSS or layout shape can leave visible glass stale.
  'dom-damage': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  // Collapsed large title still overlapping the bar row must drop out of bar glass without waiting
  // for scroll-idle (while still deferring during sceneInMotion). Other collapses and expands wait
  // for scroll-idle: under the bar as `dom-damage`, clear of it as background `large-title-idle`.
  'large-title-collapse': {
    urgency: 'urgent',
    bypassMinimize: false,
    bypassScrollHold: false,
    bypassScrollIdle: true,
  },
  // Resume can return to stale backdrop pixels after time away; never stretch it across frames.
  'visibility-resume': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },
  // Font swaps affect visible text across the plane without per-node visibility bounds.
  'font-loaded': { urgency: 'urgent', bypassMinimize: false, bypassScrollHold: false },

  // Non-damage background callers: eligible for inter-tile yielding when no DOM damage or urgent
  // consumer is pending.
  'large-title-idle': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'window-grow': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'post-minimize': { urgency: 'background', bypassMinimize: true, bypassScrollHold: false },
  'post-pad-search': { urgency: 'background', bypassMinimize: true, bypassScrollHold: false },
  'photo-recovery': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'coalesced-followup': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
}

/** Whether a viewport-space rectangle lies strictly below the viewport expanded by
 * `VISIBLE_GLASS_REACH_POINTS`. */
export function isBelowVisibleGlassReach(
  rect: Pick<DOMRectReadOnly, 'top'>,
  viewport: { width: number; height: number },
  reach = VISIBLE_GLASS_REACH_POINTS,
) {
  return Number.isFinite(rect.top) && rect.top >= viewport.height + reach
}

/** Strict capture-window damage check used by `damageSource` to decide whether a mutation can be
 * permanently skipped when below `windowBottom`. Preserves pre-chunking strictness (`position:
 * relative` requires `auto`/empty `top`/`bottom`, rejecting WebKit's `0px/0px` inside relative
 * scrollers so permanent damage skipping stays inactive on Satin scrollers). */
export function isStrictCaptureWindowDamage(
  target: Node,
  host: HTMLElement,
  windowBottom: number | undefined,
  removed = false,
  boxes = new Map<Element, DOMRect>(),
  styles = new Map<Element, CSSStyleDeclaration>(),
): boolean {
  const element = target instanceof Element ? target : target.parentElement
  if (removed || !element || element.contains(host) || windowBottom === undefined) return true
  const box = (node: Element) => {
    let rect = boxes.get(node)
    if (!rect) {
      rect = node.getBoundingClientRect()
      boxes.set(node, rect)
    }
    return rect
  }
  const style = (node: Element) => {
    let value = styles.get(node)
    if (!value) {
      value = getComputedStyle(node)
      styles.set(node, value)
    }
    return value
  }
  try {
    const hostRect = box(host)
    const below = (node: Element) => {
      const rect = box(node)
      const top = rect.top - hostRect.top + host.scrollTop
      return (
        [rect.top, rect.left, rect.width, rect.height, top, windowBottom].every(Number.isFinite) &&
        rect.width > 0 &&
        rect.height > 0 &&
        top >= windowBottom
      )
    }
    if (!below(element)) return true
    for (let node: Element | null = element; node; node = node.parentElement) {
      const value = style(node)
      const display = value.display
      const flex = display === 'flex' || display === 'inline-flex'
      const positioned =
        !['', 'static'].includes(value.position) &&
        !(
          value.position === 'relative' &&
          ['', 'auto'].includes(value.top) &&
          ['', 'auto'].includes(value.bottom)
        )
      const normal = ['block', 'flow-root', 'list-item', 'inline', 'inline-block'].includes(display)
      if (
        (!normal && !flex) ||
        (flex &&
          (value.flexDirection !== 'column' ||
            !['', 'normal', 'start', 'flex-start'].includes(value.justifyContent) ||
            !['', 'nowrap'].includes(value.flexWrap))) ||
        positioned ||
        !['', 'normal', 'start', 'flex-start'].includes(value.alignContent) ||
        !['', 'none'].includes(value.transform) ||
        !['', 'none'].includes(value.float) ||
        !['', 'auto', '1'].includes(value.columnCount) ||
        !['', 'auto'].includes(value.columnWidth) ||
        !['', 'horizontal-tb'].includes(value.writingMode) ||
        !['', '0'].includes(value.order) ||
        !['', 'none'].includes(value.boxShadow) ||
        !['', 'none'].includes(value.textShadow) ||
        !['', 'none'].includes(value.filter)
      )
        return true
      if (flex) {
        for (const child of node.children) {
          const childStyle = style(child)
          if (!['', '0'].includes(childStyle.flexGrow) || !['0'].includes(childStyle.flexShrink))
            return true
        }
      }
      for (const pseudo of ['::before', '::after']) {
        const content = getComputedStyle(node, pseudo).content
        if (!['', 'none', 'normal'].includes(content)) return true
      }
      if (node === host) break
    }
    for (const descendant of element.querySelectorAll('*')) {
      const value = style(descendant)
      if (
        !below(descendant) ||
        !['', 'static'].includes(value.position) ||
        !['', 'none'].includes(value.transform) ||
        !['', 'none'].includes(value.boxShadow) ||
        !['', 'none'].includes(value.textShadow) ||
        !['', 'none'].includes(value.filter)
      )
        return true
    }
    return false
  } catch {
    return true
  }
}

/** Monotonic urgency merge when multiple requests coalesce onto one scheduled run. Never downgrades
 * an urgent reason to background; scheduling flags are read from the active call's own reason. */
export function mergePrepareReason(
  current: PrepareReason | undefined,
  incoming: PrepareReason,
): PrepareReason {
  if (!current) return incoming
  if (PREPARE_POLICY[incoming].urgency === 'urgent' && PREPARE_POLICY[current].urgency !== 'urgent')
    return incoming
  return current
}
