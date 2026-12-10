// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { observeNavigationEdge } from './navigationEdge.ts'
import { setProgrammaticScrollTop } from '../scroll/nativeScroll.ts'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Dispatch a scroll event carrying its own frame time, as WebKit's scroll events do. */
function scrollEventAt(scroller: HTMLElement, top: number, at: number) {
  scroller.scrollTop = top
  const event = new Event('scroll')
  Object.defineProperty(event, 'timeStamp', { value: at })
  scroller.dispatchEvent(event)
}

// Owner, Oct 17 (Music Library, light): once "Recently Added" pinned, the top of the screen
// changed from the bar's faded edge to a strongly coloured blur that ran straight into the status
// band. Natively the material is the same with or without a pinned header (iOS 27.0 List fixture),
// so the bar's edge yields its material to the header but keeps its fitted-viewport cap.
it('yields the bar edge to a pinned plain-list header and keeps the edge marked while pinned', async () => {
  document.body.innerHTML = `
    <div id="host"><div id="edge" data-satin-scroll-edge="true"></div></div>
    <div id="list" data-satin-list="plain">
      <section id="section" data-satin-list-section="true">
        <div id="header" data-satin-section-header="true"></div>
      </section>
    </div>`
  const get = (id: string) => document.getElementById(id)!
  const edge = get('edge'),
    scroller = get('list'),
    header = get('header')
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  const rect = (element: HTMLElement, top: number, height: number) =>
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 440, height))
  rect(edge, -62, 116)
  rect(scroller, 0, 956)
  // Scrolled: the section's top has passed under the bar and its header holds at 54.
  rect(get('section'), -400, 1400)
  rect(header, 54, 40)
  scroller.scrollTop = 460

  const release = observeNavigationEdge(edge, scroller, false)
  expect(header.getAttribute('data-satin-section-header-pinned')).toBe('true')
  expect(header.style.getPropertyValue('--satin-pinned-header-reach')).toBe('54px')
  // The header carries the material, so the edge's own layer is off; the cap stays (CSS).
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(true)

  // Scrolled back: the header sits at its section's top again and nothing is pinned.
  rect(get('section'), 200, 1400)
  rect(header, 200, 40)
  scroller.setAttribute('data-satin-scroll-edge-hidden', 'false')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(header.hasAttribute('data-satin-section-header-pinned')).toBe(false)
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(false)

  // Releasing the observer while pinned also releases the yield.
  rect(get('section'), -400, 1400)
  rect(header, 54, 40)
  scroller.setAttribute('data-satin-scroll-edge-hidden', '')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(true)
  release()
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(false)
  expect(header.hasAttribute('data-satin-section-header-pinned')).toBe(false)
})

function setupSectionedList(sectionHeights: readonly number[]) {
  document.body.innerHTML = `
    <div id="host"><div id="edge" data-satin-scroll-edge="true"></div></div>
    <div id="list" data-satin-list="plain"></div>`
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('list')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -62, 440, 116))
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 956))

  const stickyOffset = 54
  const headerHeight = 40
  const sections: {
    section: HTMLElement
    header: HTMLElement
    rows: HTMLElement
    item: HTMLElement
    height: number
  }[] = []
  let scale = 1

  const bindGeometry = (entry: { section: HTMLElement; header: HTMLElement; height: number }) => {
    const startOf = () => {
      let y = 0
      for (const s of sections) {
        if (s === entry) break
        y += s.height
      }
      return y
    }
    vi.spyOn(entry.section, 'getBoundingClientRect').mockImplementation(() => {
      const top = (startOf() - scroller.scrollTop) * scale
      return new DOMRect(0, top, 440 * scale, entry.height * scale)
    })
    vi.spyOn(entry.header, 'getBoundingClientRect').mockImplementation(() => {
      const natural = (startOf() - scroller.scrollTop) * scale
      const limit = (startOf() + entry.height - headerHeight - scroller.scrollTop) * scale
      const top = Math.min(limit, Math.max(natural, stickyOffset * scale))
      return new DOMRect(0, top, 440 * scale, headerHeight * scale)
    })
  }

  const listContent = document.createElement('div')
  listContent.dataset.satinListContent = 'true'
  vi.spyOn(listContent, 'getBoundingClientRect').mockImplementation(
    () =>
      new DOMRect(
        0,
        -scroller.scrollTop * scale,
        440 * scale,
        sections.reduce((sum, s) => sum + s.height, 0) * scale,
      ),
  )
  scroller.append(listContent)

  for (let i = 0; i < sectionHeights.length; i++) {
    // Real ListForm nesting: scroller > content > item > section > header/rows (exercises subtree MO).
    const item = document.createElement('div')
    item.dataset.satinListItem = 'true'
    const section = document.createElement('section')
    section.dataset.satinListSection = 'true'
    const header = document.createElement('div')
    header.dataset.satinSectionHeader = 'true'
    header.textContent = `Section ${i}`
    const rows = document.createElement('div')
    rows.dataset.satinSectionRows = 'true'
    const rowEl = document.createElement('div')
    rowEl.textContent = `Row ${i}.0`
    rows.append(rowEl)
    section.append(header, rows)
    item.append(section)
    listContent.append(item)
    const entry = { section, header, rows, item, height: sectionHeights[i]! }
    sections.push(entry)
    bindGeometry(entry)
  }

  const scrollTo = (y: number) => {
    scroller.scrollTop = y
    scroller.dispatchEvent(new Event('scroll'))
  }

  return {
    edge,
    scroller,
    listContent,
    sections,
    bindGeometry,
    scrollTo,
    setScale: (next: number) => {
      scale = next
    },
  }
}

