// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { planCaptureWindow, windowCoversScrollport } from '../captureWindow.ts'
import {
  budgetedWindow,
  forgetCaptureStamps,
  keptTiles,
  scrollDependentContent,
  stampCapture,
  stampHolds,
  stampState,
  tileFingerprints,
  tileSpan,
  TILES_PER_CAPTURE,
  PROVISIONAL,
  damagedTiles,
  type CaptureTiles,
} from './captureTiles.ts'
import { forgetCaptureScope } from './captureScope.ts'
import { scanMirrorTree } from '../lens/mirrorExtents.ts'

// Tiled capture (captureTiles.ts): the tile grid, what decides a tile's pixels, which tiles a new
// capture keeps, how far a window moves in one capture, and when kept tiles may skip measuring.

afterEach(() => {
  forgetCaptureStamps()
  document.body.innerHTML = ''
})

const node = (y: number, height: number, extra: Record<string, unknown> = {}) => ({
  kind: 'rect',
  id: `n${y}`,
  x: 0,
  y,
  width: 100,
  height,
  color: '#fff',
  ...extra,
})

describe('the tile grid', () => {
  it('is whole device rows at every resolution, the last tile ending with the content', () => {
    for (const resolution of [1, 1.5, 2, 3]) {
      const tile = 512 / resolution
      const span = tileSpan(3 * tile, 3 * tile + 2.5 * tile, resolution)
      expect(span.first).toBe(3)
      expect(span.rows).toEqual([512, 512, 256])
    }
  })

  it('places a tiled window on the grid, covering the scrollport, within one accelerated canvas', () => {
    const resolution = 3
    const tile = 512 / resolution
    for (let scrollTop = 0; scrollTop < 9000; scrollTop += 97) {
      for (const velocity of [-3000, 0, 1000, 3000]) {
        const window = planCaptureWindow({
          scrollTop,
          viewport: 844,
          contentHeight: 9847,
          resolution,
          grow: true,
          velocity,
          tiled: true,
          current: { top: 0, bottom: 1365, viewport: 844 },
        })!
        expect(Math.abs(window.top / tile - Math.round(window.top / tile))).toBeLessThan(1e-9)
        expect(windowCoversScrollport(window, scrollTop, 844, 9847)).toBe(true)
        expect(Math.ceil((window.bottom - window.top) * resolution - 1e-6)).toBeLessThanOrEqual(
          8192,
        )
        if (window.bottom < 9847) expect(window.bottom - window.top).toBeCloseTo(16 * tile, 6)
      }
    }
  })
})

describe('tile fingerprints (seams)', () => {
  const resolution = 3
  const tile = 512 / resolution

  it('a node across a tile boundary is in both tiles, and only in those it reaches', () => {
    const prints = tileFingerprints([node(tile * 2 - 10, 20)], 0, 5, resolution)
    expect(prints.map(print => print.includes('"y":'))).toEqual([false, true, true, false, false])
  })

  it('a node within the 64 pt paint margin of a tile is part of that tile, and one beyond it is not', () => {
    // The raster's paint margin: a node ending 60 pt above a tile still decides that tile (the
    // raster draws it into that tile too: capture.tiles.test.ts, "a node across a tile boundary").
    const prints = tileFingerprints([node(tile - 80, 20)], 0, 3, resolution)
    expect(prints[1]).toContain('"y":')
    // Beyond the margin it does not: a whole raster drops such paint at a window's edge too.
    expect(tileFingerprints([node(tile - 100, 20)], 0, 3, resolution)[1]).toBe('[]')
  })

  it('a sub-pixel position decides the tiles it straddles', () => {
    const prints = tileFingerprints([node(tile + 0.25, 0.5)], 0, 3, resolution)
    expect(prints[0]).toContain('"y":')
    expect(prints[1]).toContain('"y":')
  })

  it('region foreground and generated ids do not decide a tile', () => {
    const plain = tileFingerprints([node(10, 20)], 0, 1, resolution)
    const renamed = tileFingerprints(
      [{ ...node(10, 20), id: 'other' }, node(30, 10, { regionId: 'r' })],
      0,
      1,
      resolution,
    )
    expect(renamed).toEqual(plain)
  })

  it('a change to one row changes only the tiles it reaches', () => {
    const rows = Array.from({ length: 40 }, (_, index) => node(index * 44, 44))
    const before = tileFingerprints(rows, 0, 11, resolution)
    const changed = rows.map((row, index) => (index === 20 ? { ...row, color: '#f00' } : row))
    const after = tileFingerprints(changed, 0, 11, resolution)
    const differing = before.flatMap((print, index) => (print === after[index] ? [] : [index]))
    // Row 20 spans 880..924 pt: tile 5 (853..1024), and tile 4 within the paint margin.
    expect(differing).toEqual([4, 5])
  })
})

