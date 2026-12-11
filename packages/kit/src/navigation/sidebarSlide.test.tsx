// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NavigatorHost } from './NavigatorHost.tsx'
import { createNavigator } from './store.ts'
import { createScreenRegistry, defineScreen } from './registry.ts'

// Hiding and showing a split view's sidebar slides it, and the detail column with it, instead of
// switching between the two layouts in one frame.

vi.mock('../root/runtimeContext.ts', () => ({
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: 'regular', vertical: 'regular' },
    metrics: { layoutViewport: { width: 1194 }, screen: { width: 1194, height: 834 } },
  }),
}))
vi.mock('./NavigationChrome.tsx', () => ({
  NavigationChrome: ({ onToggleSidebar, pane }: { onToggleSidebar?: () => void; pane: string }) =>
    onToggleSidebar ? (
      <button data-toggle={pane} onClick={onToggleSidebar}>
        Toggle sidebar
      </button>
    ) : null,
}))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: React.ReactNode }) => children,
}))

let container: HTMLDivElement
let root: Root
let frames: FrameRequestCallback[]
let now: number
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  frames = []
  now = 1000
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => {}
  })
  window.requestAnimationFrame = globalThis.requestAnimationFrame
  window.cancelAnimationFrame = globalThis.cancelAnimationFrame
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount() {
  const registry = createScreenRegistry(
    defineScreen('mailboxes', { component: () => <span>Mailboxes</span> }),
    defineScreen('mailbox', { component: () => <span>Inbox</span> }),
  )
  const navigator = createNavigator({ registry, initial: { id: 'mailboxes' } })
  act(() => void navigator.selectDetail('mailbox'))
  act(() => root.render(<NavigatorHost adaptive navigator={navigator} />))
  const host = container.querySelector<HTMLElement>('[data-satin-navigator-host]')!
  // The slide's rules never draw without its value (their fallback is the sidebar shown): the
  // value is only removed once the rules are gone.
  const removeProperty = host.style.removeProperty.bind(host.style)
  vi.spyOn(host.style, 'removeProperty').mockImplementation(name => {
    if (name === '--satin-sidebar-reveal') expect(host.dataset.satinSidebarMotion).toBeUndefined()
    return removeProperty(name)
  })
  return host
}
const reveal = (host: HTMLElement) => host.style.getPropertyValue('--satin-sidebar-reveal')
function frame() {
  act(() => frames.splice(0).forEach(callback => callback(now)))
  now += 1000 / 60
}
function toggle(pane: string) {
  act(() => container.querySelector<HTMLButtonElement>(`[data-toggle="${pane}"]`)!.click())
}

it('slides the sidebar out and back in over the measured spring, then rests', () => {
  const host = mount()
  expect(host.dataset.satinSidebarMotion).toBeUndefined()

  toggle('sidebar')
  // The final layout is committed at once (so input and geometry are the hidden layout's) and
  // the slide carries the columns from where they were.
  expect(host.dataset.satinSidebarHidden).toBe('true')
  expect(host.dataset.satinSidebarMotion).toBe('hiding')
  expect(reveal(host)).toBe('1')
  const drawn: number[] = []
  for (let i = 0; i < 60 && host.dataset.satinSidebarMotion; i++) {
    frame()
    if (reveal(host)) drawn.push(Number(reveal(host)))
  }
  expect(drawn.length).toBeGreaterThan(15)
  expect(drawn.some(value => value > 0.3 && value < 0.7)).toBe(true)
  expect(host.dataset.satinSidebarMotion).toBeUndefined()
  expect(reveal(host)).toBe('')

  toggle('detail')
  expect(host.dataset.satinSidebarHidden).toBeUndefined()
  expect(host.dataset.satinSidebarMotion).toBe('showing')
  expect(reveal(host)).toBe('0')
  for (let i = 0; i < 60 && host.dataset.satinSidebarMotion; i++) frame()
  expect(host.dataset.satinSidebarMotion).toBeUndefined()
  expect(reveal(host)).toBe('')
})

it('turns a slide around from where it is when toggled again mid-way', () => {
  const host = mount()
  toggle('sidebar')
  for (let i = 0; i < 6; i++) frame()
  const reached = Number(reveal(host))
  expect(reached).toBeGreaterThan(0)
  expect(reached).toBeLessThan(1)
  toggle('detail')
  expect(host.dataset.satinSidebarMotion).toBe('showing')
  expect(Number(reveal(host))).toBeCloseTo(reached, 4)
  for (let i = 0; i < 60 && host.dataset.satinSidebarMotion; i++) frame()
  expect(host.dataset.satinSidebarMotion).toBeUndefined()
  expect(host.dataset.satinSidebarHidden).toBeUndefined()
})
