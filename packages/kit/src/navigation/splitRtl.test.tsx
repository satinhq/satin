// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { frameworkStyleDeclarations } from '../../test/domStyles.ts'
import { NavigatorHost } from './NavigatorHost.tsx'
import { createNavigator } from './store.ts'
import { createScreenRegistry, defineScreen } from './registry.ts'

// A split view in a right-to-left page: the sidebar is on the right, the detail column on the
// left, and the sidebar slides out to the right. The DOM emulator has no layout, so the
// stylesheet is checked by the declarations it applies; the Mac WebKit host measures boxes.

vi.mock('../root/runtimeContext.ts', () => ({
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: 'regular', vertical: 'regular' },
    metrics: { layoutViewport: { width: 1180 }, screen: { width: 1180, height: 820 } },
  }),
}))
vi.mock('./NavigationChrome.tsx', () => ({ NavigationChrome: () => null }))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: React.ReactNode }) => children,
}))

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.documentElement.removeAttribute('dir')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mount(native = false) {
  if (native) vi.stubGlobal('ScrollTimeline', class {})
  const registry = createScreenRegistry(
    defineScreen('mailboxes', { component: () => <span>Mailboxes</span> }),
    defineScreen('mailbox', { component: () => <span>Inbox</span> }),
  )
  const navigator = createNavigator({ registry, initial: { id: 'mailboxes' } })
  act(() => void navigator.selectDetail('mailbox'))
  act(() => root.render(<NavigatorHost adaptive navigator={navigator} />))
  return container.querySelector<HTMLElement>('[data-satin-navigator-host]')!
}

