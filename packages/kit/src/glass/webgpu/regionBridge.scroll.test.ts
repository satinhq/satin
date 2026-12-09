// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GlassRegionRegistry } from '../../../../glass/dist/regionRegistry.js'
import { Glass } from '../../../../glass/dist/regions.js'
import type { GlassRendererOperation } from '../../../../glass/dist/rendererContract.js'
import { glassProfile } from './profile.ts'
import type { WebGPUClient } from './client.ts'
import { RegionBridge } from './regionBridge.ts'

vi.mock('../../../../glass/dist/webgpu/foreground.js', () => ({
  captureRegionForeground: vi.fn(async () => document.createElement('canvas')),
}))

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** A fixed bar over a scroller, optionally with a glass button in a sticky header inside the
 * scroller, and a glass button in an unselected tab that has never been drawn. Frames run only
 * when `frame()` is called, so a test sees exactly what one frame does. Every layout read
 * (`getBoundingClientRect`, `getComputedStyle`) is counted in `reads`. */
function page({ header: withHeader = true, hiddenTab = false } = {}) {
  const messages: GlassRendererOperation[] = []
  const client = {
    documentOwned: true,
    request: async (message: { request: GlassRendererOperation }) => {
      messages.push(message.request)
      const request = message.request
      // A region in an unselected tab is held: the renderer does not draw it.
      return request.type === 'scene'
        ? {
            presented: request.snapshot.regions
              .filter(region => !region.suspended)
              .map(region => region.id),
          }
        : undefined
    },
    onEvent: () => () => {},
  } as unknown as WebGPUClient
  const frames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    frames.push(callback)
    return frames.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const frame = async () => {
    for (const callback of frames.splice(0)) callback(performance.now())
    await vi.advanceTimersByTimeAsync(0)
  }
  const reads = { rect: 0, style: 0 }
  const boxes = new Map<Element, () => DOMRect>()
  const rect = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    reads.rect++
    return boxes.get(this)?.() ?? rect.call(this)
  })
  const style = window.getComputedStyle
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    reads.style++
    return style.call(window, element, pseudo)
  })
  const registry = new GlassRegionRegistry()
  const source = document.createElement('div')
  const bar = document.createElement('div')
  const scroller = document.createElement('div')
  scroller.dataset.satinScroll = 'list'
  const header = document.createElement('div')
  header.style.position = 'sticky'
  const button = document.createElement('div')
  header.append(button)
  scroller.append(header, document.createElement('div'))
  source.append(bar, scroller)
  document.body.append(source)
  let headerY = 100
  boxes.set(bar, () => new DOMRect(0, 800, 390, 44))
  boxes.set(scroller, () => new DOMRect(0, 0, 390, 844))
  boxes.set(button, () => new DOMRect(16, headerY, 120, 40))
  const region = (id: string, element: HTMLElement, box: () => DOMRect) => {
    const canvas = document.createElement('canvas')
    element.append(canvas)
    // A presenter canvas sits in its holder with the sampling margin around it.
    boxes.set(canvas, box)
    registry.register({
      id,
      element,
      canvas,
      descriptor: { id, material: Glass.regular.material, shape: 'capsule' },
    })
  }
  region('bar', bar, () => new DOMRect(-14, 786, 418, 72))
  if (withHeader) region('header', button, () => new DOMRect(2, headerY - 14, 148, 68))
  if (hiddenTab) {
    const panel = document.createElement('div')
    panel.dataset.satinTabPanel = 'library'
    panel.dataset.satinTabActive = 'false'
    const element = document.createElement('div')
    panel.append(element)
    source.append(panel)
    boxes.set(element, () => new DOMRect(16, 60, 44, 44))
    region('hidden', element, () => new DOMRect(2, 46, 72, 72))
  }
  const bridge = new RegionBridge(client, 'light')
  bridge.bind(registry, source)
  return {
    bridge,
    registry,
    scroller,
    messages,
    reads,
    frame,
    /** Bind, draw the first scene and forget everything that took. */
    start: async () => {
      await frame()
      await frame()
      expect(messages.filter(message => message.type === 'scene')).toHaveLength(1)
      messages.length = 0
      reads.rect = reads.style = 0
    },
    moveHeader: (y: number) => {
      headerY = y
    },
  }
}

