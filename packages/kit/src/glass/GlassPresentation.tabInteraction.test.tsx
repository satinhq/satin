// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { GlassPresentation } from './GlassPresentation.tsx'
import { PHONE_TAB_SELECTION_HEIGHT } from './webgpu/interactionProfiles.ts'

const state = vi.hoisted(() => ({
  viewportWidth: 390,
  viewportHeight: 844,
  idiom: 'phone' as 'phone' | 'pad' | 'unknown',
  acceptPointerDown: true,
  calls: [] as unknown[][],
  created: [] as { options: { geometry: Record<string, unknown> } }[],
}))

vi.mock('../root/runtimeContext.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  useLayoutClass: () => ({ horizontal: 'compact', vertical: 'regular' }),
  useSatinLayoutRuntime: () => ({
    metrics: { layoutViewport: { width: state.viewportWidth, height: state.viewportHeight } },
  }),
}))
vi.mock('../safe-area/useSafeAreaMetrics.ts', () => ({
  useSafeAreaMetrics: () => ({
    layoutViewport: { width: state.viewportWidth, height: state.viewportHeight },
    // A 440 pt-wide phone is the 956 pt-tall one.
    screen: {
      width: state.viewportWidth,
      height: state.viewportWidth === 440 ? 956 : state.viewportHeight,
    },
    insets: { top: 0, right: 0, bottom: 34, left: 0 },
    physicalInsets: { top: 47, right: 0, bottom: 34, left: 0 },
    viewportFit: 'auto',
    orientation: 'portrait',
  }),
}))
vi.mock('../layout/deviceIdiom.ts', async importOriginal => ({
  ...(await importOriginal<object>()),
  readDeviceIdiom: () => state.idiom,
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
  state.viewportHeight = 844
  state.idiom = 'phone'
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

async function mountBar(
  viewportWidth: number,
  tabCount: number,
  // A bar that hugs its items: the tab bar's inset slot measures this wide.
  platter?: { width: number },
  // The iPad top bar: its items' frames.
  top?: { x: number; width: number }[],
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  state.viewportWidth = viewportWidth
  const mount = document.createElement('div'),
    scroller = document.createElement('div'),
    content = document.createElement('div')
  document.body.append(mount, scroller, content)
  let insetHost: HTMLElement | undefined
  if (platter) {
    insetHost = document.createElement('div')
    const x = (viewportWidth - platter.width) / 2
    insetHost.getBoundingClientRect = () =>
      ({ x, y: 761, left: x, top: 761, width: platter.width, height: 62 }) as DOMRect
    document.body.append(insetHost)
  }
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
            placement: top ? 'top' : 'bottom',
            ...(platter ? { insetHost, intrinsicWidth: true } : {}),
            ...(top ? { itemFrames: top } : {}),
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
      insetHost?.remove()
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


it('sends a touch beside the tab buttons of a five-tab bar to the nearest tab', async () => {
  const { mount, cleanup } = await mountBar(390, 5)
  try {
    const row = mount.querySelector<HTMLElement>('.satin-lens-tab-items')!
    row.setPointerCapture = () => {}
    row.releasePointerCapture = () => {}
    // The row spans the whole bar from its outer edge (outside the dock's 1 px border); its
    // padding holds the 14 pt ends beside the five cells.
    expect(row.style.left).toBe('-1px')
    expect(row.style.width).toBe('348px')
    const centres = state.created.at(-1)!.options.geometry.tabBarCentres as number[]
    for (const [x, expected] of [
      [2, 0],
      [346, 4],
      [(centres[1]! + centres[2]!) / 2 - 1, 1],
    ] as const) {
      state.calls = []
      act(() => {
        row.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            isPrimary: true,
            button: 0,
            pointerId: 21,
            clientX: x,
            clientY: 31,
          }),
        )
        row.dispatchEvent(
          new PointerEvent('pointercancel', { bubbles: true, isPrimary: true, pointerId: 21 }),
        )
      })
      const down = state.calls.find(call => call[0] === 'tabPointerDown')
      expect(down?.[2]).toBe(expected)
    }
  } finally {
    cleanup()
  }
})

it('gives every bottom bar a hit row exactly as wide as the bar, at two to five tabs', async () => {
  for (const [count, platter] of [
    [2, { width: 188 }],
    [3, { width: 274 }],
    [4, undefined],
    [5, undefined],
  ] as const) {
    const bar = await mountBar(390, count, platter)
    const geometry = state.created.at(-1)!.options.geometry
    const row = bar.mount.querySelector<HTMLElement>('.satin-lens-tab-items')!
    expect(geometry.tabBarPhone).toBe(true)
    expect(row.style.left).toBe('-1px')
    expect(row.style.width).toBe(`${geometry.dockWidth}px`)
    expect(row.hasAttribute('data-satin-tab-phone')).toBe(true)
    bar.cleanup()
  }
})


it('lays out every full-height bottom bar by the native rule, at any width', async () => {
  const layout = (bar: Awaited<ReturnType<typeof mountBar>>) => {
    const geometry = state.created.at(-1)!.options.geometry
    return {
      phone: geometry.tabBarPhone,
      dock: geometry.dockWidth as number,
      centres: geometry.tabBarCentres as number[],
      pill: [geometry.tabBarPillWidth, geometry.tabBarPillHeight],
      raised: bar.mount
        .querySelector('.satin-lens-tab-items')!
        .hasAttribute('data-satin-tab-phone'),
    }
  }
  // [viewport width, items, platter width (a bar hugging its items), native selection width]
  for (const [width, count, platter, selection] of [
    [390, 4, undefined, 92],
    [390, 5, undefined, 84],
    [402, 4, undefined, 95],
    [430, 4, undefined, 102],
    [440, 4, undefined, 104.5],
    [440, 5, undefined, 84.6],
    [402, 3, { width: 274 }, 94],
    [440, 2, { width: 188 }, 94],
    // Long labels: the platter widens to hold them.
    [440, 3, { width: 392 }, 133.33],
  ] as const) {
    const bar = await mountBar(width, count, platter)
    const seen = layout(bar)
    expect(seen.phone).toBe(true)
    expect(seen.raised).toBe(true)
    expect(seen.pill[0]).toBeCloseTo(selection, 1)
    expect(seen.pill[1]).toBe(PHONE_TAB_SELECTION_HEIGHT)
    expect(seen.centres[0]! - (seen.pill[0] as number) / 2).toBeCloseTo(4, 6)
    expect(seen.centres.at(-1)! + (seen.pill[0] as number) / 2).toBeCloseTo(seen.dock - 4, 6)
    bar.cleanup()
  }
  // An iPad window and a three-tab bar widened by an accessory use the same rule.
  state.idiom = 'pad'
  let bar = await mountBar(390, 4)
  expect(layout(bar).pill).toEqual([92, PHONE_TAB_SELECTION_HEIGHT])
  bar.cleanup()
  state.idiom = 'phone'
  bar = await mountBar(390, 3)
  expect(layout(bar).pill[0]).toBeCloseTo(348 / 3 + 5, 6)
  bar.cleanup()
  // A landscape phone keeps its short row.
  state.viewportWidth = 844
  state.viewportHeight = 390
  bar = await mountBar(844, 4)
  const landscape = layout(bar)
  expect(landscape.phone).toBe(false)
  expect(landscape.pill[1]).toBe(36)
  expect(landscape.raised).toBe(false)
  bar.cleanup()
})

it('sends a touch beside the tabs of a three-tab platter to the nearest tab', async () => {
  const { mount, cleanup } = await mountBar(390, 3, { width: 274 })
  try {
    const row = mount.querySelector<HTMLElement>('.satin-lens-tab-items')!
    row.setPointerCapture = () => {}
    row.releasePointerCapture = () => {}
    for (const [x, expected] of [
      [1, 0],
      [273, 2],
    ] as const) {
      state.calls = []
      act(() => {
        row.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            isPrimary: true,
            button: 0,
            pointerId: 31,
            clientX: x,
            clientY: 31,
          }),
        )
        row.dispatchEvent(
          new PointerEvent('pointercancel', { bubbles: true, isPrimary: true, pointerId: 31 }),
        )
      })
      expect(state.calls.find(call => call[0] === 'tabPointerDown')?.[2]).toBe(expected)
    }
  } finally {
    cleanup()
  }
})

it('leaves a touch beside the items of the iPad top bar where it lands', async () => {
  state.idiom = 'pad'
  const { mount, cleanup } = await mountBar(1024, 3, undefined, [
    { x: 0, width: 80 },
    { x: 80, width: 90 },
    { x: 170, width: 80 },
  ])
  try {
    const row = mount.querySelector<HTMLElement>('.satin-lens-tab-items')!
    row.setPointerCapture = () => {}
    row.releasePointerCapture = () => {}
    state.calls = []
    act(() => {
      row.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          isPrimary: true,
          button: 0,
          pointerId: 41,
          clientX: 125,
          clientY: 20,
        }),
      )
    })
    expect(state.calls.find(call => call[0] === 'tabPointerDown')).toBeUndefined()
  } finally {
    cleanup()
  }
})

it('steps the arrow keys over a disabled tab instead of moving the lens onto it', async () => {
  const { mount, cleanup } = await mountBar(390, 4)
  try {
    const tabs = mount.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    tabs[1]!.disabled = true
    state.calls = []
    act(() => {
      tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(state.calls.filter(call => call[0] === 'selectTabAnimated')).toEqual([
      ['selectTabAnimated', 2],
    ])
  } finally {
    cleanup()
  }
})
