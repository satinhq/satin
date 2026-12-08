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
/** How soon rows left pending by a swipe in progress are looked at again. */
const BUSY_RETRY_MS = 250
/** Rows within this margin of the list's visible part keep a live source. */
const NEAR_MARGIN = '50% 0px'

type ListArming = {
  observer: IntersectionObserver
  near: Map<Element, boolean>
  /**
   * Rows whose nearness changed since their state was last applied. At rest only these rows are
   * written, so the work after a fling scales with the rows the fling brought near or took
   * away, never with the length of the list.
   */
  changed: Set<Element>
  lastScrollAt: number
  timer: ReturnType<typeof setTimeout> | undefined
  stopScroll: () => void
}
const lists = new Map<Element | null, ListArming>()

/** A row whose swipe is in progress or open keeps the source it has. */
function rowBusy(row: HTMLElement) {
  return row.dataset.satinSwipeActive === 'true' || row.dataset.satinRowSwipeMoving === 'true'
}

function applyArming(list: ListArming) {
  list.timer = undefined
  const rearmed: { row: HTMLElement; scrub: HTMLElement }[] = []
  // Step 1 (writes): apply dormant/armed attribute transitions across all changed rows before
  // reading layout so the browser flushes style/layout at most once instead of once per row.
  for (const row of list.changed) {
    const element = row as HTMLElement
    // A busy row keeps its source and stays pending (looked at again below).
    if (rowBusy(element)) continue
    list.changed.delete(row)
    const near = list.near.get(row)
    if (near === undefined) continue
    if (near) {
      const wasDormant = element.dataset.satinRowSource === 'dormant'
      delete element.dataset.satinRowSource
      if (wasDormant) {
        const scrub = element.querySelector<HTMLElement>(':scope > [data-satin-row-scrub]')
        if (scrub) rearmed.push({ row: element, scrub })
      }
    } else if (element.dataset.satinRowSource !== 'dormant')
      element.dataset.satinRowSource = 'dormant'
  }
  // Step 2 (single read) + step 3 (batched writes): collapsing the dormant scrub range clamped
  // scrollLeft to 0; recentre re-armed rows so leading (rightward) swipes stay live. If layout
  // has not sized the row yet (clientWidth === 0), keep it pending so it recentres once visible.
  if (rearmed.length) {
    const width = rearmed[0]!.scrub.clientWidth
    if (width > 0) {
      const target = width * 2
      for (const { scrub } of rearmed) scrub.scrollLeft = target
    } else {
      for (const { row } of rearmed) {
        row.dataset.satinRowSource = 'dormant'
        list.changed.add(row)
      }
    }
  }
  // Rows left pending are being swiped or waiting on layout; look again shortly.
  if (list.changed.size)
    list.timer = setTimeout(() => {
      list.timer = undefined
      scheduleArming(list)
    }, BUSY_RETRY_MS)
}

function scheduleArming(list: ListArming) {
  if (list.timer !== undefined) return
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
  target.addEventListener('scroll', scrolled, { passive: true })
  list = {
    near: new Map(),
    changed: new Set(),
    lastScrollAt: -Infinity,
    timer: undefined,
    stopScroll: () => target.removeEventListener('scroll', scrolled),
    observer: new IntersectionObserver(
      entries => {
        for (const entry of entries) {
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
 * Keeps `row`'s native scroll source live while the row is near the visible part of its list,
 * and makes it dormant otherwise. Returns the cleanup.
 */
export function armRowSourceNearViewport(row: HTMLElement) {
  // A new row starts live, as every row did before, so a contact right after it mounts finds its
  // source; the observer's first report makes the far ones dormant.
  if (typeof IntersectionObserver === 'undefined') return () => {}
  const scroller = row.parentElement?.closest<HTMLElement>('[data-satin-scroll]') ?? null
  const list = listFor(scroller)
  list.near.set(row, true)
  list.observer.observe(row)
  return () => {
    list.observer.unobserve(row)
    list.near.delete(row)
    list.changed.delete(row)
    delete row.dataset.satinRowSource
    if (list.near.size) return
    list.observer.disconnect()
    list.stopScroll()
    clearTimeout(list.timer)
    lists.delete(scroller)
  }
}
