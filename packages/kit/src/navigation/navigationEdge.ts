import {
  afterNativeScroll,
  observeNativeScroll,
  observeProgrammaticScroll,
  type NativeScrollSnapshot,
} from '../scroll/nativeScroll.ts'
import {
  SCROLL_EDGE_FADE_EASING,
  SCROLL_EDGE_FADE_IN_MS,
  SCROLL_EDGE_FADE_OUT_MS,
  SCROLL_EDGE_LARGE_HYSTERESIS_PX,
  diffFirstContentResizeObserver,
  firstContentTop,
  firstSizedContentStable,
  listPinnedSectionHeaders,
  measureBaseFirstContentTop,
  measureFirstSizedContent,
  pinnedSectionHeaderFromList,
  scrollFlowContainer,
  searchHeaderEdge,
  type FirstContentTrack,
  type PinnedSectionHeaderEntry,
} from './scrollEdge.ts'
import { createScrollSettle, createUpwardScrollLead, scrollEventTime } from './largeTitleScroll.ts'
import { SCROLL_EDGE_MATERIAL, edgeMaterialLayers } from './scrollEdgeMaterial.ts'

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
  let barVisible: boolean | undefined
  let suppressAnimate = false
  let fadeGeneration = 0
  let activeFades: Animation[] = []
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
        largeTitleOffset: boolean
        pinnedHeaders: readonly PinnedSectionHeaderEntry[]
      }
    | undefined
  let geometryDirty = true
  const invalidateGeometry = () => {
    geometryDirty = true
    fastGeometry = undefined
  }
  const cancelFades = () => {
    fadeGeneration += 1
    for (const animation of activeFades) animation.cancel()
    activeFades = []
    edge.removeAttribute('data-satin-scroll-edge-fading')
  }
  const readOpacity = (element: HTMLElement | null, fallback: number): number => {
    if (!element) return fallback
    const view = element.ownerDocument.defaultView
    if (!view?.getComputedStyle) return fallback
    const raw = view.getComputedStyle(element).opacity
    if (raw === '') return fallback
    const value = Number(raw)
    return Number.isFinite(value) ? value : fallback
  }
  const edgeLayers = () => {
    const host = edge.parentElement
    return {
      wide: host?.querySelector<HTMLElement>("[data-satin-scroll-edge-layer='wide']") ?? null,
      finish: host?.querySelector<HTMLElement>("[data-satin-scroll-edge-layer='finish']") ?? null,
      cap: host?.querySelector<HTMLElement>('[data-satin-scroll-edge-cap]') ?? null,
    }
  }
  const prefersReducedMotion = () =>
    edge.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ??
    false
  const startFade = (
    element: HTMLElement,
    keyframes: Keyframe[],
    options: KeyframeAnimationOptions,
  ) => {
    const animation = element.animate(keyframes, options)
    animation.finished?.catch(() => {})
    activeFades.push(animation)
    return animation
  }
  const applyBarVisible = (visible: boolean, animate: boolean, largeTitleOffset = false) => {
    if (barVisible === visible && applied === (visible ? 1 : 0)) return
    const hadState = barVisible !== undefined
    barVisible = visible
    applied = visible ? 1 : 0
    edge.style.opacity = ''
    edge.parentElement?.style.removeProperty('--satin-scroll-edge-strength')
    // Below a large title, iOS 27 removes the edge within one frame as content leaves the bar row.
    const canAnimate =
      animate &&
      hadState &&
      !(largeTitleOffset && !visible) &&
      typeof edge.animate === 'function' &&
      !prefersReducedMotion()
    if (!canAnimate) {
      cancelFades()
      edge.setAttribute('data-satin-scroll-edge-visible', visible ? 'true' : 'false')
      return
    }
    const { wide, finish, cap } = edgeLayers()
    const dark = edge.ownerDocument.documentElement.dataset.satinAppearance === 'dark'
    const wideTarget = edgeMaterialLayers(SCROLL_EDGE_MATERIAL[dark ? 'dark' : 'light']).opacity
    // Only sample live opacities when interrupting an in-flight fade; a hidden edge at rest uses
    // visibility: hidden (opacity 1), so starting from 0 is required for the fade-in to run.
    const interrupting = activeFades.some(
      animation =>
        animation.playState === undefined ||
        animation.playState === 'running' ||
        animation.pending === true,
    )
    const startEdge = interrupting ? readOpacity(edge, visible ? 0 : 1) : visible ? 0 : 1
    const startWide = interrupting
      ? readOpacity(wide, visible ? 0 : wideTarget)
      : visible
        ? 0
        : wideTarget
    const startFinish = interrupting ? readOpacity(finish, visible ? 0 : 1) : visible ? 0 : 1
    const startCap = interrupting ? readOpacity(cap, visible ? 0 : 1) : visible ? 0 : 1
    cancelFades()
    const generation = fadeGeneration
    const duration = visible ? SCROLL_EDGE_FADE_IN_MS : SCROLL_EDGE_FADE_OUT_MS
    // Hold keyframe 0 during WebKit's pending animation frame (`fill: 'backwards'`) so the newly
    // visible/hidden underlying CSS state never flashes for one frame before the fade begins.
    // Fade-out uses `fill: 'both'` and cancels after hiding so the final frame never flashes back.
    const options: KeyframeAnimationOptions = {
      duration,
      easing: SCROLL_EDGE_FADE_EASING,
      fill: visible ? 'backwards' : 'both',
    }
    if (visible) {
      edge.setAttribute('data-satin-scroll-edge-visible', 'true')
      const primary = startFade(edge, [{ opacity: startEdge }, { opacity: 1 }], options)
      if (wide && typeof wide.animate === 'function')
        startFade(wide, [{ opacity: startWide }, { opacity: wideTarget }], options)
      if (finish && typeof finish.animate === 'function')
        startFade(finish, [{ opacity: startFinish }, { opacity: 1 }], options)
      if (cap && typeof cap.animate === 'function')
        startFade(cap, [{ opacity: startCap }, { opacity: 1 }], options)
      primary.onfinish = () => {
        if (fadeGeneration !== generation) return
        activeFades = []
      }
      return
    }
    edge.setAttribute('data-satin-scroll-edge-fading', 'true')
    edge.setAttribute('data-satin-scroll-edge-visible', 'false')
    const primary = startFade(edge, [{ opacity: startEdge }, { opacity: 0 }], options)
    if (wide && typeof wide.animate === 'function')
      startFade(wide, [{ opacity: startWide }, { opacity: 0 }], options)
    if (finish && typeof finish.animate === 'function')
      startFade(finish, [{ opacity: startFinish }, { opacity: 0 }], options)
    if (cap && typeof cap.animate === 'function')
      startFade(cap, [{ opacity: startCap }, { opacity: 0 }], options)
    let settled = false
    const settleFadeOut = () => {
      if (settled || fadeGeneration !== generation) return
      settled = true
      edge.removeAttribute('data-satin-scroll-edge-fading')
      for (const animation of activeFades) animation.cancel()
      activeFades = []
    }
    primary.onfinish = settleFadeOut
    primary.oncancel = settleFadeOut
    primary.finished?.then(settleFadeOut, settleFadeOut)
  }
  const upwardLead = createUpwardScrollLead()
  // The overlap an edge cleared at early (inside its lead) while scrolling.
  let clearedAt: number | undefined
  const barShouldBeVisible = (
    edgeBottom: number,
    contentTop: number | undefined,
    largeTitleOffset: boolean,
    upwardLeadPx: number,
    scrolling: boolean,
  ) => {
    if (contentTop === undefined) {
      clearedAt = undefined
      return false
    }
    const overlap = edgeBottom - contentTop
    if (!largeTitleOffset) return overlap > 0
    if (barVisible) {
      const visible = overlap > upwardLeadPx
      if (!visible) clearedAt = scrolling && overlap > 0 ? overlap : undefined
      return visible
    }
    // While content moves up (lead above 0) a cleared edge does not return; after an early clear
    // it returns only once the content has travelled the hysteresis band back down from there, so
    // a fraction-of-a-point wobble cannot flip it. Once scrolling stops the plain band applies.
    const from = scrolling && clearedAt !== undefined ? Math.max(0, clearedAt) : 0
    const visible = upwardLeadPx <= 0 && overlap >= from + SCROLL_EDGE_LARGE_HYSTERESIS_PX
    if (visible || !scrolling) clearedAt = undefined
    return visible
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
    cancelFades()
    applied = strength
    barVisible = strength > 0
    const partial = strength > 0 && strength < 1 ? String(strength) : ''
    edge.style.opacity = partial
    // The material's upper layers are the edge's siblings and follow it through the host.
    if (partial) edge.parentElement?.style.setProperty('--satin-scroll-edge-strength', partial)
    else edge.parentElement?.style.removeProperty('--satin-scroll-edge-strength')
    edge.setAttribute('data-satin-scroll-edge-visible', strength > 0 ? 'true' : 'false')
  }
  let deferredBarWrite: (() => void) | undefined
  const flushBarWrite = () => {
    const write = deferredBarWrite
    deferredBarWrite = undefined
    write?.()
  }
  // A lead (or an early clear) assumes the motion continues. If scrolling stops, settle without.
  const leadSettle = scroller
    ? createScrollSettle(scroller, () => update(undefined, true))
    : undefined
  const armSettle = (snapshot: NativeScrollSnapshot | undefined, upwardLeadPx: number) => {
    if (!snapshot) return
    if (upwardLeadPx > 0 || clearedAt !== undefined) leadSettle?.arm(snapshot.top)
    else leadSettle?.cancel()
  }
  /** `settled`: scrolling stopped inside a lead; re-check as a scroll update without one. */
  const update = (snapshot?: NativeScrollSnapshot, settled = false) => {
    const animate = (Boolean(snapshot) || settled) && !suppressAnimate
    if (snapshot) suppressAnimate = false
    const lead = snapshot ? upwardLead(snapshot.top, scrollEventTime(snapshot.event)) : 0
    const upwardLeadPx = animate ? lead : 0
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
      const visible =
        !pinned &&
        barShouldBeVisible(
          fastGeometry.edgeBottom,
          contentTop,
          fastGeometry.largeTitleOffset,
          upwardLeadPx,
          true,
        )
      const largeTitleOffset = fastGeometry.largeTitleOffset
      armSettle(snapshot, upwardLeadPx)
      // Write after the scroll event's other readers (`afterNativeScroll`), so a visibility change
      // never forces their geometry reads into a style and layout pass.
      deferredBarWrite = pinned
        ? () => applyBarVisible(false, false)
        : () => applyBarVisible(visible, animate, largeTitleOffset)
      return
    }
    flushBarWrite()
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
    const baseFirstContentTop =
      live && scroller && !hasSearch
        ? contentTop !== undefined
          ? contentTop + scrollTop
          : measureBaseFirstContentTop(scroller, scrollTop, rect)
        : undefined
    const largeTitleOffset =
      baseFirstContentTop !== undefined && baseFirstContentTop - edgeBottom > 8
    // Populate the fast cache when the scroller has no search drawer; ResizeObserver and
    // MutationObserver invalidate it on layout or structural changes.
    if (live && scroller && geometryDirty && !hasSearch) {
      fastGeometry = { edgeBottom, baseFirstContentTop, largeTitleOffset, pinnedHeaders }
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
    if (!live || !scroller || pinned) {
      applyBarVisible(false, false)
    } else if (search) {
      applyStrength(search.strength)
    } else {
      applyBarVisible(
        barShouldBeVisible(
          edgeBottom,
          contentTop,
          largeTitleOffset,
          upwardLeadPx,
          Boolean(snapshot),
        ),
        animate,
        largeTitleOffset,
      )
      armSettle(snapshot, upwardLeadPx)
    }
  }
  update()
  if (!scroller) return releasePinnedHeader
  const releaseProgrammatic = observeProgrammaticScroll(scroller, () => {
    suppressAnimate = true
  })
  const clearProgrammatic = () => {
    suppressAnimate = false
  }
  scroller.addEventListener('touchstart', clearProgrammatic, { passive: true })
  const releaseScroll = observeNativeScroll(scroller, update)
  const releaseBarWrite = afterNativeScroll(scroller, flushBarWrite)
  const resize = new ResizeObserver(() => {
    syncFirstChildTrack()
    invalidateGeometry()
    update()
  })
  resize.observe(scroller)
  resize.observe(edge)
  const queryLargeTitle = () =>
    scroller.querySelector<HTMLElement>('[data-satin-scroll-title], [data-satin-list-title]')
  const querySearchDrawer = () =>
    scroller.querySelector<HTMLElement>(':scope > [data-satin-search]')
  let observedFirstChild: FirstContentTrack = measureFirstSizedContent(scroller)
  let observedLargeTitle = queryLargeTitle()
  let observedSearchDrawer = querySearchDrawer()
  const syncFirstChildTrack = () => {
    const nextTrack = measureFirstSizedContent(scroller)
    diffFirstContentResizeObserver(resize, observedFirstChild, nextTrack)
    observedFirstChild = nextTrack
  }
  diffFirstContentResizeObserver(
    resize,
    { element: null, precedingZeroSize: [] },
    observedFirstChild,
  )
  const flowContainer = scrollFlowContainer(scroller)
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
    let policyOrHeaderChanged = false
    let directChildMutated = false
    for (const record of records) {
      if (record.type === 'attributes' && record.target === scroller) {
        policyOrHeaderChanged = true
        break
      }
      if (touchesSectionHeader(record.addedNodes) || touchesSectionHeader(record.removedNodes)) {
        policyOrHeaderChanged = true
        break
      }
      if (
        record.type === 'childList' &&
        (record.target === scroller || record.target === flowContainer)
      ) {
        directChildMutated = true
      }
    }
    if (!policyOrHeaderChanged && !directChildMutated) return
    const nextLargeTitle = queryLargeTitle()
    const nextSearchDrawer = querySearchDrawer()
    const firstChildChanged = !firstSizedContentStable(scroller, observedFirstChild)
    const titleChanged = nextLargeTitle !== observedLargeTitle
    const searchChanged = nextSearchDrawer !== observedSearchDrawer
    if (!policyOrHeaderChanged && !firstChildChanged && !titleChanged && !searchChanged) return
    const needsSubtree = scroller.matches("[data-satin-list='plain']")
    if (needsSubtree !== observingSubtree) {
      observingSubtree = needsSubtree
      policy.disconnect()
      policy.observe(scroller, policyOptions(observingSubtree))
      if (flowContainer !== scroller) policy.observe(flowContainer, { childList: true })
    }
    const hidden = scroller.dataset.satinScrollEdgeHidden === 'true'
    edgeHidden = hidden
    if (firstChildChanged) syncFirstChildTrack()
    observedLargeTitle = nextLargeTitle
    observedSearchDrawer = nextSearchDrawer
    invalidateGeometry()
    applySeam()
    update()
  })
  policy.observe(scroller, policyOptions(observingSubtree))
  if (flowContainer !== scroller) policy.observe(flowContainer, { childList: true })
  return () => {
    cancelFades()
    releaseProgrammatic()
    scroller.removeEventListener('touchstart', clearProgrammatic)
    releaseScroll()
    releaseBarWrite()
    deferredBarWrite = undefined
    leadSettle?.cancel()
    resize.disconnect()
    policy.disconnect()
    releasePinnedHeader()
    releaseSearch()
  }
}
