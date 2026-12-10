// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { GlassPresentation } from './GlassPresentation.tsx'

const state = vi.hoisted(() => ({
  viewportWidth: 390,
  acceptPointerDown: true,
  calls: [] as unknown[][],
  created: [] as { options: { geometry: Record<string, unknown> } }[],
}))

vi.mock('../root/runtimeContext.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useLayoutClass: () => ({ horizontal: 'compact', vertical: 'regular' }),
  useSatinLayoutRuntime: () => ({
    metrics: { layoutViewport: { width: state.viewportWidth, height: 844 } },
  }),
}))
vi.mock('../safe-area/useSafeAreaMetrics.ts', () => ({
  useSafeAreaMetrics: () => ({
    layoutViewport: { width: state.viewportWidth, height: 844 },
    insets: { top: 0, right: 0, bottom: 34, left: 0 },
    physicalInsets: { top: 47, right: 0, bottom: 34, left: 0 },
    viewportFit: 'auto',
    orientation: 'portrait',
  }),
}))
vi.mock('./context.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useGlassMaterialContext: () => ({ chromeLayer: null, registerRegion: () => () => {} }),
}))
vi.mock('./webgpu/production.ts', () => {
  const runtime = new Proxy(
    {},
    {
      get: (_target, key) =>
        key === 'then'
          ? undefined
          : (...args: unknown[]) => {
              state.calls.push([key, ...args])
              if (key === 'tabPointerDown') return state.acceptPointerDown
              return undefined
            },
    },
  )
  return {
    ProductionGlassRuntime: {
      create(options: {
        geometry: Record<string, unknown>
        onPresented?: (ready: boolean) => void
      }) {
        state.created.push({ options })
        options.onPresented?.(true)
        return Promise.resolve(runtime)
      },
    },
  }
})

afterEach(() => {
  state.viewportWidth = 390
  state.acceptPointerDown = true
  state.calls = []
  state.created = []
  document.body.replaceChildren()
})

function makeTabs(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    label: `Tab ${i}`,
    tabId: `tab-${i}`,
    panelId: `panel-${i}`,
  }))
}

async function mountBar(viewportWidth: number, tabCount: number) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  state.viewportWidth = viewportWidth
  const mount = document.createElement('div'),
    scroller = document.createElement('div'),
    content = document.createElement('div')
  document.body.append(mount, scroller, content)
  const root = createRoot(mount)
  await act(async () => {
    root.render(
      <GlassPresentation
        consumer={{
          scroller,
          content,
          onReady() {},
          tabs: {
            items: makeTabs(tabCount),
            selected: 't0',
            onSelect() {},
            placement: 'bottom',
          },
        }}
      />,
    )
    await Promise.resolve()
    await Promise.resolve()
  })
  return {
    mount,
    cleanup() {
      act(() => root.unmount())
      mount.remove()
      scroller.remove()
      content.remove()
    },
  }
}

it('suppresses only the single trailing synthetic click per pointer press and never drops a fast second tap', async () => {
  const { mount, cleanup } = await mountBar(390, 4)
  try {
    const tablist = mount.querySelector<HTMLElement>('.satin-lens-tab-items')!
    const tabs = mount.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    expect(tabs.length).toBe(4)

    // Stub pointer capture on the tablist container for happy-dom.
    tablist.setPointerCapture = vi.fn()
    tablist.releasePointerCapture = vi.fn()

    // Tap 1 on tab 1: pointerdown -> pointerup commits, trailing synthetic click (detail=1) is ignored.
    act(() => {
      tabs[1]!.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 1,
          clientX: 150,
          clientY: 790,
        }),
      )
      tabs[1]!.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 1,
          clientX: 150,
          clientY: 790,
        }),
      )
      tabs[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    expect(state.calls.filter(c => c[0] === 'tabPointerUp').length).toBe(1)
    expect(state.calls.filter(c => c[0] === 'selectTabAnimated').length).toBe(0)

    // Immediate rapid second tap (e.g. 10 ms later, well within the old 400 ms window) still commits,
    // and an unpaired click (e.g. from assistive tech with detail=1 or keyboard detail=0) also runs.
    act(() => {
      tabs[2]!.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 2,
          clientX: 235,
          clientY: 790,
        }),
      )
      tabs[2]!.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 2,
          clientX: 235,
          clientY: 790,
        }),
      )
      tabs[2]!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    expect(state.calls.filter(c => c[0] === 'tabPointerUp').length).toBe(2)
    expect(state.calls.filter(c => c[0] === 'selectTabAnimated').length).toBe(0)

    // Keyboard / unpaired click right after the consumed synthetic click must NOT be dropped.
    act(() => {
      tabs[3]!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    expect(state.calls.filter(c => c[0] === 'selectTabAnimated')).toEqual([['selectTabAnimated', 3]])
  } finally {
    cleanup()
  }
})