describe('kept tiles', () => {
  const held = (first: number, prints: string[], rows = prints.map(() => 512)): CaptureTiles => ({
    first,
    fingerprints: prints,
    rows,
    key: 'k',
    stamp: {} as CaptureTiles['stamp'],
  })

  it('a tile drawn without its photo is never kept, whether measured again or not', () => {
    const prints = ['a', PROVISIONAL + 'b', 'c']
    expect(keptTiles(held(0, prints), 0, [512, 512, 512], 'k')).toEqual([0, 2])
    expect(keptTiles(held(0, prints), 0, [512, 512, 512], 'k', ['a', 'b', 'c'])).toEqual([0, 2])
  })

  it('a moved window keeps the tiles both positions hold', () => {
    expect(keptTiles(held(4, ['a', 'b', 'c', 'd']), 6, [512, 512, 512, 512], 'k')).toEqual([6, 7])
  })

  it('a changed tile is drawn again; the others are kept', () => {
    const prints = ['a', 'b', 'c', 'd']
    expect(keptTiles(held(0, prints), 0, [512, 512, 512, 512], 'k', ['a', 'B', 'c', 'd'])).toEqual([
      0, 2, 3,
    ])
  })

  it('nothing is kept across another width, resolution, appearance or fill', () => {
    expect(keptTiles(held(0, ['a']), 0, [512], 'other')).toEqual([])
  })

  it('a last tile that ended with the content is not kept once the content goes on', () => {
    expect(keptTiles(held(0, ['a', 'b'], [512, 200]), 0, [512, 512], 'k')).toEqual([0])
  })
})

describe('one capture adds a bounded number of tiles', () => {
  const resolution = 3
  const tile = 512 / resolution
  const scroll = { top: 3000, viewport: 844, contentHeight: 20000, velocity: 3000 }
  const window = (first: number, count: number) => ({
    top: first * tile,
    bottom: (first + count) * tile,
    viewport: 844,
  })

  it('a far target is approached TILES_PER_CAPTURE tiles at a time, in the direction of travel', () => {
    const current = window(10, 16)
    const target = window(15, 16)
    const step = budgetedWindow(current, target, scroll, resolution)!
    expect(step.top / tile).toBeCloseTo(10 + TILES_PER_CAPTURE, 6)
    expect((step.bottom - step.top) / tile).toBeCloseTo(16, 6)
    // Every step between two windows that cover the scrollport covers it.
    expect(windowCoversScrollport(step, scroll.top, scroll.viewport, scroll.contentHeight)).toBe(
      true,
    )
  })

  it('an entry window grows towards the travel first', () => {
    const entry = { ...scroll, top: 2600 }
    const step = budgetedWindow(window(14, 8), window(12, 16), entry, resolution)!
    expect(step.top / tile).toBeCloseTo(14, 6)
    expect(step.bottom / tile).toBeCloseTo(22 + TILES_PER_CAPTURE, 6)
  })

  it('a near target is taken whole', () => {
    expect(budgetedWindow(window(10, 16), window(12, 16), scroll, resolution)).toEqual(
      window(12, 16),
    )
  })

  it('a window that no longer covers the scrollport (a jump, an outrun) moves all the way', () => {
    const far = { ...scroll, top: 9000 }
    expect(budgetedWindow(window(10, 16), window(50, 16), far, resolution)).toEqual(window(50, 16))
  })
})

