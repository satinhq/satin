// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import * as safeAreaMetrics from '../safe-area/useSafeAreaMetrics.ts'
import { Tab, TabView } from './TabView.tsx'
import { GlassMaterialContext } from '../glass/context.ts'
import { WorkerMinimize } from '../glass/webgpu/minimize.ts'
import { minimizedSlotOffsets, tabBarLayout } from './tabBarLayout.ts'
import type { RuntimeOptions, SurfaceRenderSpec } from '../../../glass/dist/renderSpecs.js'

// What is drawn and what can be tapped must agree for every bottom tab bar the kit can lay out.
// The tappable side is what TabView renders: the bottom chrome's inline frame and the variables
// its minimized-row CSS applies, plus the tab slot's inline box. The drawn side is the glass's
// own path: the slot offsets GlassPresentation derives from the same layout, run through the
// minimize transaction to its final shapes.

const layout = vi.hoisted(() => ({
  horizontal: 'compact',
  width: 390,
  height: 844,
  screen: { width: 390, height: 844 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
}))
vi.mock('../root/runtimeContext.ts', () => ({
  useLayoutClass: () => layout,
  useSatinLayoutRuntime: () => ({
    layoutClass: layout,
    metrics: {
      layoutViewport: { width: layout.width, height: layout.height },
      screen: layout.screen,
      insets: layout.insets,
      physicalInsets: layout.insets,
    },
  }),
}))
vi.mock('../motionProbe.ts', () => ({
  beginMotionProbe: () => undefined,
  recordMotionEventCost: () => undefined,
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

const windows = {
  portrait: { width: 390, height: 844 },
  landscape: { width: 951, height: 648 },
}
const insetCases = {
  symmetric: { left: 0, right: 0 },
  'right column': { left: 0, right: 84 },
  'left notch': { left: 59, right: 0 },
}
const members = [
  { search: false, action: false },
  { search: true, action: false },
  { search: false, action: true },
]
const matrix = Object.entries(windows).flatMap(([orientation, size]) =>
  Object.entries(insetCases).flatMap(([insetName, insets]) =>
    members.flatMap(({ search, action }) =>
      [false, true].flatMap(accessory =>
        [2, 3, 4, 5].map(count => ({
          orientation,
          size,
          insetName,
          insets,
          search,
          action,
          accessory,
          count,
        })),
      ),
    ),
  ),
)

/** A slot that hugs its items has the width its labels give it; stand in for that measurement. */
const HUGGED_WIDTH_PER_TAB = 91

const px = (value: string) => Number.parseFloat(value)
function translateX(transform: string) {
  const match = /translateX\((-?[\d.]+)px\)/.exec(transform)
  return match ? Number(match[1]) : 0
}

function renderTabView(c: (typeof matrix)[number]) {
  const { width, height } = c.size
  const insets = { top: 0, bottom: 0, ...c.insets }
  Object.assign(layout, { width, height, screen: { width, height }, insets })
  vi.stubGlobal('navigator', { userAgent: 'iPhone', platform: 'iPhone', maxTouchPoints: 5 })
  vi.spyOn(safeAreaMetrics, 'useSafeAreaMetrics').mockReturnValue({
    insets,
    physicalInsets: insets,
    physicalCoordinateSpace: 'layout-viewport',
    layoutViewport: { width, height },
    visualViewport: { width, height, offsetTop: 0, offsetLeft: 0, scale: 1 },
    screen: { width, height },
    safeFrame: { width, height },
    physicalSafeFrame: { width, height },
    coordinateSpacesReconcile: true,
    standalone: true,
  })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const mount = document.createElement('div')
  const chromeLayer = document.createElement('div')
  document.body.append(mount, chromeLayer)
  const root = createRoot(mount)
  const tabs = Array.from({ length: c.count }, (_, index) => {
    const isSearch = c.search && index === c.count - 1
    return (
      <Tab
        key={index}
        id={`tab${index}`}
        label={`Tab ${index}`}
        role={isSearch ? 'search' : undefined}
      >
        {index}
      </Tab>
    )
  })
  act(() =>
    root.render(
      <GlassMaterialContext
        value={{ chromeLayer, registerRegion: () => () => {}, diagnostics: {} as never }}
      >
        <TabView
          bottomAccessory={c.accessory ? <span>Now Playing</span> : undefined}
          trailingAction={c.action ? <button>Compose</button> : undefined}
        >
          {tabs}
        </TabView>
      </GlassMaterialContext>,
    ),
  )
  return { mount, root }
}

/** The tappable side: the chrome's frame and its minimized rows, from what TabView rendered. */
function tappable(mount: HTMLElement, windowWidth: number) {
  const chrome = mount.querySelector<HTMLElement>('[data-satin-tab-bottom-chrome]')!
  const width = px(chrome.style.width)
  // `margin-inline: auto` in a full-width row, then the inline translation.
  const x = (windowWidth - width) / 2 + translateX(chrome.style.transform)
  const variable = (name: string) => px(chrome.style.getPropertyValue(name))
  const circle = variable('--satin-tab-minimized-circle')
  const inset = variable('--satin-tab-minimized-inset')
  const slot = mount.querySelector<HTMLElement>('[data-satin-tab-inset]')!
  return {
    chrome: { x, width },
    // The trailing slot (Search target or action) applies `right: inset`, `width: circle`.
    trailingCentre: x + width - inset - circle / 2,
    accessory: {
      left: x + variable('--satin-tab-minimized-accessory-left'),
      right: x + width - variable('--satin-tab-minimized-accessory-right'),
    },
    slot,
  }
}

/** The slot's left edge and width, as the browser lays out its inline box inside the chrome. */
function slotFrame(slot: HTMLElement, chrome: { x: number; width: number }, count: number) {
  const declared =
    slot.style.width === 'max-content' ? HUGGED_WIDTH_PER_TAB * count : px(slot.style.width)
  const width = Math.min(declared, px(slot.style.maxWidth) || Infinity)
  const centred = (slot.style.marginInline || 'auto') === 'auto'
  const x =
    (centred ? chrome.x + (chrome.width - width) / 2 : chrome.x) + translateX(slot.style.transform)
  return { x, width }
}

/** The drawn side: the glass's minimize transaction run to its final shapes in that slot. */
function drawn(c: (typeof matrix)[number], slot: { x: number; width: number }) {
  vi.spyOn(Element.prototype, 'animate').mockReturnValue({
    cancel() {},
    finished: new Promise(() => {}),
    startTime: 0,
  } as unknown as Animation)
  const insets = { top: 0, bottom: 0, ...c.insets }
  const barLayout = tabBarLayout({
    layoutWidth: c.size.width,
    layoutHeight: c.size.height,
    insets,
    idiom: 'phone',
    trailingMember: c.search || c.action,
  })
  const offsets = minimizedSlotOffsets(barLayout, slot.x)
  const dock = document.createElement('div')
  if (c.size.width > c.size.height) dock.dataset.satinTabLayout = 'compact'
  dock.innerHTML =
    '<div class="satin-lens-tab-ink-clip"></div><div class="satin-lens-tab-ink-plane"></div>' +
    Array.from({ length: c.count }, (_, index) =>
      c.search && index === c.count - 1
        ? '<button role="tab" data-satin-tab-role="search"><small>Search</small></button>'
        : `<button role="tab"><small>Tab ${index}</small></button>`,
    ).join('')
  document.body.append(dock)
  const options = {
    geometry: {
      dockWidth: slot.width,
      dockHeight: barLayout.bar.height,
      dockX: slot.x,
      dockY: 700,
      tabBarMinimizedOffsetX: offsets.leadingX,
      tabBarMinimizedTrailingX: offsets.trailingX,
      tabBarCentres: Array.from({ length: c.count }, (_, i) => (slot.width / c.count) * (i + 0.5)),
      tabBarSelectedIndex: 0,
    },
    elements: { chrome: { dock } },
  } as unknown as RuntimeOptions
  const controller = new WorkerMinimize(options, () => {}, { begin() {}, move() {}, end() {} })
  const spec = { shape: { first: {}, blendRadius: 0 } } as unknown as SurfaceRenderSpec
  const shape = controller.start('collapse', spec).specs.at(-1)!.shape
  const [lead, search] = shape.members ?? [shape.first]
  const restore = dock.parentElement!.querySelector<HTMLButtonElement>(
    '[aria-label="Show tab bar"]',
  )!
  controller.dispose()
  return {
    leadCentre: slot.x + lead!.centerX,
    leadRight: slot.x + lead!.centerX + lead!.halfWidth,
    searchCentre: search ? slot.x + search.centerX : undefined,
    searchLeft: search ? slot.x + search.centerX - search.halfWidth : undefined,
    restoreCentre: px(restore.style.left) + px(restore.style.width) / 2,
    barRight: barLayout.bar.x + barLayout.bar.width - barLayout.circle.inset,
  }
}

it.each(matrix)(
  'draws the minimized circles where they are tapped: $orientation, $insetName, search $search, action $action, accessory $accessory, $count tabs',
  c => {
    const { mount, root } = renderTabView(c)
    try {
      const hit = tappable(mount, c.size.width)
      const slot = slotFrame(hit.slot, hit.chrome, c.count)
      const glass = drawn(c, slot)
      expect(Math.abs(glass.leadCentre - glass.restoreCentre)).toBeLessThan(0.5)
      if (glass.searchCentre !== undefined)
        expect(Math.abs(glass.searchCentre - hit.trailingCentre)).toBeLessThan(0.5)
      if (c.accessory) {
        // The minimized accessory sits 14 pt from each circle (the bar's end without a trailing one).
        expect(Math.abs(hit.accessory.left - (glass.leadRight + 14))).toBeLessThan(0.5)
        const trailingEdge = c.search
          ? glass.searchLeft! - 14
          : c.action
            ? hit.trailingCentre - (glass.leadRight - glass.leadCentre) - 14
            : glass.barRight
        expect(Math.abs(hit.accessory.right - trailingEdge)).toBeLessThan(0.5)
      }
    } finally {
      act(() => root.unmount())
    }
  },
)
