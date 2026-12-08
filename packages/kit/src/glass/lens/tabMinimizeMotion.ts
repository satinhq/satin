import samples from './tabMinimizeSamples.json'

export type MinimizeDirection = 'collapse' | 'restore'
export type MinimizePlacement = {
  x: number
  y: number
  width: number
  height: number
  progress: number
}

export const TAB_MINIMIZE_DURATION = 850
export function measuredMinimizeProgress(
  direction: MinimizeDirection,
  milliseconds: number,
  column = 1,
) {
  const curve = samples[direction]
  if (milliseconds <= 0) return 0
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1],
      b = curve[i]
    if (milliseconds <= b[0])
      return a[column] + ((b[column] - a[column]) * (milliseconds - a[0])) / (b[0] - a[0])
  }
  return 1
}
/** The largest minimized member: the 62 pt portrait bar's concentric 48 pt circle. */
const MINIMIZED_CIRCLE_MAX_PX = 48

/**
 * The circle that each minimized member (the selected tab's shortcut, Search) settles into, in
 * a bar `dockHeight` tall: its diameter and its inset from the bar's edges. Native iOS 27.2
 * (TabView minimizing on scroll, Simulator): the 62 pt portrait bar's members become 48 pt
 * circles 7 pt inside it, at x 28 and 314 of the 21-369 bar at 390 pt; the 44 pt landscape
 * bar's members keep its full height, 44 pt circles on its ends (x 102 and 698 of 102-742).
 */
export function minimizedCircle(dockHeight: number) {
  const size = Math.min(MINIMIZED_CIRCLE_MAX_PX, dockHeight)
  return { size, inset: (dockHeight - size) / 2 }
}

/** The bar's shape at `progress` towards the leading circle, in the bar's own frame. */
export function minimizePlacement(
  progress: number,
  width = 360,
  height = 62,
  offsetX = minimizedCircle(height).inset,
): MinimizePlacement {
  const circle = minimizedCircle(height)
  return {
    progress,
    x: offsetX * progress,
    y: circle.inset * progress,
    width: width + (circle.size - width) * progress,
    height: height + (circle.size - height) * progress,
  }
}