it('caches headers on steady scroll with zero DOM queries, early exit, and strict reads-before-writes', () => {
  const { edge, scroller, sections, scrollTo } = setupSectionedList([500, 500, 500, 500])
  const ops: ('read' | 'write')[] = []
  const origSetAttr = Element.prototype.setAttribute
  const origSetProp = CSSStyleDeclaration.prototype.setProperty
  const release = observeNavigationEdge(edge, scroller, false)

  const qsa = vi.spyOn(scroller, 'querySelectorAll')
  const qs = vi.spyOn(scroller, 'querySelector')
  const edgeRect = vi.spyOn(edge, 'getBoundingClientRect')
  const edgeClientRects = vi.spyOn(edge, 'getClientRects')
  const lastHeaderRect = vi.spyOn(sections[3]!.header, 'getBoundingClientRect')
  qsa.mockClear()
  qs.mockClear()
  edgeRect.mockClear()
  edgeClientRects.mockClear()
  lastHeaderRect.mockClear()

  // Wrap reads and writes on the active headers and edge to verify strict read-then-write order.
  for (const s of sections) {
    const prevH = vi.mocked(s.header.getBoundingClientRect).getMockImplementation()!
    vi.spyOn(s.header, 'getBoundingClientRect').mockImplementation(() => {
      ops.push('read')
      return prevH()
    })
    const prevS = vi.mocked(s.section.getBoundingClientRect).getMockImplementation()!
    vi.spyOn(s.section, 'getBoundingClientRect').mockImplementation(() => {
      ops.push('read')
      return prevS()
    })
    vi.spyOn(s.header, 'setAttribute').mockImplementation(function (
      this: Element,
      name: string,
      value: string,
    ) {
      ops.push('write')
      return origSetAttr.call(this, name, value)
    })
    vi.spyOn(s.header.style, 'setProperty').mockImplementation(function (
      this: CSSStyleDeclaration,
      prop: string,
      val: string | null,
    ) {
      ops.push('write')
      return origSetProp.call(this, prop, val)
    })
  }
  vi.spyOn(edge, 'setAttribute').mockImplementation(function (
    this: Element,
    name: string,
    value: string,
  ) {
    ops.push('write')
    return origSetAttr.call(this, name, value)
  })

  // Scroll through section 0 pinning and push-off into section 1, checking read->write order per frame.
  let checkedFrames = 0
  for (const y of [100, 420, 470, 520, 600]) {
    ops.length = 0
    scrollTo(y)
    const firstWrite = ops.indexOf('write')
    const lastRead = ops.lastIndexOf('read')
    if (firstWrite !== -1 && lastRead !== -1) {
      checkedFrames++
      expect(lastRead).toBeLessThan(firstWrite)
    }
  }
  expect(checkedFrames).toBeGreaterThan(0)

  expect(qsa).not.toHaveBeenCalled()
  expect(qs).not.toHaveBeenCalled()
  expect(edgeRect).not.toHaveBeenCalled()
  expect(edgeClientRects).not.toHaveBeenCalled()
  // Early exit stops once an unpinned header is reached: section 3 is never read around y=100..600.
  expect(lastHeaderRect).not.toHaveBeenCalled()
  expect(sections[1]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(true)
  release()
})

it('keeps zero getBoundingClientRect calls on steady scroll for a sectionless plain list', () => {
  document.body.innerHTML = `
    <div id="host"><div id="edge" data-satin-scroll-edge="true"></div></div>
    <div id="list" data-satin-list="plain"><div id="row">Row</div></div>`
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('list')!
  const row = document.getElementById('row')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -62, 440, 116))
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 956))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 120, 440, 800))

  const release = observeNavigationEdge(edge, scroller, false)
  const scrollerRect = vi.spyOn(scroller, 'getBoundingClientRect')
  const rowRect = vi.spyOn(row, 'getBoundingClientRect')
  const edgeRect = vi.spyOn(edge, 'getBoundingClientRect')
  scrollerRect.mockClear()
  rowRect.mockClear()
  edgeRect.mockClear()

  scroller.scrollTop = 100
  scroller.dispatchEvent(new Event('scroll'))
  scroller.scrollTop = 200
  scroller.dispatchEvent(new Event('scroll'))

  expect(scrollerRect).not.toHaveBeenCalled()
  expect(rowRect).not.toHaveBeenCalled()
  expect(edgeRect).not.toHaveBeenCalled()
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')
  release()
})