describe('stamps: kept tiles skip measuring only while nothing they depend on changed', () => {
  const list = () => {
    const host = document.createElement('div')
    host.innerHTML =
      '<div class="row"><span>One</span></div><div class="row"><span>Two</span></div>'
    document.body.append(host)
    return host
  }

  it('holds across a plain scroll', () => {
    const host = list()
    const stamp = stampCapture(host)
    host.scrollTop = 400
    expect(stampHolds(stamp)).toBe(true)
  })

  it('ends with a change in the subtree', async () => {
    const host = list()
    const stamp = stampCapture(host)
    host.querySelector('span')!.textContent = 'Changed'
    await Promise.resolve()
    expect(stampHolds(stamp)).toBe(false)
  })

  it('ends with an attribute change on an ancestor (a style that restyles the rows)', async () => {
    const host = list()
    const stamp = stampCapture(host)
    document.body.setAttribute('data-theme', 'dark')
    await Promise.resolve()
    expect(stampHolds(stamp)).toBe(false)
  })

  it("ends with a horizontal scroll (a capture holds the host's width only)", () => {
    const host = list()
    const stamp = stampCapture(host)
    host.scrollLeft = 30
    expect(stampHolds(stamp)).toBe(false)
  })

  it('holds through pointer and focus events on rows whose state no style reads', () => {
    const host = list()
    const stamp = stampCapture(host)
    const span = host.querySelector('span')!
    for (const type of ['pointerover', 'pointerdown', 'pointercancel', 'pointerout', 'focusin'])
      span.dispatchEvent(new Event(type, { bubbles: true }))
    expect(stampState(stamp)).toEqual({ holds: true, damaged: [] })
  })

  it('a newer stamp of the same host replaces it', () => {
    const host = list()
    const stamp = stampCapture(host)
    stampCapture(host)
    expect(stampHolds(stamp)).toBe(false)
  })

  it('content that follows the scroll (vertically sticky) puts the scroll offset in the stamp', () => {
    const host = list()
    host.insertAdjacentHTML(
      'afterbegin',
      '<header style="position: sticky; top: 0px"><span>Section</span></header>',
    )
    expect(scrollDependentContent(host)).toBe(true)
    const stamp = stampCapture(host)
    host.scrollTop = 400
    expect(stampHolds(stamp)).toBe(false)
  })

  it('horizontally sticky content and the search drawer do not follow the vertical scroll', () => {
    const host = list()
    host.insertAdjacentHTML(
      'afterbegin',
      '<div style="position: sticky; left: 0px"><span>Swipe</span></div>' +
        '<div data-satin-search style="position: sticky; top: 0px"><span>Search</span></div>',
    )
    expect(scrollDependentContent(host)).toBe(false)
  })

  it('tracks sticky rules added to an existing sheet before the next capture', () => {
    const host = list()
    host.insertAdjacentHTML('afterbegin', '<header><span>Section</span></header>')
    const style = document.createElement('style')
    style.textContent = 'header { color: red }'
    document.head.append(style)
    try {
      expect(scrollDependentContent(host)).toBe(false)
      style.textContent = 'header { position: sticky; top: 0px }'
      expect(getComputedStyle(host.querySelector('header')!).position).toBe('sticky')
      const stamp = stampCapture(host)
      host.scrollTop = 400
      expect(stampHolds(stamp)).toBe(false)
    } finally {
      style.remove()
    }
  })

  it('fixed content inside the plane follows the scroll', () => {
    const host = list()
    host.insertAdjacentHTML(
      'beforeend',
      '<div style="position: fixed; top: 10px"><span>Pin</span></div>',
    )
    expect(scrollDependentContent(host)).toBe(true)
  })
})

