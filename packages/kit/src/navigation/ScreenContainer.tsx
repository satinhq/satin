import { ExpandedNavigationTitle } from './NavigationTitleSlots.tsx'
import { ContentAdmission } from '../image/ContentAdmission.tsx'
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type Ref,
} from 'react'
import { hasRestoredFlag } from '../restoration/scene.ts'
import { markProgrammaticScroll } from '../scroll/nativeScroll.ts'
import { RestoredScreenMountContext } from '../public/presentationContext.ts'
import { hasFocusedTab, navigatorFocusRuntime } from '../focus/navigationFocus.ts'
import { recordMotionPreparation } from '../motionProbe.ts'
import { useScreenNavigation, useScreenChrome, ScreenChromeContext } from '../public/chrome.tsx'
import { createScrollSurfaceRegistry } from '../scroll/registry.ts'
import { usePrimaryScrollIndicator } from '../scroll/PrimaryScrollIndicator.tsx'
import { TabActivityContext } from '../tabs/context.ts'
import { ScreenContext, SystemScrollRegistryContext } from './navigationContext.tsx'
import { DismissContext } from '../presentation/dismiss.tsx'
import { EditModeScope } from '../list-form/editing.tsx'
import type { ScreenRegistry } from './registry.ts'
import { shouldRestoreOnUncover } from './stack.ts'
import {
  navigatorRestoredMounts,
  navigatorScrollRuntime,
  type NavigatorStore,
  type RegistryScreenEntry,
} from './store.ts'
import { TransitionEdge } from './TransitionEdge.tsx'
import { transitionParticipants } from './transitionBindings.ts'

/** Painted ownership follows the same primary/rear groups as transition
 * bindings, not a contiguous stack floor. In particular, popToRoot must not
 * reveal every intermediate retained screen. Root remains warm by contract. */
export function renderedScreenIndices(
  entries: readonly { transition: { phase: string; controller?: unknown } }[],
) {
  const painted = new Set<number>()
  if (!entries.length) return painted
  painted.add(0)
  painted.add(entries.length - 1)
  const participants = transitionParticipants(entries)
  if (!participants.length && entries.length > 1) painted.add(entries.length - 2)
  for (const { primaryIndex, secondaryIndex } of participants) {
    painted.add(primaryIndex)
    painted.add(secondaryIndex)
  }
  return painted
}

/** Only the next back-swipe pair stays composited at rest. Active transitions may reach deeper. */
export function compositedScreenIndices(
  entries: readonly { transition: { phase: string; controller?: unknown } }[],
) {
  const composited = new Set<number>()
  if (!entries.length) return composited
  composited.add(entries.length - 1)
  if (entries.length > 1) composited.add(entries.length - 2)
  for (const { primaryIndex, secondaryIndex } of transitionParticipants(entries)) {
    composited.add(primaryIndex)
    composited.add(secondaryIndex)
  }
  return composited
}

export type ScreenContainerProps = HTMLAttributes<HTMLDivElement> &
  Readonly<{
    entry: RegistryScreenEntry<ScreenRegistry>
    interactionBlocked?: boolean
    contentFirst?: boolean
    isCovered: boolean
    navigator: NavigatorStore
    /** Covered by two or more screens: keep state and layout, stop painting. */
    renderSuspended?: boolean
    prepareMotion?: boolean
    screenRef?: Ref<HTMLDivElement>
  }>

// After the first host commit the unconsumed restored keys belong to
// deferred screens, even if the window has since changed size.
export const committedNavigators = new WeakSet<object>()

