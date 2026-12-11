// @vitest-environment happy-dom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { measureMovingSourceInRange, measureProductionSource } from './measureSource.ts'
import { measureNavigationRoutes, navigationMeasureRange } from './productionNavigation.ts'
import { zoomRestRect } from '../../navigation/zoomGlass.ts'

vi.mock('../../navigation/zoomGlass.ts', async original => ({
  ...(await original<typeof import('../../navigation/zoomGlass.ts')>()),
  zoomRestRect: vi.fn(),
}))

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const ROW = 44
const ROWS = 300
const VIEWPORT = 956

/** A 300-row route at `scrollTop`; each element's box comes from its data-y (content points).
 * `drift` moves the route's top by that many points on every read of its box. A sticky header
 * stays at the top of the viewport. */
function route(scrollTop: number, { drift = 0, sticky = false } = {}) {
  const host = document.createElement('div')
  host.innerHTML =
    (sticky
      ? '<div data-header style="position: sticky; background-color: rgb(0, 0, 255)">Header</div>'
      : '') +
    Array.from(
      { length: ROWS },
      (_, index) =>
        `<div style="background-color: rgb(255, 255, 255)" data-y="${index * ROW}"><span data-y="${index * ROW + 12}">Message ${index}</span></div>`,
    ).join('')
  document.body.append(host)
  Object.defineProperty(host, 'scrollTop', { value: scrollTop, configurable: true })
  let top = 0
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this === host) {
      top += drift
      return new DOMRect(0, top, 400, VIEWPORT)
    }
    if ((this as HTMLElement).dataset.header !== undefined) return new DOMRect(0, top, 400, 52)
    const y = top + Number((this as HTMLElement).dataset.y ?? 0) - scrollTop
    return this.tagName === 'SPAN' ? new DOMRect(16, y, 200, 20) : new DOMRect(0, y, 400, ROW)
  })
  return host
}

/** The nodes a navigation atlas cell draws for viewport rows `rows` (rasterNavigationAtlas,
 * drawSourceNodes: node.y + measured.top against the band at the offset, with a 64 pt margin). */
function drawn(
  measured: Awaited<ReturnType<typeof measureProductionSource>>,
  scrollTop: number,
  rows: { top: number; height: number },
) {
  const visible = { top: scrollTop + rows.top, bottom: scrollTop + rows.top + rows.height }
  return measured.layout.nodes
    .filter(
      node =>
        !(
          node.y + measured.top + node.height < visible.top - 64 ||
          node.y + measured.top > visible.bottom + 64
        ),
    )
    .map(({ id: _id, ...node }) => ({ ...node, y: Math.round(node.y + measured.top) }))
}

const offsets = { top: 0, middle: 6000, bottom: ROWS * ROW - VIEWPORT }
const bands = {
  'top bar': { top: 0, height: 120 },
  'top and bottom bars': { top: 0, height: VIEWPORT },
}
for (const [offsetName, scrollTop] of Object.entries(offsets))
  for (const [bandName, rows] of Object.entries(bands))
    for (const sticky of [false, true])
      it(`draws the same nodes bounded as whole at the ${offsetName}, ${bandName}${sticky ? ', sticky header' : ''}`, async () => {
        const host = route(scrollTop, { sticky })
        const whole = await measureProductionSource(host, true)
        // A cold bounded measurement reads every element's paint once; a warm one reads only
        // the rows near the band.
        const cold = await measureMovingSourceInRange(host, () => navigationMeasureRange(host, rows))
        expect(drawn(cold, scrollTop, rows)).toEqual(drawn(whole, scrollTop, rows))
        const styles = vi.spyOn(window, 'getComputedStyle')
        const bounded = await measureMovingSourceInRange(host, () =>
          navigationMeasureRange(host, rows),
        )
        expect(drawn(bounded, scrollTop, rows)).toEqual(drawn(whole, scrollTop, rows))
        expect(drawn(bounded, scrollTop, rows).length).toBeGreaterThan(0)
        if (sticky) expect(drawn(bounded, scrollTop, rows).some(node => node.text === 'Header')).toBe(true)
        // Rows near the band only: not every row's style.
        expect(bounded.layout.nodes.length).toBeLessThan(whole.layout.nodes.length / 2)
        expect(styles.mock.calls.length).toBeLessThan(whole.layout.nodes.length / 2)
      })

