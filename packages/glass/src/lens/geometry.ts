import { GLASS_COMPACT_TAB_BAR_HEIGHT_PX, GLASS_TAB_BAR_BOTTOM_GAP_PX } from '../tokens.ts'
export type ScreenId = 'general' | 'root'

/* iOS 27 TabView platter geometry, remeasured against the measured-reference UIKit probe. */
export const GLASS_DOCK_HEIGHT_PX = 62
/* native reference rough-edges, iPhone 17 Pro Max: horizontal icon/label platter is 44 pt. */
export function glassDockHeight(layoutWidth: number, layoutHeight: number) {
  return layoutWidth > layoutHeight ? GLASS_COMPACT_TAB_BAR_HEIGHT_PX : GLASS_DOCK_HEIGHT_PX
}
/* The widest tab bar. Native iOS 27.2 TabView with a bottom accessory, iPhone 17e and
   17 Pro Max in landscape: a centred 640 pt bar at both 844 and 956 pt window widths. */
export const GLASS_DOCK_MAX_WIDTH_PX = 640
export const GLASS_DOCK_SIDE_INSET_PX = 21
export const GLASS_DOCK_BOTTOM_GAP_PX = GLASS_TAB_BAR_BOTTOM_GAP_PX
export const isCalibratedMaxLayout = (
  layoutWidth: number,
  screen: { width: number; height: number },
) => layoutWidth === 440 && screen.width === 440 && screen.height === 956
/**
 * The tab platter's width: the one rule for the glass renderer, the tab slot it reads and the
 * bottom chrome that holds the accessory and the Search target. Native iOS 27.2 (TabView,
 * Simulator): the bar spans the safe width less 21 pt on each side, up to 640 pt, in either
 * orientation. Measured 390 -> 348, 420 -> 378, 440 -> 398 (portrait); 844 and 956 -> 640.
 */
export function glassDockWidth(
  layoutWidth: number,
  insets: { left: number; right: number } = { left: 0, right: 0 },
) {
  const safeWidth = layoutWidth - insets.left - insets.right
  return Math.max(0, Math.min(GLASS_DOCK_MAX_WIDTH_PX, safeWidth - GLASS_DOCK_SIDE_INSET_PX * 2))
}
export const GLASS_DOCK_RADIUS_PX = 30.8
export const GLASS_CIRCLE_SIZE_PX = 44
export const GLASS_CIRCLE_INLINE_INSET_PX = 16
export const GLASS_CIRCLE_TOP_PX = 8
// The selection material's 4.5 px source sigma uses taps through 3 sigma. Keep the
// complete source neighbourhood outside even the leading/trailing pill.
export const GLASS_OVERSCAN_X_PX = 64
// The inherited 36 px margin was smaller than the measured native endpoint
// bounce (109 CSS px beyond General's legal range). Keep headroom around that
// observed target value so the endpoint correction cannot expose a retained
// RenderTexture edge.
export const GLASS_OVERSCAN_Y_PX = 128
export { MARKER_INTERVAL_PX } from './mirrorConstants.ts'
