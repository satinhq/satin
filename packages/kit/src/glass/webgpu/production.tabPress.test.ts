// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { ProductionGlassRuntime } from './production.ts'

type TabRuntime = {
  tabPointerDown: ProductionGlassRuntime['tabPointerDown']
  tabPointerMove: ProductionGlassRuntime['tabPointerMove']
  tabPointerUp: ProductionGlassRuntime['tabPointerUp']
  setTabSelection: ProductionGlassRuntime['setTabSelection']
  handleTabLensLifted: (lifted: boolean) => void
  teardown: (preserveTabBar?: boolean) => void
  minimizeDom?: { inkTransformed: boolean; active?: boolean; update: () => void }
  specs?: Map<string, { shape?: { first?: { halfWidth: number }; members?: unknown[] } }>
}

function makeRuntime(
  selected = 0,
  dockHeight = 62,
  options?: { managedTransitions?: boolean; disabledIndices?: number[]; phoneBar?: boolean },
) {
  if (!('fonts' in document) || !document.fonts) {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { addEventListener() {}, removeEventListener() {} },
    })
  }
  const dock = document.createElement('div')
  for (let i = 0; i < 4; i++) {
    const btn = document.createElement('button')
    btn.dataset.tabIndex = String(i)
    if (options?.disabledIndices?.includes(i)) btn.disabled = true
    dock.append(btn)
  }
  const scroller = document.createElement('div')
  document.body.append(dock, scroller)
  const sent: unknown[] = []
  const activatedEvents: number[] = []
  const selectedEvents: number[] = []
  const runtime = Object.create(ProductionGlassRuntime.prototype) as TabRuntime
  Object.assign(runtime, {
    pointer: false,
    navigationActive: false,
    pointerX: 0,
    pointerY: undefined,
    pointerStart: 0,
    pointerIndex: 0,
    domSelectedTabIndex: selected,
    tabLensLifted: false,
    pendingTabCommitIndex: undefined,
    pendingTabTransitionManaged: false,
    lastScrollAt: 0,
    resumeFrame: 0,
    revision: 0,
    navigationRevision: 0,
    coverageWaiters: [],
    scrollScopes: [],
    pinnedTops: new Map(),
    pinnedOrphans: new Set(),
    photoRecovery: { dispose() {} },
    appRegions: { unbind() {} },
    minimize: { compact: false, behavior: 'never', unbind() {} },
    fire: (msg: unknown) => sent.push(msg),
    options: {
      consumerMode: options?.managedTransitions !== undefined,
      geometry: {
        dockWidth: 348,
        dockHeight,
        tabBarSelectedIndex: selected,
        tabBarCentres: [49.5, 132.5, 215.5, 298.5],
        ...(options?.phoneBar ? { tabBarPillWidth: 92, tabBarPillHeight: 53.5, tabBarPhone: true } : {}),
      },
      elements: { chrome: { dock }, scroller },
      onTabActivated: (index: number) => {
        activatedEvents.push(index)
        return options?.managedTransitions ? true : false
      },
      onTabSelected: (index: number) => selectedEvents.push(index),
    },
  })
  return { runtime, dock, sent, activatedEvents, selectedEvents }
}

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
})

