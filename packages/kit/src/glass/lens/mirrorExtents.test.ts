// @vitest-environment happy-dom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { measureMirrorLayout } from './Scene.tsx'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
  delete (globalThis as { __SATIN_MIRROR_AUDIT__?: unknown }).__SATIN_MIRROR_AUDIT__
})

/** A 400-row list (one bubble and one label per row) with stubbed layout: row i at y = 60 i. */
function longList() {
  const host = document.createElement('div')
  host.style.overflowY = 'auto'
  document.body.append(host)
  let reads = 0
  const place = (element: Element, top: () => number, height: number) => {
    element.getBoundingClientRect = () => {
      reads++
      return new DOMRect(0, top() - host.scrollTop, 300, height)
    }
  }
  place(host, () => host.scrollTop, 800)
  Object.defineProperty(host, 'scrollHeight', { value: 400 * 60 })
  const shifts = new Map<Element, number>()
  for (let index = 0; index < 400; index++) {
    const row = document.createElement('div')
    const bubble = document.createElement('div')
    const label = document.createElement('span')
    bubble.style.backgroundColor = 'rgb(0, 122, 255)'
    label.textContent = `Message ${index}`
    bubble.append(label)
    row.append(bubble)
    host.append(row)
    place(row, () => index * 60, 56)
    place(bubble, () => index * 60 + (shifts.get(bubble) ?? 0), 56)
    place(label, () => index * 60 + 8 + (shifts.get(bubble) ?? 0), 20)
  }
  return {
    host,
    shifts,
    reads: () => reads,
    resetReads: () => (reads = 0),
  }
}

it('reads only the rows near a windowed capture, and still finds a far row moved into it', () => {
  const list = longList()
  list.host.scrollTop = 12000
  list.host.setAttribute('data-satin-scroll', 'thread')
  list.host.style.setProperty('--satin-scroll-inset-bottom', '60px')
  const range = { top: 11500, bottom: 13300 }
  const first = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  const coldReads = list.reads()
  list.resetReads()
  const second = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  expect(second.nodes).toEqual(first.nodes)
  // Every row's box (400) plus the rows reaching the window, not every element (1,200).
  expect(list.reads()).toBeLessThan(500)
  console.info(JSON.stringify({ coldReads, warmReads: list.reads(), nodes: second.nodes.length }))

  // A restyled bubble of a far row (row 10, y = 600) now paints inside the window.
  const far = list.host.children[10].firstElementChild!
  list.shifts.set(far, 12000)
  far.setAttribute('style', 'background-color: rgb(0, 122, 255); transform: translateY(12000px)')
  const moved = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  expect(moved.nodes.filter(node => node.text === 'Message 10')).toHaveLength(1)
})

it('audits bounded scans against the whole tree after an overflow owner is restyled', () => {
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  const audit = { scans: 0, mismatches: [] as string[] }
  ;(globalThis as { __SATIN_MIRROR_AUDIT__?: typeof audit }).__SATIN_MIRROR_AUDIT__ = audit
  measureMirrorLayout(list.host, 'root', true, 'viewport', range)
  measureMirrorLayout(list.host, 'root', true, 'viewport', range)
  // The ancestor's dimensions stay fixed. Its overflow belongs to the bubble, not the row box.
  const row = list.host.children[10] as HTMLElement
  const bubble = row.firstElementChild!
  list.shifts.set(bubble, 12000)
  row.className = 'overflow-owner-restyled'
  const moved = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  expect(moved.nodes.filter(node => node.text === 'Message 10')).toHaveLength(1)
  expect(audit.scans).toBe(3)
  expect(audit.mismatches).toEqual([])
})

it('excludes the searchable large title from its field backdrop', () => {
  const host = document.createElement('div')
  host.setAttribute('data-satin-searchable', '')
  const title = document.createElement('h1')
  title.setAttribute('data-satin-list-title', 'true')
  title.style.backgroundColor = 'rgb(255, 0, 0)'
  title.style.opacity = '0'
  title.textContent = 'Chats'
  host.append(title)
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 440, 956)
  title.getBoundingClientRect = () => new DOMRect(20, 62, 200, 41)
  const layout = measureMirrorLayout(host, 'root')!
  expect(layout.nodes.some(node => node.sourceElement?.startsWith('h1'))).toBe(false)
})

