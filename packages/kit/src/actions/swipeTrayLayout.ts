import { swipeRowLayout } from './swipeRowLayout.ts'
import { updateRowCorners } from './rowScrub.ts'
import { swipeEdge, type SwipeActions } from './types.ts'

/**
 * Sizes the swipe trays of every row with swipe actions: the label layout (inline captions or
 * captions below the capsule), the capsule height, each tray's button width and the row's corner
 * clips. The layout depends on the row's size, the rendered width of each action's label and the
 * edge shapes, never on the identity of the swipe actions an app passes: one shared
 * ResizeObserver watches each row and its label parts, and a re-render that keeps the same
 * label elements and shapes does no layout work at all.
 *
 * Every measurement pass handles all rows due together: it reads every row before it writes, and
 * it writes only values that changed, so a list of rows costs one layout, not one per row.
 */
type TrayRow = {
  host: HTMLElement
  content: HTMLElement
  actions: () => SwipeActions | undefined
  parts: Set<Element>
  trays: Set<Element>
  measured?: { width: number; height: number; shapes: string }
}

const owners = new WeakMap<Element, TrayRow>()
const pending = new Set<TrayRow>()
let observer: ResizeObserver | undefined
let flushQueued = false

function shapesOf(actions: SwipeActions | undefined) {
  return JSON.stringify([swipeEdge(actions, 'leading').shape, swipeEdge(actions, 'trailing').shape])
}

function writeProperty(element: HTMLElement, name: string, value: string) {
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value)
}

function measure(rows: Iterable<TrayRow>) {
  // Reads: every row's size before any write.
  const sized: { row: TrayRow; width: number; height: number }[] = []
  for (const row of rows) {
    if (!row.content.isConnected) continue
    const bounds = row.content.getBoundingClientRect()
    sized.push({ row, width: bounds.width, height: bounds.height })
  }
  // Writes that change label layout come first, so the label widths below read the final layout.
  const layouts = sized.map(({ row, height }) => {
    const layout = swipeRowLayout(height)
    const value = layout.inline ? 'inline' : 'below'
    if (row.host.dataset.satinSwipeLabelLayout !== value)
      row.host.dataset.satinSwipeLabelLayout = value
    return layout
  })
  // Reads: label widths of inline rows (one layout for the whole pass, if any).
  const trays = sized.map(({ row }, index) => {
    const { inline, minimumButtonWidth } = layouts[index]!
    return [...row.host.querySelectorAll<HTMLElement>('[data-satin-swipe-tray]')].map(tray => {
      let width = minimumButtonWidth
      if (inline) {
        tray.querySelectorAll<HTMLElement>('[data-satin-swipe-label]').forEach(label => {
          const parts = [...label.children] as HTMLElement[]
          // Layout widths exclude the reveal/full-swipe transform. A parent
          // rerender while an action is scaled must not shrink its next target.
          const ink = parts.reduce(
            (sum, part) => sum + (Number.parseFloat(getComputedStyle(part).width) || 0),
            0,
          )
          // Stock List UIKit calibration: inline content uses a 4pt gap and about 15pt
          // capsule insets.
          const gap = Number.parseFloat(getComputedStyle(label).columnGap) || 0
          width = Math.max(width, Math.ceil(ink + Math.max(0, parts.length - 1) * gap + 30))
        })
      }
      return { tray, width }
    })
  })
  // Writes: only values that changed.
  sized.forEach(({ row, width, height }, index) => {
    const { capsuleHeight } = layouts[index]!
    for (const { tray, width: buttonWidth } of trays[index]!) {
      writeProperty(tray, '--satin-swipe-capsule-height', `${capsuleHeight}px`)
      writeProperty(tray, '--satin-swipe-button-width', `${buttonWidth}px`)
    }
    const actions = row.actions()
    const shapes = shapesOf(actions)
    const measured = row.measured
    if (
      !measured ||
      measured.width !== width ||
      measured.height !== height ||
      measured.shapes !== shapes
    ) {
      updateRowCorners(row.content, width, height, actions)
      row.measured = { width, height, shapes }
    }
  })
}

function flush() {
  flushQueued = false
  const rows = [...pending]
  pending.clear()
  measure(rows)
}

function schedule(row: TrayRow) {
  pending.add(row)
  if (flushQueued) return
  flushQueued = true
  queueMicrotask(flush)
}

function sharedObserver() {
  observer ??= new ResizeObserver(entries => {
    const rows = new Set<TrayRow>()
    for (const entry of entries) {
      const row = owners.get(entry.target)
      if (row) rows.add(row)
    }
    for (const row of rows) pending.delete(row)
    measure(rows)
  })
  return observer
}

/** Tracks one row's trays. Call `sync` after each commit; it observes label parts that appeared,
 * releases those that went away, and re-measures only when the edge shapes changed. */
export function trackSwipeTray(
  host: HTMLElement,
  content: HTMLElement,
  actions: () => SwipeActions | undefined,
) {
  const resize = sharedObserver()
  const row: TrayRow = { host, content, actions, parts: new Set(), trays: new Set() }
  owners.set(content, row)
  // The first observation of the content reports its size and measures the row.
  resize.observe(content)
  return {
    sync() {
      const parts = new Set(host.querySelectorAll('[data-satin-swipe-label] > *'))
      const trays = new Set(host.querySelectorAll('[data-satin-swipe-tray]'))
      // A removed action fires no resize and the remaining ones did not resize: its tray must
      // be measured again, or its buttons keep the removed action's width.
      let removed = trays.size !== row.trays.size || [...trays].some(tray => !row.trays.has(tray))
      for (const part of row.parts) {
        if (parts.has(part)) continue
        removed = true
        resize.unobserve?.(part)
        owners.delete(part)
      }
      for (const part of parts) {
        if (row.parts.has(part)) continue
        owners.set(part, row)
        resize.observe(part)
      }
      row.parts = parts
      row.trays = trays
      if (row.measured && (removed || row.measured.shapes !== shapesOf(actions()))) schedule(row)
    },
    measureNow() {
      pending.delete(row)
      measure([row])
    },
    dispose() {
      pending.delete(row)
      for (const element of [content, ...row.parts]) {
        resize.unobserve?.(element)
        owners.delete(element)
      }
    },
  }
}
