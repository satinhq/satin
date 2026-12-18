/** Only a push above the detail root participates in the back gesture. */
export function blocksSplitPop(target: Element | null | undefined, depth: number) {
  const host = target?.closest<HTMLElement>('[data-satin-navigator-host]')
  if (depth <= (host?.dataset.satinColumns === '3' ? 3 : 2)) return true
  // The gutter owns its contact before the overlay opens. While it is open
  // the dismiss surface and the covered reader must both reject Back.
  if (
    host?.hasAttribute('data-satin-sidebar-overlay') &&
    !host.hasAttribute('data-satin-sidebar-hidden')
  )
    return true
  return !!target?.closest(
    '[data-satin-pane="sidebar"], [data-satin-pane="content"], [data-satin-sidebar-edge], [data-satin-sidebar-dismiss]',
  )
}
