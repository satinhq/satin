// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armRowSourceNearViewport } from './rowSourceArming.ts'

let report: (entries: { target: Element; isIntersecting: boolean }[]) => void

const sizes = new Map<Element, () => void>()
beforeEach(() => {
  sizes.clear()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      notify: ResizeObserverCallback
      constructor(notify: ResizeObserverCallback) {
        this.notify = notify
      }
      observe(element: Element) {
        this.report = () =>
          this.notify(
            [{ target: element } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          )
        sizes.set(element, this.report)
      }
      disconnect() {
        for (const [target, callback] of sizes) if (callback === this.report) sizes.delete(target)
      }
      report?: () => void
    },
  )
  vi.useFakeTimers()
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      disconnected = false
      constructor(callback: typeof report) {
        // A disconnected observer reports nothing more, as a real one.
        report = entries => {
          if (!this.disconnected) callback(entries)
        }
      }
      observe() {}
      unobserve() {}
      disconnect() {
        this.disconnected = true
      }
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

it('settles a row that was being swiped at rest once its swipe ends', async () => {
  const { rows, stop } = list(20)
  near(rows, 0, 19)
  vi.advanceTimersByTime(200)
  rows[3]!.dataset.satinSwipeActive = 'true'
  near(rows, 10, 19)
  vi.advanceTimersByTime(200)
  // The swiped row keeps its live source while the others go dormant.
  expect(rows[2]!.dataset.satinRowSource).toBe('dormant')
  expect(rows[3]!.dataset.satinRowSource).toBeUndefined()
  expect.soft(vi.getTimerCount()).toBe(0)
  delete rows[3]!.dataset.satinSwipeActive
  await Promise.resolve()
  vi.advanceTimersByTime(1000)
  expect(rows[3]!.dataset.satinRowSource).toBe('dormant')
  stop()
})

it('reads all rearming widths before parking and retries if clientWidth is temporarily zero', () => {
  const { rows, stop } = list(20)
  let width = 390
  const operations: string[] = []
  const scrubs = rows.slice(0, 4).map(row => {
    const scrub = document.createElement('div')
    scrub.dataset.satinRowScrub = 'true'
    Object.defineProperty(scrub, 'clientWidth', {
      get: () => {
        operations.push('read')
        return width
      },
      configurable: true,
    })
    let offset = 780
    Object.defineProperty(scrub, 'scrollLeft', {
      get: () => offset,
      set: value => {
        operations.push('write')
        offset = value
      },
    })
    row.append(scrub)
    return scrub
  })

  near(rows, 0, 5)
  vi.advanceTimersByTime(200)
  // Scroll rows 0-3 off-screen so they go dormant and WebKit clamps scrollLeft to 0.
  near(rows, 10, 19)
  vi.advanceTimersByTime(200)
  for (const scrub of scrubs) scrub.scrollLeft = 0

  operations.length = 0
  near(rows, 0, 5)
  vi.advanceTimersByTime(200)
  expect(operations).toEqual(['read', 'read', 'read', 'read', 'write', 'write', 'write', 'write'])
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
  operations.length = 0
  vi.advanceTimersByTime(10000)
  expect.soft(operations.length).toBe(0)
  width = 390
  for (const scrub of scrubs) sizes.get(scrub)?.()
  vi.advanceTimersByTime(450)
  expect(rows[0]!.dataset.satinRowSource).toBeUndefined()
  expect(scrubs[0]!.scrollLeft).toBe(780)
  stop()
})

describe('at mount', () => {
  /** A list 400 tall at y = 0 holding `count` rows 44 tall, each with a scroll source `width`
   * wide. */
  function sized(count: number, height = 400, width = 360) {
    const scroller = document.createElement('div')
    scroller.dataset.satinScroll = 'list'
    document.body.append(scroller)
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 360, height)
    const rows = Array.from({ length: count }, (_, index) => {
      const row = document.createElement('div')
      const scrub = document.createElement('div')
      scrub.dataset.satinRowScrub = 'true'
      Object.defineProperty(scrub, 'clientWidth', {
        value: width,
        configurable: true,
        writable: true,
      })
      row.append(scrub)
      scroller.append(row)
      row.getBoundingClientRect = () => new DOMRect(0, index * 44, 360, 44)
      return row
    })
    const stops = rows.map(armRowSourceNearViewport)
    return { scroller, rows, stops, stop: () => stops.forEach(stop => stop()) }
  }
  const scrubOf = (row: HTMLElement) => row.firstElementChild as HTMLElement

  it('arms the rows on or near screen before the first paint, and leaves the far ones dormant', async () => {
    const { rows, stop } = sized(40)
    // Every row is dormant as its effect runs.
    expect(rows.every(row => row.dataset.satinRowSource === 'dormant')).toBe(true)
    await Promise.resolve()
    // Within 50% of the list's height (200 below its 400): rows 0-13 are armed, with their
    // source resting two panes in so either edge can swipe at once.
    expect(rows.slice(0, 14).every(row => row.dataset.satinRowSource === undefined)).toBe(true)
    expect(rows.slice(0, 14).every(row => scrubOf(row).scrollLeft === 720)).toBe(true)
    expect(rows.slice(14).every(row => row.dataset.satinRowSource === 'dormant')).toBe(true)
    stop()
  })

  it('leaves the rows of a hidden list to the observer, which arms the near ones once it shows', async () => {
    const { rows, stop } = sized(40, 0)
    await Promise.resolve()
    expect(rows.every(row => row.dataset.satinRowSource === 'dormant')).toBe(true)
    // Shown: the observer reports the rows near its visible part.
    near(rows, 0, 9)
    vi.advanceTimersByTime(200)
    expect(rows.slice(0, 10).every(row => row.dataset.satinRowSource === undefined)).toBe(true)
    expect(rows.slice(10).every(row => row.dataset.satinRowSource === 'dormant')).toBe(true)
    stop()
  })

  it('arms a far row once a scroll brings it near, by the time the list rests', async () => {
    const { scroller, rows, stop } = sized(40)
    await Promise.resolve()
    expect(rows[30]!.dataset.satinRowSource).toBe('dormant')
    // A programmatic scroll (or a restored position) reveals rows 26-39.
    scroller.dispatchEvent(new Event('scroll'))
    near(rows, 26, 39)
    vi.advanceTimersByTime(100)
    expect(rows[30]!.dataset.satinRowSource).toBe('dormant')
    vi.advanceTimersByTime(200)
    expect(rows[30]!.dataset.satinRowSource).toBeUndefined()
    expect(rows[0]!.dataset.satinRowSource).toBe('dormant')
    stop()
  })

  it('keeps a hidden list alive when one of its undecided rows leaves', async () => {
    const { rows, stops, stop } = sized(40, 0)
    await Promise.resolve()
    // A row unmounts while the list is still hidden: the others keep their observer.
    stops[39]!()
    near(rows.slice(0, 39), 0, 9)
    vi.advanceTimersByTime(200)
    expect(rows.slice(0, 10).every(row => row.dataset.satinRowSource === undefined)).toBe(true)
    stops.slice(0, 39).forEach(cleanup => cleanup())
    void stop
  })

  it('rests each list’s sources at its own width when two lists mount in one task', async () => {
    const sidebar = sized(5, 400, 300)
    const content = sized(5, 400, 360)
    await Promise.resolve()
    expect(sidebar.rows.every(row => scrubOf(row).scrollLeft === 600)).toBe(true)
    expect(content.rows.every(row => scrubOf(row).scrollLeft === 720)).toBe(true)
    sidebar.stop()
    content.stop()
  })

  it('parks each row at its own width when a hidden list appears and retries only unsized rows', async () => {
    const { rows, stop } = sized(3, 0)
    await Promise.resolve()
    const scrubs = rows.map(scrubOf)
    Object.defineProperty(scrubs[1], 'clientWidth', { value: 160 })
    Object.defineProperty(scrubs[2], 'clientWidth', { value: 0 })
    near(rows, 0, 2)
    vi.advanceTimersByTime(200)
    expect(scrubs.map(scrub => scrub.scrollLeft)).toEqual([720, 320, 0])
    expect(rows[2].dataset.satinRowSource).toBe('dormant')
    Object.defineProperty(scrubs[2], 'clientWidth', { value: 240 })
    for (const notify of [...sizes.values()]) notify()
    vi.advanceTimersByTime(400)
    expect(scrubs[2].scrollLeft).toBe(480)
    stop()
  })

  it('leaves a near row whose source has no width yet dormant until it is sized', async () => {
    const { rows, stop } = sized(5, 400, 0)
    await Promise.resolve()
    expect(rows.every(row => row.dataset.satinRowSource === 'dormant')).toBe(true)
    for (const row of rows) (scrubOf(row) as { clientWidth: number }).clientWidth = 360
    for (const notify of [...sizes.values()]) notify()
    vi.advanceTimersByTime(400)
    expect(rows.every(row => row.dataset.satinRowSource === undefined)).toBe(true)
    expect(rows.every(row => scrubOf(row).scrollLeft === 720)).toBe(true)
    stop()
  })
})

it('defers pending rows while hidden and ignores stale reports after teardown', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { rows, stop } = list(1)
  const scrub = document.createElement('div')
  scrub.dataset.satinRowScrub = 'true'
  rows[0]!.append(scrub)
  try {
    near(rows, 0, 0)
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(10000)
    expect(sizes.size).toBe(0)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(1)
    const stale = sizes.get(scrub)!
    expect(stale).toBeTypeOf('function')
    stop()
    expect(sizes.size).toBe(0)
    Object.defineProperty(scrub, 'clientWidth', { value: 320 })
    stale()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    hidden.mockRestore()
  }
})