it('excludes collapsed large titles from the glass backdrop mirror while keeping expanded ones', () => {
  const host = document.createElement('div')
  const title = document.createElement('h1')
  title.setAttribute('data-satin-scroll-title', 'true')
  title.textContent = 'Long Navigation Title'
  host.append(title)
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844)
  title.getBoundingClientRect = () => new DOMRect(20, 40, 340, 41)

  const expanded = measureMirrorLayout(host, 'root')!
  expect(expanded.nodes.some(node => node.sourceElement?.startsWith('h1'))).toBe(true)

  title.setAttribute('data-satin-large-title-collapsed', 'true')
  const collapsed = measureMirrorLayout(host, 'root')!
  expect(collapsed.nodes.some(node => node.sourceElement?.startsWith('h1'))).toBe(false)
})

it('keeps a long-list capture bounded across framework-only ancestor writes', () => {
  const list = longList()
  list.host.scrollTop = 12000
  list.host.setAttribute('data-satin-scroll', 'thread')
  list.host.style.setProperty('--satin-scroll-inset-bottom', '60px')
  const range = { top: 11500, bottom: 13300 }
  const first = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  list.resetReads()
  // Controlled layout can publish the same style again. The final source is
  // unchanged, so this must not reopen every offscreen message subtree.
  list.host.setAttribute('style', list.host.getAttribute('style')!)
  list.host.setAttribute('data-satin-source-ready', 'true')
  const next = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  expect(next.nodes).toEqual(first.nodes)
  expect(list.reads()).toBeLessThan(500)
  list.resetReads()
  list.host.style.setProperty('--satin-scroll-inset-bottom', '104px')
  const grown = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  expect(grown.nodes).toEqual(first.nodes)
  expect(list.reads()).toBeLessThan(500)
})

it('keeps a long-list capture bounded when its scroll indicator ownership changes', () => {
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  const first = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  list.resetReads()
  // Ownership moves between screens on a push and a pop; it styles only the host's scrollbar.
  list.host.setAttribute('data-satin-scroll-indicator-owned', 'true')
  const owned = measureMirrorLayout(list.host, 'root', true, 'viewport', range)!
  expect(owned.nodes).toEqual(first.nodes)
  expect(list.reads()).toBeLessThan(500)
  list.resetReads()
  list.host.removeAttribute('data-satin-scroll-indicator-owned')
  expect(measureMirrorLayout(list.host, 'root', true, 'viewport', range)!.nodes).toEqual(first.nodes)
  expect(list.reads()).toBeLessThan(500)
})

it('culls elements completely outside an ancestor horizontal clip while retaining visible and peeking cards', () => {
  const host = document.createElement('div')
  host.style.overflowY = 'auto'
  const shelf = document.createElement('div')
  shelf.style.overflowX = 'auto'
  shelf.style.overflowY = 'hidden'
  const visible = document.createElement('div')
  visible.style.backgroundColor = 'rgb(10, 20, 30)'
  visible.textContent = 'Visible'
  const peeking = document.createElement('div')
  peeking.style.backgroundColor = 'rgb(20, 30, 40)'
  peeking.textContent = 'Peeking'
  const offscreen = document.createElement('div')
  offscreen.style.backgroundColor = 'rgb(30, 40, 50)'
  offscreen.textContent = 'Offscreen'
  shelf.append(visible, peeking, offscreen)
  host.append(shelf)
  document.body.append(host)

  host.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844)
  shelf.getBoundingClientRect = () => new DOMRect(0, 100, 390, 200)
  visible.getBoundingClientRect = () => new DOMRect(20, 110, 170, 170)
  peeking.getBoundingClientRect = () => new DOMRect(380, 110, 170, 170)
  offscreen.getBoundingClientRect = () => new DOMRect(560, 110, 170, 170)

  const layout = measureMirrorLayout(host, 'root')!
  const texts = layout.nodes.map(node => node.text).filter(Boolean)
  expect(texts).toContain('Visible')
  expect(texts).toContain('Peeking')
  expect(texts).not.toContain('Offscreen')
})

