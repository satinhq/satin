import { statusToolbarCapacity } from './statusColumn.ts'
import { NavigationTitleSlot } from './NavigationTitleSlots.tsx'
import { screenPrimaryScroller } from '../scroll/screenPrimary.ts'
import { SymbolImage } from '../symbols/Symbol.tsx'
import {
  useScreenChrome,
  useScreenNavigation,
  ScreenToolbar,
  ScreenChromeContext,
} from '../public/chrome.tsx'
import { navigatorFocusRuntime } from '../focus/navigationFocus.ts'
import { GlassBackground } from '../glass/GlassEffect.tsx'
import { TabActivityContext } from '../tabs/context.ts'
import { transitionParticipants } from './transitionBindings.ts'
import { MaterialEffectContext } from '../glass/liquidContext.ts'

import { ToolbarGlass } from './ToolbarGlass.tsx'
import { SidebarSymbol } from './SidebarSymbol.tsx'
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from 'react'
import {
  afterNativeScroll,
  observeNativeScroll,
  observeProgrammaticScroll,
} from '../scroll/nativeScroll.ts'
import { observeNavigationEdge } from './navigationEdge.ts'
import {
  diffFirstContentResizeObserver,
  firstSizedContentStable,
  measureBaseFirstContentTop,
  measureFirstSizedContent,
  scrollFlowContainer,
  type FirstContentTrack,
} from './scrollEdge.ts'
import {
  DEFAULT_LARGE_TITLE_COLLAPSE_PX,
  animateLargeTitleTransition,
  createScrollSettle,
  createUpwardScrollLead,
  nextLargeTitleCollapsed,
  scrollEventTime,
  type LargeTitleAnimationHandles,
} from './largeTitleScroll.ts'
import { Pressable } from '../press/Pressable.tsx'
import type { ScreenRegistry } from './registry.ts'
import type { NavigatorStore, RegistryScreenEntry } from './store.ts'
import { hiddenByMultiPop, isEntryCovered } from './stack.ts'
import {
  backButtonVisible,
  backTargetIndex,
  resolveNavigationTitle,
} from './navigationChromeModel.ts'

// `inlineLarge` settles from the bar's large title to its inline title within the first 5 pt.
const INLINE_LARGE_SETTLE_PX = 5
// Large-title screens with a search drawer retain the linear collapse range until native
// search-drawer title motion is separately measured.
const SEARCH_LARGE_TITLE_COLLAPSE_START_PX = 13.333333
const SEARCH_LARGE_TITLE_COLLAPSE_END_PX = 54.333333

type NavigationChromeProps = Readonly<{
  motion?: 'push' | 'transition'
  trailing?: ReactNode
  backButtonMaskRef?: Ref<HTMLSpanElement>
  backButtonRef?: Ref<HTMLButtonElement>
  backButtonVisualRef?: Ref<HTMLSpanElement>
  entries?: readonly RegistryScreenEntry<ScreenRegistry>[]
  pane?: 'sidebar' | 'content' | 'detail' | 'stack'
  /** iPad tabs float over this plain stack, so its bar row is the tab capsule's row. */
  tabCapsuleRow?: boolean
  railCapacity?: number
  onToggleSidebar?: () => void
  navigator: NavigatorStore
  titleElements: Map<string, HTMLElement>
}>