describe('stamps: a change that can restyle only one row damages that row, not the plane', () => {
  const ROW = 44
  /** A list of rows laid out every ROW points, measured once (the extents a capture records). */
  const rows = (css: string, rowHtml = '<span>Row</span>') => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    const screen = document.createElement('div')
    screen.className = 'screen'
    const host = document.createElement('div')
    host.className = 'list'
    host.innerHTML = Array.from({ length: 6 }, () => `<div class="row">${rowHtml}</div>`).join('')
    screen.append(host)
    document.body.append(screen)
    const heights = new Map<Element, number>()
    const box = (element: Element) => {
      const row = element.closest('.row')
      const index = row ? [...host.children].indexOf(row) : -1
      const top = index < 0 ? 0 : index * ROW - host.scrollTop
      const height = index < 0 ? 6 * ROW : (heights.get(element) ?? ROW)
      return { x: 0, y: top, left: 0, top, right: 390, bottom: top + height, width: 390, height }
    }
    for (const element of [host, ...host.querySelectorAll('*')])
      Object.defineProperty(element, 'getBoundingClientRect', { value: () => box(element) })
    scanMirrorTree(host, { top: -1e6, bottom: 1e6 }, false, () => {})
    const stamp = stampCapture(host)
    const resize = (element: Element, height: number) => heights.set(element, height)
    return {
      host,
      stamp,
      row: (index: number) => host.children[index] as HTMLElement,
      resize,
      style,
    }
  }
  afterEach(() => {
    for (const style of document.head.querySelectorAll('style')) style.remove()
    forgetCaptureScope()
  })

  it('a press on a row whose :active a style reads damages that row', () => {
    const { stamp, row } = rows('.row:active { background: red }')
    row(3)
      .querySelector('span')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const state = stampState(stamp)
    expect(state.holds && state.damaged.map(entry => entry.element)).toEqual([row(3)])
  })

  it('a focus change damages the row whose :focus-within a style reads', () => {
    const { stamp, row } = rows('.row:focus-within { background: red }')
    row(1)
      .querySelector('span')!
      .dispatchEvent(new Event('focusin', { bubbles: true }))
    const state = stampState(stamp)
    expect(state.holds && state.damaged.map(entry => entry.element)).toEqual([row(1)])
  })

  it('a press on a link or a form control damages it, whatever the page styles say', () => {
    const { stamp, row } = rows('', '<button>Play</button>')
    row(2)
      .querySelector('button')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const state = stampState(stamp)
    expect(state.holds && state.damaged.map(entry => entry.element)).toEqual([
      row(2).querySelector('button'),
    ])
  })

  it('a focus style read through :has() does not widen a pointer press', () => {
    const { stamp, row } = rows('.row:has(> input:focus) { background: red }')
    row(2)
      .querySelector('span')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(stampState(stamp)).toEqual({ holds: true, damaged: [] })
  })

  it('ends when the pressed row changes size (everything below it moves)', () => {
    const { stamp, row, resize } = rows('.row:active { padding: 20px }')
    row(3)
      .querySelector('span')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }))
    resize(row(3), ROW + 40)
    expect(stampState(stamp)).toEqual({ holds: false, ended: 'damaged element resized' })
  })

  it('ends when a state is read across siblings, or above the rows', () => {
    const across = rows('.row:hover + .row { background: red }')
    across.row(1).dispatchEvent(new Event('pointerover', { bubbles: true }))
    expect(stampState(across.stamp).holds).toBe(false)
    forgetCaptureScope()
    across.style.remove()
    document.body.innerHTML = ''
    const above = rows('.screen:active .row { background: red }')
    above.row(1).dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(stampState(above.stamp)).toEqual({ holds: false, ended: 'interaction above its rows' })
  })

  it("a row's own data attribute that only its subtree's styles read damages that row", async () => {
    const { stamp, row } = rows("[data-source='dormant'] > span { color: red }")
    row(4).dataset.source = 'dormant'
    await Promise.resolve()
    const state = stampState(stamp)
    expect(state.holds && state.damaged.map(entry => entry.element)).toEqual([row(4)])
  })

  it('ends with an attribute read across siblings, or one that is not a data attribute', async () => {
    const across = rows("[data-source='dormant'] + .row { color: red }")
    across.row(4).dataset.source = 'dormant'
    await Promise.resolve()
    expect(stampState(across.stamp)).toMatchObject({ holds: false })
    forgetCaptureScope()
    across.style.remove()
    document.body.innerHTML = ''
    const own = rows('.open > span { color: red }')
    own.row(4).classList.add('open')
    await Promise.resolve()
    expect(stampState(own.stamp)).toEqual({ holds: false, ended: 'mutation attribute class' })
  })

  it('reads adopted style sheets: a state they read across siblings ends the stamp', () => {
    const { stamp, row } = rows('')
    const adopted = new CSSStyleSheet()
    adopted.replaceSync('.row:hover + .row { background: red }')
    document.adoptedStyleSheets = [adopted]
    try {
      row(1).dispatchEvent(new Event('pointerover', { bubbles: true }))
      expect(stampState(stamp).holds).toBe(false)
    } finally {
      document.adoptedStyleSheets = []
    }
  })

  it('ends when a rule is inserted, or an adopted sheet replaced, after the stamp', async () => {
    const inserted = rows("[data-source='dormant'] > span { color: red }")
    inserted.style.sheet!.insertRule("[data-source='dormant'] + .row { color: red }")
    inserted.row(4).dataset.source = 'dormant'
    await Promise.resolve()
    expect(stampState(inserted.stamp)).toEqual({ holds: false, ended: 'style rules changed' })
    forgetCaptureScope()
    inserted.style.remove()
    document.body.innerHTML = ''
    const adopted = new CSSStyleSheet()
    adopted.replaceSync('.row:active { background: red }')
    document.adoptedStyleSheets = [adopted]
    try {
      const replaced = rows('')
      adopted.replaceSync('.row:active + .row { background: red }')
      expect(stampState(replaced.stamp)).toEqual({ holds: false, ended: 'style rules changed' })
    } finally {
      document.adoptedStyleSheets = []
    }
  })

  it('takes a shadow host as state-bearing: its own rules are not readable from here', () => {
    const { stamp, row } = rows('')
    const host = row(2).querySelector('span')!
    host.attachShadow({ mode: 'open' })
    host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const state = stampState(stamp)
    expect(state.holds && state.damaged.map(entry => entry.element)).toEqual([host])
  })

  it("a nested scroller's scroll damages that scroller", () => {
    const { stamp, row } = rows('', '<div class="scrub"><span>Row</span></div>')
    const scrub = row(2).querySelector('.scrub')!
    scrub.dispatchEvent(new Event('scroll'))
    const state = stampState(stamp)
    expect(state.holds && state.damaged.map(entry => entry.element)).toEqual([scrub])
  })

  it('damages the tiles a row reaches, with the paint margin', () => {
    const { host, row } = rows('')
    const extent = { width: 390, height: ROW, above: 0, below: 0 }
    // Row 3 spans 132..176 pt; with the 64 pt margin, 68..240: tiles 0 and 1 of 170.67 pt.
    expect(damagedTiles(host, { element: row(3), extent: { ...extent, top: 132 } }, 3)).toEqual([
      0, 1,
    ])
    expect(damagedTiles(host, { element: row(0), extent: { ...extent, top: 0 } }, 3)).toEqual([
      -1, 0,
    ])
    // Measured at 400 pt (a transform moved it since): where it was (336..508 pt with the
    // margin, tiles 1 and 2) is damaged too.
    expect(damagedTiles(host, { element: row(0), extent: { ...extent, top: 400 } }, 3)).toEqual([
      -1, 0, 1, 2,
    ])
  })
})
