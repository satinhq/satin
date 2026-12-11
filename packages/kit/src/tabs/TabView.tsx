import { TabBadge } from './TabBadge.tsx'
import { TabTrailingSlot } from './TabTrailingSlot.tsx'
import {
  PadSearchPresentationContext,
  PadSearchTabContext,
} from '../search/PadSearchPresentationContext.tsx'
import { TabSidebarSurface } from './TabSidebarSurface.tsx'
import { ScrollSurface } from '../scroll/ScrollSurface.tsx'
import { TabSection, type TabSectionProps } from './TabSection.tsx'
export { TabSection, type TabSectionProps } from './TabSection.tsx'
import { orderedTabItems } from './presentation.tsx'
import { installAccessoryContactOwnership } from './accessoryContact.ts'
import { restoreCompactTabBar } from './compactBar.ts'
import { tabSidebarCollapseGlyph } from './tabSidebarGlyph.ts'
import { prepareKeyboardForNavigation } from '../keyboard/adapter.ts'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { flushSync } from 'react-dom'
import { handleTabKeyDown } from './keyboard.ts'
import { focusFromFramework } from '../focus/programmaticFocus.ts'
import { useLayoutClass, useSatinLayoutRuntime } from '../root/runtimeContext.ts'
import { readDeviceIdiom } from '../layout/deviceIdiom.ts'
import { Pressable } from '../press/Pressable.tsx'
import { SymbolImage } from '../symbols/Symbol.tsx'
import { GlassEffect } from '../public/glass.tsx'
import { GlassButton } from '../glass/GlassEffect.tsx'
import { SafeAreaInset } from '../safe-area/SafeAreaInset.tsx'
import type { SymbolName } from '../symbols/Symbol.tsx'
import {
  Children,
  isValidElement,
  memo,
  startTransition,
  useCallback,
  useContext,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from 'react'
import { tabBarChromeStyle, tabBarIdiom, tabBarLayout } from './tabBarLayout.ts'
import type { TabBarMinimizeBehavior } from './tabMinimization.ts'
import { TabBar, type TabBarItem } from '../glass/TabBar.tsx'
import { TabBarAccessoryContext, TabBarSelectionSettleContext } from '../glass/tabBarModel.ts'
import {
  TabActivityContext,
  TabRegistrationContext,
  TabSidebarContext,
  TabViewControlContext,
} from './context.ts'
import { resolveTabSelection, retainTabs } from './model.ts'

export type TabProps<Id extends string = string> = Readonly<{
  id: Id
  label: string
  icon?: ReactNode
  symbol?: SymbolName
  role?: 'search'
  badge?: number | 'dot' | null
  disabled?: boolean
  accessibilityLabel?: string
  children: ReactNode
}>

/** Declaration consumed by TabView. Each tab owns its content and navigator. */
export function Tab<Id extends string>(props: TabProps<Id>) {
  return props.children
}

export type TabViewProps<Id extends string = string> = Readonly<{
  children: ReactNode
  selection?: Id
  defaultSelection?: Id
  /** Reports tab selection requests at tap time (not commits); may be superseded before commit,
   * and in controlled mode may be called again with the same id when a starved switch is promoted. */
  onSelectionChange?: (id: Id) => void
  bottomAccessory?: ReactNode
  /** One app action beside the tabs. Mutually exclusive with a search-role tab. */
  trailingAction?: ReactNode
  /** Regular capsule glass by default. Use custom when the accessory supplies its own material. */
  bottomAccessoryMaterial?: 'glass' | 'custom'
  tabViewStyle?: 'automatic' | 'sidebarAdaptable'
  /** Whether the bottom tab bar minimizes while content scrolls. `automatic` (the default) uses
   * the platform's default: the bar stays expanded. `never` keeps it expanded too. `onScrollDown`
   * shrinks it to the selected tab after a downward scroll; tapping that tab brings the bar back.
   * The top tab bar on iPad never minimizes. */
  tabBarMinimizeBehavior?: TabBarMinimizeBehavior
}>

/** Minimum elapsed time before a starved tab transition promotes to flushSync so the tab-bar
 * spring gets smooth frames first. Never triggers without confirmed render-restart starvation. */
const TAB_TRANSITION_STARVATION_MS = 180
/** Last-resort wall-clock backstop (well above any unstarved cold tab mount) so saturated
 * urgent rendering or sparse restarts cannot hold a switch until React's ~5 s expiry. */
const TAB_TRANSITION_BACKSTOP_MS = 1000
/** A selected tab waits for its glass source at most this long: measured switches are ready in
 * 36-158 ms on the host, slower on a phone. Past it the tab presents and the source catches up. */
const TAB_SOURCE_READY_BOUND_MS = 300
/** Distinct render attempts (>= 8 ms apart) confirming React 19 urgent preemption is restarting
 * the transition rather than a single unstarved slow tab mount. */
const STARVATION_RENDER_ATTEMPTS = 4
const STARVATION_ATTEMPT_GAP_MS = 8

const RetainedTab = memo(function RetainedTab({
  active,
  presented,
  id,
  children,
  register,
  focusOnActivate,
  panelId,
  tabId,
  label,
  searchTabId,
}: {
  active: boolean
  presented: boolean
  id: string
  children: ReactNode
  focusOnActivate: boolean
  panelId: string
  tabId: string | undefined
  label: string
  searchTabId: string | null
  register: (id: string, action: () => void) => () => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = panel.current
    if (!active || !element) return
    return () => {
      // Controlled selection and unmounts also end editing before the old screen leaves.
      if (element.contains(element.ownerDocument.activeElement)) prepareKeyboardForNavigation()
    }
  }, [active])
  useLayoutEffect(() => {
    if (active)
      panel.current?.dispatchEvent(
        new CustomEvent('satin:tab-activate', {
          bubbles: true,
          detail: { focus: focusOnActivate && presented },
        }),
      )
  }, [active, presented, focusOnActivate])
  const registration = useCallback((action: () => void) => register(id, action), [id, register])
  return (
    <TabActivityContext value={active}>
      <TabRegistrationContext value={registration}>
        <div
          ref={panel}
          id={panelId}
          role="tabpanel"
          aria-label={label}
          aria-labelledby={tabId}
          data-satin-tab-panel={id}
          data-satin-tab-active={String(active)}
          data-satin-tab-presented={String(presented)}
          aria-hidden={!presented || undefined}
          inert={!presented}
        >
          <PadSearchTabContext value={searchTabId}>{children}</PadSearchTabContext>
        </div>
      </TabRegistrationContext>
    </TabActivityContext>
  )
})