it('keeps a route whose top moved after its band was derived covered with the slack, and not without it', async () => {
  const rows = { top: 0, height: 120 }
  const scrollTop = 6000
  const host = route(scrollTop)
  const whole = await measureProductionSource(host, true)
  const reference = drawn(whole, scrollTop, rows)
  // The route rests 100 pt lower by the time its measurement reports its top (a zoom or sheet
  // settling): the band was derived at its earlier top.
  for (const [slack, covers] of [
    [undefined, true],
    [0, false],
  ] as const) {
    const restTop = vi.mocked(zoomRestRect)
    restTop.mockReset()
    restTop.mockReturnValueOnce({ x: 0, y: 0, width: 400, height: VIEWPORT } as never)
    restTop.mockReturnValue({ x: 0, y: 100, width: 400, height: VIEWPORT } as never)
    const bounded = await measureMovingSourceInRange(host, () =>
      navigationMeasureRange(host, rows, slack),
    )
    // The raster culls by node.y + 100 against the band: node.y against the band 100 pt higher.
    const shifted = drawn({ ...bounded, top: 0 }, scrollTop - 100, rows)
    const expected = drawn({ ...whole, top: 0 }, scrollTop - 100, rows)
    if (covers) expect(shifted).toEqual(expected)
    else expect(shifted).not.toEqual(expected)
    restTop.mockReset()
  }
  expect(reference.length).toBeGreaterThan(0)
})

/** A 300-row route whose scroll offset and top can change while it is being measured. Row
 * `owner` (if given) paints a red ::before `paintTop` pt from its own top. */
function liveRoute(options: { owner?: number; paintTop?: number } = {}) {
  const state = { scrollTop: 0, top: 0 }
  const host = document.createElement('div')
  host.innerHTML = Array.from(
    { length: ROWS },
    (_, index) =>
      `<div style="background-color: rgb(255, 255, 255)" data-y="${index * ROW}"${index === options.owner ? ' class="lifted"' : ''}><span data-y="${index * ROW + 12}">Message ${index}</span></div>`,
  ).join('')
  document.body.append(host)
  Object.defineProperty(host, 'scrollTop', { get: () => state.scrollTop, configurable: true })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this === host) return new DOMRect(0, state.top, 400, VIEWPORT)
    const y = state.top + Number((this as HTMLElement).dataset.y ?? 0) - state.scrollTop
    return this.tagName === 'SPAN' ? new DOMRect(16, y, 200, 20) : new DOMRect(0, y, 400, ROW)
  })
  if (options.owner !== undefined) {
    const sheet = document.createElement('style')
    sheet.textContent = '.lifted::before { content: ""; position: absolute; top: -100px; height: 8px }'
    document.head.append(sheet)
    onTestFinished(() => sheet.remove())
    const owner = host.children[options.owner]!
    const computed = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
      element === owner && pseudo === '::before'
        ? ({
            content: '""',
            display: 'block',
            position: 'absolute',
            backgroundColor: 'rgb(255, 0, 0)',
            height: '8px',
            width: '400px',
            left: '0px',
            right: 'auto',
            top: `${options.paintTop}px`,
            bottom: 'auto',
            borderRadius: '0px',
          } as CSSStyleDeclaration)
        : computed(element, pseudo),
    )
  }
  return { host, state }
}

/** A peer route whose measurement waits until `finish` is called. */
function waitingPeer() {
  const source = document.createElement('div')
  let finish!: () => void
  const done = new Promise<void>(resolve => (finish = resolve))
  return { source, finish: () => finish(), done }
}

/** Measures with the real bounded measurement, except the waiting peer. */
const measuring =
  (peer: ReturnType<typeof waitingPeer>) =>
  async (source: HTMLElement, rangeOf: () => { top: number; bottom: number }) => {
    if (source !== peer.source) return measureMovingSourceInRange(source, rangeOf)
    await peer.done
    return { layout: { nodes: [] }, covered: undefined, top: 0, left: 0 } as never
  }

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))
/** Content nodes: the host's own box sits at the offset it was measured at, in a whole measurement
 * rastered later as much as in a bounded one, so it is not what these cases compare. */
