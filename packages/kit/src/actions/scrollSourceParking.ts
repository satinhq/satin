/**
 * Parks rows' horizontal scroll sources at rest (two panes in: `clientWidth * 2`), in one pass.
 *
 * Every swipeable row parks its source when it mounts, and again whenever its list's compositor
 * policy changes (a screen pushed over it or popped). Done row by row, each width read forced a
 * layout the previous row's writes had just dirtied, so a list of n rows laid itself out n
 * times: mount grew with n². Parking is queued instead and runs after the rows' own work, in the
 * same task (before the next paint): every width is read first (one layout), then every offset is
 * written.
 */
const queued = new Set<HTMLElement>()
let scheduled = false

function flush() {
  scheduled = false
  const sources = [...queued].filter(source => source.isConnected)
  queued.clear()
  const widths = sources.map(source => source.clientWidth)
  sources.forEach((source, index) => {
    if (widths[index]! > 0) source.scrollLeft = widths[index]! * 2
  })
}

/** Parks `source` at rest with the other sources queued in this task. */
export function parkScrollSource(source: HTMLElement) {
  queued.add(source)
  if (scheduled) return
  scheduled = true
  queueMicrotask(flush)
}