it('tracks a real DOM row move between sections immediately via live rects without invalidation', async () => {
  const { edge, scroller, sections, scrollTo } = setupSectionedList([500, 500])
  const release = observeNavigationEdge(edge, scroller, false)

  // At scrollTop 470, section 0 (height 500) is pushing off: header 0 is pinned at reach 30 -> -10.
  scrollTo(470)
  expect(sections[0]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')

  // Real DOM move of a row from section 0 into section 1 (plus updated heights): must NOT invalidate.
  const qsa = vi.spyOn(scroller, 'querySelectorAll')
  qsa.mockClear()
  const movedRow = sections[0]!.rows.firstElementChild!
  sections[1]!.rows.append(movedRow)
  sections[0]!.height = 400
  sections[1]!.height = 600
  await new Promise(resolve => setTimeout(resolve, 0))
  scrollTo(470)

  // Live rects immediately hand off to section 1 at scrollTop 470 with zero DOM queries.
  expect(qsa).not.toHaveBeenCalled()
  expect(sections[0]!.header.hasAttribute('data-satin-section-header-pinned')).toBe(false)
  expect(sections[1]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')
  release()
})

it('invalidates cached headers when a deep section header is added or removed scrolled', async () => {
  const { edge, scroller, listContent, sections, bindGeometry, scrollTo } = setupSectionedList([
    600, 600,
  ])
  const release = observeNavigationEdge(edge, scroller, false)

  scrollTo(200)
  expect(sections[0]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')

  // Remove section 0's header while it is pinned -> subtree MO invalidates & releases yield.
  sections[0]!.header.remove()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(false)

  // Insert a deeply nested headed section inside listContent -> subtree MO invalidates & pins it.
  const item = document.createElement('div')
  item.dataset.satinListItem = 'true'
  const inserted = document.createElement('section')
  inserted.dataset.satinListSection = 'true'
  const newHeader = document.createElement('div')
  newHeader.dataset.satinSectionHeader = 'true'
  const newRows = document.createElement('div')
  inserted.append(newHeader, newRows)
  item.append(inserted)
  listContent.prepend(item)
  const entry = { section: inserted, header: newHeader, rows: newRows, item, height: 600 }
  sections.unshift(entry)
  bindGeometry(entry)
  await new Promise(resolve => setTimeout(resolve, 0))
  scrollTo(200)

  expect(newHeader.getAttribute('data-satin-section-header-pinned')).toBe('true')
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(true)
  release()
})

it('invalidates cached headers when search is toggled while scrolled', async () => {
  const { edge, scroller, sections, scrollTo } = setupSectionedList([600, 600])
  const release = observeNavigationEdge(edge, scroller, false)

  scrollTo(200)
  expect(sections[0]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')

  // Toggling data-satin-searchable disables pinned-header yield so search drawer owns edge.
  scroller.setAttribute('data-satin-searchable', 'true')
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(sections[0]!.header.hasAttribute('data-satin-section-header-pinned')).toBe(false)
  expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(false)

  // Removing data-satin-searchable restores pinned header cleanly on the next scroll.
  scroller.removeAttribute('data-satin-searchable')
  await new Promise(resolve => setTimeout(resolve, 0))
  scrollTo(200)
  expect(sections[0]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')

  // Inserting a :scope > [data-satin-search] drawer child also invalidates the fast cache.
  const drawer = document.createElement('div')
  drawer.setAttribute('data-satin-search', '')
  const marker = document.createElement('div')
  marker.setAttribute('data-satin-search-edge', '')
  vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 54, 440, 44))
  scroller.prepend(drawer, marker)
  await new Promise(resolve => setTimeout(resolve, 0))
  // Search drawer queries :scope > [data-satin-search] once per frame (not twice) and reads before writes.
  const qs = vi.spyOn(scroller, 'querySelector')
  const searchOps: ('read' | 'write')[] = []
  const origSetAttr = Element.prototype.setAttribute
  const origSetProp = CSSStyleDeclaration.prototype.setProperty
  vi.spyOn(drawer, 'getBoundingClientRect').mockImplementation(() => {
    searchOps.push('read')
    return new DOMRect(0, 20, 440, 44)
  })
  vi.spyOn(edge, 'getClientRects').mockImplementation(() => {
    searchOps.push('read')
    return [{}] as unknown as DOMRectList
  })
  vi.spyOn(edge, 'setAttribute').mockImplementation(function (
    this: Element,
    name: string,
    value: string,
  ) {
    searchOps.push('write')
    return origSetAttr.call(this, name, value)
  })
  vi.spyOn(edge.style, 'setProperty').mockImplementation(function (
    this: CSSStyleDeclaration,
    prop: string,
    val: string | null,
  ) {
    searchOps.push('write')
    return origSetProp.call(this, prop, val)
  })
  qs.mockClear()
  scrollTo(250)
  expect(qs).toHaveBeenCalledTimes(1)
  expect(edge.hasAttribute('data-satin-scroll-edge-search')).toBe(true)
  const firstSearchWrite = searchOps.indexOf('write')
  const lastSearchRead = searchOps.lastIndexOf('read')
  expect(firstSearchWrite).toBeGreaterThan(-1)
  expect(lastSearchRead).toBeGreaterThan(-1)
  expect(lastSearchRead).toBeLessThan(firstSearchWrite)
  release()
})

it('does not observe subtree mutations on non-plain lists such as inset-grouped', async () => {
  const { edge, scroller, listContent } = setupSectionedList([500])
  scroller.setAttribute('data-satin-list', 'inset-grouped')
  const release = observeNavigationEdge(edge, scroller, false)

  const qsa = vi.spyOn(scroller, 'querySelectorAll')
  const qs = vi.spyOn(scroller, 'querySelector')
  qsa.mockClear()
  qs.mockClear()

  // Deep row and header insertions inside an inset-grouped list must not wake the policy observer.
  const nested = document.createElement('div')
  const header = document.createElement('div')
  header.dataset.satinSectionHeader = 'true'
  nested.append(header)
  listContent.append(nested)
  await new Promise(resolve => setTimeout(resolve, 0))

  expect(qsa).not.toHaveBeenCalled()
  expect(qs).not.toHaveBeenCalled()
  release()
})

it('re-observes subtree when a scroller later becomes a plain list and catches deep headers', async () => {
  const { edge, scroller, listContent, sections, bindGeometry, scrollTo } = setupSectionedList([])
  scroller.removeAttribute('data-satin-list')
  const release = observeNavigationEdge(edge, scroller, false)

  // Later switches to a plain list and mounts a deeply nested section header.
  scroller.setAttribute('data-satin-list', 'plain')
  await new Promise(resolve => setTimeout(resolve, 0))
  const item = document.createElement('div')
  const section = document.createElement('section')
  section.dataset.satinListSection = 'true'
  const header = document.createElement('div')
  header.dataset.satinSectionHeader = 'true'
  const rows = document.createElement('div')
  section.append(header, rows)
  item.append(section)
  listContent.append(item)
  const entry = { section, header, rows, item, height: 600 }
  sections.push(entry)
  bindGeometry(entry)
  await new Promise(resolve => setTimeout(resolve, 0))

  scrollTo(200)
  expect(header.getAttribute('data-satin-section-header-pinned')).toBe('true')
  release()
})

it('invalidates the fast cache on ResizeObserver and never caches while the edge pane is hidden', () => {
  let resizeCb: (() => void) | undefined
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resizeCb = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  try {
    const { edge, scroller, scrollTo } = setupSectionedList([500, 500])
    const edgeClientRects = vi
      .spyOn(edge, 'getClientRects')
      .mockReturnValue([] as unknown as DOMRectList)
    const qsa = vi.spyOn(scroller, 'querySelectorAll')
    const release = observeNavigationEdge(edge, scroller, false)

    // While hidden, scrolling stays on the slow path and never populates the fast cache.
    qsa.mockClear()
    scrollTo(120)
    expect(edge.hasAttribute('data-satin-scroll-edge-yielded')).toBe(false)

    // Reveal the pane -> next scroll populates the cache (1 query), following scroll uses fast path (0 queries).
    edgeClientRects.mockReturnValue([{}] as unknown as DOMRectList)
    scrollTo(140)
    expect(qsa).toHaveBeenCalledTimes(1)
    qsa.mockClear()
    scrollTo(180)
    expect(qsa).not.toHaveBeenCalled()

    // ResizeObserver invalidates -> re-queries once, then returns to fast path.
    resizeCb?.()
    expect(qsa).toHaveBeenCalledTimes(1)
    qsa.mockClear()
    scrollTo(220)
    expect(qsa).not.toHaveBeenCalled()
    release()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps exact handoff parity deep inside a scaled medium-detent sheet', () => {
  const { edge, scroller, sections, scrollTo, setScale } = setupSectionedList([
    500, 500, 500, 500, 500,
  ])
  setScale(374 / 390)
  const release = observeNavigationEdge(edge, scroller, false)

  // Deep at scrollTop 1550 (inside section 3, starting at 1500): only section 3 is pinned, never 4.
  scrollTo(1550)
  expect(sections[2]!.header.hasAttribute('data-satin-section-header-pinned')).toBe(false)
  expect(sections[3]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')
  expect(sections[4]!.header.hasAttribute('data-satin-section-header-pinned')).toBe(false)

  // Just before section 3 -> 4 handoff (scrollTop 1950): section 3 still pinned while pushing off.
  scrollTo(1950)
  expect(sections[3]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')
  expect(sections[4]!.header.hasAttribute('data-satin-section-header-pinned')).toBe(false)

  // Past handoff (scrollTop 2020): section 4 takes over cleanly.
  scrollTo(2020)
  expect(sections[3]!.header.hasAttribute('data-satin-section-header-pinned')).toBe(false)
  expect(sections[4]!.header.getAttribute('data-satin-section-header-pinned')).toBe('true')
  release()
})

it('fades in at the large-title threshold even when resting hidden opacity is 1, clears at once on the way back, and respects reduced motion', () => {
  document.body.innerHTML = `
    <div id="host">
      <div id="wide" data-satin-scroll-edge-layer="wide"></div>
      <div id="finish" data-satin-scroll-edge-layer="finish"></div>
      <div id="edge" data-satin-scroll-edge="true"></div>
      <div id="cap" data-satin-scroll-edge-cap="true"></div>
    </div>
    <div id="scroller">
      <div id="content" data-satin-scroll-content="true">
        <h1 data-satin-scroll-title="true">Edge</h1>
        <div id="body">Body</div>
      </div>
    </div>`
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('scroller')!
  const body = document.getElementById('body')!
  // Resting hidden edge has computed opacity 1 (hidden via visibility: hidden).
  edge.style.opacity = '1'
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 101))
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844))
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 153 - scroller.scrollTop, 390, 1200),
  )

  const edgeAnims: Array<{
    frames: Keyframe[]
    options: KeyframeAnimationOptions
    anim: { cancel: ReturnType<typeof vi.fn>; onfinish?: () => void }
  }> = []
  edge.animate = vi.fn(
    (frames: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => {
      const anim: { cancel: ReturnType<typeof vi.fn>; onfinish?: () => void } = { cancel: vi.fn() }
      edgeAnims.push({
        frames: Array.isArray(frames) ? frames : [],
        options: typeof options === 'object' && options ? options : {},
        anim,
      })
      return anim as unknown as Animation
    },
  )

  const release = observeNavigationEdge(edge, scroller, false)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  expect(edgeAnims).toHaveLength(0)

  // Before the 52 + 2 = 54 pt downward threshold, edge stays off.
  // Every event lands in one frame, so no upward speed (and no lead) is inferred.
  scrollEventAt(scroller, 53, 1000)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  expect(edgeAnims).toHaveLength(0)

  // Crossing 54 pt triggers fade-in from opacity 0 -> 1 with backwards fill (no 1-frame flash).
  scrollEventAt(scroller, 54, 1000)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')
  expect(edgeAnims).toHaveLength(1)
  expect(edgeAnims[0]!.frames[0]?.opacity).toBe(0)
  expect(edgeAnims[0]!.frames.at(-1)?.opacity).toBe(1)
  expect(edgeAnims[0]!.options.fill).toBe('backwards')
  edgeAnims[0]!.anim.onfinish?.()

  // Inside the 2 pt hysteresis band (scrollTop = 53), edge remains visible.
  // Every event lands in one frame, so no upward speed (and no lead) is inferred.
  scrollEventAt(scroller, 53, 1000)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')
  expect(edgeAnims).toHaveLength(1)

  // Returning to 52 pt hides the edge in the same update, without a fade.
  scrollEventAt(scroller, 52, 1000)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  expect(edge.hasAttribute('data-satin-scroll-edge-fading')).toBe(false)
  expect(edgeAnims).toHaveLength(1)

  // Reduced motion toggles visibility immediately without WAAPI animations.
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
  scrollEventAt(scroller, 60, 1000)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')
  expect(edgeAnims).toHaveLength(1)

  // Programmatic scroll restoration lands collapsed/visible immediately without animating.
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList)
  setProgrammaticScrollTop(scroller, 0)
  scroller.dispatchEvent(new Event('scroll'))
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  expect(edgeAnims).toHaveLength(1)
  setProgrammaticScrollTop(scroller, 200)
  scroller.dispatchEvent(new Event('scroll'))
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')
  expect(edgeAnims).toHaveLength(1)
  release()
})

