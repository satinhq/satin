import { observeNativeScroll, type NativeScrollSnapshot } from '../scroll/nativeScroll.ts'
import {
  firstContentTop,
  listPinnedSectionHeaders,
  pinnedSectionHeaderFromList,
  scrollEdgeStrength,
  searchHeaderEdge,
  type PinnedSectionHeaderEntry,
} from './scrollEdge.ts'

/** Observe the material belonging to one page, independent of stack coverage.
 * `statusEdgeOnly`: the page has no bar row of its own (a hidden bar, or a root under floating
 * iPad tabs), so the edge effect covers only the status bar. */
export function observeNavigationEdge(
  edge: HTMLElement,
  scroller: HTMLElement | null,
  statusEdgeOnly: boolean,
) {
  // Content drawn up against the status band (a hidden bar, or a primary that ignores the top
  // safe area) has no top content inset, and native's edge effect then covers only the status
  // bar, never the bar row (iOS 27 native reference hero-toolbar at offsets 0/150/600). The band already
  // covers that strip here, so the edge material stays off and the band keeps its short seam
  // fade at rest and while scrolled (styles.css).
  const ignoresTop = ['top', 'all'].includes(scroller?.dataset.satinIgnoresSafeArea ?? '')
  const underEdge = Boolean(scroller) && (ignoresTop || statusEdgeOnly)
  let edgeHidden = scroller?.dataset.satinScrollEdgeHidden === 'true'
  const applySeam = () =>
    edge.parentElement?.toggleAttribute('data-satin-edge-seam', underEdge && !edgeHidden)
  applySeam()
  let applied = -1
  let pinnedHeader: HTMLElement | undefined
  let pinnedReach = -1
  let searchMarker: HTMLElement | undefined
  let searchStart = -1
  // Cached layout geometry and plain-list section header list so steady scrolling never runs
  // DOM queries or forces read-after-write layout when there is no search drawer. Section headers
  // still measure live rects with early exit so ancestor transforms (sheets) and row animations
  // stay exact without geometric drift.
  let fastGeometry:
    | {
        edgeBottom: number
        baseFirstContentTop: number | undefined
        pinnedHeaders: readonly PinnedSectionHeaderEntry[]
      }
    | undefined
  let geometryDirty = true
  const invalidateGeometry = () => {
    geometryDirty = true
    fastGeometry = undefined
  }
  const releaseSearch = () => {
    searchMarker?.removeAttribute('data-satin-search-edge-covered')
    searchMarker = undefined
    searchStart = -1
    edge.removeAttribute('data-satin-scroll-edge-search')
    edge.style.removeProperty('--satin-scroll-edge-search-start')
  }
  // While a header is pinned it carries the material; the edge yields to it and keeps only its
  // fitted-viewport cap (styles.css), so the screen top looks the same with or without the header.
  const releasePinnedHeader = () => {
    pinnedHeader?.removeAttribute('data-satin-section-header-pinned')
    pinnedHeader = undefined
    edge.removeAttribute('data-satin-scroll-edge-yielded')
  }
  const applyPinned = (pinned: { header: HTMLElement; reach: number } | undefined) => {
    if (pinned?.header !== pinnedHeader) {
      releasePinnedHeader()
      pinnedHeader = pinned?.header
      pinnedHeader?.setAttribute('data-satin-section-header-pinned', 'true')
      if (pinnedHeader) edge.setAttribute('data-satin-scroll-edge-yielded', '')
      pinnedReach = -1
    }
    if (pinned && pinned.reach !== pinnedReach) {
      pinnedReach = pinned.reach
      pinned.header.style.setProperty('--satin-pinned-header-reach', `${pinned.reach}px`)
    }
  }
  const applyStrength = (strength: number) => {
    if (strength === applied) return
    applied = strength
    const partial = strength > 0 && strength < 1 ? String(strength) : ''
    edge.style.opacity = partial
    // The material's upper layers are the edge's siblings and follow it through the host.
    if (partial) edge.parentElement?.style.setProperty('--satin-scroll-edge-strength', partial)
    else edge.parentElement?.style.removeProperty('--satin-scroll-edge-strength')
    edge.setAttribute('data-satin-scroll-edge-visible', strength > 0 ? 'true' : 'false')
  }
  const update = (snapshot?: NativeScrollSnapshot) => {
    const live = Boolean(scroller) && !edgeHidden && !underEdge
    if (snapshot && live && scroller && fastGeometry && !geometryDirty) {
      const pinned = fastGeometry.pinnedHeaders.length
        ? pinnedSectionHeaderFromList(scroller, fastGeometry.pinnedHeaders, element =>
            snapshot.rect(element),
          )
        : undefined
      if (pinned || pinnedHeader) applyPinned(pinned)
      const top = snapshot.top
      const contentTop =
        top <= 0 || pinned || fastGeometry.baseFirstContentTop === undefined
          ? undefined
          : fastGeometry.baseFirstContentTop - top
      applyStrength(pinned ? 0 : scrollEdgeStrength(fastGeometry.edgeBottom, contentTop))
      return
    }
    const rect = (element: Element) => snapshot?.rect(element) ?? element.getBoundingClientRect()
    const searchDrawer =
      live && scroller ? scroller.querySelector<HTMLElement>(':scope > [data-satin-search]') : null
    const hasSearch = searchDrawer !== null
    // Read all geometry before mutating search/header/edge attributes or styles (no read-after-write).
    const search =
      searchDrawer && scroller
        ? searchHeaderEdge(scroller, snapshot?.top, rect, searchDrawer)
        : undefined
    const nextSearchStart =
      search && edge.parentElement ? search.top - rect(edge.parentElement).top : undefined
    const edgeVisible = edge.getClientRects().length > 0
    if (!edgeVisible) {
      if (searchMarker !== search?.marker) {
        releaseSearch()
        searchMarker = search?.marker
        searchMarker?.setAttribute('data-satin-search-edge-covered', '')
      }
      if (nextSearchStart !== undefined && nextSearchStart !== searchStart) {
        searchStart = nextSearchStart
        edge.style.setProperty('--satin-scroll-edge-search-start', `${nextSearchStart}px`)
        edge.setAttribute('data-satin-scroll-edge-search', '')
      }
      return
    }
    const pinnedHeaders = live && scroller ? listPinnedSectionHeaders(scroller) : []
    const pinned =
      live && scroller ? pinnedSectionHeaderFromList(scroller, pinnedHeaders, rect) : undefined
    const edgeBottom = rect(edge).bottom
    const scrollTop = snapshot?.top ?? scroller?.scrollTop ?? 0
    const contentTop =
      live && scroller && !pinned && !search
        ? firstContentTop(scroller, scrollTop, rect)
        : undefined
    // Populate the fast cache when the scroller has no search drawer; ResizeObserver and
    // MutationObserver invalidate it on layout or structural changes.
    if (live && scroller && geometryDirty && !hasSearch) {
      let baseFirstContentTop: number | undefined
      if (contentTop !== undefined) baseFirstContentTop = contentTop + scrollTop
      else {
        for (const child of scroller.children) {
          if (child.matches('[data-satin-search], [data-satin-search-edge]')) continue
          const box = rect(child)
          if (box.height > 0 || box.width > 0) {
            baseFirstContentTop = box.top + scrollTop
            break
          }
        }
      }
      fastGeometry = { edgeBottom, baseFirstContentTop, pinnedHeaders }
      geometryDirty = false
    }
    if (searchMarker !== search?.marker) {
      releaseSearch()
      searchMarker = search?.marker
      searchMarker?.setAttribute('data-satin-search-edge-covered', '')
    }
    if (nextSearchStart !== undefined && nextSearchStart !== searchStart) {
      searchStart = nextSearchStart
      edge.style.setProperty('--satin-scroll-edge-search-start', `${nextSearchStart}px`)
      edge.setAttribute('data-satin-scroll-edge-search', '')
    }
    applyPinned(pinned)
    const strength =
      !live || !scroller || pinned
        ? 0
        : (search?.strength ?? scrollEdgeStrength(edgeBottom, contentTop))
    applyStrength(strength)
  }
  update()
  if (!scroller) return releasePinnedHeader
  const releaseScroll = observeNativeScroll(scroller, update)
  const resize = new ResizeObserver(() => {
    invalidateGeometry()
    update()
  })
  resize.observe(scroller)
  resize.observe(edge)
  let observedFirstChild = scroller.firstElementChild
  if (observedFirstChild) resize.observe(observedFirstChild)
  // Policy and structure changes are rare; keep their reads and seam writes off the scroll path.
  // Plain lists can mount pinned section headers inside deeper descendants, so observe subtree
  // childList only when the scroller is a plain list (re-observing if `data-satin-list` changes),
  // while ignoring descendant mutations that do not touch a section header.
  let observingSubtree = scroller.matches("[data-satin-list='plain']")
  const policyOptions = (subtree: boolean): MutationObserverInit => ({
    childList: true,
    subtree,
    attributes: true,
    attributeFilter: [
      'data-satin-scroll-edge-hidden',
      'data-satin-search-presented',
      'data-satin-searchable',
      'data-satin-list',
    ],
  })
  const touchesSectionHeader = (nodes: NodeList) => {
    for (const node of nodes) {
      if (!(node instanceof Element)) continue
      if (
        node.matches("[data-satin-section-header='true']") ||
        node.querySelector("[data-satin-section-header='true']") !== null
      )
        return true
    }
    return false
  }
  const policy = new MutationObserver(records => {
    let relevant = false
    for (const record of records) {
      if (
        (record.type === 'attributes' && record.target === scroller) ||
        (record.type === 'childList' && record.target === scroller)
      ) {
        relevant = true
        break
      }
      if (touchesSectionHeader(record.addedNodes) || touchesSectionHeader(record.removedNodes)) {
        relevant = true
        break
      }
    }
    if (!relevant) return
    const needsSubtree = scroller.matches("[data-satin-list='plain']")
    if (needsSubtree !== observingSubtree) {
      observingSubtree = needsSubtree
      policy.disconnect()
      policy.observe(scroller, policyOptions(observingSubtree))
    }
    const hidden = scroller.dataset.satinScrollEdgeHidden === 'true'
    edgeHidden = hidden
    if (scroller.firstElementChild !== observedFirstChild) {
      if (observedFirstChild) resize.unobserve(observedFirstChild)
      observedFirstChild = scroller.firstElementChild
      if (observedFirstChild) resize.observe(observedFirstChild)
    }
    invalidateGeometry()
    applySeam()
    update()
  })
  policy.observe(scroller, policyOptions(observingSubtree))
  return () => {
    releaseScroll()
    resize.disconnect()
    policy.disconnect()
    releasePinnedHeader()
    releaseSearch()
  }
}