/** The value the stylesheet declares for `property` on `element` (last matching rule). */
function declared(element: Element, property: string) {
  let value = ''
  const source = frameworkStyleDeclarations().replace(/\/\*[\s\S]*?\*\//g, '')
  for (const [, selector, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declaration = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(body!)
    if (!declaration) continue
    const matches = selector!
      .split(/,(?![^(]*\))/)
      .map(part => part.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim())
      .some(part => {
        try {
          return element.matches(part)
        } catch {
          return false
        }
      })
    if (matches) value = declaration[1]!.replace(/\s+/g, ' ').trim()
  }
  return value
}

it('marks the host right to left from the page, and follows a change of direction', async () => {
  document.documentElement.dir = 'rtl'
  const host = mount()
  expect(host.dataset.satinLayoutDirection).toBe('rtl')
  // The change reaches the host through a mutation observer (a microtask).
  await act(async () => {
    document.documentElement.dir = 'ltr'
    await Promise.resolve()
  })
  expect(host.dataset.satinLayoutDirection).toBeUndefined()
})

it('places the native scrub source on the left; only its content is right to left', () => {
  document.documentElement.dir = 'rtl'
  const host = mount(true)
  const source = host.querySelector<HTMLElement>('[data-satin-detail-scrub="true"]')!
  expect(source.style.left).toBe('0px')
  expect(source.style.right).toBe('320px')
  expect(source.style.direction).toBe('ltr')
  const content = source.querySelector<HTMLElement>('[data-satin-detail-content]')!
  expect(content.style.direction).toBe('rtl')
})

it('keeps the native scrub source on the right of the sidebar left to right', () => {
  const host = mount(true)
  const source = host.querySelector<HTMLElement>('[data-satin-detail-scrub="true"]')!
  expect(source.style.left).toBe('320px')
  expect(source.style.right).toBe('0px')
  expect(host.dataset.satinLayoutDirection).toBeUndefined()
})

it('lays the columns, their toolbars and toggles out from the inline start', () => {
  const host = document.createElement('div')
  host.setAttribute('data-satin-navigator-host', 'true')
  host.setAttribute('data-satin-navigation-layout', 'split')
  const routeContent = document.createElement('div')
  routeContent.setAttribute('data-satin-route-content', '')
  const sidebar = document.createElement('div')
  sidebar.setAttribute('data-satin-pane', 'sidebar')
  const detail = document.createElement('div')
  detail.setAttribute('data-satin-pane', 'detail')
  routeContent.append(sidebar, detail)
  const chrome = document.createElement('header')
  chrome.setAttribute('data-satin-navigation-chrome', 'true')
  chrome.setAttribute('data-satin-pane', 'detail')
  const toggle = document.createElement('button')
  toggle.setAttribute('data-satin-sidebar-toggle', 'true')
  const bottom = document.createElement('div')
  bottom.setAttribute('data-satin-navigation-toolbar-slot', 'bottom')
  chrome.append(toggle, bottom)
  host.append(routeContent, chrome)
  document.body.append(host)
  try {
    // The same declarations serve both directions: none is a physical left or right. (The
    // bottom bar's shared base keeps symmetric safe-area insets; its column start is logical.)
    expect(declared(bottom, 'inset-inline-start')).toContain('var(--satin-sidebar-width)')
    for (const element of [sidebar, detail, toggle]) {
      expect(declared(element, 'left')).toBe('')
      expect(declared(element, 'right')).toBe('')
    }
    expect(declared(sidebar, 'inset-inline-start')).toBe('var(--satin-sidebar-inset)')
    expect(declared(detail, 'inset-inline-start')).toContain('var(--satin-sidebar-width)')
    expect(declared(toggle, 'inset-inline-start')).toBe(
      'var(--satin-settings-menu-toolbar-trailing)',
    )
    expect(declared(host, '--satin-inline-sign')).toBe('1')
    host.setAttribute('data-satin-layout-direction', 'rtl')
    // Right to left, physical movement toward the start is to the right.
    expect(declared(host, '--satin-inline-sign')).toBe('-1')
    expect(declared(host, '--satin-inset-inline-start')).toBe('var(--satin-inset-right)')
    // The detail column gives up its right (sidebar-side) inset, not its left one, and the
    // sidebar against the right edge keeps that edge's inset (the Duo's status column).
    expect(declared(detail, '--satin-inset-right')).toBe('0px')
    expect(declared(detail, '--satin-inset-left')).toBe('inherit')
    expect(declared(sidebar, '--satin-inset-right')).toBe('inherit')
    // With the sidebar hidden, the detail column reaches the right edge and keeps its inset.
    host.setAttribute('data-satin-sidebar-hidden', 'true')
    expect(declared(detail, '--satin-inset-right')).toBe('inherit')
    host.removeAttribute('data-satin-sidebar-hidden')
    // The sliding sidebar moves by its span times the direction's sign.
    host.setAttribute('data-satin-sidebar-motion', 'hiding')
    expect(declared(sidebar, 'translate')).toContain('var(--satin-inline-sign, 1)')
    expect(declared(detail, 'inset-inline-start')).toContain('var(--satin-sidebar-reveal, 1)')
  } finally {
    host.remove()
  }
})

it('mirrors navigation bars only in a right-to-left split view, not a compact stack', () => {
  const make = (layout: 'split' | 'stack') => {
    const host = document.createElement('div')
    host.setAttribute('data-satin-navigator-host', 'true')
    host.setAttribute('data-satin-navigation-layout', layout)
    host.setAttribute('data-satin-layout-direction', 'rtl')
    const chrome = document.createElement('header')
    chrome.setAttribute('data-satin-navigation-chrome', 'true')
    chrome.setAttribute('data-satin-pane', layout === 'split' ? 'detail' : 'stack')
    const back = document.createElement('button')
    back.setAttribute('data-satin-navigation-back-button', 'true')
    const leading = document.createElement('div')
    leading.setAttribute('data-satin-navigation-toolbar-slot', 'leading')
    const trailing = document.createElement('div')
    trailing.setAttribute('data-satin-navigation-toolbar-slot', 'trailing')
    const ink = document.createElement('span')
    ink.setAttribute('data-satin-navigation-back-ink', 'true')
    const chevron = document.createElement('svg')
    ink.append(chevron)
    back.append(ink)
    chrome.append(back, leading, trailing)
    host.append(chrome)
    document.body.append(host)
    return { host, back, leading, trailing, chevron }
  }
  const split = make('split')
  const stack = make('stack')
  try {
    // The split view's bar: back and leading items on the right, trailing items on the left.
    expect(declared(split.back, 'right')).toBe(
      'var(--satin-settings-back-button-inline-inset, 16px)',
    )
    expect(declared(split.back, 'left')).toBe('auto')
    expect(declared(split.leading, 'left')).toBe('auto')
    expect(declared(split.trailing, 'right')).toBe('auto')
    expect(declared(split.chevron, 'scale')).toBe('-1 1')
    // A compact stack keeps the left-to-right bar (its push and back swipe are not mirrored).
    expect(declared(stack.back, 'left')).toContain('var(--satin-settings-back-button-inline-inset')
    expect(declared(stack.back, 'right')).toBe('')
    expect(declared(stack.leading, 'left')).toContain('var(--satin-settings-menu-toolbar-trailing)')
    expect(declared(stack.trailing, 'right')).toContain(
      'var(--satin-settings-menu-toolbar-trailing)',
    )
    expect(declared(stack.chevron, 'scale')).toBe('')
  } finally {
    split.host.remove()
    stack.host.remove()
  }
})
