// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { armRowSourceNearViewport } from './rowSourceArming.ts'

let report: (entries: { target: Element; isIntersecting: boolean }[]) => void

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof report) {
        report = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** A list of swipeable rows, each armed as RowActions arms it. */
function list(count: number) {
  const scroller = document.createElement('div')
  scroller.dataset.satinScroll = 'list'
  document.body.append(scroller)
  const rows = Array.from({ length: count }, () => {
    const row = document.createElement('div')
    scroller.append(row)
    return row
  })
  const stops = rows.map(armRowSourceNearViewport)
  return { scroller, rows, stop: () => stops.forEach(stop => stop()) }
}

function near(rows: HTMLElement[], first: number, last: number) {
  report(
    rows.map((row, index) => ({ target: row, isIntersecting: index >= first && index <= last })),
  )
}

it('settles a fling by writing only the rows it brought near or took away', () => {
  const { scroller, rows, stop } = list(120)
  near(rows, 0, 13)
  vi.advanceTimersByTime(200)
  expect(rows.filter(row => row.dataset.satinRowSource === 'dormant')).toHaveLength(106)

  const writes = new MutationObserver(() => {})
  writes.observe(scroller, {
    attributes: true,
    subtree: true,
    attributeFilter: ['data-satin-row-source'],
  })
  scroller.dispatchEvent(new Event('scroll'))
  near(rows, 50, 63)
  vi.advanceTimersByTime(200)
  const written = new Set(
    writes.takeRecords().map(record => rows.indexOf(record.target as HTMLDivElement)),
  )
  writes.disconnect()

  // Rows 0–13 left and rows 50–63 arrived: 28 rows, whatever the length of the list.
  expect([...written].sort((left, right) => left - right)).toEqual([
    ...Array.from({ length: 14 }, (_, index) => index),
    ...Array.from({ length: 14 }, (_, index) => 50 + index),
  ])
  stop()
})

it('settles a row that was being swiped at rest once its swipe ends', () => {
  const { rows, stop } = list(20)
  near(rows, 0, 19)
  vi.advanceTimersByTime(200)
  rows[3]!.dataset.satinSwipeActive = 'true'
  near(rows, 10, 19)
  vi.advanceTimersByTime(200)
  // The swiped row keeps its live source while the others go dormant.
  expect(rows[2]!.dataset.satinRowSource).toBe('dormant')
  expect(rows[3]!.dataset.satinRowSource).toBeUndefined()
  delete rows[3]!.dataset.satinSwipeActive
  vi.advanceTimersByTime(1000)
  expect(rows[3]!.dataset.satinRowSource).toBe('dormant')
  stop()
})

it('batches re-arm recentre to one layout read and retries if clientWidth is temporarily zero', () => {
  const { rows, stop } = list(20)
  let width = 390
  let widthReads = 0
  const scrubs = rows.slice(0, 4).map(row => {
    const scrub = document.createElement('div')
    scrub.dataset.satinRowScrub = 'true'
    Object.defineProperty(scrub, 'clientWidth', {
      get: () => {
        widthReads++
        return width
      },
      configurable: true,
    })
    scrub.scrollLeft = 780
    row.append(scrub)
    return scrub
  })

  near(rows, 0, 5)
  vi.advanceTimersByTime(200)
  // Scroll rows 0-3 off-screen so they go dormant and WebKit clamps scrollLeft to 0.
  near(rows, 10, 19)
  vi.advanceTimersByTime(200)
  for (const scrub of scrubs) scrub.scrollLeft = 0

  // Re-arming all 4 rows in one settle reads clientWidth ONCE and recentres all 4.
  widthReads = 0
  near(rows, 0, 5)
  vi.advanceTimersByTime(200)
  expect(widthReads).toBe(1)
  for (let i = 0; i < 4; i++) {
    expect(rows[i]!.dataset.satinRowSource).toBeUndefined()
    expect(scrubs[i]!.scrollLeft).toBe(780)
  }

  // If clientWidth reads 0 (e.g. offscreen/hidden), rows retry once layout is non-zero.
  near(rows, 10, 19)
  vi.advanceTimersByTime(200)
  for (const scrub of scrubs) scrub.scrollLeft = 0
  width = 0
  near(rows, 0, 5)
  vi.advanceTimersByTime(200)
  expect(rows[0]!.dataset.satinRowSource).toBe('dormant')
  width = 390
  vi.advanceTimersByTime(450)
  expect(rows[0]!.dataset.satinRowSource).toBeUndefined()
  expect(scrubs[0]!.scrollLeft).toBe(780)
  stop()
})
