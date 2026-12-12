// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ReachabilityProvider, ReachabilityRoute, type OfflinePresentationProps } from './react.tsx'
import type { ReachabilityProfile, ReachabilitySurface } from './model.ts'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { onLine: false })
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('Offline probe must not fetch'))),
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.restoreAllMocks()
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function profile(surface: ReachabilitySurface): ReachabilityProfile {
  return {
    connectivity: 'server',
    reachability: {
      defaultRoutePolicy: 'requires-server',
      probe: { url: 'https://satin.test/health', method: 'GET', timeoutMs: 100 },
      routes: {},
      surfaces: { localFirst: 'banner', requiresServer: surface },
    },
  }
}

it.each(['full-screen', 'banner', 'none'] as const)(
  'keeps route content mounted and blocks its interaction only for the %s offline presentation',
  async surface => {
    await act(async () =>
      root.render(
        <ReachabilityProvider profile={profile(surface)}>
          <ReachabilityRoute route="inbox">
            <button>Existing route action</button>
          </ReachabilityRoute>
        </ReachabilityProvider>,
      ),
    )
    const content = container.querySelector('[data-satin-route-content]')
    expect(content?.textContent).toContain('Existing route action')
    expect(content?.hasAttribute('inert')).toBe(surface === 'full-screen')
    expect(container.textContent?.includes('You’re offline')).toBe(surface !== 'none')
    expect(fetch).not.toHaveBeenCalled()
  },
)

it('provides the offline reason, retry state and back action to the consumer presentation', async () => {
  const goBack = vi.fn()
  const presented = vi.fn()
  function Presentation(props: OfflinePresentationProps) {
    presented(props)
    return (
      <aside>
        <button data-retry onClick={props.recheck}>
          Retry
        </button>
        <button data-back onClick={props.goBack}>
          Back
        </button>
      </aside>
    )
  }
  await act(async () =>
    root.render(
      <ReachabilityProvider profile={profile('full-screen')} offlinePresentation={Presentation}>
        <ReachabilityRoute route="inbox" goBack={goBack}>
          Inbox
        </ReachabilityRoute>
      </ReachabilityProvider>,
    ),
  )
  expect(presented.mock.lastCall?.[0]).toMatchObject({
    reason: 'device-offline',
    surface: 'full-screen',
    checking: false,
    goBack,
    recheck: expect.any(Function),
  })
  await act(async () => container.querySelector<HTMLButtonElement>('[data-retry]')!.click())
  expect(fetch).not.toHaveBeenCalled()
  expect(container.querySelector('[data-satin-route-content]')?.hasAttribute('inert')).toBe(true)
  await act(async () => container.querySelector<HTMLButtonElement>('[data-back]')!.click())
  expect(goBack).toHaveBeenCalledOnce()
})

it('keeps local app content interactive without an offline presentation even when the device is offline', async () => {
  const onAction = vi.fn()
  await act(async () =>
    root.render(
      <ReachabilityProvider profile={{ connectivity: 'local' }}>
        <ReachabilityRoute route="notes">
          <button onClick={onAction}>Edit notes</button>
        </ReachabilityRoute>
      </ReachabilityProvider>,
    ),
  )
  expect(container.querySelector('[data-satin-route-content]')?.hasAttribute('inert')).toBe(false)
  await act(async () => container.querySelector('button')!.click())
  expect(onAction).toHaveBeenCalledOnce()
  expect(container.textContent).toBe('Edit notes')
  expect(fetch).not.toHaveBeenCalled()
})

/** A navigator host as NavigatorHost renders it: the route's screens, the top one with a scroll
 * view (the content glass samples), and a bottom tab bar over the screen's lower edge. */
function Screen({ name, covered, scroll }: { name: string; covered: boolean; scroll?: boolean }) {
  return (
    <div data-satin-screen-container="true" data-satin-covered={String(covered)} data-screen={name}>
      {scroll ? (
        <div data-satin-scroll={name}>
          <button>{name} row</button>
        </div>
      ) : (
        <button>{name} row</button>
      )}
    </div>
  )
}
async function renderNavigator(surface: ReachabilitySurface, screens: React.ReactNode) {
  await act(async () =>
    root.render(
      <>
        <div data-satin-navigator-host="true">
          <ReachabilityProvider profile={profile(surface)}>
            <ReachabilityRoute route="library">{screens}</ReachabilityRoute>
          </ReachabilityProvider>
        </div>
        <div data-satin-tab-bottom-chrome="phone" />
      </>,
    ),
  )
}
function mockLayout() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.matches('[data-satin-tab-bottom-chrome]')) return new DOMRect(0, 740, 390, 104)
    if (this.matches('[data-satin-scroll], [data-satin-screen-container]'))
      return new DOMRect(0, 0, 390, 844)
    return new DOMRect(0, 0, 0, 0)
  })
  vi.stubGlobal('innerHeight', 844)
}

