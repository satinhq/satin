/**
 * Which swipeable rows keep a live native scroll source.
 *
 * A row's swipe can be driven by its own horizontal scroller (rowScrub.ts), so WebKit's
 * scrolling tree moves the row in step with the finger. WebKit composites every such scroller,
 * with its sticky content, as its own layer tree. On a long list (an installed iPad, 240
 * two- and three-line mail rows) those layers made every frame of a swipe cost ~16 ms more
 * layer flushing on the main thread than a 12-row list: the row moved on one display refresh in
 * four. Rows also appeared late while the list scrolled quickly, because each row entering
 * the screen needed its own layers.
 *
 * Only rows near the visible part of their list keep a live source. The others are dormant
 * (`data-satin-row-source="dormant"`: `overflow-x: hidden`, so no compositing, and vertical-only
 * native panning) and swipe through the touch path, which presents the same motion from touch
 * events. Rows change state only once the list has stopped
 * scrolling, so a fling never builds layers for the rows it passes, and a row that is being
 * swiped, or is open, keeps its source.
 */

/** The list counts as scrolling until this long after its last scroll event. */
const SCROLL_IDLE_MS = 150
/** Rows within this margin of the list's visible part keep a live source. */
const NEAR_MARGIN = '50% 0px'
/** NEAR_MARGIN as a fraction of the list's height, for the decision at mount. */
const NEAR_FRACTION = 0.5

type ListArming = {
  /** The list's scroller (null: the viewport). */
  root: HTMLElement | null
  /** Every row armed in this list, decided or not: the list lives until the last one leaves. */
  rows: Set<Element>
  observer: IntersectionObserver
  near: Map<Element, boolean>
  /**
   * Rows whose nearness changed since their state was last applied. At rest only these rows are
   * written, so the work after a fling scales with the rows the fling brought near or took
   * away, never with the length of the list.
   */
  changed: Set<Element>
  waiting: Map<Element, MutationObserver | ResizeObserver>
  lastScrollAt: number
  timer: ReturnType<typeof setTimeout> | undefined
  stopScroll: () => void
}
const lists = new Map<Element | null, ListArming>()

/** A row whose swipe is in progress or open keeps the source it has. */
function rowBusy(row: HTMLElement) {
  return row.dataset.satinSwipeActive === 'true' || row.dataset.satinRowSwipeMoving === 'true'
}

type ArmedRow = { row: HTMLElement; list: ListArming; scrub: HTMLElement }

/** Read every width before writing any offset. A single list can contain different widths. */
function parkArmed(armed: ArmedRow[]) {
  const widths = armed.map(({ scrub }) => scrub.clientWidth)
  armed.forEach(({ row, list, scrub }, index) => {
    const width = widths[index]!
    if (width > 0) {
      scrub.scrollLeft = width * 2
      return
    }
    // Not sized yet: dormant and pending, as applyArming leaves it, so it rests once it has a
    // width (near stays true for that pass).
    row.dataset.satinRowSource = 'dormant'
    const resize = new ResizeObserver(() => {
      if (scrub.clientWidth > 0) wake(list, row, resize)
    })
    list.waiting.set(row, resize)
    resize.observe(scrub)
  })
}

// Only blocked rows need a subscription. A fresh intersection supersedes it.
function wake(list: ListArming, row: Element, observer: MutationObserver | ResizeObserver) {
  if (list.waiting.get(row) !== observer) return
  observer.disconnect()
  list.waiting.delete(row)
  list.changed.add(row)
  scheduleArming(list)
}

function applyArming(list: ListArming) {
  list.timer = undefined
  const rearmed: ArmedRow[] = []
  // Step 1 (writes): apply dormant/armed attribute transitions across all changed rows before
  // reading layout so the browser flushes style/layout at most once instead of once per row.
  for (const row of list.changed) {
    const element = row as HTMLElement
    list.changed.delete(row)
    list.waiting.get(row)?.disconnect()
    list.waiting.delete(row)
    if (rowBusy(element)) {
      const motion = new MutationObserver(() => {
        if (!rowBusy(element)) wake(list, row, motion)
      })
      list.waiting.set(row, motion)
      motion.observe(row, {
        attributes: true,
        attributeFilter: ['data-satin-swipe-active', 'data-satin-row-swipe-moving'],
      })
      continue
    }
    const near = list.near.get(row)
    if (near === undefined) continue
    if (near) {
      const wasDormant = element.dataset.satinRowSource === 'dormant'
      delete element.dataset.satinRowSource
      if (wasDormant) {
        const scrub = element.querySelector<HTMLElement>(':scope > [data-satin-row-scrub]')
        if (scrub) rearmed.push({ row: element, scrub, list })
      }
    } else if (element.dataset.satinRowSource !== 'dormant')
      element.dataset.satinRowSource = 'dormant'
  }
  parkArmed(rearmed)
}

function scheduleArming(list: ListArming) {
  if (list.timer !== undefined || document.hidden) return
  const wait = Math.max(0, list.lastScrollAt + SCROLL_IDLE_MS - performance.now())
  list.timer = setTimeout(() => {
    list.timer = undefined
    // Still scrolling: wait for the list to come to rest.
    if (performance.now() - list.lastScrollAt < SCROLL_IDLE_MS) scheduleArming(list)
    else applyArming(list)
  }, wait)
}