it('clears the large-title edge early while scrolling up, by the distance two frames of motion cover', () => {
  document.body.innerHTML = `
    <div id="host"><div id="edge" data-satin-scroll-edge="true"></div></div>
    <div id="scroller">
      <div id="content" data-satin-scroll-content="true">
        <h1 data-satin-scroll-title="true">Edge</h1>
        <div id="body">Body</div>
      </div>
    </div>`
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('scroller')!
  const body = document.getElementById('body')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 101))
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844))
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 153 - scroller.scrollTop, 390, 1200),
  )
  edge.animate = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation)
  vi.useFakeTimers()
  const scrollAt = (top: number, at: number) => scrollEventAt(scroller, top, at)
  const visible = () => edge.getAttribute('data-satin-scroll-edge-visible')
  const release = observeNavigationEdge(edge, scroller, false)
  scrollAt(90, 1000)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')

  // Slow upward drag (about 0.06 pt/ms): the lead stays near 2 pt, so 56 keeps the edge.
  scrollAt(58, 1500)
  scrollAt(57, 1516)
  scrollAt(56, 1532)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')

  // 130 pt/s upward: about 2.2 pt of lead clears the edge at 54 pt, before it reaches 52.
  scrollAt(90, 2000)
  scrollAt(58.4, 2484)
  scrollAt(56.2, 2501)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')
  scrollAt(54.0, 2518)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  // Stopping there settles without the lead: 54 pt is past the line, so the edge returns.
  vi.advanceTimersByTime(150)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')

  // Scrolling down never borrows a lead: the edge returns only at the 54 pt hysteresis line.
  scrollAt(50, 3000)
  scrollAt(53.9, 3016)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  scrollAt(54, 3032)
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')

  // 300 pt/s upward (5 pt a frame): the edge clears once and does not come back on the way up,
  // even while the offset is still past the 54 pt line.
  scrollAt(90, 4000)
  const changes: string[] = []
  let last = visible()
  for (let frame = 1, top = 76; top >= 36; frame += 1, top -= 5) {
    scrollAt(top, 4500 + frame * 16.67)
    if (visible() !== last) changes.push(`${top}:${visible()}`)
    last = visible()
  }
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatch(/:false$/)

  // A fling caught at 65 pt inside its lead: the edge clears, then comes back once scrolling stops.
  scrollAt(120, 6000)
  scrollAt(100, 6400)
  scrollAt(85, 6416.7)
  scrollAt(65, 6433.3)
  expect(visible()).toBe('false')
  vi.advanceTimersByTime(150)
  expect(visible()).toBe('true')

  // 400 pt/s upward, the edge clears early; a 0.5 pt wobble back (no lead) does not bring it back.
  scrollAt(120, 8000)
  scrollAt(72, 8500)
  scrollAt(65.3, 8516.7)
  scrollAt(58.6, 8533.3)
  expect(visible()).toBe('false')
  scrollAt(59.1, 8550)
  expect(visible()).toBe('false')
  scrollAt(52.4, 8566.7)
  expect(visible()).toBe('false')

  // Torn down with a settle pending: nothing changes afterwards.
  scrollAt(120, 9000)
  scrollAt(100, 9400)
  scrollAt(85, 9416.7)
  scrollAt(65, 9433.3)
  expect(visible()).toBe('false')
  release()
  vi.advanceTimersByTime(300)
  expect(visible()).toBe('false')
})

