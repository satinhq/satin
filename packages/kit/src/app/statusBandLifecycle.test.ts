// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { installStatusBand } from './statusBand.ts'

let restore: (() => void) | undefined
const frames = new Map<number, FrameRequestCallback>()
let frameId = 0
async function flush() {
  await new Promise(resolve => setTimeout(resolve, 0))
  const pending = [...frames.values()]
  frames.clear()
  for (const callback of pending) callback(0)
}
function setup() {
  vi.stubGlobal('innerWidth', 440)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++frameId, cb)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  document.documentElement.dataset.satinViewportFit = 'auto'
  const root = document.createElement('div')
  document.body.append(root)
  return root
}
afterEach(() => {
  restore?.()
  restore = undefined
  frames.clear()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  document.body.removeAttribute('style')
  document.getElementById('satin-theme-color')?.remove()
  document.getElementById('status-band-test-styles')?.remove()
  delete window.__SATIN_STATUS_COLOR__
  delete window.__SATIN_APPEARANCE__
  document.documentElement.removeAttribute('style')
  document.documentElement.removeAttribute('data-satin-appearance')
  document.documentElement.removeAttribute('data-satin-viewport-fit')
})
it('never turns an unresolved launch background into a published black band', async () => {
  const root = setup()
  restore = installStatusBand(root)
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe('')
  root.style.setProperty('--satin-background', 'rgb(242, 242, 247)')
  await flush()
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(
    'rgb(242 242 247)',
  )
})
it('updates through dark/light/dark appearance changes without remounting', async () => {
  const root = setup()
  document.documentElement.style.setProperty('--app-background', 'rgb(0, 0, 0)')
  root.style.setProperty('--satin-background', 'var(--app-background)')
  restore = installStatusBand(root)
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe('rgb(0 0 0)')
  for (const [appearance, color, expected] of [
    ['light', 'rgb(242, 242, 247)', 'rgb(242 242 247)'],
    ['dark', 'rgb(0, 0, 0)', 'rgb(0 0 0)'],
  ]) {
    document.documentElement.style.setProperty('--app-background', color!)
    document.documentElement.dataset.satinAppearance = appearance
    await flush()
    expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(expected)
  }
})
it('refreshes on pageshow and releases the published colour on unmount', async () => {
  const root = setup()
  document.documentElement.style.setProperty('--satin-status-band', 'previous')
  document.documentElement.style.setProperty('--app-background', 'rgb(0, 0, 0)')
  root.style.setProperty('--satin-background', 'var(--app-background)')
  restore = installStatusBand(root)
  document.documentElement.style.setProperty('--app-background', 'rgb(242, 242, 247)')
  window.dispatchEvent(new Event('pageshow'))
  await flush()
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(
    'rgb(242 242 247)',
  )
  restore()
  restore = undefined
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe('previous')
})
it("restores the app's own inline backgrounds after writing the band directly during a transition", async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(242, 242, 247)')
  document.body.style.setProperty('background-color', 'rgb(1, 2, 3)')
  root.innerHTML = `
    <div data-satin-screen-container data-satin-transition="push">
      <div data-satin-navigation-motion-layer></div>
    </div>
    <div data-satin-scroll-edge-cap style="background-color: rgb(9, 8, 7)"></div>`
  const cap = root.querySelector<HTMLElement>('[data-satin-scroll-edge-cap]')!
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 440,
    bottom: 956,
    width: 440,
    height: 956,
    toJSON: () => ({}),
  })
  restore = installStatusBand(root)
  await flush()
  expect(document.body.style.getPropertyPriority('background-color')).toBe('important')
  // The edge touching WebKit's clock band must follow the same moving fill.
  expect(getComputedStyle(cap).backgroundColor).toBe(getComputedStyle(root).backgroundColor)
  root.querySelector<HTMLElement>('[data-satin-screen-container]')!.dataset.satinTransition =
    'settled'
  await flush()
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(242 242 247)')
  expect(document.body.style.getPropertyPriority('background-color')).toBe('important')
  expect(root.style.getPropertyValue('background-color')).toBe('')
  expect(cap.style.backgroundColor).toBe('rgb(9, 8, 7)')
})
it('refreshes cached fills when an ancestor of a screen changes class', async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(242, 242, 247)')
  root.innerHTML =
    '<div id="wrap"><div data-satin-screen-container><div data-satin-navigation-motion-layer></div></div></div>'
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 440,
    bottom: 956,
    width: 440,
    height: 956,
    toJSON: () => ({}),
  })
  restore = installStatusBand(root)
  await flush()
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(
    'rgb(242 242 247)',
  )
  const style = document.createElement('style')
  style.textContent = '#wrap.red { background-color: rgb(255, 0, 0) }'
  document.head.append(style)
  root.querySelector('#wrap')!.classList.add('red')
  await flush()
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(
    'rgb(255 0 0)',
  )
  style.remove()
})