function listFor(scroller: HTMLElement | null) {
  let list = lists.get(scroller)
  if (list) return list
  const target: EventTarget = scroller ?? window
  const scrolled = () => {
    list!.lastScrollAt = performance.now()
  }
  const visibility = () => {
    if (document.hidden) {
      clearTimeout(list!.timer)
      list!.timer = undefined
    } else if (list!.changed.size) scheduleArming(list!)
  }
  document.addEventListener('visibilitychange', visibility)
  target.addEventListener('scroll', scrolled, { passive: true })
  list = {
    root: scroller,
    rows: new Set(),
    near: new Map(),
    changed: new Set(),
    waiting: new Map(),
    lastScrollAt: -Infinity,
    timer: undefined,
    stopScroll: () => {
      target.removeEventListener('scroll', scrolled)
      document.removeEventListener('visibilitychange', visibility)
    },
    observer: new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!list!.rows.has(entry.target)) continue
          if (list!.near.get(entry.target) === entry.isIntersecting) continue
          list!.near.set(entry.target, entry.isIntersecting)
          list!.changed.add(entry.target)
        }
        if (list!.changed.size) scheduleArming(list!)
      },
      { root: scroller, rootMargin: NEAR_MARGIN },
    ),
  }
  lists.set(scroller, list)
  return list
}

/**
 * Rows mounted in this task, waiting for the decision at mount (decideMounted).
 *
 * A row mounts dormant. Mounting every row live made the first frame of a long list build a
 * composited scroller for each row before the observer's first report could make the far ones
 * dormant: on the Catalyst host, 1,000 rows took 46 s to first paint, 11 s with every row dormant.
 * Instead, one pass after the rows' effects (one layout) arms the rows near the visible part of
 * their list before the first paint, so a contact on any row that can be touched finds its source;
 * the far rows stay dormant until the observer brings them near.
 */
const mounted = new Map<HTMLElement, ListArming>()
let deciding = false

function decideMounted() {
  deciding = false
  const pending = [...mounted].filter(([row]) => row.isConnected)
  mounted.clear()
  // Step 1 (reads, one layout): each list's visible part, each row's box.
  const bounds = new Map<ListArming, { top: number; bottom: number } | null>()
  const decided: { row: HTMLElement; list: ListArming; near: boolean }[] = []
  for (const [row, list] of pending) {
    if (!bounds.has(list)) {
      const box = list.root
        ? list.root.getBoundingClientRect()
        : new DOMRect(0, 0, innerWidth, innerHeight)
      // A hidden or unsized list cannot tell near from far: the observer decides once it shows.
      bounds.set(
        list,
        box.height > 0 && box.width > 0
          ? {
              top: box.top - box.height * NEAR_FRACTION,
              bottom: box.bottom + box.height * NEAR_FRACTION,
            }
          : null,
      )
    }
    const visible = bounds.get(list)
    if (!visible) continue
    const box = row.getBoundingClientRect()
    decided.push({
      row,
      list,
      near: box.bottom >= visible.top && box.top <= visible.bottom && box.height > 0,
    })
  }
  // Step 2 (writes): arm the near rows; the observer's first report then agrees with them.
  const armed: ArmedRow[] = []
  for (const { row, list, near } of decided) {
    if (list.near.get(row) !== undefined) continue
    list.near.set(row, near)
    if (!near) continue
    delete row.dataset.satinRowSource
    const scrub = row.querySelector<HTMLElement>(':scope > [data-satin-row-scrub]')
    if (scrub) armed.push({ row, list, scrub })
  }
  // Step 3 (reads, then writes): an armed source rests two panes in, so either edge can swipe.
  // Each source's own width: rows of different lists (a sidebar and its content) differ.
  parkArmed(armed)
}

/**
 * Keeps `row`'s native scroll source live while the row is near the visible part of its list,
 * and makes it dormant otherwise. Returns the cleanup.
 */
export function armRowSourceNearViewport(row: HTMLElement) {
  // A new row starts dormant; decideMounted arms it before the first paint if it is near the
  // visible part of its list, so a contact on any row that can be touched finds its source.
  if (typeof IntersectionObserver === 'undefined') return () => {}
  const scroller = row.parentElement?.closest<HTMLElement>('[data-satin-scroll]') ?? null
  const list = listFor(scroller)
  row.dataset.satinRowSource = 'dormant'
  list.rows.add(row)
  mounted.set(row, list)
  if (!deciding) {
    deciding = true
    queueMicrotask(decideMounted)
  }
  list.observer.observe(row)
  return () => {
    mounted.delete(row)
    list.waiting.get(row)?.disconnect()
    list.waiting.delete(row)
    list.observer.unobserve(row)
    list.near.delete(row)
    list.changed.delete(row)
    delete row.dataset.satinRowSource
    list.rows.delete(row)
    // Torn down only when no row is left (undecided rows are members too).
    if (list.rows.size) return
    list.observer.disconnect()
    list.stopScroll()
    clearTimeout(list.timer)
    lists.delete(scroller)
  }
}