it('clears data-satin-scroll-edge-fading when the fade-out animation is cancelled externally', () => {
  // Inline-title geometry (content starts 4 pt below the edge), where the edge fades out.
  document.body.innerHTML = `
    <div id="host">
      <div id="edge" data-satin-scroll-edge="true"></div>
    </div>
    <div id="scroller">
      <div id="content" data-satin-scroll-content="true">
        <h1 data-satin-scroll-title="true">Edge</h1>
        <div id="body">Body</div>
      </div>
    </div>`
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('scroller')!
  const body = document.getElementById('body')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 101))
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844))
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 105 - scroller.scrollTop, 390, 1200),
  )

  const anims: Array<{
    cancel: ReturnType<typeof vi.fn>
    onfinish?: () => void
    oncancel?: () => void
  }> = []
  edge.animate = vi.fn(() => {
    const anim: {
      cancel: ReturnType<typeof vi.fn>
      onfinish?: () => void
      oncancel?: () => void
    } = { cancel: vi.fn() }
    anims.push(anim)
    return anim as unknown as Animation
  })

  const release = observeNavigationEdge(edge, scroller, false)
  scroller.scrollTop = 80
  scroller.dispatchEvent(new Event('scroll'))
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')
  anims[0]!.onfinish?.()

  scroller.scrollTop = 0
  scroller.dispatchEvent(new Event('scroll'))
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('false')
  expect(edge.getAttribute('data-satin-scroll-edge-fading')).toBe('true')

  // External cancellation fires oncancel without onfinish; fading must not stick.
  anims[1]!.oncancel?.()
  expect(edge.hasAttribute('data-satin-scroll-edge-fading')).toBe(false)
  release()
})

