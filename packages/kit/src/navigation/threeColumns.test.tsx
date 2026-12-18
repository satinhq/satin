// @vitest-environment happy-dom
import { act, useContext, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { NavigatorHost } from './NavigatorHost.tsx'
import { createNavigator } from './store.ts'
import { createScreenRegistry, defineScreen } from './registry.ts'
import { NavigationPaneContext, useNavigator } from './navigationContext.tsx'
import { useSplitSelection } from './splitContext.ts'
import { rowCanPop } from '../actions/recognizers.ts'
import { blocksSplitPop } from './splitPop.ts'

let width = 951
vi.mock('../root/runtimeContext.ts', () => ({
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: width >= 700 ? 'regular' : 'compact', vertical: 'regular' },
    metrics: {
      layoutViewport: { width, height: 669 },
      screen: { width: 466, height: 678 },
      insets: { right: 84, left: 0, bottom: 34, top: 0 },
    },
  }),
}))
vi.mock('./NavigationChrome.tsx', () => ({
  NavigationChrome: ({ pane, onToggleSidebar }: { pane: string; onToggleSidebar?: () => void }) => (
    <header data-satin-navigation-chrome="" data-satin-pane={pane}>
      {onToggleSidebar && <button data-satin-sidebar-toggle="" onClick={onToggleSidebar} />}
    </header>
  ),
}))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: React.ReactNode }) => (
    <div data-satin-route-content="">{children}</div>
  ),
}))
function Content() {
  const nav = useNavigator()
  const pane = useContext(NavigationPaneContext)
  const selected = useSplitSelection()
  const [count, setCount] = useState(0)
  return (
    <button
      id="list"
      onClick={() => {
        setCount(c => c + 1)
        nav.push(count % 2 ? 'second' : 'first', undefined)
      }}
    >
      {pane}-{selected.entry?.screenId}-{count}
    </button>
  )
}
function Folders() {
  const nav = useNavigator()
  return (
    <button id="folder" onClick={() => nav.push('list', undefined)}>
      Folder
    </button>
  )
}

it('replaces only the selected branch, retains list state through a fold, and dismisses the folder overlay', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  const registry = createScreenRegistry(
    defineScreen('folders', { component: Folders }),
    defineScreen('list', { component: Content }),
    defineScreen('first', { component: () => null }),
    defineScreen('second', { component: () => null }),
  )
  const navigator = createNavigator({ registry, initial: { id: 'folders' } })
  const draw = (next: number) => {
    width = next
    act(() => root.render(<NavigatorHost adaptive columns={3} navigator={navigator} />))
  }
  const click = (q: string) => act(() => el.querySelector<HTMLButtonElement>(q)!.click())
  const path = () => navigator.getState().entries.map(entry => entry.screenId)
  try {
    draw(951)
    click('#folder')
    const list = el.querySelector('#list')!
    const host = el.querySelector<HTMLElement>('[data-satin-navigator-host]')!
    expect(host.dataset.satinSidebarHidden).toBe('true')
    click('#list')
    expect(path()).toEqual(['folders', 'list', 'first'])
    expect(blocksSplitPop(list, 4)).toBe(true)
    const detail = el.querySelector('[data-satin-screen="first"]')!
    expect(blocksSplitPop(detail, 3)).toBe(true)
    expect(blocksSplitPop(detail, 4)).toBe(false)
    click('#list')
    expect(path()).toEqual(['folders', 'list', 'second'])
    expect(list.textContent).toBe('content-second-2')
    draw(382)
    expect(host.dataset.satinNavigationLayout).toBe('stack')
    expect(list.closest('[data-satin-screen]')?.getAttribute('aria-hidden')).toBe('true')
    draw(951)
    expect(el.querySelector('#list')).toBe(list)
    expect(list.textContent).toBe('content-second-2')
    click('[data-satin-pane="content"] [data-satin-sidebar-toggle]')
    expect(el.querySelector('[data-satin-sidebar-dismiss]')).toBeTruthy()
    expect(
      list.closest('[data-satin-screen]')?.getAttribute('data-satin-interaction-blocked'),
    ).toBe('true')
    click('#folder')
    expect(path()).toEqual(['folders', 'list'])
    expect(el.querySelector('[data-satin-sidebar-dismiss]')).toBeNull()
    draw(1180)
    expect(host.dataset.satinSidebarOverlay).toBeUndefined()
    expect(host.dataset.satinSidebarHidden).toBeUndefined()
  } finally {
    act(() => root.unmount())
    el.remove()
  }
})

it('reserves the leading swipe and open folder picker for the sidebar above a pushed reader', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  width = 951
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  const screen = {
    component: () => null,
    restoration: { version: 1, validate: (p: unknown): p is undefined => p === undefined },
  }
  const registry = createScreenRegistry(
    defineScreen('folders', screen),
    defineScreen('list', screen),
    defineScreen('reader', screen),
    defineScreen('push', screen),
  )
  const path = ['folders', 'list', 'reader', 'push']
  const navigator = createNavigator({
    registry,
    initial: { id: 'folders' },
    launchPath: path.map(screen => ({ screen, version: 1 })),
  })
  try {
    act(() => root.render(<NavigatorHost adaptive columns={3} navigator={navigator} />))
    const edge = el.querySelector<HTMLElement>('[data-satin-sidebar-edge]')!
    const reader = el.querySelector('[data-satin-screen="push"]')!
    const blocked = (target: Element) => blocksSplitPop(target, navigator.getState().entries.length)
    expect(rowCanPop(reader, 500)).toBe(true)
    expect(blocked(edge)).toBe(true)
    expect(rowCanPop(edge, 1)).toBe(false)
    edge.setPointerCapture = vi.fn()
    const swipe = (type: string, clientX: number) =>
      act(() => {
        edge.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            isPrimary: true,
            pointerType: 'touch',
            pointerId: 1,
            clientX,
            clientY: 100,
          }),
        )
      })
    swipe('pointerdown', 1)
    swipe('pointermove', 42)
    const dismiss = el.querySelector<HTMLButtonElement>('[data-satin-sidebar-dismiss]')!
    expect(dismiss).toBeTruthy()
    expect(blocked(dismiss)).toBe(true)
    expect(blocked(reader)).toBe(true)
    expect(rowCanPop(reader, 500)).toBe(false)
    act(() => dismiss.click())
    expect(blocked(reader)).toBe(false)
    expect(rowCanPop(reader, 500)).toBe(true)
    expect(navigator.getState().entries.map(entry => entry.screenId)).toEqual(path)
  } finally {
    act(() => root.unmount())
    el.remove()
  }
})
