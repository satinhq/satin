/** Whether a source preparation must finish unyielded (`urgent`) or may yield between tiles
 * (`background`) once chunked rasterization is enabled. */
export type PrepareUrgency = 'urgent' | 'background'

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
}>

/** Single source of truth for every source-preparation caller's urgency and scheduling flags. */
export const PREPARE_POLICY: Readonly<Record<PrepareReason, PreparePolicy>> = {
  // Urgent callers: must not yield between tiles once chunking is enabled.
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

  // Background callers: eligible for inter-tile yielding once chunking is enabled.
  'dom-damage': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'window-grow': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'post-minimize': { urgency: 'background', bypassMinimize: true, bypassScrollHold: false },
  'post-pad-search': { urgency: 'background', bypassMinimize: true, bypassScrollHold: false },
  // Plain resume refreshes stay background. When an urgent run (e.g. a tab switch or resize) is
  // cut off by backgrounding, `prepareSources` carries that urgent reason forward so the resume
  // refresh runs urgent and replaces the stale content without yielding.
  'visibility-resume': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'font-loaded': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'photo-recovery': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'covered-retry': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
  'coalesced-followup': { urgency: 'background', bypassMinimize: false, bypassScrollHold: false },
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
