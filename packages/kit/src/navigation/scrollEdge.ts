/** Scroll distance over which the search-header edge reaches full strength. */
export const SCROLL_EDGE_RAMP_PX = 8

/** Measured iOS 27 scroll-edge fade timings (iPhone 16e, light and dark). */
export const SCROLL_EDGE_FADE_IN_MS = 200
export const SCROLL_EDGE_FADE_OUT_MS = 180
export const SCROLL_EDGE_FADE_EASING = 'cubic-bezier(0.20, 0.10, 0.30, 0.85)'
export const SCROLL_EDGE_LARGE_HYSTERESIS_PX = 2

const CHROME_CHILD_SELECTOR =
  '[data-satin-scroll-title], [data-satin-list-title], [data-satin-search], [data-satin-search-edge]'

/** The container holding a scroller's flow children (the inner scroll-content wrapper when present). */
export function scrollFlowContainer(scroller: HTMLElement): HTMLElement {
  return scroller.querySelector<HTMLElement>(':scope > [data-satin-scroll-content]') ?? scroller
}

/** First non-chrome flow element inside `scroller` (skipping large titles and search chrome). */
export function firstContentChild(scroller: HTMLElement): Element | undefined {
  const container = scrollFlowContainer(scroller)
  for (const child of container.children) {
    if (child.matches(CHROME_CHILD_SELECTOR)) continue
    return child
  }
  return undefined
}

export type FirstContentTrack = {
  readonly element: Element | null
  readonly precedingZeroSize: readonly Element[]
}

/** First non-chrome flow child with non-zero layout bounds, plus any zero-size non-chrome siblings
 * preceding it (e.g. empty anchors). Matches `measureBaseFirstContentTop`. */
export function measureFirstSizedContent(
  scroller: HTMLElement,
  rect = (element: Element) => element.getBoundingClientRect(),
): FirstContentTrack {
  const container = scrollFlowContainer(scroller)
  const precedingZeroSize: Element[] = []
  for (const child of container.children) {
    if (child.matches(CHROME_CHILD_SELECTOR)) continue
    const box = rect(child)
    if (box.height > 0 || box.width > 0) return { element: child, precedingZeroSize }
    precedingZeroSize.push(child)
  }
  return { element: null, precedingZeroSize }
}

/** Whether a childList mutation on `scroller` or its flow container leaves the tracked first sized
 * content child and its preceding zero-size anchors unchanged, without forcing layout reads. */
export function firstSizedContentStable(
  scroller: HTMLElement,
  tracked: FirstContentTrack,
): boolean {
  if (!tracked.element) return false
  const container = scrollFlowContainer(scroller)
  let anchorIndex = 0
  for (const child of container.children) {
    if (child.matches(CHROME_CHILD_SELECTOR)) continue
    if (child === tracked.element) return anchorIndex === tracked.precedingZeroSize.length
    if (tracked.precedingZeroSize[anchorIndex] !== child) return false
    anchorIndex += 1
  }
  return false
}

/** Update a ResizeObserver's targets between two `FirstContentTrack` snapshots without re-observing
 * unchanged elements (calling `unobserve` then `observe` on the same element re-fires ResizeObserver
 * on the next frame in an infinite loop). */
export function diffFirstContentResizeObserver(
  observer: ResizeObserver | undefined,
  previous: FirstContentTrack,
  next: FirstContentTrack,
): void {
  if (!observer) return
  const prevSet = new Set<Element>(previous.precedingZeroSize)
  if (previous.element) prevSet.add(previous.element)
  const nextSet = new Set<Element>(next.precedingZeroSize)
  if (next.element) nextSet.add(next.element)
  for (const el of prevSet) if (!nextSet.has(el)) observer.unobserve(el)
  for (const el of nextSet) if (!prevSet.has(el)) observer.observe(el)
}

/** 0 while nothing sits under the edge; 1 once content is RAMP px underneath. */
export function scrollEdgeStrength(edgeBottom: number, contentTop: number | undefined): number {
  if (contentTop === undefined) return 0
  return Math.min(1, Math.max(0, (edgeBottom - contentTop) / SCROLL_EDGE_RAMP_PX))
}