it('never swallows an assistive click or a click after a rejected pointerdown following a drag with no click', async () => {
  const { mount, cleanup } = await mountBar(390, 4)
  try {
    const tablist = mount.querySelector<HTMLElement>('.satin-lens-tab-items')!
    const tabs = mount.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    tablist.setPointerCapture = vi.fn()
    tablist.releasePointerCapture = vi.fn()

    // Drag across tabs: iOS fires pointerdown -> pointermove -> pointerup with NO trailing click.
    act(() => {
      tabs[0]!.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 10,
          clientX: 60,
          clientY: 790,
        }),
      )
      tablist.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 10,
          clientX: 235,
          clientY: 790,
        }),
      )
      tablist.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 10,
          clientX: 235,
          clientY: 790,
        }),
      )
    })
    expect(state.calls.filter(c => c[0] === 'tabPointerUp').length).toBe(1)

    // 1. Assistive/keyboard activation sends only a click (detail=0, no pointerdown).
    act(() => {
      tabs[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    })
    expect(state.calls.filter(c => c[0] === 'selectTabAnimated')).toEqual([['selectTabAnimated', 1]])

    // 2. A later tap whose pointerdown returned early (e.g. navigationActive) followed by a click
    // must still reach selectTabAnimated instead of being swallowed by a stale flag.
    state.acceptPointerDown = false
    act(() => {
      tabs[3]!.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 11,
          clientX: 320,
          clientY: 790,
        }),
      )
      tabs[3]!.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 11,
          clientX: 320,
          clientY: 790,
        }),
      )
      tabs[3]!.dispatchEvent(new PointerEvent('click', { bubbles: true, detail: 1, pointerId: 11 }))
    })
    expect(state.calls.filter(c => c[0] === 'selectTabAnimated')).toEqual([
      ['selectTabAnimated', 1],
      ['selectTabAnimated', 3],
    ])
  } finally {
    cleanup()
  }
})

it('gates calibrated compact-phone tab geometry strictly to 348 pt four-tab bars', async () => {
  // 390 pt phone, 4 tabs -> dockWidth = 348 -> calibrated symmetric centres and pill sized to
  // span a tab slot with slight overlap while fitting vertically inside the 62 pt bar.
  const bar390x4 = await mountBar(390, 4)
  const g390x4 = state.created.at(-1)!.options.geometry
  const centres = g390x4.tabBarCentres as number[]
  const pillW = g390x4.tabBarPillWidth as number
  const pillH = g390x4.tabBarPillHeight as number
  expect(g390x4.dockWidth).toBe(348)
  expect(centres).toHaveLength(4)
  expect(centres[0]! + centres[3]!).toBeCloseTo(348, 3)
  expect(centres[1]! - centres[0]!).toBeCloseTo(centres[2]! - centres[1]!, 3)
  expect(pillW).toBeGreaterThan(centres[1]! - centres[0]!)
  expect(pillW).toBeLessThan(348 / 3)
  expect(pillH).toBeGreaterThan(48)
  expect(pillH).toBeLessThan(62)
  bar390x4.cleanup()

  // 390 pt phone, 3 tabs -> NOT calibrated (falls back to legacy pill/centres).
  const bar390x3 = await mountBar(390, 3)
  const g390x3 = state.created.at(-1)!.options.geometry
  expect(g390x3.dockWidth).toBe(348)
  expect(g390x3.tabBarPillWidth).toBeUndefined()
  expect(g390x3.tabBarPillHeight).toBeUndefined()
  bar390x3.cleanup()

  // 390 pt phone, 5 tabs -> NOT calibrated.
  const bar390x5 = await mountBar(390, 5)
  const g390x5 = state.created.at(-1)!.options.geometry
  expect(g390x5.tabBarPillWidth).toBeUndefined()
  expect(g390x5.tabBarPillHeight).toBeUndefined()
  bar390x5.cleanup()

  // 402 pt phone, 4 tabs (dockWidth = 360) -> NOT calibrated.
  const bar402x4 = await mountBar(402, 4)
  const g402x4 = state.created.at(-1)!.options.geometry
  expect(g402x4.dockWidth).toBe(360)
  expect(g402x4.tabBarPillWidth).toBeUndefined()
  expect(g402x4.tabBarPillHeight).toBeUndefined()
  bar402x4.cleanup()
})