it('does not discard cached geometry or re-measure when non-first direct rows swap during scroll', async () => {
  document.body.innerHTML = `
    <div id="host">
      <div id="edge" data-satin-scroll-edge="true"></div>
    </div>
    <div id="scroller">
      <div id="content" data-satin-scroll-content="true">
        <h1 data-satin-scroll-title="true">List</h1>
        <div id="row-0">Row 0</div>
        <div id="row-1">Row 1</div>
      </div>
    </div>`
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('scroller')!
  const content = document.getElementById('content')!
  const row0 = document.getElementById('row-0')!
  const row1 = document.getElementById('row-1')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  const edgeRectSpy = vi
    .spyOn(edge, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 390, 101))
  const row0RectSpy = vi
    .spyOn(row0, 'getBoundingClientRect')
    .mockImplementation(() => new DOMRect(0, 153 - scroller.scrollTop, 390, 44))

  const release = observeNavigationEdge(edge, scroller, false)
  scroller.scrollTop = 80
  scroller.dispatchEvent(new Event('scroll'))
  expect(edge.getAttribute('data-satin-scroll-edge-visible')).toBe('true')

  edgeRectSpy.mockClear()
  row0RectSpy.mockClear()

  // Swap non-first rows directly inside [data-satin-scroll-content] while scrolling.
  row1.remove()
  const row2 = document.createElement('div')
  row2.textContent = 'Row 2'
  content.append(row2)
  await new Promise(resolve => setTimeout(resolve, 0))
  scroller.scrollTop = 120
  scroller.dispatchEvent(new Event('scroll'))
  await new Promise(resolve => setTimeout(resolve, 0))

  expect(edgeRectSpy).toHaveBeenCalledTimes(0)
  expect(row0RectSpy).toHaveBeenCalledTimes(0)
  release()
})