const content = <T extends { hostBox?: boolean }>(nodes: T[]) => nodes.filter(node => !node.hostBox)

it('rasters a route at the offset its measurement was validated at, after it moved while a peer waited', async () => {
  const rows = { top: 0, height: 120 }
  const { host, state } = liveRoute()
  state.scrollTop = 1000
  const peer = waitingPeer()
  const pending = measureNavigationRoutes([host, peer.source], rows, measuring(peer) as never)
  await settle()
  // Scroll offset and the route's top both advance 400 pt: their difference is unchanged, but the
  // cell rasters from the measured origin at the new offset, 400 pt further down.
  state.scrollTop = 1400
  state.top = 400
  peer.finish()
  const { measured, scrolls } = await pending
  expect(scrolls[0]).toBe(1400)
  const whole = await measureProductionSource(host, true)
  const shown = content(drawn(measured[0]!, scrolls[0]!, rows))
  expect(shown).toEqual(content(drawn(whole, scrolls[0]!, rows)))
  // Both ends of the band are drawn (drawing origin + node.y spans the band at the offset).
  const ys = shown.map(node => node.y)
  expect(Math.min(...ys)).toBeLessThanOrEqual(scrolls[0]! + rows.top)
  expect(Math.max(...shown.map(node => node.y + node.height))).toBeGreaterThanOrEqual(
    scrolls[0]! + rows.top + rows.height,
  )
})

it('measures an off-band row whose pseudo-element reaches a band the route scrolled to while a peer waited', async () => {
  const rows = { top: 0, height: 120 }
  // Row 30 (y = 1320) paints a bar 100 pt above itself, at y = 1220.
  const { host, state } = liveRoute({ owner: 30, paintTop: -100 })
  state.scrollTop = 1000
  const peer = waitingPeer()
  const pending = measureNavigationRoutes([host, peer.source], rows, measuring(peer) as never)
  await settle()
  state.scrollTop = 1128
  peer.finish()
  const { measured, scrolls } = await pending
  const whole = await measureProductionSource(host, true)
  const shown = content(drawn(measured[0]!, scrolls[0]!, rows))
  expect(shown.some(node => node.color === 'rgb(255, 0, 0)')).toBe(true)
  expect(shown).toEqual(content(drawn(whole, scrolls[0]!, rows)))
})

it('measures whole every route still moving after the retries, and checks the others again', async () => {
  const rows = { top: 0, height: 120 }
  const offsets = new Map<HTMLElement, number>()
  const source = (name: string) => {
    const element = document.createElement('div')
    element.id = name
    offsets.set(element, 0)
    Object.defineProperty(element, 'scrollTop', { get: () => offsets.get(element)! })
    element.getBoundingClientRect = () => new DOMRect(0, 0, 400, VIEWPORT)
    return element
  }
  const a = source('a'),
    b = source('b')
  const calls: string[] = []
  // Route A scrolls 500 pt after each of its bounded measurements; route B scrolls while A is
  // being measured whole.
  const measure = async (element: HTMLElement, rangeOf: () => { top: number; bottom: number }) => {
    const covered = rangeOf()
    calls.push(`band ${element.id}`)
    if (element === a) offsets.set(a, offsets.get(a)! + 500)
    return { layout: { nodes: [] }, covered, top: 0, left: 0 } as never
  }
  const measureWhole = async (element: HTMLElement) => {
    calls.push(`whole ${element.id}`)
    if (element === a) offsets.set(b, offsets.get(b)! + 2000)
    return { layout: { nodes: [] }, top: 0, left: 0 } as never
  }
  const { measured, scrolls } = await measureNavigationRoutes([a, b], rows, measure as never, measureWhole)
  expect(calls).toContain('whole a')
  expect(calls).toContain('whole b')
  expect(calls.indexOf('whole b')).toBeGreaterThan(calls.indexOf('whole a'))
  for (const [index, entry] of measured.entries()) {
    const covered = (entry as { covered?: { top: number; bottom: number } }).covered
    if (covered) {
      expect(covered.top).toBeLessThanOrEqual(scrolls[index]!)
      expect(covered.bottom).toBeGreaterThanOrEqual(scrolls[index]! + rows.height)
    }
  }
})