it('follows a late primary list and its changing surface background', async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(242, 242, 247)')
  const stylesheet = document.createElement('style')
  stylesheet.id = 'status-band-test-styles'
  // Keep the fixture colours explicit: the DOM emulator does not resolve the
  // framework's background shorthand through its List custom properties.
  stylesheet.textContent = `
    [data-satin-list='plain'] { background-color: rgb(255, 255, 255); }
    [data-satin-list='grouped'] { background-color: rgb(242, 242, 247); }
    [data-satin-list][data-satin-scroll-content-background='hidden'] { background-color: transparent; }
    [data-satin-appearance='dark'] [data-satin-list] { background-color: rgb(0, 0, 0); }
  `
  document.head.append(stylesheet)
  root.innerHTML =
    '<div data-satin-screen-container><div data-satin-navigation-motion-layer></div></div>'
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  const rect = { left: 0, top: 0, right: 440, bottom: 956, width: 440, height: 956 } as DOMRect
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue(rect)
  restore = installStatusBand(root)
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(242 242 247)')

  const list = document.createElement('div')
  list.dataset.satinScroll = 'inbox'
  list.dataset.satinPrimary = 'false'
  list.dataset.satinList = 'plain'
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(rect)
  motion.append(list)
  await flush()
  list.dataset.satinPrimary = 'true'
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(255 255 255)')

  list.dataset.satinList = 'grouped'
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(242 242 247)')
  list.dataset.satinList = 'plain'
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(255 255 255)')
  list.dataset.satinScrollContentBackground = 'hidden'
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(242 242 247)')
  list.dataset.satinScrollContentBackground = 'automatic'
  document.documentElement.dataset.satinAppearance = 'dark'
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(0 0 0)')
})

it('publishes the visible page colour through appearance changes and restores launch ownership', async () => {
  const root = setup()
  const meta = document.createElement('meta')
  meta.id = 'satin-theme-color'
  meta.content = '#ffffff'
  document.head.append(meta)
  const { installStatusColor } = await import('./statusColor.ts')
  const status = installStatusColor()
  status.setBase('#ffffff')
  root.style.setProperty('--satin-background', 'rgb(255, 255, 255)')
  root.innerHTML = `<div data-satin-screen-container><div data-satin-navigation-motion-layer
    style="background-color: rgb(255, 192, 203)"></div></div>`
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 900))
  let appearanceChanged: (() => void) | undefined
  window.__SATIN_APPEARANCE__ = {
    subscribe: listener => {
      appearanceChanged = listener
      return () => {
        appearanceChanged = undefined
      }
    },
    getSnapshot: () => ({ dark: false, pending: false, glassDark: false }),
    getDiagnostics: () => [],
    setPreferredColorScheme: () => {},
    setGlassDeferred: () => {},
  }
  restore = installStatusBand(root)
  expect(meta.content).toBe('rgb(255 192 203)')
  status.setBase('#000000')
  expect(meta.content).toBe('rgb(255 192 203)')
  motion.style.backgroundColor = 'rgb(20, 30, 40)'
  document.documentElement.dataset.satinAppearance = 'dark'
  appearanceChanged!()
  expect(meta.content).toBe('rgb(20 30 40)')
  restore()
  restore = undefined
  expect(meta.content).toBe('#000000')
  delete window.__SATIN_APPEARANCE__
})

it('composites an open sheet dim into the strip request without dimming the scene twice', async () => {
  const root = setup()
  const meta = document.createElement('meta')
  meta.id = 'satin-theme-color'
  document.head.append(meta)
  root.style.setProperty('--satin-background', 'rgb(240, 200, 100)')
  root.innerHTML = `<dialog open><span data-satin-presentation-dimmer
    style="display:block; background-color: rgba(0,0,0,0.2); opacity:0.5"></span></dialog>`
  restore = installStatusBand(root)
  expect(meta.content).toBe('rgb(216 180 90)')
  expect(document.body.style.backgroundColor).toBe('rgb(216 180 90)')
  expect(document.documentElement.style.backgroundColor).toBe('rgb(216 180 90)')
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(
    'rgb(240 200 100)',
  )
  const dialog = root.querySelector('dialog')!
  dialog.setAttribute('data-satin-presentation-moving', 'entrance')
  await flush()
  // Animation styles can change without any DOM mutation between frames.
  const dimmer = root.querySelector<HTMLElement>('[data-satin-presentation-dimmer]')!
  const originalStyle = getComputedStyle(dimmer)
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element =>
    element === dimmer
      ? ({
          ...originalStyle,
          backgroundColor: 'rgba(0, 0, 0, 0.2)',
          opacity: '1',
        } as CSSStyleDeclaration)
      : computed(element),
  )
  await flush()
  expect(document.body.style.backgroundColor).toBe('rgb(192 160 80)')
  expect(getComputedStyle(root).backgroundColor).toBe('rgb(240 200 100)')
  vi.restoreAllMocks()
  dialog.removeAttribute('data-satin-presentation-moving')
  dialog.removeAttribute('open')
  await flush()
  expect(meta.content).toBe('rgb(240 200 100)')
})