const refreshes = (cause: string) =>
  glassProfile().totals[`main:region-refresh:${cause}`]?.count ?? 0

it('scrolls content under a fixed bar with no layout read and no scene', async () => {
  const { bridge, scroller, messages, reads, frame, start } = page({ header: false })
  try {
    await start()
    const settled = refreshes('scroll-settled')
    for (let index = 0; index < 30; index++) {
      scroller.scrollTop = index * 8
      scroller.dispatchEvent(new Event('scroll'))
      await frame()
    }
    expect(reads).toEqual({ rect: 0, style: 0 })
    expect(messages).toEqual([])
    // Once scrolling stops, one refresh catches anything an app's own scroll handler moved.
    await vi.advanceTimersByTimeAsync(200)
    await frame()
    expect(refreshes('scroll-settled')).toBe(settled + 1)
    expect(messages.filter(message => message.type === 'scene')).toHaveLength(1)
  } finally {
    bridge.unbind()
  }
})

it('re-reads no readiness on scroll for a region an unselected tab holds undrawn', async () => {
  const { bridge, scroller, messages, reads, frame, start } = page({
    header: false,
    hiddenTab: true,
  })
  try {
    await start()
    scroller.dispatchEvent(new Event('scroll'))
    await frame()
    expect(reads).toEqual({ rect: 0, style: 0 })
    expect(messages).toEqual([])
  } finally {
    bridge.unbind()
  }
})

it('moves a sticky header with its scroll in the same frame, measuring only its canvas', async () => {
  const { bridge, scroller, messages, reads, frame, start, moveHeader } = page()
  try {
    await start()
    // The header sticks: it moves on screen while the scroller scrolls under it.
    moveHeader(60)
    scroller.dispatchEvent(new Event('scroll'))
    await frame()
    const viewports = messages.filter(message => message.type === 'presenter-viewport')
    expect(viewports).toHaveLength(1)
    expect(viewports[0]?.type === 'presenter-viewport' && viewports[0].viewport.y).toBe(46)
    expect(messages.filter(message => message.type === 'scene')).toEqual([])
    // One box and one style of the button's canvas; the fixed bar is not read at all.
    expect(reads).toEqual({ rect: 1, style: 1 })
  } finally {
    bridge.unbind()
  }
})

it('refreshes every region when the document itself scrolls', async () => {
  const { bridge, messages, frame, start } = page()
  try {
    await start()
    document.dispatchEvent(new Event('scroll'))
    await frame()
    expect(messages.filter(message => message.type === 'scene')).toHaveLength(1)
  } finally {
    bridge.unbind()
  }
})

it('refreshes when a bar minimizes on scroll', async () => {
  const { bridge, scroller, messages, frame, start } = page()
  try {
    await start()
    const before = refreshes('toolbar-minimization')
    scroller.dispatchEvent(new CustomEvent('satin:toolbar-minimization', { bubbles: true }))
    await frame()
    expect(refreshes('toolbar-minimization')).toBe(before + 1)
    expect(messages.filter(message => message.type === 'scene')).toHaveLength(1)
  } finally {
    bridge.unbind()
  }
})

it('reads no layout for the readiness of a region in an unselected tab', async () => {
  const registry = new GlassRegionRegistry()
  const panel = document.createElement('div')
  panel.dataset.satinTabPanel = 'library'
  panel.dataset.satinTabActive = 'false'
  const element = document.createElement('div')
  const canvas = document.createElement('canvas')
  element.append(canvas)
  panel.append(element)
  document.body.append(panel)
  const rect = vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 60, 40))
  const style = vi.spyOn(window, 'getComputedStyle')
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  registry.register({
    id: 'hidden',
    element,
    canvas,
    descriptor: { id: 'hidden', material: Glass.regular.material, shape: 'capsule' },
  })
  const bridge = new RegionBridge(
    { request: async () => undefined, onEvent: () => () => {} } as unknown as WebGPUClient,
    'light',
  )
  bridge.bind(registry, document.body)
  try {
    // Readiness is synchronised in a microtask after every invalidation; no frame has run.
    await Promise.resolve()
    await Promise.resolve()
    expect(rect).not.toHaveBeenCalled()
    expect(style).not.toHaveBeenCalled()
  } finally {
    bridge.unbind()
  }
})