it('draws the banner inside the top screen’s sampled scroll view, above the bottom chrome', async () => {
  mockLayout()
  await renderNavigator('banner', <Screen name="library" covered={false} scroll />)
  const scroll = container.querySelector<HTMLElement>('[data-satin-scroll]')!
  const layer = scroll.querySelector<HTMLElement>('[data-satin-offline-layer]')!
  // The view is part of the plane glass samples, and the route stays interactive.
  expect(layer.querySelector('[data-satin-offline="banner"]')?.textContent).toContain('offline')
  expect(scroll.firstElementChild).toBe(layer)
  expect(container.querySelector('[data-satin-route-content]')!.hasAttribute('inert')).toBe(false)
  // Its lower edge is the tab bar's top (740), measured from the layer's pinned top (0), so its
  // text and buttons clear the bar; the full-screen view would fill the visible plane (844).
  expect(layer.style.getPropertyValue('--satin-offline-end')).toBe('740px')
  expect(layer.style.getPropertyValue('--satin-offline-fill')).toBe('844px')
})

it('keeps the full-screen view usable inside the plane while the rest of the route is out of reach', async () => {
  const recheck = vi.fn()
  function Presentation(props: OfflinePresentationProps) {
    return (
      <section data-satin-offline={props.surface}>
        <button data-retry onClick={() => (recheck(), props.recheck())}>
          Try again
        </button>
      </section>
    )
  }
  mockLayout()
  await act(async () =>
    root.render(
      <div data-satin-navigator-host="true">
        <ReachabilityProvider profile={profile('full-screen')} offlinePresentation={Presentation}>
          <ReachabilityRoute route="library">
            <Screen name="library" covered={false} scroll />
          </ReachabilityRoute>
        </ReachabilityProvider>
      </div>,
    ),
  )
  const scroll = container.querySelector<HTMLElement>('[data-satin-scroll]')!
  const retry = scroll.querySelector<HTMLButtonElement>('[data-retry]')!
  const row = scroll.querySelector<HTMLButtonElement>('button:not([data-retry])')!
  expect(retry.closest('[inert]')).toBeNull()
  expect(row.closest('[inert]')).not.toBeNull()
  await act(async () => retry.click())
  expect(recheck).toHaveBeenCalledOnce()
  // Leaving the full-screen surface releases exactly what it made inert.
  await act(async () => root.unmount())
  root = createRoot(container)
  expect(container.querySelector('[inert]')).toBeNull()
})

it('moves the view to the new top screen when one is pushed over the route', async () => {
  mockLayout()
  await renderNavigator(
    'banner',
    <>
      <Screen name="library" covered={false} scroll />
    </>,
  )
  await renderNavigator(
    'banner',
    <>
      <Screen name="library" covered={true} scroll />
      <Screen name="songs" covered={false} scroll />
    </>,
  )
  await act(async () => {
    await Promise.resolve()
  })
  const songs = container.querySelector('[data-screen="songs"] [data-satin-scroll]')!
  const library = container.querySelector('[data-screen="library"] [data-satin-scroll]')!
  expect(songs.querySelector('[data-satin-offline]')).not.toBeNull()
  expect(library.querySelector('[data-satin-offline]')).toBeNull()
})

it('keeps the layer first in the scroll view while React re-renders, reorders and replaces its rows', async () => {
  mockLayout()
  function Rows({ keys }: { keys: string[] }) {
    return (
      <div data-satin-navigator-host="true">
        <ReachabilityProvider profile={profile('banner')}>
          <ReachabilityRoute route="library">
            <div data-satin-screen-container="true" data-satin-covered="false">
              <div data-satin-scroll="library">
                {keys.map(key => (
                  <button key={key} data-row={key}>
                    {key}
                  </button>
                ))}
              </div>
            </div>
          </ReachabilityRoute>
        </ReachabilityProvider>
      </div>
    )
  }
  const rows = () => [...container.querySelectorAll<HTMLElement>('[data-row]')].map(row => row.dataset.row)
  const scroll = () => container.querySelector<HTMLElement>('[data-satin-scroll]')!
  for (const keys of [
    ['a', 'b', 'c'],
    ['c', 'a', 'b'], // reordered: React moves its own first row
    ['x', 'a', 'b'], // the row React thinks is first is removed and replaced
    [], // every row removed
    ['y'], // rows return
  ]) {
    await act(async () => root.render(<Rows keys={keys} />))
    await act(async () => {
      await Promise.resolve()
    })
    expect(rows()).toEqual(keys)
    expect(scroll().firstElementChild?.matches('[data-satin-offline-layer]')).toBe(true)
    expect(scroll().querySelectorAll('[data-satin-offline-layer]')).toHaveLength(1)
  }
  // Something outside React takes the layer out: it is put back first.
  scroll().querySelector('[data-satin-offline-layer]')!.remove()
  await act(async () => {
    await Promise.resolve()
  })
  expect(scroll().firstElementChild?.matches('[data-satin-offline-layer]')).toBe(true)
})