it('does not self-retrigger or contaminate translucent fills when the scroll edge fades in and out', async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(240, 240, 245)')
  root.innerHTML = `
    <div data-satin-screen-container>
      <div data-satin-navigation-motion-layer style="background-color: rgba(0, 128, 255, 0.5)"></div>
    </div>
    <div data-satin-scroll-edge="top" data-satin-scroll-edge-visible="false"></div>
    <div data-satin-scroll-edge-cap></div>`
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  const edge = root.querySelector<HTMLElement>('[data-satin-scroll-edge]')!
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 956))
  restore = installStatusBand(root)
  await flush()
  const restingBand = document.documentElement.style.getPropertyValue('--satin-status-band')
  expect(restingBand).toBe('rgb(120 184 250)')

  // Fading the edge in triggers writeDirect() on body/root; observer.takeRecords() must discard
  // those self-written style mutations so no loop schedules another frame and fills stay clean.
  edge.setAttribute('data-satin-scroll-edge-visible', 'true')
  edge.style.opacity = '0.5'
  // A scroll edge switching on its own repaints the band on the next frame.
  await flush()
  await flush()
  expect(frames.size).toBe(0)
  expect(document.body.style.getPropertyPriority('background-color')).toBe('important')

  // Settling the edge back to hidden clears writeDirect() and restores the exact resting band.
  edge.style.opacity = ''
  edge.setAttribute('data-satin-scroll-edge-visible', 'false')
  // A scroll edge switching on its own repaints the band on the next frame.
  await flush()
  await flush()
  expect(frames.size).toBe(0)
  expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(restingBand)
})
it('fills its consumers directly, without restyling the document, when a scroll edge settles', async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(240, 240, 245)')
  root.innerHTML = `
    <div data-satin-navigator-host>
      <div data-satin-screen-container data-satin-pane="stack">
        <div data-satin-navigation-motion-layer>
          <div data-satin-scroll data-satin-primary="true" style="background-color: rgb(10, 120, 200)"></div>
        </div>
      </div>
      <div data-satin-navigation-edge-host data-satin-pane="stack">
        <div data-satin-scroll-edge data-satin-scroll-edge-visible="false"></div>
        <div data-satin-scroll-edge-cap></div>
        <div data-satin-scroll-edge-seam></div>
      </div>
    </div>`
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  const list = root.querySelector<HTMLElement>('[data-satin-scroll]')!
  const edge = root.querySelector<HTMLElement>('[data-satin-scroll-edge]')!
  const cap = root.querySelector<HTMLElement>('[data-satin-scroll-edge-cap]')!
  const seam = root.querySelector<HTMLElement>('[data-satin-scroll-edge-seam]')!
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 956))
  const html = document.documentElement
  const writes: string[] = []
  const setProperty = html.style.setProperty.bind(html.style)
  vi.spyOn(html.style, 'setProperty').mockImplementation((name, value, priority) => {
    if (name === '--satin-status-band') writes.push(value ?? '')
    setProperty(name, value, priority)
  })
  restore = installStatusBand(root)
  await flush()
  const resting = html.style.getPropertyValue('--satin-status-band')
  expect(writes).toEqual([resting])

  // The list scrolls under the bar: the edge fades in, settles fully visible and the band
  // darkens under it.
  let fading = true
  edge.getAnimations = () => [{ playState: fading ? 'running' : 'finished' } as Animation]
  edge.setAttribute('data-satin-scroll-edge-visible', 'true')
  // A scroll edge switching on its own repaints the band on the next frame.
  await flush()
  await flush()
  fading = false
  await flush()
  await flush()
  expect(frames.size).toBe(0)
  const scrolled = document.body.style.backgroundColor
  expect(scrolled).not.toBe(resting)
  expect(writes).toEqual([resting])
  for (const consumer of [root, cap, seam]) {
    expect(consumer.style.backgroundColor).toBe(scrolled)
    expect(consumer.style.getPropertyPriority('background-color')).toBe('important')
  }

  // Back at the top the published colour is current again and the direct fills are removed.
  edge.setAttribute('data-satin-scroll-edge-visible', 'false')
  // A scroll edge switching on its own repaints the band on the next frame.
  await flush()
  await flush()
  expect(writes).toEqual([resting])
  expect(document.body.style.backgroundColor).toBe(resting)
  for (const consumer of [root, cap, seam]) expect(consumer.style.backgroundColor).toBe('')

  // Another input (the list's own background) changes while scrolled: the band is published again.
  edge.setAttribute('data-satin-scroll-edge-visible', 'true')
  // A scroll edge switching on its own repaints the band on the next frame.
  await flush()
  await flush()
  list.style.backgroundColor = 'rgb(200, 40, 40)'
  await flush()
  expect(writes).toHaveLength(2)
  expect(html.style.getPropertyValue('--satin-status-band')).toBe(
    document.body.style.backgroundColor,
  )
  for (const consumer of [root, cap, seam]) expect(consumer.style.backgroundColor).toBe('')
})