/** The nodes a raster draws for content band `band` (drawSourceNodes' culling, top = 0). */
const drawnIn = (nodes: readonly { y: number; height: number; id: string }[], band: { top: number; bottom: number }) =>
  nodes
    .filter(node => !(node.y + node.height < band.top - 64 || node.y > band.bottom + 64))
    .map(({ id: _id, ...node }) => node)

it('measures an off-band row whose positioned pseudo-element paints inside an exact band', () => {
  const host = document.createElement('div')
  host.style.overflowY = 'auto'
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800)
  const rows = Array.from({ length: 20 }, (_, index) => {
    const row = document.createElement('div')
    row.style.backgroundColor = 'rgb(255, 255, 255)'
    row.getBoundingClientRect = () => new DOMRect(0, index * 100 - host.scrollTop, 400, 40)
    host.append(row)
    return row
  })
  // Row 5 (y = 500) paints a red bar 450 pt above itself, at y = 50.
  const owner = rows[5]!
  owner.className = 'flagged-row'
  const sheet = document.createElement('style')
  sheet.textContent = '.flagged-row::before { content: ""; position: absolute; top: -450px }'
  document.head.append(sheet)
  onTestFinished(() => sheet.remove())
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
    element === owner && pseudo === '::before'
      ? ({
          content: '""',
          display: 'block',
          position: 'absolute',
          backgroundColor: 'rgb(255, 0, 0)',
          height: '40px',
          width: '400px',
          left: '0px',
          right: 'auto',
          top: '-450px',
          bottom: 'auto',
          borderRadius: '0px',
        } as CSSStyleDeclaration)
      : computed(element, pseudo),
  )
  const band = { top: 0, bottom: 120 }
  const whole = measureMirrorLayout(host, 'root', true, 'viewport')!
  expect(whole.nodes.some(node => node.color === 'rgb(255, 0, 0)' && node.y === 50)).toBe(true)
  // A cold bounded scan, then a warm one.
  for (let scan = 0; scan < 2; scan++) {
    const bounded = measureMirrorLayout(host, 'root', true, 'viewport', band, true)!
    expect(drawnIn(bounded.nodes, band)).toEqual(drawnIn(whole.nodes, band))
  }
})

it('measures a fixed child of a wrapper that scrolled out of an exact band', () => {
  const host = document.createElement('div')
  host.style.overflowY = 'auto'
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800)
  const wrapper = document.createElement('div')
  wrapper.getBoundingClientRect = () => new DOMRect(0, 0 - host.scrollTop, 400, 40)
  const fixed = document.createElement('div')
  fixed.style.position = 'fixed'
  fixed.style.backgroundColor = 'rgb(0, 0, 255)'
  // Fixed: at the top of the viewport whatever the scroll offset.
  fixed.getBoundingClientRect = () => new DOMRect(0, 0, 400, 30)
  wrapper.append(fixed)
  host.append(wrapper)
  for (let index = 1; index < 40; index++) {
    const row = document.createElement('div')
    row.style.backgroundColor = 'rgb(255, 255, 255)'
    row.getBoundingClientRect = () => new DOMRect(0, index * 100 - host.scrollTop, 400, 40)
    host.append(row)
  }
  measureMirrorLayout(host, 'root', true, 'viewport', { top: 0, bottom: 120 }, true)
  // The cache holds the wrapper's extent; the host scrolls 1000 pt.
  host.scrollTop = 1000
  const band = { top: 1000, bottom: 1120 }
  const whole = measureMirrorLayout(host, 'root', true, 'viewport')!
  const bounded = measureMirrorLayout(host, 'root', true, 'viewport', band, true)!
  expect(whole.nodes.some(node => node.color === 'rgb(0, 0, 255)' && node.y === 1000)).toBe(true)
  expect(drawnIn(bounded.nodes, band)).toEqual(drawnIn(whole.nodes, band))
})

