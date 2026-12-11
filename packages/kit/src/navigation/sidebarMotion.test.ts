// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sidebarRevealAt, sidebarRevealDuration, slideSidebar } from './sidebarMotion.ts'

// iPadOS 27 NavigationSplitView, sidebar toggle (iPad Pro 11-inch simulator, landscape, 320 pt
// sidebar): the sidebar's trailing edge, as a fraction of its travel, against time since it
// started moving. Hide and show both, from the recorded frames.
const NATIVE_SHOW = [
  [38, 0.24],
  [72, 0.45],
  [100, 0.605],
  [133, 0.744],
  [167, 0.84],
  [198, 0.9],
  [232, 0.939],
  [265, 0.962],
  [298, 0.978],
  [333, 0.989],
] as const

let frames: FrameRequestCallback[]
beforeEach(() => {
  frames = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => {}
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function runFrames(host: HTMLElement, from: number, every = 1000 / 60) {
  const drawn: number[] = []
  let now = 1000
  for (let guard = 0; guard < 200 && frames.length; guard++) {
    const pending = frames.splice(0)
    for (const callback of pending) callback(now)
    drawn.push(Number(host.style.getPropertyValue('--satin-sidebar-reveal')))
    now += every
  }
  void from
  return drawn
}

it('follows the native slide within a tenth of its travel at every recorded frame', () => {
  for (const [ms, shown] of NATIVE_SHOW) {
    expect(Math.abs(sidebarRevealAt(0, 1, ms) - shown)).toBeLessThan(0.1)
    // Hiding is the same curve the other way.
    expect(Math.abs(sidebarRevealAt(1, 0, ms) - (1 - shown))).toBeLessThan(0.1)
  }
  // Settled within about 0.35-0.5 s, as natively.
  expect(sidebarRevealDuration(1, 0)).toBeGreaterThan(300)
  expect(sidebarRevealDuration(1, 0)).toBeLessThan(500)
})

it('slides the host one style write per frame, without overshoot, and ends at rest', async () => {
  const host = document.createElement('div')
  const done = vi.fn()
  slideSidebar(host, 1, 0, done)
  const drawn = runFrames(host, 1)
  expect(drawn.length).toBeGreaterThan(15)
  for (let i = 1; i < drawn.length; i++) expect(drawn[i]!).toBeLessThanOrEqual(drawn[i - 1]!)
  expect(Math.min(...drawn)).toBeGreaterThanOrEqual(0)
  expect(drawn.at(-1)).toBe(0)
  expect(done).toHaveBeenCalledOnce()
})

it('turns around from where it is drawn, decelerating first, when toggled mid-slide', () => {
  const host = document.createElement('div')
  const first = slideSidebar(host, 1, 0, () => {})
  let now = 1000
  for (let i = 0; i < 6; i++) {
    for (const callback of frames.splice(0)) callback(now)
    now += 1000 / 60
  }
  const reached = first.value()
  const velocity = first.velocity()
  expect(reached).toBeGreaterThan(0)
  expect(reached).toBeLessThan(1)
  // Still hiding, quickly.
  expect(velocity).toBeLessThan(-1)
  first.cancel()
  const done = vi.fn()
  const second = slideSidebar(host, reached, 1, done, velocity)
  expect(Number(host.style.getPropertyValue('--satin-sidebar-reveal'))).toBeCloseTo(reached, 4)
  expect(second.velocity()).toBeCloseTo(velocity, 6)
  const drawn = runFrames(host, reached)
  // It carries on hiding for a moment, turns, and comes back to rest shown: no jump in speed.
  // drawn[0] is the turn-around point itself.
  expect(drawn[0]).toBeCloseTo(reached, 4)
  expect(drawn[1]!).toBeLessThan(reached)
  const turn = drawn.indexOf(Math.min(...drawn))
  expect(turn).toBeGreaterThanOrEqual(1)
  for (let i = turn + 1; i < drawn.length; i++)
    expect(drawn[i]!).toBeGreaterThanOrEqual(drawn[i - 1]!)
  expect(drawn.at(-1)).toBe(1)
  expect(done).toHaveBeenCalledOnce()
})

it('ends at once, at its end, when Reduce Motion turns on mid-slide', () => {
  let reduced = false
  const matchMedia = window.matchMedia.bind(window)
  vi.spyOn(window, 'matchMedia').mockImplementation(query => {
    const list = matchMedia(query)
    return query === '(prefers-reduced-motion: reduce)'
      ? (Object.defineProperty(Object.create(list), 'matches', {
          get: () => reduced,
        }) as MediaQueryList)
      : list
  })
  const host = document.createElement('div')
  const done = vi.fn()
  slideSidebar(host, 1, 0, done)
  let now = 1000
  for (let i = 0; i < 3; i++) {
    for (const callback of frames.splice(0)) callback(now)
    now += 1000 / 60
  }
  expect(Number(host.style.getPropertyValue('--satin-sidebar-reveal'))).toBeGreaterThan(0)
  reduced = true
  for (const callback of frames.splice(0)) callback(now)
  expect(host.style.getPropertyValue('--satin-sidebar-reveal')).toBe('0')
  expect(done).toHaveBeenCalledOnce()
  expect(frames).toHaveLength(0)
})

it('shows the end at once under Reduce Motion', async () => {
  const matchMedia = window.matchMedia.bind(window)
  vi.spyOn(window, 'matchMedia').mockImplementation(query =>
    query === '(prefers-reduced-motion: reduce)'
      ? ({ ...matchMedia(query), matches: true } as MediaQueryList)
      : matchMedia(query),
  )
  const host = document.createElement('div')
  const done = vi.fn()
  slideSidebar(host, 1, 0, done)
  expect(host.style.getPropertyValue('--satin-sidebar-reveal')).toBe('0')
  expect(frames).toHaveLength(0)
  await Promise.resolve()
  expect(done).toHaveBeenCalledOnce()
})