it('repaints the band and the system strip a frame after a scroll edge switches on its own', async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(240, 240, 245)')
  root.innerHTML = `
    <div data-satin-navigator-host>
      <div data-satin-screen-container data-satin-pane="stack">
        <div data-satin-navigation-motion-layer>
          <div data-satin-scroll data-satin-primary="true" style="background-color: rgb(10, 120, 200)"></div>
        </div>
      </div>
      <div data-satin-navigation-edge-host data-satin-pane="stack">
        <div data-satin-scroll-edge data-satin-scroll-edge-visible="true"></div>
        <div data-satin-scroll-edge-cap></div>
      </div>
    </div>`
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  const edge = root.querySelector<HTMLElement>('[data-satin-scroll-edge]')!
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 956))
  restore = installStatusBand(root)
  await flush()
  const scrolled = document.body.style.backgroundColor

  // A large-title breakpoint clears the edge in one frame; the band and strip follow on the next.
  edge.setAttribute('data-satin-scroll-edge-visible', 'false')
  await flush()
  expect(document.body.style.backgroundColor).toBe(scrolled)
  await flush()
  expect(document.body.style.backgroundColor).not.toBe(scrolled)
  expect(frames.size).toBe(0)
})

it('paints an ordinary change on the next frame even while an edge-only repaint is held back, and lets an edge switch ride a queued paint', async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(240, 240, 245)')
  root.innerHTML = `
    <div data-satin-navigator-host>
      <div data-satin-screen-container data-satin-pane="stack">
        <div data-satin-navigation-motion-layer>
          <div data-satin-scroll data-satin-primary="true" style="background-color: rgb(10, 120, 200)"></div>
        </div>
      </div>
      <div data-satin-navigation-edge-host data-satin-pane="stack">
        <div data-satin-scroll-edge data-satin-scroll-edge-visible="true"></div>
        <div data-satin-scroll-edge-cap></div>
      </div>
    </div>`
  const motion = root.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')!
  const list = root.querySelector<HTMLElement>('[data-satin-scroll]')!
  const edge = root.querySelector<HTMLElement>('[data-satin-scroll-edge]')!
  vi.spyOn(motion, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 956))
  restore = installStatusBand(root)
  await flush()
  const start = document.body.style.backgroundColor

  // Edge switch first (held back a frame), then the list's own colour changes in the same frame:
  // the band paints on the very next frame with both changes.
  edge.setAttribute('data-satin-scroll-edge-visible', 'false')
  await new Promise(resolve => setTimeout(resolve, 0))
  list.style.backgroundColor = 'rgb(200, 40, 40)'
  await flush()
  const both = document.body.style.backgroundColor
  expect(both).not.toBe(start)
  expect(frames.size).toBe(0)

  // An ordinary change first, then an edge switch: the edge rides the queued paint.
  list.style.backgroundColor = 'rgb(10, 120, 200)'
  await new Promise(resolve => setTimeout(resolve, 0))
  edge.setAttribute('data-satin-scroll-edge-visible', 'true')
  await flush()
  expect(document.body.style.backgroundColor).toBe(start)
  expect(frames.size).toBe(0)
})

it('drops queued and subsequent hidden paints and refreshes once on return', async () => {
  const root = setup()
  root.style.setProperty('--satin-background', 'rgb(10, 20, 30)')
  restore = installStatusBand(root)
  let hidden = false
  const visibility = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  try {
    window.dispatchEvent(new Event('resize'))
    expect(frames.size).toBe(1)
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect.soft(frames.size).toBe(0)
    root.style.setProperty('--satin-background', 'rgb(20, 30, 40)')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect.soft(frames.size).toBe(0)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(document.documentElement.style.getPropertyValue('--satin-status-band')).toBe(
      'rgb(20 30 40)',
    )
    expect(frames.size).toBe(0)
  } finally {
    visibility.mockRestore()
  }
})