export function firstContentTop(
  scroller: HTMLElement,
  scrollTop = scroller.scrollTop,
  rect = (element: Element) => element.getBoundingClientRect(),
): number | undefined {
  // Floating iPad tabs overlap the resting title's geometry. That overlap is
  // not scrolling and must not turn on the edge blur at the initial offset.
  if (scrollTop <= 0) return undefined
  const container = scrollFlowContainer(scroller)
  for (const child of container.children) {
    // Large titles, search drawers and their edge markers are chrome, not scrolling content.
    if (child.matches(CHROME_CHILD_SELECTOR)) continue
    const box = rect(child)
    if (box.height > 0 || box.width > 0) return box.top
  }
  return undefined
}

/** Resting first content top (independent of scrollTop) for caching scroll-edge and title thresholds. */
export function measureBaseFirstContentTop(
  scroller: HTMLElement,
  scrollTop: number,
  rect = (element: Element) => element.getBoundingClientRect(),
): number | undefined {
  const container = scrollFlowContainer(scroller)
  for (const child of container.children) {
    if (child.matches(CHROME_CHILD_SELECTOR)) continue
    const box = rect(child)
    if (box.height > 0 || box.width > 0) return box.top + scrollTop
  }
  return undefined
}

/** A pinned search drawer joins the navigation treatment 4 pt above its field.
 * Keep the high chrome layer above that boundary; extending it across the field
 * would blur the field's foreground. The adjacent search layer owns the tail. */
export function searchHeaderEdge(
  scroller: HTMLElement,
  scrollTop = scroller.scrollTop,
  rect = (element: Element) => element.getBoundingClientRect(),
  drawer: HTMLElement | null = scroller.querySelector<HTMLElement>(':scope > [data-satin-search]'),
) {
  if (scrollTop <= 0 || scroller.hasAttribute('data-satin-search-presented')) return
  const marker = drawer?.nextElementSibling
  if (!drawer || !(marker instanceof HTMLElement) || !marker.hasAttribute('data-satin-search-edge'))
    return
  for (let content = marker.nextElementSibling; content; content = content.nextElementSibling) {
    const box = rect(content)
    if (box.height <= 0 || box.width <= 0) continue
    const drawerBox = rect(drawer)
    const strength = scrollEdgeStrength(drawerBox.bottom, box.top)
    if (strength === 0) return
    return { marker, top: drawerBox.top - 4, strength }
  }
}

export type PinnedSectionHeaderEntry = {
  readonly header: HTMLElement
  readonly section: HTMLElement
}

/** Collect plain-list section headers and their sections once per structural change so scroll
 * frames can measure live rects without re-walking the DOM subtree. */
export function listPinnedSectionHeaders(
  scroller: HTMLElement,
): readonly PinnedSectionHeaderEntry[] {
  if (!scroller.matches("[data-satin-list='plain']:not([data-satin-searchable])")) return []
  const entries: PinnedSectionHeaderEntry[] = []
  for (const header of scroller.querySelectorAll<HTMLElement>(
    "[data-satin-list-section] > [data-satin-section-header='true']",
  )) {
    if (header.parentElement) entries.push({ header, section: header.parentElement })
  }
  return entries
}

/** The section header of a plain List that is pinned at the top of its scroll view, and its
 * distance below the scroll view's top edge. Native grows the bar's edge effect over a pinned
 * header as one hard-edged material (iOS 27 native reference rough-edges, pinned 116-156 pt), so the header
 * then owns the whole material. A header is pinned when its section's top has scrolled above it.
 * Searchable lists are excluded (`listPinnedSectionHeaders`): their drawer draws the edge material
 * under its pinned headers. Measuring live rects from a cached list keeps exact parity under
 * ancestor transforms (sheets) and row animations while preserving early exit. */
export function pinnedSectionHeaderFromList(
  scroller: HTMLElement,
  headers: readonly PinnedSectionHeaderEntry[],
  rect = (element: Element) => element.getBoundingClientRect(),
): { header: HTMLElement; reach: number } | undefined {
  if (!headers.length) return
  const scrollerTop = rect(scroller).top
  for (const { header, section } of headers) {
    const box = rect(header)
    if (box.bottom <= scrollerTop) continue
    const sectionTop = rect(section).top
    if (box.top - sectionTop > 0.5) return { header, reach: box.top - scrollerTop }
    // Headers below an unpinned one sit lower still.
    return
  }
  return
}

/** One-shot helper for tests and standalone callers: collects headers and measures live rects. */
export function pinnedSectionHeader(
  scroller: HTMLElement,
  rect = (element: Element) => element.getBoundingClientRect(),
): { header: HTMLElement; reach: number } | undefined {
  return pinnedSectionHeaderFromList(scroller, listPinnedSectionHeaders(scroller), rect)
}