it('reads every row again after a text size change outside the list', () => {
  const root = document.createElement('div')
  root.setAttribute('data-satin-root', '')
  root.style.fontSize = '17px'
  document.body.append(root)
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  measureMirrorLayout(list.host, 'root', true, 'viewport', range)
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range)
  const warm = list.reads()
  // Dynamic Type: no mutation inside the list, but its subtrees may have moved.
  root.style.fontSize = '23px'
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range)
  expect(list.reads()).toBeGreaterThan(warm * 2)
})

it('does not trust extents recorded without paint for an exact scan', () => {
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  // A plane capture records extents without reading paint; an atlas band then reads paint.
  measureMirrorLayout(list.host, 'root', true, 'viewport', range)
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  // Every element is visited once to learn its paint: about three boxes a row, not one.
  expect(list.reads()).toBeGreaterThan(1000)
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  expect(list.reads()).toBeLessThan(500)
})

it('reads pseudo-element paint in an exact scan only for elements a style rule can give it', () => {
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  const styles = vi.spyOn(window, 'getComputedStyle')
  const pseudoReads = () => styles.mock.calls.filter(([, pseudo]) => pseudo).length
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  // No rule gives any element a positioned ::before/::after: only in-range rows read theirs.
  const unruled = pseudoReads()
  expect(unruled).toBeLessThan(200)
  styles.mockClear()
  const sheet = document.createElement('style')
  // A pseudo-element that can reach 300 pt beyond its row is read; a separator marked contained
  // (and provably so) is not.
  sheet.textContent =
    '.decorated::after { content: ""; position: absolute; top: -300px } .separated::after { content: ""; position: absolute; --satin-mirror-paint: contained; bottom: 0; height: 1px }'
  document.head.append(sheet)
  onTestFinished(() => sheet.remove())
  for (let index = 0; index < 400; index++)
    list.host.children[index]!.classList.add(index % 100 ? 'separated' : 'decorated')
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  // Four decorated rows (both pseudo-elements each), on top of the rows in range.
  expect(pseudoReads()).toBeLessThan(unruled + 2 * 4 + 1)
  expect(pseudoReads()).toBeGreaterThanOrEqual(2 * 4)
})

it('skips rows whose inline style only mentions position in another property', () => {
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  for (const row of list.host.children) (row as HTMLElement).style.setProperty('--satin-row-position', '1')
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  expect(list.reads()).toBeLessThan(500)
})

it.each([
  ['top: 0'],
  // Vertical in a vertical writing mode.
  ['inset-inline-start: 0'],
])('skips rows holding a sticky element without a vertical inset, and not once a rule gives it %s', inset => {
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  const sheet = document.createElement('style')
  // A row's own horizontal scrub source: sticky along x only, it never moves vertically.
  sheet.textContent = '.scrub { position: sticky; left: 0 }'
  document.head.append(sheet)
  onTestFinished(() => sheet.remove())
  for (const row of list.host.children) row.firstElementChild!.classList.add('scrub')
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  expect(list.reads()).toBeLessThan(500)
  // Another rule makes it stick vertically: every row is walked again.
  const vertical = document.createElement('style')
  vertical.textContent = `.scrub { ${inset} }`
  document.head.append(vertical)
  onTestFinished(() => vertical.remove())
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  expect(list.reads()).toBeGreaterThan(1000)
})

it('keeps the extents through an ancestor transition flag or background, not through its class', () => {
  const list = longList()
  list.host.scrollTop = 12000
  const range = { top: 11500, bottom: 13300 }
  onTestFinished(() => {
    document.body.removeAttribute('data-satin-transition-active')
    document.body.removeAttribute('style')
    document.body.removeAttribute('class')
  })
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  document.body.setAttribute('data-satin-transition-active', 'true')
  document.body.style.backgroundColor = 'rgb(244, 245, 247)'
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  expect(list.reads()).toBeLessThan(500)
  document.body.classList.add('compact')
  list.resetReads()
  measureMirrorLayout(list.host, 'root', true, 'viewport', range, true)
  expect(list.reads()).toBeGreaterThan(1000)
})