it('places the layer in the motion layer of a screen without a scroll view, never before it', async () => {
  mockLayout()
  await act(async () =>
    root.render(
      <div data-satin-navigator-host="true">
        <ReachabilityProvider profile={profile('banner')}>
          <ReachabilityRoute route="about">
            <div data-satin-screen-container="true" data-satin-covered="false">
              <div data-satin-navigation-motion-layer="true">
                <p>About</p>
                <span data-satin-navigation-dim="true" />
              </div>
            </div>
          </ReachabilityRoute>
        </ReachabilityProvider>
      </div>,
    ),
  )
  const screen = container.querySelector('[data-satin-screen-container]')!
  const motion = screen.firstElementChild!
  expect(motion.matches('[data-satin-navigation-motion-layer]')).toBe(true)
  expect(motion.firstElementChild?.matches('[data-satin-offline-layer]')).toBe(true)
  expect(motion.lastElementChild?.matches('[data-satin-navigation-dim]')).toBe(true)
})

it('reads no layout while rows update under the banner', async () => {
  mockLayout()
  function Rows({ tick, count }: { tick: number; count: number }) {
    return (
      <div data-satin-navigator-host="true">
        <ReachabilityProvider profile={profile('banner')}>
          <ReachabilityRoute route="library">
            <div data-satin-screen-container="true" data-satin-covered="false">
              <div data-satin-scroll="library">
                <div data-satin-scroll-content="">
                  {Array.from({ length: count }, (_, index) => (
                    <button key={index}>{index === 0 ? `tick ${tick}` : `row ${index}`}</button>
                  ))}
                </div>
              </div>
            </div>
          </ReachabilityRoute>
        </ReachabilityProvider>
      </div>
    )
  }
  await act(async () => root.render(<Rows tick={0} count={3} />))
  const reads = vi.mocked(HTMLElement.prototype.getBoundingClientRect)
  reads.mockClear()
  // A label changing every frame, and rows arriving: neither can move the banner.
  for (let tick = 1; tick <= 5; tick++) {
    await act(async () => root.render(<Rows tick={tick} count={3 + tick} />))
    await act(async () => {
      await Promise.resolve()
    })
  }
  expect(reads).not.toHaveBeenCalled()
  expect(
    container.querySelector('[data-satin-scroll]')!.firstElementChild?.matches('[data-satin-offline-layer]'),
  ).toBe(true)
})

/** The order a screen reader reads: DOM order, with each element's aria-owns references after its
 * own children and owned elements removed from their DOM place; aria-hidden and inert are skipped. */
function readingOrder(root: Element): string[] {
  const owned = new Set<Element>()
  for (const element of root.querySelectorAll('[aria-owns]'))
    for (const id of element.getAttribute('aria-owns')!.split(/\s+/)) {
      const target = root.ownerDocument.getElementById(id)
      if (target) owned.add(target)
    }
  const out: string[] = []
  const walk = (element: Element) => {
    if (element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('inert')) return
    const children = [...element.children].filter(child => !owned.has(child))
    const references = (element.getAttribute('aria-owns') ?? '')
      .split(/\s+/)
      .map(id => root.ownerDocument.getElementById(id))
      .filter((target): target is HTMLElement => !!target)
    // An element's own text is read first, then its children, then what it owns.
    const own = [...element.childNodes]
      .filter(node => node.nodeType === 3)
      .map(node => node.textContent!.trim())
      .join(' ')
      .trim()
    if (own) out.push(own)
    for (const child of [...children, ...references]) walk(child)
  }
  walk(root)
  return out
}

it('reads the banner after the screen’s content while it stays first in the scroll view', async () => {
  mockLayout()
  await renderNavigator('banner', <Screen name="library" covered={false} scroll />)
  const scroll = container.querySelector<HTMLElement>('[data-satin-scroll]')!
  expect(scroll.firstElementChild?.matches('[data-satin-offline-layer]')).toBe(true)
  const order = readingOrder(container.querySelector('[data-satin-screen-container]')!)
  expect(order[0]).toBe('library row')
  expect(order.slice(1).join(' ')).toContain('offline')
  // Leaving the banner restores the owner's attribute.
  await act(async () => root.unmount())
  root = createRoot(container)
  expect(container.querySelector('[aria-owns]')).toBeNull()
})