export function ScreenContainer({
  children,
  entry,
  interactionBlocked = false,
  contentFirst = false,
  isCovered,
  navigator,
  renderSuspended = false,
  prepareMotion = false,
  screenRef,
  ...props
}: ScreenContainerProps) {
  const [restoredEntry] = useState(() => navigator[navigatorRestoredMounts].has(entry.key))
  const firstUncover = useRef<'pending' | 'prepared' | undefined>(
    restoredEntry && isCovered ? 'pending' : undefined,
  )
  const [restoring, setRestoring] = useState(() => {
    if (!restoredEntry) return false
    // A rear screen cannot present over the visible destination on first mount,
    // even if its binding came from a saved ID or an external store.
    if (isCovered || !committedNavigators.has(navigator)) return true
    // A notification can activate this entry and request a presentation together.
    // Only a saved true on this entry is evidence of a stale binding.
    const restoration = navigator.restoration
    return !!restoration && hasRestoredFlag(restoration.scene, restoration.key, entry.key)
  })
  useLayoutEffect(() => {
    navigator[navigatorRestoredMounts].delete(entry.key)
    setRestoring(false)
  }, [navigator, entry.key])
  const tabActive = useContext(TabActivityContext)
  const scrollRegistry = useMemo(
    () => createScrollSurfaceRegistry({ screenKey: entry.key }),
    [entry.key],
  )
  const hasPrimaryScroll = useSyncExternalStore(
    scrollRegistry.subscribe,
    () => Boolean(scrollRegistry.getPrimary()),
    () => false,
  )
  const focusScope = useRef<HTMLDivElement>(null)
  const definition = navigator.registry.resolve(entry.screenId)
  const chrome = useScreenChrome()
  const chromeStore = useContext(ScreenChromeContext)
  const screenNavigation = useScreenNavigation()
  const entryIndex = navigator
    .getState()
    .entries.findIndex(candidate => candidate.key === entry.key)
  const navigation = screenNavigation(
    definition?.navigation,
    chrome?.get(entry.key),
    entry.params,
    entryIndex,
  )
  const routeTitle = navigation?.title
  const title =
    typeof routeTitle === 'function' ? routeTitle(entry.params) : (routeTitle ?? entry.screenId)
  const wasTabActive = useRef(tabActive)
  useLayoutEffect(() => {
    const element = focusScope.current
    if (!element) return
    const runtime = navigator[navigatorFocusRuntime]
    const unbind = runtime.bind(entry.key, {
      element,
      title,
      contentFirst,
      chromeExpected: !!navigation && navigation.display !== 'none',
    })
    const capture = () => runtime.capture([entry.key])
    const panel = element.closest('[data-satin-tab-panel]')
    const activate = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.focus === false) return
      if (hasFocusedTab(element.ownerDocument)) return
      if (element.dataset.satinCovered === 'true') return
      runtime.request(entry.key, 'dismiss')
      runtime.flush(navigator.getState(), entry.key, true)
    }
    element.addEventListener('focusin', capture)
    panel?.addEventListener('satin:tab-activate', activate)
    return () => {
      unbind()
      element.removeEventListener('focusin', capture)
      panel?.removeEventListener('satin:tab-activate', activate)
    }
  }, [entry.key, navigator, title, contentFirst, navigation?.display])
  useLayoutEffect(() => {
    if (!wasTabActive.current && tabActive && !isCovered && !hasFocusedTab(document))
      navigator[navigatorFocusRuntime].request(entry.key, 'dismiss')
    wasTabActive.current = tabActive
    navigator[navigatorFocusRuntime].flush(
      navigator.getState(),
      entry.key,
      tabActive && !isCovered && !interactionBlocked,
    )
  })
  const previousCovered = useRef<boolean | undefined>(undefined)
  const previousSuspended = useRef(renderSuspended)
  useLayoutEffect(() => {
    if (previousSuspended.current !== renderSuspended)
      recordMotionPreparation(() => ({
        kind: renderSuspended ? 'screen-render-suspended' : 'screen-render-resumed',
        at: performance.now(),
        key: entry.key,
        phase: entry.transition.phase,
        covered: isCovered,
      }))
    previousSuspended.current = renderSuspended
  }, [entry.key, entry.transition.phase, isCovered, renderSuspended])
  const screen = useMemo(
    () => ({
      key: entry.key,
      lifecycle: {
        isCovered: isCovered || !tabActive,
        phase: entry.transition.phase,
      },
      params: entry.params,
      scrollRegistry,
    }),
    [entry.key, entry.params, entry.transition.phase, isCovered, scrollRegistry, tabActive],
  )

  useLayoutEffect(
    () => navigator[navigatorScrollRuntime].bind(entry.key, scrollRegistry),
    [entry.key, navigator, scrollRegistry],
  )

  // Without a primary scroll view, content is laid out in the safe area below the bar, as a
  // VStack is (styles.css). The attribute follows the registry in the same frame.
  // The primary's vertical scroll indicator is drawn in the screen frame (scroll/scrollIndicator.ts).
  const motionLayer = useRef<HTMLDivElement>(null)
  const scrollIndicator = usePrimaryScrollIndicator(
    motionLayer,
    scrollRegistry,
    'screen',
    !isCovered && tabActive,
  )
  const display =
    navigation?.visibility === 'hidden'
      ? 'none'
      : navigation
        ? (navigation.display ?? 'inline')
        : 'none'

  useLayoutEffect(() => {
    scrollRegistry.setUncovered(!isCovered)
    return () => scrollRegistry.setUncovered(false)
  }, [isCovered, scrollRegistry])

  const entries = navigator.getState().entries
  const index = entries.findIndex(candidate => candidate.key === entry.key)
  const transitioning = transitionParticipants(entries).some(
    pair => pair.primaryIndex === index || pair.secondaryIndex === index,
  )

  useLayoutEffect(() => {
    // A restored root can mount long before it joins the motion pair. Prepare
    // its pixels once, even when popToRoot starts the transition in this commit.
    if (firstUncover.current === 'pending' && prepareMotion && entry.scrollSnapshot) {
      firstUncover.current = 'prepared'
      for (const [id, offset] of entry.scrollSnapshot) {
        if (!offset.atEnd && offset.x === 0 && offset.y === 0) continue
        const surface = scrollRegistry.get(id)
        if (!surface || surface.ownsScroll?.()) continue
        const { element } = surface
        const maxY = (element.scrollHeight ?? 0) - (element.clientHeight ?? 0)
        const maxX = Math.max(0, (element.scrollWidth ?? 0) - (element.clientWidth ?? 0))
        const top = offset.atEnd ? maxY : offset.y
        if (top < 0 || top > maxY || offset.x > maxX) continue
        if (element.scrollTop === top && element.scrollLeft === offset.x) continue
        markProgrammaticScroll(element)
        element.scrollTo({ behavior: 'auto', left: offset.x, top })
      }
    }
    // A pop clears isCovered as soon as it starts. Anchor writes are blocked
    // during that transition. Keep the first uncover pending until it commits,
    // so a cancelled swipe cannot consume it.
    if (firstUncover.current && !isCovered) {
      if (transitioning) return
      firstUncover.current = undefined
    }
    const wasCovered = previousCovered.current
    previousCovered.current = isCovered
    if (
      !shouldRestoreOnUncover(wasCovered, isCovered) &&
      !(wasCovered === undefined && entry.scrollSnapshot)
    )
      return

    if (entry.scrollSnapshot) {
      scrollRegistry.restore(entry.scrollSnapshot, {
        warnOnMismatch: import.meta.env.DEV,
      })
    } else {
      scrollRegistry.reset()
    }
  }, [entry.scrollSnapshot, isCovered, prepareMotion, scrollRegistry, transitioning])

  // A pushed screen's dismissal pops it; a root screen's belongs to whatever presents its stack.
  const outerDismiss = useContext(DismissContext)
  const dismiss = () => {
    const entries = navigator.getState().entries
    const index = entries.findIndex(candidate => candidate.key === entry.key)
    if (index > 0 && index === entries.length - 1) navigator.pop()
    else if (index === 0) outerDismiss?.()
  }
  return (
    <ScreenContext value={screen}>
      <EditModeScope>
        <DismissContext value={dismiss}>
          <div
            {...props}
            ref={element => {
              focusScope.current = element
              if (typeof screenRef === 'function') screenRef(element)
              else if (screenRef) screenRef.current = element
            }}
            aria-hidden={isCovered || undefined}
            data-satin-covered={isCovered ? 'true' : 'false'}
            data-satin-interaction-blocked={interactionBlocked ? 'true' : 'false'}
            data-satin-presentation={entry.presentation}
            data-satin-motion-prepared={prepareMotion ? 'true' : undefined}
            data-satin-render-suspended={renderSuspended ? 'true' : undefined}
            data-satin-screen={entry.screenId}
            data-satin-screen-key={entry.key}
            data-satin-screen-container="true"
            style={{
              ...props.style,
              ['--satin-inline-title-content-height' as string]: `${display === 'none' ? 0 : (chromeStore?.inlineTitleHeights.get(entry.key) ?? 0)}px`,
            }}
            data-satin-transition={entry.transition.phase}
            inert={isCovered || interactionBlocked}
          >
            <div
              ref={motionLayer}
              data-satin-navigation-motion-layer="true"
              data-satin-screen-title-display={display}
            >
              {display === 'large' && !hasPrimaryScroll && (
                <ExpandedNavigationTitle
                  entryKey={entry.key}
                  title={title}
                  subtitle={navigation?.subtitle}
                  stationary
                />
              )}
              {transitioning &&
                (navigation?.display !== 'none' || navigation.visibility === 'hidden') && (
                  <TransitionEdge barHidden={navigation?.visibility === 'hidden'} />
                )}
              <SystemScrollRegistryContext value={undefined}>
                <RestoredScreenMountContext value={restoring}>
                  <ContentAdmission>{children}</ContentAdmission>
                </RestoredScreenMountContext>
              </SystemScrollRegistryContext>
              {scrollIndicator}
              <span
                aria-hidden="true"
                data-satin-navigation-dim="true"
                style={{ willChange: transitioning ? 'opacity' : undefined }}
              />
            </div>
          </div>
        </DismissContext>
      </EditModeScope>
    </ScreenContext>
  )
}
