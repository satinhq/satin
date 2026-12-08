import { glassDockHeight, glassDockWidth, GLASS_DOCK_SIDE_INSET_PX } from '../glass/lens/Scene.tsx'
import { minimizedCircle } from '../glass/lens/tabMinimizeMotion.ts'
import { readDeviceIdiom } from '../layout/deviceIdiom.ts'

/**
 * The bottom tab bar's layout: the one place that decides where the bar, its minimized circles
 * and the minimized accessory are. The glass reads it (GlassPresentation, minimize.ts) and so do
 * the controls you tap (TabView's bottom chrome, its CSS variables and the Search target), so
 * what is drawn and what can be tapped cannot drift apart.
 */
export type TabBarLayout = {
  /** The full-width bar in layout-viewport points: the bottom chrome spans exactly this. */
  bar: { x: number; width: number; height: number }
  /** The circle each minimized member settles into, and its inset from the bar's edges. */
  circle: { size: number; inset: number }
  /** Left edges of the minimized leading circle and of the trailing one (Search or an action). */
  leadingX: number
  trailingX: number
  /** The minimized accessory's left and right edges, measured in from the bar's ends. */
  accessory: { left: number; right: number }
}

type Insets = { left: number; right: number }

/** Phones use the phone bar; every other device (iPad, and desktop browsers) keeps the iPad rules. */
export function tabBarIdiom(): 'phone' | 'pad' {
  return readDeviceIdiom() === 'phone' ? 'phone' : 'pad'
}

/** Native gap between the minimized accessory and each circle beside it. */
const MINIMIZED_ACCESSORY_GAP_PX = 14
/** iPad bars keep the rule they had before the phone rule was measured (see tabBarWidth). */
const PAD_PORTRAIT_BAR_WIDTH_PX = 360
const PAD_LANDSCAPE_BAR_WIDTH_PX = 642

/**
 * The bar's width. Phones use the measured native rule (`glassDockWidth`: the safe width less
 * 21 pt a side, at most 640 pt). iPad compact widths and Stage Manager windows are unmeasured
 * natively, so they keep the earlier caps: 360 pt, or 642 pt when the window is wider than tall.
 */
export function tabBarWidth(
  layoutWidth: number,
  layoutHeight: number,
  insets: Insets,
  idiom: 'phone' | 'pad',
) {
  if (idiom === 'phone') return glassDockWidth(layoutWidth, insets)
  const preferred =
    layoutWidth > layoutHeight ? PAD_LANDSCAPE_BAR_WIDTH_PX : PAD_PORTRAIT_BAR_WIDTH_PX
  const safeWidth = layoutWidth - insets.left - insets.right
  return Math.max(0, Math.min(preferred, safeWidth - GLASS_DOCK_SIDE_INSET_PX * 2))
}

/** The bar's height: 44 pt on a landscape phone, 48 pt in a landscape iPad window, else 62 pt. */
export function tabBarHeight(layoutWidth: number, layoutHeight: number, idiom: 'phone' | 'pad') {
  if (idiom === 'pad' && layoutWidth > layoutHeight) return 48
  return glassDockHeight(layoutWidth, layoutHeight)
}

export function tabBarLayout({
  layoutWidth,
  layoutHeight,
  insets,
  idiom,
  trailingMember,
}: {
  layoutWidth: number
  layoutHeight: number
  insets: Insets
  idiom: 'phone' | 'pad'
  /** Whether a Search tab or a trailing action becomes a trailing circle when minimized. */
  trailingMember: boolean
}): TabBarLayout {
  const width = tabBarWidth(layoutWidth, layoutHeight, insets, idiom)
  const height = tabBarHeight(layoutWidth, layoutHeight, idiom)
  // Centred in the horizontal safe area: a one-sided inset (the Duo's status column, a notch on
  // one side) moves the bar by half its width.
  const x = (layoutWidth - width + insets.left - insets.right) / 2
  const circle = minimizedCircle(height)
  const besideCircle = circle.inset + circle.size + MINIMIZED_ACCESSORY_GAP_PX
  return {
    bar: { x, width, height },
    circle,
    leadingX: x + circle.inset,
    trailingX: x + width - circle.inset - circle.size,
    accessory: { left: besideCircle, right: trailingMember ? besideCircle : circle.inset },
  }
}

/**
 * The minimized circles relative to the tab slot the glass draws in (`slotX` is the slot's left
 * edge, measured from the page). The slot may hug its items and sit anywhere inside the bar;
 * the circles never move with it.
 */
export function minimizedSlotOffsets(layout: TabBarLayout, slotX: number) {
  return { leadingX: layout.leadingX - slotX, trailingX: layout.trailingX - slotX }
}

/** The bottom chrome's frame and the CSS variables its minimized rows consume. */
export function tabBarChromeStyle(layout: TabBarLayout, layoutWidth: number) {
  return {
    width: layout.bar.width,
    marginInline: 'auto',
    transform: `translateX(${layout.bar.x - (layoutWidth - layout.bar.width) / 2}px)`,
    '--satin-tab-minimized-circle': `${layout.circle.size}px`,
    '--satin-tab-minimized-inset': `${layout.circle.inset}px`,
    '--satin-tab-minimized-accessory-left': `${layout.accessory.left}px`,
    '--satin-tab-minimized-accessory-right': `${layout.accessory.right}px`,
  }
}