export function NavigationChrome({
  motion,
  trailing,
  backButtonMaskRef,
  backButtonRef,
  backButtonVisualRef,
  navigator,
  onToggleSidebar,
  entries = navigator.getState().entries as readonly RegistryScreenEntry<ScreenRegistry>[],
  pane = 'stack',
  tabCapsuleRow = false,
  railCapacity,
  titleElements,
}: NavigationChromeProps) {
  const chrome = useScreenChrome()
  const chromeStore = useContext(ScreenChromeContext)
  const screenNavigation = useScreenNavigation()
  const tabActive = useContext(TabActivityContext)
  const backend = useContext(MaterialEffectContext)?.backend
  // Chrome buttons are interactive glass: each glass takes the finger itself (GlassBackground).
  const topIndex = entries.length - 1
  const topEntry = entries[topIndex]
  const topDefinition = topEntry ? navigator.registry.resolve(topEntry.screenId) : undefined
  const topNavigation = screenNavigation(
    topDefinition?.navigation,
    topEntry ? chrome?.get(topEntry.key) : undefined,
    topEntry?.params,
    topIndex,
  )
  const [minimized, setMinimized] = useState(false)
  const barHidden = topNavigation?.visibility === 'hidden' || minimized
  const isBackVisible = backButtonVisible(
    topDefinition ? { ...topDefinition, navigation: topNavigation } : undefined,
    topIndex,
  )
  // Outgoing entries retain their glass until the transition releases them.
  // A root-only stack must not start the renderer for an invisible control.
  const entryBackVisible = (entry: (typeof entries)[number], index: number) => {
    const definition = navigator.registry.resolve(entry.screenId)
    if (!definition) return false
    const navigation = screenNavigation(
      definition.navigation,
      chrome?.get(entry.key),
      entry.params,
      index,
    )
    return backButtonVisible({ ...definition, navigation }, index)
  }
  // A root with toolbar items already runs the renderer, and its first push turns the leading glass
  // into the back control's glass in the first frame: keep that glass mounted beforehand.
  const needsBackGlass = entries.some(
    (entry, index) => entryBackVisible(entry, index) || chrome?.get(entry.key)?.hasToolbar,
  )
  // The two entries of a running push or pop: both toolbars are laid out so the transition fades
  // one into the other (transitionChrome.ts chromeTracks).
  // Entries whose toolbar shows a principal item: that item replaces their bar title.
  const [principalKeys, setPrincipalKeys] = useState<ReadonlySet<string>>(() => new Set())
  const reportPrincipal = useCallback((key: string, present: boolean) => {
    setPrincipalKeys(previous => {
      if (previous.has(key) === present) return previous
      const next = new Set(previous)
      if (present) next.add(key)
      else next.delete(key)
      return next
    })
  }, [])
  const toolbarMotion = new Map<number, 'incoming' | 'outgoing'>()
  // The rear entry of a running push or pop: its title is clipped by the front page.
  const rearTitles = new Set<number>()
  for (const { primaryIndex, secondaryIndex, direction } of transitionParticipants(entries)) {
    toolbarMotion.set(primaryIndex, direction === 'push' ? 'incoming' : 'outgoing')
    toolbarMotion.set(secondaryIndex, direction === 'push' ? 'outgoing' : 'incoming')
    if (direction === 'pop') {
      for (let index = secondaryIndex + 1; index < primaryIndex; index++) {
        toolbarMotion.set(index, 'outgoing')
      }
    }
    rearTitles.add(secondaryIndex)
  }
  const targetIndex = backTargetIndex(entries)
  const targetEntry = entries[targetIndex]
  const targetDefinition = targetEntry
    ? navigator.registry.resolve(targetEntry.screenId)
    : undefined
  const targetTitle =
    resolveNavigationTitle(
      screenNavigation(
        targetDefinition?.navigation,
        targetEntry ? chrome?.get(targetEntry.key) : undefined,
        targetEntry?.params,
      ),
      targetEntry?.params,
    ) ??
    targetEntry?.screenId ??
    'previous screen'

  const headerRef = useRef<HTMLElement>(null)
  // Screens elect their primary scroll view after mounting; observers follow each election.
  const [primaryRevision, setPrimaryRevision] = useState(0)
  useLayoutEffect(() => {
    const host = headerRef.current?.parentElement
    if (!host) return
    const changed = (event: Event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('[data-satin-navigator-host]') === host
      )
        setPrimaryRevision(revision => revision + 1)
    }
    host.addEventListener('satin:primary-scroll', changed)
    return () => host.removeEventListener('satin:primary-scroll', changed)
  }, [])
  const edgeRef = useRef<HTMLDivElement>(null)
  const edgeMoving = transitionParticipants(entries).length > 0
  const screenContainers = (host: Element | null | undefined) => {
    if (!host) return []
    return [
      ...host.querySelectorAll<HTMLElement>(
        `[data-satin-screen-container][data-satin-pane="${pane}"]`,
      ),
    ].filter(screen => screen.closest('[data-satin-navigator-host]') === host)
  }
  const topScreen = (host: Element | null | undefined) => {
    const screens = screenContainers(host).filter(screen => screen.dataset.satinCovered === 'false')
    return (
      (topEntry
        ? screens.find(screen => screen.dataset.satinScreenKey === topEntry.key)
        : undefined) ??
      screens.at(-1) ??
      null
    )
  }
  const activeTitleEntries = entries
    .map((entry, index) => ({
      key: entry.key,
      covered:
        isEntryCovered(entries, index) ||
        (pane === 'stack' && index > 0 && hiddenByMultiPop(entries, index)),
      display: screenNavigation(
        navigator.registry.resolve(entry.screenId)?.navigation,
        chrome?.get(entry.key),
        entry.params,
        index,
      )?.display,
    }))
    .filter(entry => !entry.covered)
  const titleBindKey = activeTitleEntries
    .map(entry => `${entry.key}:${entry.display ?? ''}`)
    .join(',')
  useLayoutEffect(() => {
    const host = headerRef.current?.parentElement
    if (!host) return
    const update = () => {
      const primary = screenPrimaryScroller(topScreen(host))
      setMinimized(primary?.dataset.satinToolbarMinimized === 'true')
    }
    update()
    host.addEventListener('satin:toolbar-minimization', update)
    return () => host.removeEventListener('satin:toolbar-minimization', update)
  }, [topEntry?.key, primaryRevision, tabActive, pane, edgeMoving])
  useLayoutEffect(() => {
    const header = headerRef.current
    const host = header?.parentElement
    if (!header || !host || !tabActive) return
    // Bind each uncovered title layer to its own screen's primary scroller so rear and front
    // titles keep independent collapse states across push, pop, and interactive back swipe.
    const screens = new Map(
      screenContainers(host)
        .filter(screen => screen.dataset.satinScreenKey)
        .map(screen => [screen.dataset.satinScreenKey!, screen] as const),
    )
    const cleanups: (() => void)[] = []
    for (const entry of activeTitleEntries) {
      const layer = titleElements.get(entry.key)
      if (!layer) continue
      const scroller = screenPrimaryScroller(screens.get(entry.key) ?? null)
      if (!scroller) {
        layer.style.removeProperty('--satin-large-title-collapsed')
        layer.style.removeProperty('--satin-inline-large-collapsed')
        layer.removeAttribute('data-satin-inline-large-settled')
        continue
      }
      // `inlineLarge` settles from the bar's large title to its inline title within the first 5 pt
      // of scroll (measured on iOS 27: settled at every sampled offset from 5 pt).
      const inlineLarge = entry.display === 'inlineLarge'
      if (inlineLarge) {
        let lastCollapsed: number | undefined
        const updateInlineLarge = () => {
          const collapsed = Math.min(1, Math.max(0, scroller.scrollTop / INLINE_LARGE_SETTLE_PX))
          if (collapsed === lastCollapsed) return
          lastCollapsed = collapsed
          layer.style.setProperty('--satin-inline-large-collapsed', String(collapsed))
          // A transparent title still reaches the bar's glass sampling; a settled one leaves the bar.
          layer.toggleAttribute('data-satin-inline-large-settled', collapsed === 1)
        }
        updateInlineLarge()
        const releaseScroll = observeNativeScroll(scroller, updateInlineLarge)
        cleanups.push(releaseScroll)
        continue
      }
      const queryLargeTitle = () =>
        scroller.querySelector<HTMLElement>('[data-satin-scroll-title], [data-satin-list-title]')
      const queryInlineTargets = () => [
        ...layer.querySelectorAll<HTMLElement>(
          "[data-satin-navigation-title-content] > strong, [data-satin-navigation-title-content] > [data-satin-navigation-subtitle='true'], [data-satin-navigation-title-content] > [data-satin-navigation-title-slot='subtitle']",
        ),
      ]
      const hasSearchDrawer = () => scroller.querySelector(':scope > [data-satin-search]') !== null
      let thresholdPx = DEFAULT_LARGE_TITLE_COLLAPSE_PX
      const measureThreshold = () => {
        const edge = edgeRef.current
        const edgeBottom =
          edge && edge.getClientRects().length > 0 ? edge.getBoundingClientRect().bottom : 0
        const baseTop = measureBaseFirstContentTop(scroller, scroller.scrollTop)
        const measured = edgeBottom > 0 && baseTop !== undefined ? baseTop - edgeBottom : 0
        thresholdPx = measured > 8 ? measured : DEFAULT_LARGE_TITLE_COLLAPSE_PX
      }
      measureThreshold()
      let lastCollapsed: boolean | undefined
      let lastLinear: number | undefined
      let suppressAnimate = false
      let animations: LargeTitleAnimationHandles | undefined
      const syncLargeTitleAttribute = (largeTitle: HTMLElement | null, collapsed: boolean) => {
        if (!largeTitle) return
        if (collapsed) {
          if (largeTitle.getAttribute('data-satin-large-title-collapsed') !== 'true')
            largeTitle.setAttribute('data-satin-large-title-collapsed', 'true')
        } else if (largeTitle.hasAttribute('data-satin-large-title-collapsed')) {
          largeTitle.removeAttribute('data-satin-large-title-collapsed')
        }
      }
      const upwardLead = createUpwardScrollLead()
      // Where the title last expanded while scrolling (see nextLargeTitleCollapsed).
      let expandedAt: number | undefined
      const updateLarge = (
        scrollTop: number,
        animate: boolean,
        upwardLeadPx = 0,
        scrolling = false,
      ) => {
        const largeTitle = queryLargeTitle()
        if (hasSearchDrawer()) {
          animations?.cancel()
          animations = undefined
          lastCollapsed = undefined
          if (largeTitle?.hasAttribute('data-satin-large-title-collapsed'))
            largeTitle.removeAttribute('data-satin-large-title-collapsed')
          const value = Math.min(
            1,
            Math.max(
              0,
              (scrollTop - SEARCH_LARGE_TITLE_COLLAPSE_START_PX) /
                (SEARCH_LARGE_TITLE_COLLAPSE_END_PX - SEARCH_LARGE_TITLE_COLLAPSE_START_PX),
            ),
          )
          if (value === lastLinear) return
          lastLinear = value
          layer.style.setProperty('--satin-large-title-collapsed', String(value))
          return
        }
        lastLinear = undefined
        const collapsed = nextLargeTitleCollapsed(
          scrollTop,
          thresholdPx,
          Boolean(lastCollapsed),
          upwardLeadPx,
          scrolling ? expandedAt : undefined,
        )
        // Remember an early expand (past the bar line) while scrolling; at rest the plain band holds.
        if (collapsed || !scrolling) expandedAt = undefined
        else if (lastCollapsed !== false && scrollTop > thresholdPx) expandedAt = scrollTop
        if (collapsed === lastCollapsed) {
          // Keep a remounted large title in step with the current collapsed state without writing
          // redundant attribute mutations on steady scroll frames.
          syncLargeTitleAttribute(largeTitle, collapsed)
          return
        }
        const hadState = lastCollapsed !== undefined
        lastCollapsed = collapsed
        layer.style.setProperty('--satin-large-title-collapsed', collapsed ? '1' : '0')
        syncLargeTitleAttribute(largeTitle, collapsed)
        if (animate && hadState) {
          animations = animateLargeTitleTransition(
            largeTitle,
            queryInlineTargets(),
            collapsed,
            animations,
          )
        } else {
          animations?.cancel()
          animations = undefined
        }
      }
      updateLarge(scroller.scrollTop, false)
      const releaseProgrammatic = observeProgrammaticScroll(scroller, () => {
        suppressAnimate = true
      })
      const clearProgrammatic = () => {
        suppressAnimate = false
      }
      scroller.addEventListener('touchstart', clearProgrammatic, { passive: true })
      // Crossing writes (title attribute, collapsed variable, animations) run after the scroll
      // event's readers, so they never force those readers into a style and layout pass.
      const leadSettle = createScrollSettle(scroller, () => updateLarge(scroller.scrollTop, true))
      const releaseScroll = afterNativeScroll(scroller, snapshot => {
        const animate = !suppressAnimate
        suppressAnimate = false
        const top = snapshot.top
        const lead = upwardLead(top, scrollEventTime(snapshot.event))
        // The kit's own scroll writes (`setProgrammaticScrollTop`) take no lead; other scrolling,
        // including an app's own `scrollTo`, is treated like finger motion.
        const appliedLead = animate ? lead : 0
        updateLarge(top, animate, appliedLead, true)
        // A lead assumes the motion continues. If scrolling stops inside it, settle without one.
        if (appliedLead > 0 || expandedAt !== undefined) leadSettle.arm(top)
        else leadSettle.cancel()
      })
      let observedLargeTitle: HTMLElement | null = queryLargeTitle()
      let observedFirstContent: FirstContentTrack = measureFirstSizedContent(scroller)
      let observedHasSearch = hasSearchDrawer()
      const syncFirstContentTrack = () => {
        const nextTrack = measureFirstSizedContent(scroller)
        diffFirstContentResizeObserver(resize, observedFirstContent, nextTrack)
        observedFirstContent = nextTrack
      }
      const resize =
        typeof ResizeObserver === 'function'
          ? new ResizeObserver(() => {
              syncFirstContentTrack()
              measureThreshold()
              updateLarge(scroller.scrollTop, false)
            })
          : undefined
      resize?.observe(scroller)
      if (observedLargeTitle) resize?.observe(observedLargeTitle)
      diffFirstContentResizeObserver(
        resize,
        { element: null, precedingZeroSize: [] },
        observedFirstContent,
      )
      const flowContainer = scrollFlowContainer(scroller)
      const structure =
        typeof MutationObserver === 'function'
          ? new MutationObserver(() => {
              const nextLargeTitle = queryLargeTitle()
              const nextHasSearch = hasSearchDrawer()
              const titleChanged = nextLargeTitle !== observedLargeTitle
              const firstContentChanged = !firstSizedContentStable(scroller, observedFirstContent)
              const searchChanged = nextHasSearch !== observedHasSearch
              if (!titleChanged && !firstContentChanged && !searchChanged) return
              if (titleChanged) {
                if (observedLargeTitle) resize?.unobserve(observedLargeTitle)
                observedLargeTitle = nextLargeTitle
                if (observedLargeTitle) resize?.observe(observedLargeTitle)
              }
              if (firstContentChanged) syncFirstContentTrack()
              observedHasSearch = nextHasSearch
              measureThreshold()
              updateLarge(scroller.scrollTop, false)
            })
          : undefined
      structure?.observe(scroller, { childList: true })
      if (flowContainer !== scroller) structure?.observe(flowContainer, { childList: true })
      cleanups.push(() => {
        animations?.cancel()
        releaseProgrammatic()
        scroller.removeEventListener('touchstart', clearProgrammatic)
        releaseScroll()
        leadSettle.cancel()
        resize?.disconnect()
        structure?.disconnect()
      })
    }
    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }, [titleBindKey, tabActive, primaryRevision, pane])
  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header || !topEntry || !tabActive) return
    const runtime = navigator[navigatorFocusRuntime]
    const release = runtime.bindChrome(topEntry.key, {
      element: header,
      heading: titleElements.get(topEntry.key)?.querySelector<HTMLElement>('strong') ?? null,
      back: isBackVisible
        ? header.querySelector<HTMLElement>('[data-satin-navigation-back-button]')
        : null,
    })
    const capture = () => runtime.capture([topEntry.key])
    header.addEventListener('focusin', capture)
    runtime.flush(navigator.getState(), topEntry.key, true)
    return () => {
      header.removeEventListener('focusin', capture)
      release()
    }
  })
  // Native scroll-edge effects only treat content that has scrolled under the
  // bar. At rest nothing is underneath, so the material (and its tint) is off.
  // Under floating iPad tabs, a root without an inline title has no bar row of its own: its
  // buttons share the capsule's row. Native's edge effect then covers only the status bar, and
  // scrolled rows stay legible beside the capsule (measured on iOS 27, iPad Pro 13-inch).
  const statusEdgeOnly =
    barHidden || (tabCapsuleRow && !isBackVisible && topNavigation?.display !== 'inline')
  useLayoutEffect(() => {
    const edge = edgeRef.current
    const host = edge?.parentElement?.parentElement
    // Moving pages own their edges. Rebind the shared edge after it becomes visible so
    // its observer cannot retain the previous page's material while geometry is hidden.
    if (!edge || !host || !tabActive || edgeMoving) return
    const scroller = screenPrimaryScroller(topScreen(host))
    return observeNavigationEdge(edge, scroller, statusEdgeOnly)
  }, [topEntry?.key, tabActive, pane, primaryRevision, statusEdgeOnly, edgeMoving])
  const backInk = (
    <span data-satin-navigation-back-ink="true">
      <SymbolImage name="chevron.left" weight="semibold" />
    </span>
  )
  return (
    <>
      {(topDefinition?.navigation?.display !== 'none' || barHidden) && (
        <div
          aria-hidden="true"
          data-satin-navigation-edge-host="true"
          style={{
            display: edgeMoving ? 'none' : undefined,
            ['--satin-inline-title-content-height' as string]: `${barHidden ? 0 : (chromeStore?.inlineTitleHeights.get(topEntry?.key ?? '') ?? 0)}px`,
          }}
          data-satin-pane={pane}
        >
          <div ref={edgeRef} data-satin-scroll-edge="true" />
          {/* The material's upper layers; backdrop layers must be siblings (styles.css). */}
          <div data-satin-scroll-edge-layer="wide" />
          <div data-satin-scroll-edge-layer="finish" />
          <div data-satin-scroll-edge-cap="true" />
          <div data-satin-scroll-edge-seam="true" />
        </div>
      )}
      <header
        ref={headerRef}
        aria-label={topEntry ? `${topEntry.screenId} navigation` : 'Navigation'}
        data-satin-navigation-chrome="true"
        data-satin-chrome-motion={motion}
        data-satin-system-toolbar={
          onToggleSidebar ? (pane === 'sidebar' ? 'trailing' : 'leading') : undefined
        }
        data-satin-pane={pane}
        data-satin-navigation-bar-hidden={barHidden || undefined}
        data-satin-navigation-edge={topDefinition?.navigation?.display !== 'none' || undefined}
      >
        <div data-satin-navigation-title-stage="true">
          {entries.map((entry, index) => {
            const definition = navigator.registry.resolve(entry.screenId)
            const navigation = screenNavigation(
              definition?.navigation,
              chrome?.get(entry.key),
              entry.params,
              index,
            )
            const title = resolveNavigationTitle(navigation, entry.params)
            if (
              !navigation ||
              (navigation.display === 'none' && pane !== 'sidebar') ||
              title === undefined
            ) {
              return null
            }
            // A popToRoot animates only the top title over the root title; intermediate
            // outgoing titles must not show through (same rule as their screens).
            const covered =
              isEntryCovered(entries, index) ||
              (pane === 'stack' && index > 0 && hiddenByMultiPop(entries, index))

            return (
              <div
                key={entry.key}
                ref={element => {
                  if (element) titleElements.set(entry.key, element)
                  else titleElements.delete(entry.key)
                }}
                aria-hidden={covered || !tabActive || navigation.display === 'large' || undefined}
                data-satin-navigation-title-covered={covered ? 'true' : 'false'}
                data-satin-navigation-title-layer="true"
                data-satin-navigation-title-key={entry.key}
                data-satin-navigation-title-display={navigation.display}
                data-satin-navigation-title-rear={rearTitles.has(index) || undefined}
                data-satin-navigation-title-replaced={principalKeys.has(entry.key) || undefined}
                data-satin-transition={entry.transition.phase}
                style={{
                  zIndex: index + 1,
                  ['--satin-inline-title-content-height' as string]: `${chromeStore?.inlineTitleHeights.get(entry.key) ?? 0}px`,
                }}
              >
                {/* The clip lets a front page cover this title (transitionPose.ts bindingFrame). */}
                <span data-satin-navigation-title-clip="true">
                  <span data-satin-navigation-title-content="true">
                    <strong role="heading" aria-level={1} tabIndex={-1}>
                      {title}
                    </strong>
                    <NavigationTitleSlot
                      entryKey={entry.key}
                      placement="subtitle"
                      fallback={navigation.subtitle}
                    />
                    {navigation.display === 'inlineLarge' && (
                      <span aria-hidden="true" data-satin-navigation-inline-large-title="true">
                        {title}
                      </span>
                    )}
                  </span>
                </span>
              </div>
            )
          })}
        </div>
        <ToolbarGlass />
        {entries.map((entry, index) => (
          <ScreenToolbar
            key={entry.key}
            entryKey={entry.key}
            railCapacity={statusToolbarCapacity(railCapacity, isBackVisible)}
            active={entry.key === topEntry?.key}
            motion={toolbarMotion.get(index)}
            backVisible={!railCapacity && entryBackVisible(entry, index)}
            hasToolbar={chrome?.get(entry.key)?.hasToolbar}
            inlineLarge={
              screenNavigation(
                navigator.registry.resolve(entry.screenId)?.navigation,
                chrome?.get(entry.key),
                entry.params,
                index,
              )?.display === 'inlineLarge'
            }
            fallback={entry.key === topEntry?.key ? trailing : undefined}
            onPrincipalChange={reportPrincipal}
          />
        ))}
        {onToggleSidebar && (
          <Pressable
            data-satin-sidebar-toggle="true"
            aria-label={pane === 'sidebar' ? 'Hide Sidebar' : 'Show Sidebar'}
            data-satin-glass-press="true"
            onPress={onToggleSidebar}
          >
            <GlassBackground shape="circle" interactive />
            <SidebarSymbol name="sidebar.left" />
          </Pressable>
        )}
        <Pressable
          ref={backButtonRef}
          aria-label={`Back to ${targetTitle}`}
          data-satin-navigation-back-button="true"
          data-satin-navigation-back-visible={isBackVisible ? 'true' : 'false'}
          disabled={!isBackVisible}
          onPress={() => navigator.pop()}
          data-satin-glass-press="true"
        >
          <span ref={backButtonMaskRef} data-satin-navigation-back-mask="true">
            <span
              ref={backButtonVisualRef}
              data-satin-navigation-back-visual="true"
              data-satin-navigation-back-glass={backend ? true : undefined}
            >
              {needsBackGlass && <GlassBackground shape="circle" interactive />}
              {/* Chrome animates the ink's scale. Give CSS contact its own transform layer. */}
              {backend === 'fallback' ? (
                <span style={{ display: 'grid' }}>{backInk}</span>
              ) : (
                backInk
              )}
            </span>
          </span>
        </Pressable>
      </header>
    </>
  )
}
