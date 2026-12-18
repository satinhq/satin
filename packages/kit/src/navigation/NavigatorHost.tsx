import { STATUS_RESERVED_TOP, statusColumn } from './statusColumn.ts'
import { readDeviceIdiom } from '../layout/deviceIdiom.ts'
import { SidebarEdge } from './SidebarEdge.tsx'
import { navigatorSelectFromContent } from './store.ts'
import { SheetChromeContext } from '../presentation/sheetChromeContext.ts'
import { NavigationLayoutContext } from '../layout/navigationLayoutContext.ts'
import { registerRowNavigationOwner, rowSwipeTouchAction } from '../actions/recognizers.ts'
import {
  useScreenChrome,
  useScreenNavigation,
  NavigationSizeClassContext,
  ScreenChromeContext,
} from '../public/chrome.tsx'
import { navigationGlassRoutes, publishNavigationGlass } from './glassTransition.ts'
import { decideZoomTransition } from './zoomTransition.ts'
import { TabActivityContext, TabRegistrationContext } from '../tabs/context.ts'

import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { sidebarTokens, sidebarCssTokens } from '../settings/tokens.ts'
// measured-reference: route policy follows the Navigator screen identity.
import { ReachabilityRoute } from '../reachability/react.tsx'
import { AdaptiveTabsContext } from '../layout/adaptiveTabsContext.ts'
import { registerNavigationKeyboard } from './keyboard.ts'
import { slideSidebar, type SidebarReveal } from './sidebarMotion.ts'
import { useLayoutDirection } from './layoutDirection.ts'
import { SplitContext, createSplitSelectionStore } from './splitContext.ts'
import { createSplitNavigationState, reduceSplitNavigation } from './splitState.ts'
import {
  useCallback,
  useContext,
  useEffect,
  useState,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { useSatinLayoutRuntime } from '../root/runtimeContext.ts'
import { armPointerClickSuppression } from '../press/activation.ts'
import {
  cancelLivePressesForOwnedGesture,
  cancelPointerPressForOwnedGesture,
} from '../press/gestureArbitration.ts'
import {
  NavigatorContext,
  NavigationPaneContext,
  NavigationDetailIndexContext,
} from './navigationContext.tsx'
import { NavigationChrome } from './NavigationChrome.tsx'
import { backButtonVisible, resolveNavigationTitle } from './navigationChromeModel.ts'
import type { InteractivePopGesture } from './interactivePop.ts'
import { NAVIGATION_EDGE_SHADOW_WIDTH_PX } from './motionTokens.ts'
import { retireNativeScrubSource } from './nativeScrubSource.ts'
import {
  createInteractiveScrubFrameLoop,
  type InteractiveScrubFrameLoop,
  type ScrubFrameMetrics,
} from './scrubFrameLoop.ts'
import type { ScreenRegistry } from './registry.ts'
import {
  gestureOwnsTransition,
  navigatorRestoredMounts,
  navigatorScrollRuntime,
  navigatorTransitionRuntime,
  type NavigatorStore,
  type RegistryScreenEntry,
} from './store.ts'
import { isEntryCovered } from './stack.ts'
import { collectTransitionBindings } from './transitionBindings.ts'
import type {
  BoundNavigatorTransition,
  TransitionNavigationElements,
  TransitionScreenElements,
} from './transitionBindings.ts'
import {
  scrubFrameDiagnostic,
  type EarlyTouchArbitration,
  type InteractivePopDiagnostic,
  type InteractiveTransitionController,
  type NavigatorHostGeometry,
  type ScrubDiagnosticState,
} from './interactivePopTypes.ts'
import { bindTouchArbitration } from './touchArbitration.ts'
import { bindScopedBackSwipe } from './scopedBackSwipe.ts'
import { PaneGestureScopeContext, gestureScopeFlagEnabled } from '../gestures/scopeContext.ts'
import { blocksSplitPop } from './splitPop.ts'
import { createPointerPopHandlers } from './pointerPop.ts'
import { DetailScrubSource, StackScrubSource, stackScrubHostStyle } from './ScrubSourceFrames.tsx'
import {
  ScreenContainer,
  committedNavigators,
  renderedScreenIndices,
  compositedScreenIndices,
} from './ScreenContainer.tsx'

export {
  renderedScreenIndices,
  ScreenContainer,
  type ScreenContainerProps,
} from './ScreenContainer.tsx'
export { hiddenByMultiPop } from './stack.ts'
export type { InteractivePopDiagnostic } from './interactivePopTypes.ts'

type OwnedNavigatorHandlers =
  | 'children'
  | 'onLostPointerCapture'
  | 'onPointerCancel'
  | 'onPointerDown'
  | 'onPointerMove'
  | 'onPointerUp'

export type NavigatorHostProps<Registry extends ScreenRegistry> = Omit<
  HTMLAttributes<HTMLDivElement>,
  OwnedNavigatorHandlers
> &
  Readonly<{
    trailing?: ReactNode
    navigator: NavigatorStore<Registry>
    /** Explicit split-view host. Ordinary navigation stacks never adapt into columns. */
    adaptive?: boolean
    columns?: 2 | 3
    /** Optional zero-state diagnostic sink; no samples are created when omitted. */
    onInteractivePopDiagnostic?: (diagnostic: InteractivePopDiagnostic) => void
  }>

export function NavigatorHost<Registry extends ScreenRegistry>({
  navigator,
  adaptive = false,
  columns = 2,
  trailing,
  onInteractivePopDiagnostic,
  style,
  ...props
}: NavigatorHostProps<Registry>) {
  const registerSheetChrome = useContext(SheetChromeContext)
  const chrome = useScreenChrome()
  const screenChrome = useContext(ScreenChromeContext)
  const tabActive = useContext(TabActivityContext)
  const registerTab = useContext(TabRegistrationContext)
  useLayoutEffect(
    () =>
      registerTab?.(() => {
        const entries = navigator.getState().entries
        if (entries.some((entry, index) => index > 0 && entry.transition.phase !== 'exiting'))
          navigator.popToRoot()
        else navigator[navigatorScrollRuntime].scrollPrimaryToTop(entries[0]?.key)
      }),
    [navigator, registerTab],
  )
  const runtime = useSatinLayoutRuntime()
  const screenNavigation = useScreenNavigation(runtime.layoutClass.vertical)
  const glass = useContext(MaterialEffectContext)
  const tabs = useContext(AdaptiveTabsContext)
  const scopedHorizontal = useContext(NavigationLayoutContext)
  const { layoutViewport, insets } = runtime.metrics
  const status =
    !registerSheetChrome && !scopedHorizontal && insets?.right
      ? statusColumn(runtime.metrics, readDeviceIdiom(), globalThis.navigator?.userAgent ?? '')
      : undefined
  const available = layoutViewport.width - (insets?.right ?? 0) - (insets?.left ?? 0)
  const horizontal =
    adaptive && (columns !== 3 || available >= 640)
      ? (scopedHorizontal ?? runtime.layoutClass.horizontal)
      : 'compact'
  const stackSourceRef = useRef<HTMLDivElement>(null)
  const detailSourceRef = useRef<HTMLDivElement>(null)
  // Capability is fixed for this host's lifetime. A gesture never changes owner.
  const [directionalRowPanning] = useState(
    () => typeof CSS !== 'undefined' && CSS.supports('touch-action', 'pan-y pan-right pinch-zoom'),
  )
  const [nativeNavigation] = useState(
    () => typeof window !== 'undefined' && 'ScrollTimeline' in window,
  )
  // Experimental: inside a shared pane scope (the experimental drawer), or with the development
  // flag, the back swipe is a participant of the private gesture scope. Fixed for this host's
  // lifetime, like the native driver.
  const paneScope = useContext(PaneGestureScopeContext)
  const [scopedGestures] = useState(() => paneScope !== undefined || gestureScopeFlagEnabled())
  const hostRef = useRef<HTMLDivElement>(null)
  const layoutDirection = useLayoutDirection(hostRef)
  const screenElements = useRef(new Map<string, TransitionScreenElements>())
  const navigationTitleElements = useMemo(() => new Map<string, HTMLElement>(), [])
  const navigationBackButton = useRef<HTMLButtonElement>(null)
  const navigationBackButtonMask = useRef<HTMLSpanElement>(null)
  const navigationBackButtonVisual = useRef<HTMLSpanElement>(null)
  const hostGeometryRef = useRef<NavigatorHostGeometry | undefined>(undefined)
  const boundTransitionsRef = useRef<(BoundNavigatorTransition & { release: () => void })[]>([])
  const retainedControllersRef = useRef(new Set<BoundNavigatorTransition['controller']>())
  const releaseTouchClaimRef = useRef<(() => void) | undefined>(undefined)
  const gestureRef = useRef<InteractivePopGesture | undefined>(undefined)
  const earlyTouchArbitrationRef = useRef<EarlyTouchArbitration | undefined>(undefined)
  const interactiveControllerRef = useRef<InteractiveTransitionController | undefined>(undefined)
  const earlyTouchControllerRef = useRef<InteractiveTransitionController | undefined>(undefined)
  const scrubFrameLoopRef = useRef<InteractiveScrubFrameLoop | undefined>(undefined)
  const scrubDiagnosticStateRef = useRef<ScrubDiagnosticState | undefined>(undefined)
  const state = useSyncExternalStore(navigator.subscribe, navigator.getState, navigator.getState)
  useLayoutEffect(() => {
    if (tabActive) return
    // Settle automatic work, cancel a held back gesture, then stop its loop.
    scrubFrameLoopRef.current?.dispose()
    scrubFrameLoopRef.current = undefined
    for (const transition of navigator[navigatorTransitionRuntime].descriptors()) {
      if (transition.interactive) transition.controller.cancel()
      else transition.controller.finish()
    }
    const pointerId = gestureRef.current?.pointerId
    if (pointerId !== undefined && hostRef.current?.hasPointerCapture(pointerId))
      hostRef.current.releasePointerCapture(pointerId)
    gestureRef.current = undefined
    earlyTouchArbitrationRef.current = undefined
  }, [navigator, tabActive, state])
  const [appliedHorizontal, setAppliedHorizontal] = useState(horizontal)
  const splitState = useRef(
    createSplitNavigationState(
      horizontal,
      state,
      navigator[navigatorTransitionRuntime].descriptors(),
    ),
  )
  const sidebarKey = `sidebar:${navigator.restoration?.key ?? ''}`
  const split = appliedHorizontal === 'regular'
  const three = split && columns === 3 && state.entries.length > 1
  const overlay = three && available < 1064
  const detailIndex = split ? (three ? 2 : 1) : 0
  // Showing the transient folder picker must not change the saved wide-window preference.
  const [pinnedHidden, setPinnedHidden] = useState(
    () => navigator.restoration?.scene.read(sidebarKey) === true,
  )
  const [pickerOpen, setPickerOpen] = useState(false)
  if (pickerOpen && !overlay) setPickerOpen(false)
  const sidebarHidden = overlay
    ? !pickerOpen
    : columns === 3 && state.entries.length === 1
      ? false
      : pinnedHidden
  // On iOS 27.3, the Duo uses a 340 pt list and a 280 pt folder overlay.
  const duoColumns = columns === 3 && !!status?.capacity
  const contentWidth = duoColumns
    ? 340
    : Math.min(404, Math.max(300, Math.round(available * 0.465)))
  const pickerVisible = overlay && pickerOpen
  // The sidebar slides out or in (sidebarMotion.ts): the slide runs on the host's style, and
  // React renders only its start and end.
  const [sidebarMotion, setSidebarMotion] = useState<'hiding' | 'showing'>()
  const sidebarSlide = useRef<SidebarReveal | undefined>(undefined)
  // Set when a slide ends: its last resize is the sidebar's too, not the window's.
  const sidebarSettling = useRef(false)
  const endSidebarSlide = useCallback(() => {
    sidebarSlide.current?.cancel()
    sidebarSlide.current = undefined
    sidebarSettling.current = true
    setSidebarMotion(undefined)
  }, [])
  // The slide's value goes in the commit that removes its rules: dropping it first would draw
  // the rules' fallback (the sidebar shown) for a frame.
  useLayoutEffect(() => {
    if (!sidebarMotion) hostRef.current?.style.removeProperty('--satin-sidebar-reveal')
  }, [sidebarMotion])
  // Focus inside a sidebar being hidden moves to the detail column's Show Sidebar button.
  const sidebarFocusMoves = useRef(false)
  const setSidebarHidden = useCallback(
    (hidden: boolean) => {
      if (overlay) setPickerOpen(!hidden)
      else {
        navigator.restoration?.scene.write(sidebarKey, hidden)
        setPinnedHidden(hidden)
      }
      const host = hostRef.current
      const focused = document.activeElement
      sidebarFocusMoves.current =
        hidden && !!focused?.closest?.('[data-satin-pane="sidebar"]') && !!host?.contains(focused)
      const from = sidebarSlide.current?.value() ?? (sidebarHidden ? 0 : 1)
      const velocity = sidebarSlide.current?.velocity() ?? 0
      sidebarSlide.current?.cancel()
      sidebarSlide.current = undefined
      if (host && split) {
        const slide = slideSidebar(
          host,
          from,
          hidden ? 0 : 1,
          () => {
            if (sidebarSlide.current === slide) endSidebarSlide()
          },
          velocity,
        )
        sidebarSlide.current = slide
        setSidebarMotion(hidden ? 'hiding' : 'showing')
      }
    },
    [endSidebarSlide, navigator, overlay, sidebarHidden, sidebarKey, split],
  )
  const contentKey = state.entries[1]?.key
  const lastContent = useRef(contentKey)
  useLayoutEffect(() => {
    if (pickerVisible && lastContent.current !== contentKey) setSidebarHidden(true)
    lastContent.current = contentKey
  }, [pickerVisible, contentKey, setSidebarHidden])
  useLayoutEffect(() => {
    if (!pickerVisible) return
    const host = hostRef.current
    const background = [
      ...(host?.querySelectorAll<HTMLElement>(
        ':scope > [data-satin-navigation-chrome]:not([data-satin-pane="sidebar"])',
      ) ?? []),
    ]
    for (const bar of background) bar.inert = true
    host
      ?.querySelector<HTMLElement>('[data-satin-pane="sidebar"] [data-satin-sidebar-toggle]')
      ?.focus()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        setSidebarHidden(true)
      }
    }
    host?.addEventListener('keydown', escape)
    return () => {
      for (const bar of background) bar.inert = false
      host?.removeEventListener('keydown', escape)
    }
  }, [pickerVisible, setSidebarHidden])
  // A sidebar sliding away takes no input: its screen is inert (interactionBlocked) and so is
  // its chrome, whose buttons sit outside that screen.
  useLayoutEffect(() => {
    const chrome = hostRef.current?.querySelector<HTMLElement>(
      ':scope > [data-satin-navigation-chrome][data-satin-pane="sidebar"]',
    )
    if (!chrome) return
    chrome.inert = sidebarMotion === 'hiding'
    if (sidebarFocusMoves.current) {
      sidebarFocusMoves.current = false
      hostRef.current
        ?.querySelector<HTMLElement>(
          ':scope > [data-satin-navigation-chrome]:not([data-satin-pane="sidebar"]) [data-satin-sidebar-toggle]',
        )
        ?.focus()
    }
    return () => {
      chrome.inert = false
    }
  }, [sidebarMotion])
  // A layout change (rotation, a narrower window) or unmounting ends a slide at its end.
  useEffect(() => {
    if (sidebarSlide.current) endSidebarSlide()
  }, [split, overlay, endSidebarSlide])
  useEffect(() => () => sidebarSlide.current?.cancel(), [])
  const nativeSourceRef = split ? detailSourceRef : stackSourceRef
  const inputEntry = state.entries.findLast(entry => entry.transition.phase !== 'exiting')
  const activeNavigation = inputEntry
    ? screenNavigation(
        navigator.registry.resolve(inputEntry.screenId)?.navigation,
        chrome?.get(inputEntry.key),
        inputEntry.params,
      )
    : undefined
  const activeTitle = resolveNavigationTitle(activeNavigation, inputEntry?.params)
  const ownsSheetTitle = tabActive && activeNavigation?.display !== 'none' && Boolean(activeTitle)
  useLayoutEffect(
    () => (tabActive ? registerSheetChrome?.(ownsSheetTitle) : undefined),
    [registerSheetChrome, tabActive, ownsSheetTitle],
  )
  const retainedReadyAt = inputEntry && glass?.preparedSources?.get(inputEntry.key)
  const sourcePending =
    !split &&
    Boolean(
      glass?.preparingSources &&
      retainedReadyAt === undefined &&
      glass.preparedScreenKey !== inputEntry?.key,
    )
  const paneEntries = useMemo(
    () => (detailIndex ? state.entries.slice(detailIndex) : state.entries),
    [detailIndex, state.entries],
  )
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    return registerNavigationKeyboard({
      host,
      enabled: () => tabActive && !pickerVisible && horizontal === appliedHorizontal,
      canPop: () => {
        const entries = navigator.getState().entries
        return (
          entries.length > detailIndex + 1 &&
          navigator[navigatorTransitionRuntime].descriptors().length === 0
        )
      },
      pop: () => {
        navigator.pop()
      },
    })
  }, [navigator, tabActive, horizontal, appliedHorizontal, split, detailIndex, pickerVisible])
  // Fresh iOS 27 captures: mini portrait (744 pt) uses 296 pt; landscape
  // (1133 pt) and Pro use 320 pt. Follow the window, not physical device size.
  const sidebarWidth = duoColumns
    ? 280
    : runtime.metrics.layoutViewport.width <= 744
      ? 296
      : sidebarTokens.width
  const initialSelectionAvailable = useRef(horizontal === 'regular' && state.entries.length === 1)
  const claimInitialSelection = useCallback(() => {
    const available = initialSelectionAvailable.current
    initialSelectionAvailable.current = false
    return available
  }, [])
  const sidebarNavigator = useMemo(
    () => ({
      ...navigator,
      push: navigator.selectDetail,
    }),
    [navigator],
  )
  const contentNavigator = useMemo(
    () => ({ ...navigator, push: navigator[navigatorSelectFromContent] }),
    [navigator],
  )
  const detail = state.entries[2]
  const identity =
    three && detail ? navigator.registry.resolve(detail.screenId)?.splitSelection : undefined
  const nextContent = {
    mode: three ? ('split' as const) : ('stack' as const),
    entry: detail,
    identity:
      typeof identity === 'function' ? identity(detail?.params) : (identity ?? detail?.screenId),
  }
  const [contentSelection] = useState(() => createSplitSelectionStore(nextContent))
  contentSelection.update(nextContent)
  useLayoutEffect(() => contentSelection.publish())
  const selectionEntry = state.entries[1]
  const selectionDefinition = selectionEntry
    ? navigator.registry.resolve(selectionEntry.screenId)
    : undefined
  const selectionIdentity = selectionDefinition?.splitSelection
  const nextSplitSelection = {
    claimInitialSelection,
    mode: split ? ('split' as const) : ('stack' as const),
    entry: selectionEntry,
    identity:
      typeof selectionIdentity === 'function'
        ? selectionIdentity(selectionEntry?.params)
        : (selectionIdentity ?? selectionEntry?.screenId),
  }
  // One store for the host's lifetime: links subscribe to their own selected state, so a
  // navigation re-renders only the links whose selection changed.
  const [splitSelection] = useState(() => createSplitSelectionStore(nextSplitSelection))
  // Updated during render: navigation state arrives through useSyncExternalStore, so the host
  // renders in the sync lane, where a render is not interrupted and replayed.
  splitSelection.update(nextSplitSelection)
  useLayoutEffect(() => splitSelection.publish())

  // Keep existing layers bound until every controller has resolved. Never infer
  // interactive ownership from an exiting phase; use the store's real descriptor.
  useLayoutEffect(() => {
    let reduction = reduceSplitNavigation(splitState.current, {
      type: 'navigator-synchronized',
      navigator: state,
      transitions: navigator[navigatorTransitionRuntime].descriptors(),
    })
    const commands = [...reduction.commands]
    reduction = reduceSplitNavigation(reduction.state, {
      type: 'horizontal-class-changed',
      horizontal,
    })
    commands.push(...reduction.commands)
    splitState.current = reduction.state
    if (horizontal !== appliedHorizontal) {
      const pointerId = gestureRef.current?.pointerId
      const hadGesture = pointerId !== undefined || earlyTouchArbitrationRef.current !== undefined
      scrubFrameLoopRef.current?.dispose()
      scrubFrameLoopRef.current = undefined
      scrubDiagnosticStateRef.current = undefined
      gestureRef.current = undefined
      earlyTouchArbitrationRef.current = undefined
      interactiveControllerRef.current = undefined
      earlyTouchControllerRef.current = undefined
      if (hadGesture) armPointerClickSuppression(performance.now())
      if (pointerId !== undefined) {
        cancelPointerPressForOwnedGesture(pointerId, 'navigation')
        if (hostRef.current?.hasPointerCapture(pointerId))
          hostRef.current.releasePointerCapture(pointerId)
      }
    }
    for (const command of commands) {
      if (command.type === 'cancel-interactive-transition') {
        retainedControllersRef.current.add(command.controller)
        releaseTouchClaimRef.current?.()
        if (command.controller.cancelInteractive) command.controller.cancelInteractive(0)
        else command.controller.cancel()
      } else command.controller.finish()
    }
    const next = reduction.state.appliedHorizontalClass
    if (next !== appliedHorizontal) {
      if (appliedHorizontal === 'regular') {
        const root = navigator.getState().entries[0]
        if (root) navigator[navigatorScrollRuntime].capture([root.key])
      }
      setAppliedHorizontal(next)
    }
  }, [appliedHorizontal, horizontal, navigator, state])

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    return registerRowNavigationOwner(
      host,
      target =>
        tabActive &&
        horizontal === appliedHorizontal &&
        (!split || !blocksSplitPop(target, navigator.getState().entries.length)) &&
        navigator[navigatorTransitionRuntime].canBeginInteractivePop(),
    )
  }, [navigator, tabActive, horizontal, appliedHorizontal, split])

  const transitionActive = state.entries.some(entry => entry.transition.phase !== 'settled')
  // A transition that starts under a held finger takes its touch: the press can no longer
  // activate and its glass springs back. A back swipe that already owns the touch keeps it.
  useLayoutEffect(() => {
    const host = hostRef.current
    if (transitionActive && host) cancelLivePressesForOwnedGesture('navigation', host)
  }, [transitionActive])
  const automaticPushInFlight = navigator[navigatorTransitionRuntime]
    .descriptors()
    .some(transition => !transition.interactive && transition.operation === 'push')
  // Back chrome takes a tap during any automatic push, as native does from the moment it shows
  // (split detail columns included). Only compact stacks let a new contact take the push over.
  const automaticPushActive = !split && automaticPushInFlight
  const chromeMotion = transitionActive
    ? automaticPushInFlight
      ? 'push'
      : 'transition'
    : undefined

  // An idle private source owns no content movement, even when a back target exists.
  // A live contact may move it before recognition; content scrollers retain their own offsets.
  useLayoutEffect(() => {
    const source = nativeSourceRef.current
    if (!nativeNavigation || !source || transitionActive) return
    const clamp = () => {
      if (earlyTouchArbitrationRef.current || gestureRef.current) return
      if (paneScope?.contentSourceBorrowed()) return
      const origin = source.clientWidth * 2
      if (source.scrollLeft !== origin) source.scrollLeft = origin
    }
    source.addEventListener('scroll', clamp, { passive: true })
    clamp()
    return () => source.removeEventListener('scroll', clamp)
  }, [nativeNavigation, nativeSourceRef, split, state.entries.length, transitionActive, paneScope])

  // A shared pane scope's drawer opens from the same private stack scroller (one native source
  // per pane, assigned per contact by the scope).
  useLayoutEffect(() => {
    if (!paneScope) return
    const native = nativeNavigation && !split
    paneScope.publishContent({
      source: native ? stackSourceRef.current : null,
      movable: native ? hostRef.current : null,
      atRoot: () =>
        navigator.getState().entries.length === 1 &&
        navigator[navigatorTransitionRuntime].descriptors().length === 0,
    })
    return () => paneScope.publishContent(null)
  }, [paneScope, nativeNavigation, split, navigator])

  useLayoutEffect(() => {
    if (nativeNavigation && !transitionActive && nativeSourceRef.current)
      nativeSourceRef.current.scrollLeft = nativeSourceRef.current.clientWidth * 2
  }, [
    nativeNavigation,
    nativeSourceRef,
    transitionActive,
    state.entries.length,
    split,
    sidebarHidden,
    runtime.metrics.layoutViewport.width,
  ])

  const startScrubFrameLoop = useCallback(
    (controller: InteractiveTransitionController, diagnosticState: ScrubDiagnosticState) => {
      scrubFrameLoopRef.current?.dispose()
      scrubDiagnosticStateRef.current = diagnosticState
      const loop = createInteractiveScrubFrameLoop({
        applyProgress: progress => controller.setProgress(progress),
        cancelFrame: frame => window.cancelAnimationFrame(frame),
        ...(onInteractivePopDiagnostic
          ? {
              onFrame: (metrics: ScrubFrameMetrics) =>
                onInteractivePopDiagnostic(scrubFrameDiagnostic(diagnosticState, metrics)),
            }
          : {}),
        requestFrame: callback => window.requestAnimationFrame(callback),
        resolve: (target, velocityPointsPerSecond) => {
          if (target === 'complete') {
            controller.completeInteractive(velocityPointsPerSecond)
          } else {
            controller.cancelInteractive(velocityPointsPerSecond)
          }
        },
      })
      scrubFrameLoopRef.current = loop
      return loop
    },
    [onInteractivePopDiagnostic],
  )

  useLayoutEffect(
    () => () => {
      scrubFrameLoopRef.current?.dispose()
      scrubFrameLoopRef.current = undefined
      scrubDiagnosticStateRef.current = undefined
      for (const transition of boundTransitionsRef.current) transition.release()
      boundTransitionsRef.current = []
      retainedControllersRef.current.clear()
    },
    [],
  )

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const refreshGeometry = () => {
      const bounds = host.getBoundingClientRect()
      // Native split tracks already exclude the sidebar. Non-native detail
      // screens exclude its insets too. Use that same pane for input and motion.
      const sidebarOffset =
        split && !sidebarHidden
          ? sidebarWidth + (nativeNavigation ? 0 : 2 * sidebarTokens.inset)
          : 0
      const detailBounds =
        split && nativeNavigation
          ? detailSourceRef.current?.getBoundingClientRect()
          : three
            ? host
                .querySelector<HTMLElement>(
                  ':scope > [data-satin-navigation-chrome][data-satin-pane="detail"]',
                )
                ?.getBoundingClientRect()
            : undefined
      const geometry = {
        // Right to left, the sidebar is on the right and the detail column starts at the left.
        left: detailBounds?.left ?? bounds.left + (layoutDirection === 'rtl' ? 0 : sidebarOffset),
        top: bounds.top,
        width: detailBounds?.width || bounds.width - sidebarOffset,
      }
      const previous = hostGeometryRef.current
      if (previous && (previous.width !== geometry.width || previous.left !== geometry.left)) {
        const pointerId = gestureRef.current?.pointerId
        const touch = earlyTouchArbitrationRef.current
        const controller = earlyTouchControllerRef.current ?? interactiveControllerRef.current
        const hadContact = pointerId !== undefined || (touch && touch.state !== 'rejected')
        if (hadContact) {
          // Keep the original binding through the normal cancel animation. A
          // resized binding would clear the held pose and mix native timelines.
          if (controller) retainedControllersRef.current.add(controller)
          scrubFrameLoopRef.current?.dispose()
          scrubFrameLoopRef.current = undefined
          scrubDiagnosticStateRef.current = undefined
          releaseTouchClaimRef.current?.()
          gestureRef.current = undefined
          earlyTouchArbitrationRef.current = undefined
          interactiveControllerRef.current = undefined
          earlyTouchControllerRef.current = undefined
          armPointerClickSuppression(performance.now())
          if (pointerId !== undefined) {
            cancelPointerPressForOwnedGesture(pointerId, 'navigation')
            if (host.hasPointerCapture(pointerId)) host.releasePointerCapture(pointerId)
          }
          if (controller) controller.cancelInteractive(0)
          else if (nativeNavigation && nativeSourceRef.current) {
            const source = nativeSourceRef.current
            retireNativeScrubSource(source, source.clientWidth * 2)
          }
        }
      }
      hostGeometryRef.current = geometry
      return geometry.width
    }
    let boundWidth: number | undefined
    const refreshBindings = () => {
      const width = refreshGeometry()
      const sidebarResize = !!sidebarSlide.current || sidebarSettling.current
      sidebarSettling.current = false
      // Height-only resize and the observer's initial notification must not
      // detach a live ScrollTimeline or clear an in-flight page's painted pose.
      if (width === boundWidth) return
      boundWidth = width
      // A sliding sidebar resizes the detail column every frame: a push or pop already moving
      // keeps the binding it started with, and only new transitions bind (at the width now).
      if (sidebarResize)
        for (const transition of boundTransitionsRef.current)
          retainedControllersRef.current.add(transition.controller)
      const navigationElements: TransitionNavigationElements = {
        backButtonMask: navigationBackButtonMask.current ?? undefined,
        backButtonVisual: navigationBackButtonVisual.current ?? undefined,
        backVisibleByEntry: new Map(
          paneEntries.map((entry, index) => [
            entry.key,
            backButtonVisible(
              {
                ...navigator.registry.resolve(entry.screenId)!,
                navigation: screenNavigation(
                  navigator.registry.resolve(entry.screenId)?.navigation,
                  screenChrome?.entries.get(entry.key),
                  entry.params,
                ),
              },
              index,
            ),
          ]),
        ),
        titles: navigationTitleElements,
        toolbars: new Map(
          [...host.querySelectorAll<HTMLElement>('[data-satin-entry-toolbar]')].map(toolbar => [
            toolbar.dataset.satinEntryToolbar ?? '',
            [...toolbar.children].filter(
              (slot): slot is HTMLElement =>
                slot instanceof HTMLElement &&
                slot.hasAttribute('data-satin-navigation-toolbar-slot'),
            ),
          ]),
        ),
      }
      const nextBindings = collectTransitionBindings(
        paneEntries,
        screenElements.current,
        width,
        navigationElements,
      )
      const activeControllers = new Set(nextBindings.map(transition => transition.controller))
      if (
        sidebarSlide.current &&
        boundTransitionsRef.current.length === nextBindings.length &&
        boundTransitionsRef.current.every(bound => activeControllers.has(bound.controller))
      )
        return
      for (const transition of boundTransitionsRef.current) {
        if (
          activeControllers.has(transition.controller) &&
          retainedControllersRef.current.has(transition.controller)
        )
          continue
        transition.release()
        retainedControllersRef.current.delete(transition.controller)
      }
      const bindings = nextBindings.map(transition => {
        if (!retainedControllersRef.current.has(transition.controller)) return transition
        return (
          boundTransitionsRef.current.find(bound => bound.controller === transition.controller) ??
          transition
        )
      })
      // Prepare source strips before bind starts an automatic compositor track.
      // Active bindings name popToRoot's real rear, not merely the adjacent row. A split
      // layout publishes its navigating pane too: glass over that column (its back button)
      // shows the routes moving under it.
      // Zoom supplies its window projection on the same clock as its compositor tracks.
      const zooming = bindings.some(transition =>
        decideZoomTransition(transition.controller, transition.binding),
      )
      const routes = navigationGlassRoutes(
        paneEntries.map(entry => entry.key),
        screenElements.current,
        bindings,
      )
      const glassReady = publishNavigationGlass(host, {
        active: bindings.length > 0,
        zoom: zooming,
        width,
        routes,
        top: paneEntries.at(-1)?.key ?? '',
      })
      boundTransitionsRef.current = bindings.map(transition => {
        const retained = boundTransitionsRef.current.find(bound => bound === transition)
        return (
          retained ?? {
            ...transition,
            release: transition.controller.bind!({ ...transition.binding, glassReady }),
          }
        )
      })
    }
    refreshBindings()
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(refreshBindings)
    observer?.observe(host)
    if (detailSourceRef.current) observer?.observe(detailSourceRef.current)
    window.addEventListener('orientationchange', refreshBindings)
    window.addEventListener('resize', refreshBindings)
    return () => {
      observer?.disconnect()
      window.removeEventListener('orientationchange', refreshBindings)
      window.removeEventListener('resize', refreshBindings)
    }
  }, [
    navigationTitleElements,
    navigator,
    paneEntries,
    sidebarHidden,
    sidebarMotion,
    sidebarWidth,
    split,
    three,
    nativeNavigation,
    layoutDirection,
  ])

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host || !tabActive) return
    const bind = scopedGestures
      ? (target: HTMLDivElement, context: Parameters<typeof bindTouchArbitration>[1]) =>
          bindScopedBackSwipe(target, context, paneScope?.scope)
      : bindTouchArbitration
    const arbitration = bind(host, {
      navigator,
      nativeNavigation,
      automaticPushActive,
      split,
      horizontal,
      appliedHorizontal,
      onInteractivePopDiagnostic,
      startScrubFrameLoop,
      hostGeometryRef,
      earlyTouchArbitrationRef,
      earlyTouchControllerRef,
      scrubFrameLoopRef,
      scrubDiagnosticStateRef,
      gestureRef,
      interactiveControllerRef,
      nativeSourceRef,
    })
    releaseTouchClaimRef.current = arbitration.releaseClaim
    return () => {
      releaseTouchClaimRef.current = undefined
      arbitration.dispose()
    }
  }, [
    navigator,
    onInteractivePopDiagnostic,
    startScrubFrameLoop,
    split,
    horizontal,
    appliedHorizontal,
    nativeNavigation,
    automaticPushActive,
    tabActive,
    nativeSourceRef,
    scopedGestures,
    paneScope,
  ])

  // The handlers read these refs only when pointer events arrive, never during render.
  // oxlint-disable-next-line react/refs
  const pointerHandlers = createPointerPopHandlers({
    navigator,
    tabActive,
    nativeNavigation,
    split,
    horizontal,
    appliedHorizontal,
    onInteractivePopDiagnostic,
    startScrubFrameLoop,
    hostGeometryRef,
    earlyTouchArbitrationRef,
    scrubFrameLoopRef,
    scrubDiagnosticStateRef,
    gestureRef,
    interactiveControllerRef,
  })

  const railCapacity = !tabs.height && layoutDirection !== 'rtl' ? status?.capacity : undefined
  const hostStyle = {
    ...style,
    ...(!split && nativeNavigation ? stackScrubHostStyle : {}),
    ...sidebarCssTokens,
    '--satin-status-actions-top': railCapacity ? `${STATUS_RESERVED_TOP}px` : undefined,
    '--satin-content-width': `${contentWidth}px`,
    '--satin-sidebar-width': `${sidebarWidth}px`,
    '--satin-sidebar-tabs-height': `${split && !registerSheetChrome && tabs.height ? sidebarTokens.tabReserve : 0}px`,
    '--satin-navigation-tabs-height': `${!registerSheetChrome && tabs.height ? sidebarTokens.tabReserve : 0}px`,
    '--satin-navigation-edge-shadow-width': `${NAVIGATION_EDGE_SHADOW_WIDTH_PX}px`,
  } as CSSProperties

  useLayoutEffect(() => {
    committedNavigators.add(navigator)
  }, [navigator])
  const paintedScreens = renderedScreenIndices(state.entries)
  const compositedScreens = compositedScreenIndices(state.entries)
  const renderScreen = (entry: (typeof state.entries)[number], index: number) => {
    // A restored path can contain many large lists. Keep the root, the back-swipe pair
    // and all transition endpoints ready. Deeper entries keep their saved scroll and
    // scene state until first needed. ScreenContainer consumes the key on commit, so
    // covering a mounted screen never discards its live state.
    if (
      (!split || committedNavigators.has(navigator)) &&
      index >= detailIndex &&
      !paintedScreens.has(index) &&
      navigator[navigatorRestoredMounts].has(entry.key)
    )
      return null
    const definition = navigator.registry.resolve(entry.screenId)
    if (!definition) {
      throw new Error(`Satin screen "${entry.screenId}" disappeared from its registry.`)
    }

    // Row sources belong to this pane. A sibling entering or leaving must not
    // change inherited styles throughout a retained list.
    const pushed = index > detailIndex
    const middle = three && index === 1
    const pane = !split ? 'stack' : index === 0 ? 'sidebar' : middle ? 'content' : 'detail'
    const Screen = definition.component
    return (
      <ScreenContainer
        style={
          {
            '--satin-row-swipe-touch-action': rowSwipeTouchAction(
              nativeNavigation,
              tabActive && horizontal === appliedHorizontal && pushed,
              directionalRowPanning,
            ),
            '--satin-row-compositor-touch-action': pushed ? 'pan-y' : 'auto',
          } as CSSProperties
        }
        contentFirst={horizontal === 'regular' && index > detailIndex}
        key={entry.key}
        entry={entry as RegistryScreenEntry<ScreenRegistry>}
        // Readiness gates new scrubs, never destination taps or scrolling.
        // Rear parallax and vertical scrolling have independent owners.
        interactionBlocked={
          (pickerVisible && index > 0) ||
          (split && index === 0 && sidebarMotion === 'hiding') ||
          entry.transition.phase === 'exiting' ||
          state.entries.some(
            screen =>
              screen.transition.phase === 'exiting' &&
              gestureOwnsTransition(screen.transition.controller),
          )
        }
        data-satin-pane={pane}
        data-satin-row-compositor-disabled={pushed ? 'true' : 'false'}
        isCovered={index < detailIndex ? false : isEntryCovered(state.entries, index)}
        prepareMotion={compositedScreens.has(index)}
        renderSuspended={!split && !paintedScreens.has(index)}
        navigator={navigator as NavigatorStore}
        screenRef={element => {
          if (!element) {
            screenElements.current.delete(entry.key)
            return
          }

          const motion = element.firstElementChild
          const dim = motion?.lastElementChild
          if (!(motion instanceof HTMLElement) || !(dim instanceof HTMLElement)) {
            throw new Error('Satin Navigator screen layers are incomplete.')
          }
          screenElements.current.set(entry.key, { dim, motion, screen: element })
        }}
      >
        <NavigatorContext
          value={
            (split && index === 0
              ? sidebarNavigator
              : middle
                ? contentNavigator
                : navigator) as NavigatorStore
          }
        >
          <NavigationDetailIndexContext value={detailIndex}>
            <NavigationPaneContext value={pane}>
              <SplitContext value={middle ? contentSelection : splitSelection}>
                <Screen />
              </SplitContext>
            </NavigationPaneContext>
          </NavigationDetailIndexContext>
        </NavigatorContext>
      </ScreenContainer>
    )
  }
  return (
    <NavigationSizeClassContext value={runtime.layoutClass.vertical ?? 'regular'}>
      <NavigatorContext value={navigator as NavigatorStore}>
        <SplitContext value={splitSelection}>
          <StackScrubSource enabled={!split && nativeNavigation} sourceRef={stackSourceRef}>
            <div
              {...props}
              ref={hostRef}
              data-satin-navigator-host="true"
              data-satin-status-column={status ? 'right' : undefined}
              data-satin-rail-capacity={railCapacity || undefined}
              data-satin-duo-columns={duoColumns || undefined}
              data-satin-columns={three ? '3' : undefined}
              data-satin-sidebar-overlay={overlay || undefined}
              data-satin-navigation-layout={split ? 'split' : 'stack'}
              data-satin-sidebar-hidden={split && sidebarHidden ? 'true' : undefined}
              data-satin-sidebar-motion={split ? sidebarMotion : undefined}
              data-satin-layout-direction={layoutDirection === 'rtl' ? 'rtl' : undefined}
              data-satin-regular-tabs={!registerSheetChrome && tabs.height > 0 ? 'true' : undefined}
              data-satin-source-ready={sourcePending ? 'false' : 'true'}
              data-satin-automatic-push={automaticPushInFlight ? 'true' : undefined}
              data-satin-transition-active={transitionActive ? 'true' : 'false'}
              onLostPointerCapture={pointerHandlers.onLostPointerCapture}
              onPointerCancel={pointerHandlers.onPointerCancel}
              onPointerDown={pointerHandlers.onPointerDown}
              onPointerMove={pointerHandlers.onPointerMove}
              onPointerUp={pointerHandlers.onPointerUp}
              style={hostStyle}
            >
              <ReachabilityRoute
                route={state.entries.at(-1)?.screenId ?? ''}
                goBack={
                  state.entries.length > 1
                    ? () => {
                        navigator.pop()
                      }
                    : undefined
                }
              >
                {state.entries[0] && renderScreen(state.entries[0], 0)}
                {columns === 3 && state.entries[1] && renderScreen(state.entries[1], 1)}
                <DetailScrubSource
                  direction={layoutDirection}
                  enabled={split && nativeNavigation}
                  sourceRef={detailSourceRef}
                  left={
                    three
                      ? 'var(--satin-detail-start)'
                      : sidebarMotion
                        ? `calc(${sidebarWidth}px * var(--satin-sidebar-reveal, ${sidebarHidden ? 0 : 1}))`
                        : sidebarHidden
                          ? 0
                          : sidebarWidth
                  }
                >
                  {state.entries
                    .slice(columns - 1)
                    .map((entry, index) => renderScreen(entry, index + columns - 1))}
                </DetailScrubSource>
              </ReachabilityRoute>
              {split && (
                <NavigationChrome
                  motion={chromeMotion}
                  navigator={navigator as NavigatorStore}
                  entries={state.entries.slice(0, 1)}
                  pane="sidebar"
                  onToggleSidebar={
                    columns === 3 && !three ? undefined : () => setSidebarHidden(true)
                  }
                  titleElements={new Map()}
                />
              )}
              {three && (
                <NavigationChrome
                  motion={chromeMotion}
                  navigator={navigator as NavigatorStore}
                  entries={state.entries.slice(1, 2)}
                  pane="content"
                  onToggleSidebar={sidebarHidden ? () => setSidebarHidden(false) : undefined}
                  titleElements={new Map()}
                />
              )}
              {overlay && sidebarHidden && (
                <SidebarEdge rtl={layoutDirection === 'rtl'} open={() => setSidebarHidden(false)} />
              )}
              {pickerVisible && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-satin-sidebar-dismiss=""
                  aria-label="Dismiss Sidebar"
                  onClick={() => setSidebarHidden(true)}
                />
              )}
              {split && state.entries.length === detailIndex && (
                <div data-satin-split-placeholder="true">Select an item</div>
              )}
              <NavigationChrome
                motion={chromeMotion}
                trailing={trailing}
                railCapacity={railCapacity}
                entries={paneEntries}
                pane={split ? 'detail' : 'stack'}
                tabCapsuleRow={!split && !registerSheetChrome && tabs.height > 0}
                onToggleSidebar={
                  split && !three && sidebarHidden ? () => setSidebarHidden(false) : undefined
                }
                backButtonMaskRef={navigationBackButtonMask}
                backButtonRef={navigationBackButton}
                backButtonVisualRef={navigationBackButtonVisual}
                navigator={navigator as NavigatorStore}
                titleElements={navigationTitleElements}
              />
            </div>
          </StackScrubSource>
        </SplitContext>
      </NavigatorContext>
    </NavigationSizeClassContext>
  )
}