/** Lazy, retained tabs. Hidden app effects remain app-owned; Satin work pauses. */
export function TabView<Id extends string = string>({
  children,
  selection,
  defaultSelection,
  onSelectionChange,
  bottomAccessory,
  trailingAction,
  bottomAccessoryMaterial = 'glass',
  tabViewStyle = 'automatic',
  tabBarMinimizeBehavior = 'automatic',
}: TabViewProps<Id>) {
  const control = useContext(TabViewControlContext)
  const externalSyncSeq = control?.externalSyncSeq ?? 0
  const onCommitSelection = control?.commitSelection as ((id: Id) => void) | undefined
  const [searchOwner, setSearchOwner] = useState<string | null>(null)
  const searchPresentation = useMemo(
    () => ({ owner: searchOwner, setOwner: setSearchOwner }),
    [searchOwner],
  )
  const layout = useLayoutClass()
  const { metrics } = useSatinLayoutRuntime()
  const canShowSidebar =
    tabViewStyle === 'sidebarAdaptable' &&
    readDeviceIdiom() === 'pad' &&
    layout.horizontal === 'regular'
  const [localExpanded, setLocalExpanded] = useState(false)
  const savedSidebar = useContext(TabSidebarContext)
  const sidebarExpanded = savedSidebar?.expanded ?? localExpanded
  const setSidebarExpanded = savedSidebar?.setExpanded ?? setLocalExpanded
  const showSidebar = canShowSidebar && sidebarExpanded
  const overlaySidebar =
    canShowSidebar && metrics.layoutViewport.width < metrics.layoutViewport.height
  // Native distinguishes initial top tabs from returning to them after dismissing
  // a portrait overlay. Keep that presentation history separate from visibility.
  const [collapsedOverlay, setCollapsedOverlay] = useState(false)
  // Expanding landscape tabs raises the title, but native preserves the list's
  // previous card origin. A scene launched already expanded has no such reserve.
  const [expandedFromTabs, setExpandedFromTabs] = useState(false)
  const didCollapseOverlay = overlaySidebar && !showSidebar && collapsedOverlay
  const changeSidebar = (expanded: boolean) => {
    setCollapsedOverlay(!expanded && overlaySidebar)
    setExpandedFromTabs(expanded && !overlaySidebar)
    setSidebarExpanded(expanded)
  }
  const declarations = useMemo(() => {
    const tabs: TabProps<Id>[] = []
    const sections: { id: string; title: string; tabs: Id[] }[] = []
    const sidebarOnly = new Set<Id>()
    const grouped = new Set<Id>()
    const ids = new Set<string>()
    function add(child: ReactNode, section?: (typeof sections)[number], only = false) {
      if (!isValidElement<TabProps<Id>>(child) || child.type !== Tab)
        throw new Error('TabView and TabSection children must be Tab declarations.')
      if (!child.props.id.trim() || ids.has(child.props.id))
        throw new Error(`Invalid or duplicate tab id: ${child.props.id}`)
      ids.add(child.props.id)
      tabs.push(child.props)
      if (only) sidebarOnly.add(child.props.id)
      if (section) {
        section.tabs.push(child.props.id)
        grouped.add(child.props.id)
      }
    }
    for (const child of Children.toArray(children)) {
      if (isValidElement<TabSectionProps>(child) && child.type === TabSection) {
        if (child.props.tabPlacement !== 'sidebarOnly')
          throw new Error('TabSection currently supports tabPlacement=sidebarOnly')
        const id = child.props.id ?? child.props.title
        if (!id.trim() || sections.some(section => section.id === id))
          throw new Error(`Invalid or duplicate TabSection id: ${id}`)
        const section = { id, title: child.props.title, tabs: [] as Id[] }
        sections.push(section)
        Children.forEach(child.props.children, tab => {
          if (tab != null) add(tab, section, child.props.tabPlacement === 'sidebarOnly')
        })
      } else add(child)
    }
    return { tabs, sections, sidebarOnly, grouped }
  }, [children])
  const { tabs, sections, sidebarOnly, grouped } = declarations
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<string>>(new Set())
  const selectableTabs = canShowSidebar ? tabs : tabs.filter(tab => !sidebarOnly.has(tab.id))
  const scopeId = useId()
  const [internal, setInternal] = useState(defaultSelection)
  const requested = resolveTabSelection(
    selectableTabs,
    selection === undefined ? internal : selection,
  )
  const [presented, setPresented] = useState(requested)
  const selected = resolveTabSelection(selectableTabs, presented)
  type PendingTabSwitch = {
    id: Id
    startedAt: number
    lastRenderAt: number
    attempts: number
    promoted: boolean
    starvationTimer?: ReturnType<typeof setTimeout>
    backstopTimer?: ReturnType<typeof setTimeout>
  }
  // Used solely for object-identity (===) matching against pendingRef.current; its mutable
  // starvation/timer fields are never read by JSX output.
  const [settledRecord, setSettledRecord] = useState<PendingTabSwitch | null>(null)
  const previousRequested = useRef(requested)
  const previousSettledRecord = useRef<PendingTabSwitch | null>(null)
  const previousExternalSync = useRef(externalSyncSeq)
  const pendingRef = useRef<PendingTabSwitch | null>(null)
  const forcedSettledRef = useRef<PendingTabSwitch | null>(null)
  const lastRequested = () => pendingRef.current?.id ?? requested

  const clearPending = () => {
    const current = pendingRef.current
    if (!current) return
    clearTimeout(current.starvationTimer)
    clearTimeout(current.backstopTimer)
    pendingRef.current = null
  }

  const forceCommitPending = (record: PendingTabSwitch) => {
    if (pendingRef.current !== record) return
    forcedSettledRef.current = record
    clearPending()
    flushSync(() => {
      setSettledRecord(record)
      if (selection === undefined) setInternal(record.id)
      else (onCommitSelection ?? onSelectionChange)?.(record.id)
    })
  }

  // Detect confirmed React 19 transition starvation without an urgent tap render:
  // select() sets settledRecord inside startTransition, so urgent renders see the previous
  // settledRecord while transition-priority attempts see settledRecord === pending. An unstarved
  // slow tab renders TabView once (attempts === 1) while time-slicing children; 60 Hz urgent
  // updates discard the WIP tree and re-enter TabView repeatedly.
  const pending = pendingRef.current
  if (pending && settledRecord === pending) {
    const now = performance.now()
    if (pending.attempts === 0 || now - pending.lastRenderAt >= STARVATION_ATTEMPT_GAP_MS) {
      pending.attempts++
      pending.lastRenderAt = now
    }
    if (
      !pending.promoted &&
      pending.attempts >= STARVATION_RENDER_ATTEMPTS &&
      now - pending.startedAt >= TAB_TRANSITION_STARVATION_MS
    ) {
      pending.promoted = true
      clearTimeout(pending.starvationTimer)
      pending.starvationTimer = setTimeout(() => {
        pending.starvationTimer = undefined
        forceCommitPending(pending)
      }, 0)
    }
  }

  // Clear pending state when the newest transition commits (settledRecord === pendingRef.current),
  // an external scene sync arrives, or a controlled parent changes selection outside our transition
  // (requested changed while settledRecord did not advance). Note: in uncontrolled mode an urgent
  // change to selectableTabs (e.g. sidebar flip or tab disabled/removed) also satisfies
  // requestedChanged && !settledAdvanced and clears starvation/backstop timers while setInternal
  // still commits; an urgent controlled parent re-asserting the current selection is invisible
  // because requested does not change.
  const [selectionSettleSeq, setSelectionSettleSeq] = useState(0)
  const selectionSettle = useMemo(
    () => ({ managed: true, seq: selectionSettleSeq }),
    [selectionSettleSeq],
  )
  useLayoutEffect(() => {
    const requestedChanged = previousRequested.current !== requested
    const settledAdvanced = previousSettledRecord.current !== settledRecord
    const externalSynced = previousExternalSync.current !== externalSyncSeq
    previousRequested.current = requested
    previousSettledRecord.current = settledRecord
    previousExternalSync.current = externalSyncSeq

    const newestSettled = pendingRef.current !== null && settledRecord === pendingRef.current
    const forcedSettled =
      forcedSettledRef.current !== null && settledRecord === forcedSettledRef.current
    if (forcedSettled) forcedSettledRef.current = null
    const externalChange = externalSynced || (requestedChanged && !settledAdvanced)
    // A controlled parent refused the switch (`requested` still equals `selected`): tell the glass
    // to clear the pressed ink and return the lens. A forced commit (backstop or starvation
    // promotion) clears pending before it renders, so it is recognised by its own record. A
    // redirect to a third tab (`requested !== selected`) sends nothing; the lens moves straight
    // there once that tab is presented.
    if (
      (newestSettled || forcedSettled) &&
      settledRecord &&
      requested === selected &&
      requested !== settledRecord.id
    ) {
      setSelectionSettleSeq(seq => seq + 1)
    }
    if (newestSettled || externalChange) clearPending()
  }, [requested, settledRecord, externalSyncSeq, selected])
  useLayoutEffect(() => () => clearPending(), [])
  const [initialSelection] = useState(selected)
  const [visited, setVisited] = useState<readonly Id[]>([])
  const mounted = retainTabs(visited, tabs, requested)
  if (mounted !== visited) setVisited(mounted)
  const container = useRef<HTMLDivElement>(null)
  const glass = useContext(MaterialEffectContext)
  // Images own their pending placeholders. Tab visibility waits only for the
  // destination glass source, never for artwork decode or ContentAdmission.
  useLayoutEffect(() => {
    if (requested === selected) return
    const panel = [
      ...(container.current?.querySelectorAll<HTMLElement>('[data-satin-tab-panel]') ?? []),
    ].find(element => element.dataset.satinTabPanel === requested)
    if (!panel) return
    if (!glass?.preparingSources) {
      setPresented(requested)
      return
    }
    // Measure the incoming panel while the outgoing page remains painted. Only the
    // renderer's complete source/region transaction may expose the incoming page.
    const admit = (event: Event) => {
      if (event.target === panel) flushSync(() => setPresented(requested))
    }
    panel.addEventListener('satin:tab-source-ready', admit)
    const bound = setTimeout(
      () => flushSync(() => setPresented(requested)),
      TAB_SOURCE_READY_BOUND_MS,
    )
    return () => {
      clearTimeout(bound)
      panel.removeEventListener('satin:tab-source-ready', admit)
    }
  }, [requested, selected, glass?.preparingSources])
  const actions = useRef(new Map<string, () => void>())
  const register = useCallback((id: string, action: () => void) => {
    if (actions.current.has(id)) throw new Error('A Tab supports one primary NavigatorHost.')
    actions.current.set(id, action)
    return () => {
      if (actions.current.get(id) === action) actions.current.delete(id)
    }
  }, [])
  const items: readonly TabBarItem[] = useMemo(
    () =>
      tabs.map(({ children: _children, ...item }) => ({
        ...item,
        panelId: `${scopeId}-panel-${encodeURIComponent(item.id)}`,
        tabId: `${scopeId}-tab-${encodeURIComponent(item.id)}`,
      })),
    [tabs, scopeId],
  )
  const sidebarItems = useMemo(() => orderedTabItems(items, 'sidebar'), [items])
  // Native keeps the most recently selected sidebar-only destination beside the
  // primary tabs, including after returning to a primary destination.
  const [lastSidebarTab, setLastSidebarTab] = useState<Id>()
  const promotedSidebarTab =
    selected !== undefined && sidebarOnly.has(selected)
      ? selected
      : lastSidebarTab !== undefined && sidebarOnly.has(lastSidebarTab)
        ? lastSidebarTab
        : undefined
  if (canShowSidebar && promotedSidebarTab !== lastSidebarTab) setLastSidebarTab(promotedSidebarTab)
  const barItems = useMemo(
    () =>
      items.filter(
        item =>
          !sidebarOnly.has(item.id as Id) || (canShowSidebar && item.id === promotedSidebarTab),
      ),
    [items, sidebarOnly, canShowSidebar, promotedSidebarTab],
  )
  const bottomChrome = useRef<HTMLDivElement>(null)
  const accessoryContact = useCallback(
    (element: HTMLDivElement | null) =>
      element ? installAccessoryContactOwnership(element) : undefined,
    [],
  )
  const searchTab = tabs.find(tab => tab.role === 'search')
  const hasTrailingAction = trailingAction != null && trailingAction !== false
  if (hasTrailingAction && searchTab) {
    throw new Error('TabView accepts either trailingAction or a Tab with role="search", not both.')
  }
  function select(id: string) {
    const target = tabs.find(tab => tab.id === id && !tab.disabled)
    if (!target) return
    if (id === selected && lastRequested() === selected) {
      actions.current.get(id)?.()
      return
    }
    if (pendingRef.current?.id === target.id) return
    clearPending()
    const record: PendingTabSwitch = {
      id: target.id,
      startedAt: performance.now(),
      lastRenderAt: 0,
      attempts: 0,
      promoted: false,
    }
    pendingRef.current = record
    prepareKeyboardForNavigation()
    // Time-slice mounting/activating the incoming tab with zero urgent tap render so pointerup
    // returns immediately and the tab bar's spring thumb holds 60 fps independent of tab cost.
    startTransition(() => {
      setSettledRecord(record)
      if (selection === undefined) setInternal(target.id)
      onSelectionChange?.(target.id)
    })
    // Last-resort backstop: if saturated urgent work or sparse restarts prevent the render-restart
    // detector from reaching its threshold, commit after 1 s instead of React's ~5 s expiry.
    record.backstopTimer = setTimeout(() => {
      record.backstopTimer = undefined
      if (pendingRef.current === record) record.promoted = true
      forceCommitPending(record)
    }, TAB_TRANSITION_BACKSTOP_MS)
  }
  // Keep TabBar props referentially stable across unrelated TabView re-renders (presentation
  // still re-registers when selected changes). Assign in a layout effect so an interrupted
  // transition render never publishes an uncommitted closure.
  const selectRef = useRef(select)
  useLayoutEffect(() => {
    selectRef.current = select
  })
  const stableSelect = useCallback((id: string) => selectRef.current(id), [])
  const sidebarRow = (item: TabBarItem) => (
    <Pressable
      key={item.id}
      role="tab"
      id={`${item.tabId}-sidebar`}
      aria-controls={item.panelId}
      aria-label={item.accessibilityLabel}
      aria-selected={item.id === selected}
      tabIndex={item.id === selected ? 0 : -1}
      disabled={item.disabled}
      onPress={() => {
        const button = document.getElementById(`${item.tabId}-sidebar`)
        if (button) focusFromFramework(button, { preventScroll: true })
        select(item.id)
        if (overlaySidebar) changeSidebar(false)
      }}
    >
      {item.role === 'search' ? (
        <SymbolImage name="magnifyingglass" />
      ) : item.symbol ? (
        <SymbolImage name={item.symbol} />
      ) : (
        item.icon
      )}
      <span>{item.label}</span>
      <TabBadge value={item.badge} />
    </Pressable>
  )
  return (
    <PadSearchPresentationContext value={searchPresentation}>
      <div
        ref={container}
        data-satin-tab-view="true"
        data-satin-tab-sidebar-expanded={showSidebar || undefined}
        data-satin-tab-sidebar-overlay={overlaySidebar || undefined}
        data-satin-tab-sidebar-collapsed-overlay={didCollapseOverlay || undefined}
        data-satin-tab-sidebar-expanded-from-tabs={
          (showSidebar && !overlaySidebar && expandedFromTabs) || undefined
        }
        style={
          didCollapseOverlay
            ? ({
                '--satin-tab-sidebar-return-inset': `${metrics.physicalInsets.top}px`,
              } as CSSProperties)
            : undefined
        }
      >
        {showSidebar && (
          <TabSidebarSurface overlay={overlaySidebar} onDismiss={() => changeSidebar(false)}>
            <div data-satin-tab-sidebar-toggle-host="true">
              <GlassButton
                data-satin-tab-sidebar-hide="true"
                iconOnly
                aria-label="Hide Tab Sidebar"
                onPress={() => changeSidebar(false)}
              >
                <SymbolImage
                  name="tab-sidebar-collapse"
                  glyph={tabSidebarCollapseGlyph}
                  width={25.3}
                  height={25.3}
                />
              </GlassButton>
            </div>
            <ScrollSurface
              id={`${scopeId}-sidebar-scroll`}
              primary={false}
              role="tablist"
              aria-orientation="vertical"
              onKeyDown={handleTabKeyDown}
            >
              {sidebarItems
                .filter(item => item.role === 'search' || !grouped.has(item.id as Id))
                .map(sidebarRow)}
              {sections.map(section => {
                const expanded = !collapsedSections.has(section.id)
                const groupId = `${scopeId}-section-${encodeURIComponent(section.id)}`
                return (
                  <div key={section.id} data-satin-tab-section="true">
                    <Pressable
                      aria-label={section.title}
                      aria-expanded={expanded}
                      aria-controls={groupId}
                      data-satin-tab-section-header="true"
                      onPress={() =>
                        setCollapsedSections(previous => {
                          const next = new Set(previous)
                          if (expanded) next.add(section.id)
                          else next.delete(section.id)
                          return next
                        })
                      }
                    >
                      <span>{section.title}</span>
                      <SymbolImage name={expanded ? 'chevron.down' : 'chevron.right'} />
                    </Pressable>
                    <div id={groupId} role="group" aria-label={section.title} hidden={!expanded}>
                      {sidebarItems
                        .filter(
                          item => item.role !== 'search' && section.tabs.includes(item.id as Id),
                        )
                        .map(sidebarRow)}
                    </div>
                  </div>
                )
              })}
            </ScrollSurface>
          </TabSidebarSurface>
        )}
        <SafeAreaInset
          inert={showSidebar && overlaySidebar}
          edge="bottom"
          spacing={0}
          content={
            <div
              ref={bottomChrome}
              data-satin-tab-bottom-chrome={readDeviceIdiom() === 'phone' ? 'phone' : 'pad'}
              data-satin-tab-has-action={hasTrailingAction || undefined}
              // On a phone the chrome is always the full-width bar (`tabBarLayout`), even when
              // the resting bar hugs its items: the minimized circles, the Search target and the
              // accessory are placed from it, as the glass places them.
              style={
                readDeviceIdiom() === 'phone' || hasTrailingAction
                  ? (tabBarChromeStyle(
                      tabBarLayout({
                        layoutWidth: metrics.layoutViewport.width,
                        layoutHeight: metrics.layoutViewport.height,
                        insets: metrics.insets,
                        idiom: tabBarIdiom(),
                        trailingMember: hasTrailingAction || searchTab !== undefined,
                      }),
                      metrics.layoutViewport.width,
                    ) as CSSProperties)
                  : undefined
              }
            >
              {bottomAccessory != null && (
                <div
                  ref={accessoryContact}
                  data-satin-tab-bottom-accessory="true"
                  // Native iPad: 24 pt edge margins, 48 pt minimum row. In portrait
                  // only this floating chrome clears the 280 pt modal sidebar;
                  // landscape's parent already owns the native sidebar column.
                  style={
                    readDeviceIdiom() === 'pad'
                      ? {
                          marginLeft: showSidebar && overlaySidebar ? 304 : 24,
                          marginRight: 24,
                          // The installed iPad can report a 25 pt system inset.
                          // Compensate it fully to retain the native 24 pt edge gap.
                          marginBottom: 24 - metrics.physicalInsets.bottom,
                          minHeight: 48,
                        }
                      : undefined
                  }
                >
                  <div data-satin-accessory-clip="true">
                    <div data-satin-accessory-content="true">
                      {bottomAccessoryMaterial === 'custom' ? (
                        bottomAccessory
                      ) : (
                        <GlassEffect style={{ width: '100%', height: '100%' }}>
                          {bottomAccessory}
                        </GlassEffect>
                      )}
                    </div>
                  </div>
                </div>
              )}
              {selected !== undefined && (!showSidebar || overlaySidebar) && (
                <TabBarSelectionSettleContext value={selectionSettle}>
                  <TabBarAccessoryContext value={bottomAccessory != null}>
                    <TabBar
                      inert={showSidebar && overlaySidebar}
                      aria-hidden={(showSidebar && overlaySidebar) || undefined}
                      style={showSidebar && overlaySidebar ? { visibility: 'hidden' } : undefined}
                      items={barItems}
                      selected={selected}
                      onSelect={stableSelect}
                      onShowSidebar={canShowSidebar ? () => changeSidebar(true) : undefined}
                      trailingAction={trailingAction}
                      minimizeBehavior={tabBarMinimizeBehavior}
                    />
                  </TabBarAccessoryContext>
                </TabBarSelectionSettleContext>
              )}
              {searchTab && (
                // The minimized tab bar draws this circle and its magnifier as its own trailing
                // member (glass/webgpu/minimize.ts), so the parting and the merge are one glass
                // field. This is only the circle's control, like the leading shortcut's.
                <TabTrailingSlot kind="compact-search">
                  <button
                    type="button"
                    aria-label={searchTab.accessibilityLabel ?? searchTab.label}
                    disabled={searchTab.disabled}
                    onClick={() => {
                      restoreCompactTabBar(bottomChrome.current)
                      // A selected Search shortcut reforms the bar without reselecting its stack.
                      if (selected !== searchTab.id || lastRequested() !== searchTab.id)
                        select(searchTab.id)
                    }}
                  />
                </TabTrailingSlot>
              )}
            </div>
          }
        >
          {tabs.map((tab, index) => (
            <RetainedTab
              panelId={items[index]!.panelId!}
              tabId={
                showSidebar
                  ? `${items[index]!.tabId}-sidebar`
                  : barItems.some(item => item.id === tab.id)
                    ? items[index]!.tabId
                    : undefined
              }
              label={tab.label}
              focusOnActivate={tab.id !== initialSelection}
              key={tab.id}
              id={tab.id}
              active={tab.id === requested}
              presented={tab.id === selected}
              searchTabId={tab.role === 'search' && tab.id === selected ? tab.id : null}
              register={register}
            >
              {mounted.includes(tab.id) ? tab.children : null}
            </RetainedTab>
          ))}
        </SafeAreaInset>
      </div>
    </PadSearchPresentationContext>
  )
}