it('turns data-satin-tab-pressing on only once the lens lifts and keeps it through a slow TabView transition without timers', () => {
  vi.useFakeTimers()
  const { runtime, dock, activatedEvents } = makeRuntime(2, 62, { managedTransitions: true })

  // Pointerdown alone must NOT neutralize the resting selected tab before the lens rises.
  expect(runtime.tabPointerDown(215.5, 2, 31)).toBe(true)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
  expect(dock.dataset.satinTabHeld).toBe('true')

  // Once the renderer reports the lifted lens is visible, DOM ink turns neutral.
  runtime.handleTabLensLifted(true)
  expect(dock.dataset.satinTabPressing).toBe('true')

  // Drag to tab 1 and lift; React has NOT committed tab 1 yet (slow transition).
  runtime.tabPointerMove(132.5, 31)
  runtime.tabPointerUp(false)
  expect(activatedEvents).toEqual([1])
  expect(dock.dataset.satinTabHeld).toBeUndefined()
  expect(dock.dataset.satinTabPressing).toBe('true')
  // No timers scheduled for clearing neutral ink.
  expect(vi.getTimerCount()).toBe(0)

  // Even after the lens finishes settling and 500 ms pass, neutral ink stays on until commit
  // so the previously selected tab (2) never flashes tinted again.
  runtime.handleTabLensLifted(false)
  vi.advanceTimersByTime(500)
  expect(dock.dataset.satinTabPressing).toBe('true')

  // Once React commits tab 1 via setTabSelection(1), neutral ink clears immediately.
  runtime.setTabSelection(1)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('keeps data-satin-tab-pressing until the lens settles when selection commits early', () => {
  const { runtime, dock } = makeRuntime(0, 62, { managedTransitions: true })
  runtime.tabPointerDown(49.5, 0, 31)
  runtime.handleTabLensLifted(true)
  runtime.tabPointerMove(298.5, 31)
  runtime.tabPointerUp(false)
  // Fast commit while the lens is still lifted and settling.
  runtime.setTabSelection(3)
  expect(dock.dataset.satinTabPressing).toBe('true')
  // Clears once the lens finishes settling.
  runtime.handleTabLensLifted(false)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('cancels drag release on a disabled tab, snaps back to previous tab, and clears neutral ink', () => {
  const { runtime, dock, sent, activatedEvents } = makeRuntime(0, 62, {
    managedTransitions: true,
    disabledIndices: [2],
  })
  runtime.tabPointerDown(49.5, 0, 31)
  runtime.handleTabLensLifted(true)
  runtime.tabPointerMove(215.5, 31)
  runtime.tabPointerUp(false)
  expect(activatedEvents).toEqual([])
  expect(sent.at(-1)).toMatchObject({ type: 'tab-input', event: 'up', index: 0, cancelled: true })
  runtime.handleTabLensLifted(false)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('clears neutral ink and snaps pill back when a controlled TabView refuses selection', () => {
  const { runtime, dock, sent } = makeRuntime(0, 62, { managedTransitions: true })
  runtime.tabPointerDown(49.5, 0, 31)
  runtime.handleTabLensLifted(true)
  runtime.tabPointerMove(132.5, 31)
  runtime.tabPointerUp(false)
  // Transition settles with the controlled parent keeping tab 0 (settled=true).
  runtime.setTabSelection(0, true)
  expect(sent.at(-1)).toMatchObject({ type: 'tab-input', event: 'reset', index: 0 })
  runtime.handleTabLensLifted(false)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('clears neutral ink on lens land when a standalone controlled TabBar refuses selection', () => {
  const { runtime, dock, sent } = makeRuntime(0, 62, { managedTransitions: false })
  runtime.tabPointerDown(49.5, 0, 31)
  runtime.handleTabLensLifted(true)
  runtime.tabPointerMove(132.5, 31)
  runtime.tabPointerUp(false)
  // Parent declined onSelect so setTabSelection(1) never arrives; lens landing clears grey ink.
  runtime.handleTabLensLifted(false)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
  expect(sent.at(-1)).toMatchObject({ type: 'tab-input', event: 'reset', index: 0 })
})

it('clears any stale pending commit as a backstop on the next pointerdown', () => {
  const { runtime, dock } = makeRuntime(0, 62, { managedTransitions: true })
  runtime.tabPointerDown(49.5, 0, 31)
  runtime.handleTabLensLifted(true)
  runtime.tabPointerMove(132.5, 31)
  runtime.tabPointerUp(false)
  runtime.handleTabLensLifted(false)
  expect(dock.dataset.satinTabPressing).toBe('true')
  // Next pointerdown clears any unresolved grey ink before the new lens even rises.
  runtime.tabPointerDown(49.5, 0, 31)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('gates bar icon press scale to match the renderer when minimized or on a multi-member split dock', () => {
  const { runtime, dock } = makeRuntime(0)
  runtime.minimizeDom = { inkTransformed: true, update() {} }
  runtime.tabPointerDown(27, 0, 31)
  expect(dock.dataset.satinTabHeld).toBeUndefined()
  expect(dock.style.getPropertyValue('--satin-tab-scale-x')).toBe('')

  // Multi-member split dock where glass bar scale is disabled must also skip icon press scale.
  runtime.minimizeDom = undefined
  runtime.specs = new Map([
    ['dock', { shape: { first: { halfWidth: 140 }, members: [{}, {}] } }],
  ])
  runtime.tabPointerDown(49.5, 0, 31)
  expect(dock.dataset.satinTabHeld).toBeUndefined()
})

it('uses dockHeight / 2 for vertical pull scaling on shorter bars instead of hardcoded 31 pt', () => {
  const { runtime, dock } = makeRuntime(0, 44)
  runtime.tabPointerDown(49.5, 0, 22)
  // 28 pt above centerY=22 (y=-6) exceeds halfHeight=22 (even though 28 < 31).
  runtime.tabPointerMove(49.5, -6)
  const sx = Number(dock.style.getPropertyValue('--satin-tab-scale-x'))
  const sy = Number(dock.style.getPropertyValue('--satin-tab-scale-y'))
  expect(sx).toBeGreaterThan(1)
  expect(sx).toBeLessThan(1.04)
  expect(sy).toBeGreaterThan(1.042)
})

it('preserves neutral ink across content retargeting and stale setTabSelection until the new tab commits', () => {
  const { runtime, dock } = makeRuntime(2, 62, { managedTransitions: true })
  runtime.tabPointerDown(215.5, 2, 31)
  runtime.handleTabLensLifted(true)
  runtime.tabPointerMove(132.5, 31)
  runtime.tabPointerUp(false)

  // Content panel switch calls teardown(true) before startTransition commits tab 1.
  runtime.teardown(true)
  expect(dock.dataset.satinTabPressing).toBe('true')

  // Lens settles and an intermediate render re-reports the old DOM tab (2).
  runtime.handleTabLensLifted(false)
  runtime.setTabSelection(2)
  expect(dock.dataset.satinTabPressing).toBe('true')

  // Once React commits tab 1, neutral ink clears immediately.
  runtime.setTabSelection(1)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('clears neutral ink on full teardown without preserveTabBar', () => {
  const { runtime, dock } = makeRuntime(2, 62, { managedTransitions: true })
  runtime.tabPointerDown(215.5, 2, 31)
  runtime.handleTabLensLifted(true)
  expect(dock.dataset.satinTabPressing).toBe('true')
  runtime.teardown(false)
  expect(dock.dataset.satinTabPressing).toBeUndefined()
})

it('commits a drag released just past a midpoint to the selected tab on the 390 pt phone bar', () => {
  const lift = (x: number, phoneBar: boolean) => {
    const { runtime, activatedEvents } = makeRuntime(0, 62, { phoneBar })
    runtime.tabPointerDown(49.5, 0, 31)
    runtime.tabPointerMove(x, 31)
    runtime.tabPointerUp(false)
    document.body.replaceChildren()
    return activatedEvents
  }
  // The midpoint between the first two tabs is at 91 pt.
  expect(lift(93, true)).toEqual([0])
  expect(lift(97, true)).toEqual([1])
  // Bars without a native measurement keep switching at the midpoint.
  expect(lift(93, false)).toEqual([1])
})

it('tells the renderer which tab a dragged release committed, measured from the committed selection', () => {
  // Tab 1 is already the app's selection (an earlier switch committed); the lens may still be
  // settling. A drag 2 pt past the first midpoint stays on tab 1 and says so in the release.
  const { runtime, sent } = makeRuntime(1, 62, { phoneBar: true })
  runtime.tabPointerDown(132.5, 1, 31)
  runtime.tabPointerMove(89, 31)
  runtime.tabPointerUp(false)
  const up = sent.find(
    (msg): msg is { event: string; release?: number } =>
      (msg as { type?: string; event?: string }).type === 'tab-input' &&
      (msg as { event?: string }).event === 'up',
  )
  expect(up?.release).toBe(1)
})

it('only lets a changed or refused app selection redirect a travelling lens', () => {
  const resets = (sent: unknown[]) =>
    sent.filter(
      (msg): msg is { event: string; index: number; follow?: boolean } =>
        (msg as { type?: string }).type === 'tab-input' &&
        (msg as { event?: string }).event === 'reset',
    )
  // A slow parent: the lens lowers before the commit arrives. That reset must not redirect.
  const slow = makeRuntime(0, 62, { managedTransitions: false })
  slow.runtime.tabPointerDown(132.5, 1, 31)
  slow.runtime.tabPointerUp(false)
  slow.runtime.handleTabLensLifted(true)
  slow.runtime.handleTabLensLifted(false)
  expect(resets(slow.sent).length).toBeGreaterThan(0)
  expect(resets(slow.sent).every(msg => !msg.follow)).toBe(true)
  // The commit itself (a changed selection) redirects.
  slow.runtime.setTabSelection(1)
  expect(resets(slow.sent).at(-1)).toMatchObject({ index: 1, follow: true })
  document.body.replaceChildren()
  // A refusal (TabView settles the unchanged selection) also redirects.
  const refused = makeRuntime(0, 62, { managedTransitions: true })
  refused.runtime.tabPointerDown(132.5, 1, 31)
  refused.runtime.tabPointerUp(false)
  refused.runtime.setTabSelection(0, true)
  expect(resets(refused.sent).at(-1)).toMatchObject({ index: 0, follow: true })
})

it('resolves a tap near a midpoint from where it lifts on the 390 pt phone bar', () => {
  const tap = (x: number, phoneBar: boolean) => {
    const { runtime, activatedEvents } = makeRuntime(0, 62, { phoneBar })
    runtime.tabPointerDown(x, 1, 31)
    runtime.tabPointerUp(false)
    document.body.replaceChildren()
    return activatedEvents
  }
  // 1 pt inside the second tab (midpoint 91 pt): native keeps the selected tab.
  expect(tap(92, true)).toEqual([0])
  expect(tap(132.5, true)).toEqual([1])
  expect(tap(92, false)).toEqual([1])
})