it('refreshes every region when the root element scrolls', async () => {
  const { bridge, messages, frame, start } = page()
  try {
    await start()
    const before = refreshes('document-scroll')
    // Bubbling stands in for the capture the bridge listens with on the document.
    document.documentElement.dispatchEvent(new Event('scroll', { bubbles: true }))
    await frame()
    expect(refreshes('document-scroll')).toBe(before + 1)
    expect(messages.filter(message => message.type === 'scene')).toHaveLength(1)
  } finally {
    bridge.unbind()
  }
})

it('refreshes when a scroll moves a member of a glass container that stays put', async () => {
  const { bridge, registry, scroller, frame, start } = page({ header: false })
  try {
    // The container wraps the scroller; its member scrolls inside it.
    const container = scroller.parentElement!
    const containerCanvas = document.createElement('canvas')
    container.prepend(containerCanvas)
    registry.registerContainer('group', container, containerCanvas)
    const member = document.createElement('div')
    const canvas = document.createElement('canvas')
    member.append(canvas)
    scroller.append(member)
    registry.register({
      id: 'member',
      element: member,
      canvas,
      descriptor: {
        id: 'member',
        material: Glass.regular.material,
        shape: 'capsule',
        container: { id: 'group', spacing: 8 },
      },
    })
    await start()
    const before = refreshes('field-member-scroll')
    scroller.dispatchEvent(new Event('scroll'))
    await frame()
    expect(refreshes('field-member-scroll')).toBe(before + 1)
  } finally {
    bridge.unbind()
  }
})

it('invalidates the per-scroller cache when a scroll occurs between invalidate and canvas attach or on detach', async () => {
  const { bridge, registry, scroller, messages, frame, start } = page({ header: false })
  try {
    await start()
    // Register a new glass region inside the scroller. This calls invalidate() and queues a
    // refresh rAF, but the new canvas is NOT yet in viewportObservers until that frame runs.
    const late = document.createElement('div')
    const canvas = document.createElement('canvas')
    late.append(canvas)
    scroller.append(late)
    let lateY = 120
    vi.spyOn(late, 'getBoundingClientRect').mockImplementation(() => new DOMRect(16, lateY, 100, 40))
    vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(2, lateY - 14, 128, 68),
    )
    const release = registry.register({
      id: 'late-region',
      element: late,
      canvas,
      descriptor: { id: 'late-region', material: Glass.regular.material, shape: 'capsule' },
    })

    // Scroll BEFORE the refresh frame runs: this populates scrollTargetCache with canvases: []
    // because viewportObservers does not contain `canvas` yet.
    scroller.scrollTop = 16
    scroller.dispatchEvent(new Event('scroll'))

    // Now let the refresh frame attach `canvas` to viewportObservers (which MUST clear the stale
    // scrollTargetCache entry populated above).
    await frame()
    await frame()
    messages.length = 0

    // Scrolling now must deliver presenter-viewport updates for the attached canvas.
    lateY = 80
    scroller.scrollTop = 56
    scroller.dispatchEvent(new Event('scroll'))
    await frame()
    const viewports = messages.filter(message => message.type === 'presenter-viewport')
    expect(viewports).toHaveLength(1)
    expect(viewports[0]?.type === 'presenter-viewport' && viewports[0].viewport.y).toBe(66)

    // Unregistering detaches the presenter and clears the cache so scrolling no longer reads it.
    release()
    await frame()
    messages.length = 0
    scroller.scrollTop = 96
    scroller.dispatchEvent(new Event('scroll'))
    await frame()
    expect(messages.filter(message => message.type === 'presenter-viewport')).toHaveLength(0)
  } finally {
    bridge.unbind()
  }
})
