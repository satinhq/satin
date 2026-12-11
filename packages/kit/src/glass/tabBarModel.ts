import type { TabBarItem } from './TabBar.tsx'
import { createContext } from 'react'

/** A bottom accessory expands native phone tabs to the full dock. */
export const TabBarAccessoryContext = createContext(false)

/** Internal signal from TabView so the glass runtime knows transitions are managed and
 * learns immediately if a controlled parent declined a selection transition. */
export const TabBarSelectionSettleContext = createContext<
  Readonly<{ managed: boolean; seq: number }>
>({ managed: false, seq: 0 })

/** The selection's inset from the bar's ends when an end tab is selected. */
const TAB_SELECTION_END_INSET = 4
/** The dock chrome's border width in the stylesheet. Tab positions are from the bar's outer edge. */
export const DOCK_BORDER_PX = 1
/** Below this width per item a full bar's selections overlap by a fixed amount (between the
 * 70.2 pt of five items on a 393 pt iPhone, which overlap, and the 72 pt on a 402 pt one, which
 * keep the proportional rule). */
const NARROW_ITEM_WIDTH = 71
const NARROW_OVERLAP = 20

/**
 * Where a bottom tab bar puts its tabs and how wide the resting selection is, at any width.
 * Measured against native iOS 27 on iPhone 16e (390 pt) and on 402, 420 and 440 pt iPhones:
 *
 * - A bar that hugs its items (two or three tabs, no accessory) has equal columns of its widest
 *   label plus about 31 pt, at least 86 pt, within the full bar (TabBar sizes it). Its selection
 *   is a column plus 8 pt: 94 pt for short labels at every width.
 * - A full-width bar's selection is its width over the item count plus 5 pt, plus 3 pt more for
 *   four items that include a Search tab (4 tabs: 92 / 95 / 99.5 / 104.5 pt on 348 / 360 / 378 /
 *   398 pt bars; 5 items: 77 to 84.6 from 360 pt; 3 tabs + Search: 95 to 107.5).
 * - On a bar too narrow for that (under 71 pt per item, such as five items on the 348 pt bar of a
 *   390 pt iPhone) neighbouring selections overlap by 20 pt instead, which makes them wider:
 *   84 pt for five items on 348 pt.
 *
 * With an end tab selected the selection sits 4 pt inside the bar, and the tabs are spread
 * evenly between the two end positions, so neighbouring selections overlap.
 */
export function tabBarGeometry({
  width,
  count,
  intrinsic,
  search = false,
}: {
  width: number
  count: number
  /** The bar hugs its items (its width already holds them). */
  intrinsic: boolean
  /** One of the items is a Search tab. */
  search?: boolean
}) {
  const selectionWidth = intrinsic
    ? (width - 16) / count + 8
    : width / count < NARROW_ITEM_WIDTH
      ? (width - 2 * TAB_SELECTION_END_INSET + NARROW_OVERLAP * (count - 1)) / count
      : width / count + 5 + (search && count === 4 ? 3 : 0)
  const first = TAB_SELECTION_END_INSET + selectionWidth / 2
  const spacing = count > 1 ? (width - 2 * first) / (count - 1) : 0
  // Equal tab cells centred on those positions, inside the bar. The row itself spans the whole
  // bar, so a touch beside a cell (at the ends, or between cells) still reaches a tab.
  const cell = Math.max(0, Math.min(spacing, 2 * first))
  return {
    centres: Array.from({ length: count }, (_, index) => first + spacing * index),
    selectionWidth,
    row: { x: first - cell / 2, width: spacing * (count - 1) + cell, cell, gap: spacing - cell },
  }
}

export function isSupportedTabCount(count: number) {
  return count >= 2 && count <= 5
}

export function resolveTabBarModel(
  items: readonly TabBarItem[],
  selected: string,
  allowUnselected = false,
) {
  if (!isSupportedTabCount(items.length)) {
    throw new Error('TabBar requires between two and five controlled items.')
  }
  const ids = new Set<string>()
  for (const item of items) {
    if (!item.id) throw new Error('TabBar item ids must be non-empty.')
    if (ids.has(item.id)) throw new Error(`TabBar item id "${item.id}" is duplicated.`)
    ids.add(item.id)
  }
  const selectedIndex = items.findIndex(item => item.id === selected)
  if (selectedIndex < 0 && !allowUnselected) {
    throw new Error(`TabBar selected id "${selected}" is not registered.`)
  }
  return { selectedIndex }
}
