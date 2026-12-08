// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { ProductionGlassRuntime } from './production.ts'
import { backdropOwner } from './backdropLayers.ts'
import { openModal } from '../../modal/lifecycle.ts'
afterEach(() => document.body.replaceChildren())
it.each(['entrance', 'drag', 'dismissal'])(
  'keeps page chrome below modal planes during %s',
  phase => {
    const page = document.createElement('main')
    const sheet = document.createElement('dialog')
    const nested = document.createElement('dialog')
    document.body.append(page, sheet, nested)
    for (const dialog of [sheet, nested]) {
      vi.spyOn(dialog, 'matches').mockImplementation(selector => selector === ':modal')
      openModal(dialog)
      dialog.setAttribute('data-satin-presentation-moving', phase)
    }
    const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
    Object.assign(runtime, {
      options: {
        appearance: 'light',
        menuEnabled: false,
        elements: { contentHost: page },
        geometry: {
          width: 440,
          height: 956,
          dockWidth: 400,
          dockHeight: 64,
          dockX: 20,
          dockY: 858,
          dockRadius: 32,
          physicalTopInset: 62,
          circleSize: 44,
          circleY: 70,
          leftX: 20,
          rightX: 376,
          bottomInset: 34,
          surfaceMode: 'chrome',
          tabBarSelectedIndex: 0,
        },
      },
      menuResting: () => true,
    })
    expect(runtime.currentSpecs().find(spec => spec.id === 'dock')?.backdropExclusions).toEqual([
      backdropOwner(sheet),
      backdropOwner(nested),
    ])
  },
)

it('defers playback damage during a presented menu morph but admits required coverage', async () => {
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'pending'
  menu.dataset.satinMenuRows = 'glass'
  document.body.append(menu)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const prepare = vi.fn().mockResolvedValue(undefined)
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    options: { elements: {} },
    lastScrollAt: -Infinity,
    prepare,
    // The renderer has no frame scheduled: a capture a scroll asked for starts at once.
    send: vi.fn().mockResolvedValue({ drawn: true }),
  })
  const started = () => new Promise(resolve => setTimeout(resolve, 5))
  try {
    // Initial glass still needs a capture. The menu presents before that queued frame runs.
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(1)
    menu.dataset.satinMenuPhase = 'open'
    frames.shift()!(0)
    expect(prepare).not.toHaveBeenCalled()
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(0)
    menu.dataset.satinMenuPhase = 'closing'
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(0)
    runtime.schedulePrepare('window-recentre')
    frames.shift()!(0)
    await started()
    expect(prepare).toHaveBeenCalledOnce()
    menu.remove()
    runtime.schedulePrepare('dom-damage')
    frames.shift()!(0)
    expect(prepare).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

// Chats' About sheet, opened from the More menu, waited 1033 ms for the menu's close morph
// before its first capture (Catalyst, Nov 25). Its content also corrects its first layout in
// ResizeObserver callbacks after that frame's animation callbacks, so it is captured after them.
it('captures a sheet opened from a closing menu after the menu hands off its rows, once its source is in', async () => {
  vi.useFakeTimers()
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'closing'
  const sheet = document.createElement('dialog')
  sheet.innerHTML = '<div data-satin-presentation-content><button></button></div>'
  sheet.setAttribute('data-satin-glass-hold', '7')
  document.body.append(menu, sheet)
  vi.spyOn(sheet, 'matches').mockImplementation(selector => selector === ':modal')
  openModal(sheet)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const seen: string[] = []
  const prepare = vi.fn(async () => {
    seen.push(sheet.style.getPropertyValue('--satin-row-separator-inset'))
  })
  const regions: { element: HTMLElement; descriptor: { material: { treatment?: string } } }[] = []
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    options: { elements: {}, regions: { values: () => regions } },
    lastScrollAt: -Infinity,
    prepare,
  })
  /** Run the frames the runtime asks for until it captures or stops asking. */
  const runFrames = async () => {
    let count = 0
    while (frames.length) {
      count++
      frames.shift()!(0)
      // This frame's ResizeObserver callbacks correct the content's measured layout.
      sheet.style.setProperty('--satin-row-separator-inset', `${count}px`)
      await vi.runAllTimersAsync()
    }
    return count
  }
  try {
    runtime.schedulePrepare('dom-damage')
    // Two frames carry the menu's own row handoff; the third lays the sheet out.
    expect(await runFrames()).toBe(3)
    expect(seen).toEqual(['3px'])
    // Once this show's source is installed, the menu's morph defers optional captures again.
    sheet.setAttribute('data-satin-glass-source', '7')
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(0)
    // With a tab bar, the capture runs under the morph when no glass samples the sheet's content
    // (it installs no plane: heldContent.ts).
    runtime.options = { ...runtime.options, geometry: { tabBarSelectedIndex: 0 } } as never
    sheet.setAttribute('data-satin-glass-hold', '8')
    runtime.schedulePrepare('dom-damage')
    expect(await runFrames()).toBe(3)
    expect(seen).toHaveLength(2)
    // Glass nested in the sheet samples its content: that capture installs a plane set mid-morph
    // (reinstalling the tab bar), so it waits for the morph to end.
    regions.push({ element: sheet.querySelector('button')!, descriptor: { material: {} } })
    sheet.setAttribute('data-satin-glass-hold', '9')
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(0)
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('makes a capture for coverage wait for a held sheet the same way, outside the list path', async () => {
  vi.useFakeTimers()
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'closing'
  const sheet = document.createElement('dialog')
  sheet.innerHTML = '<div data-satin-presentation-content></div>'
  sheet.setAttribute('data-satin-glass-hold', '7')
  document.body.append(menu, sheet)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const seen: string[] = []
  const prepare = vi.fn(async () => {
    seen.push(sheet.style.getPropertyValue('--satin-row-separator-inset'))
  })
  const whenScrollDrawn = vi.fn()
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    options: { elements: {} },
    lastScrollAt: -Infinity,
    prepare,
    whenScrollDrawn,
  })
  try {
    // Coverage (or a list's window) asks for a capture while the sheet waits for its first one.
    runtime.schedulePrepare('coverage-demand')
    let count = 0
    while (frames.length) {
      count++
      frames.shift()!(0)
      sheet.style.setProperty('--satin-row-separator-inset', `${count}px`)
      await vi.runAllTimersAsync()
    }
    // It confirms the hold, so it waits for the menu's handoff and the sheet's corrected layout.
    expect(count).toBe(3)
    expect(seen).toEqual(['3px'])
    expect(whenScrollDrawn).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

/** A held sheet whose first capture has been requested and whose frame has run: the capture now
 * waits for the end of that frame. */
function sheetAwaitingCapture() {
  const sheet = document.createElement('div')
  sheet.innerHTML = '<div data-satin-presentation-content></div>'
  sheet.setAttribute('data-satin-glass-hold', '7')
  document.body.append(sheet)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const prepare = vi.fn().mockResolvedValue(undefined)
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    options: { elements: {} },
    lastScrollAt: -Infinity,
    prepare,
  })
  runtime.schedulePrepare('dom-damage')
  frames.shift()!(0)
  return { runtime, prepare, frames }
}

it('keeps a window move that a scroll asked for while a sheet capture waited for its frame', async () => {
  vi.useFakeTimers()
  try {
    const { runtime, frames } = sheetAwaitingCapture()
    // followWindow: the list ran out of captured rows, and its request was turned away by the timer.
    Object.assign(runtime, { lastScrollAt: performance.now(), pendingRecentre: true })
    runtime.schedulePrepare('window-recentre')
    expect(frames).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    // Asked for again at once, as a window move: it does not wait for the scroll to be idle.
    expect(frames).toHaveLength(1)
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('defers a sheet capture again when the list scrolled before the end of its frame', async () => {
  vi.useFakeTimers()
  try {
    const { runtime, prepare, frames } = sheetAwaitingCapture()
    Object.assign(runtime, { lastScrollAt: performance.now() })
    await vi.advanceTimersByTimeAsync(1)
    // Not captured against a list in motion: it waits for the scroll to be idle, as a request does.
    expect(prepare).not.toHaveBeenCalled()
    expect(frames).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(400)
    frames.shift()!(0)
    await vi.runAllTimersAsync()
    expect(prepare).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('drops a sheet capture waiting for the end of a frame when the page is hidden', async () => {
  vi.useFakeTimers()
  try {
    const { runtime, prepare } = sheetAwaitingCapture()
    Object.assign(runtime, {
      lifecycleHidden: false,
      lifecycleCounts: { hidden: 0, visible: 0 },
      revision: 0,
      appRegions: { invalidateSources: () => {} },
      dropRetained: () => {},
    })
    runtime.handleVisibility(new Event('pagehide'))
    await vi.runAllTimersAsync()
    expect(prepare).not.toHaveBeenCalled()
    // Nothing is left pending, so the resumed page can schedule its own capture.
    expect((runtime as unknown as { prepareAfterFrame?: number }).prepareAfterFrame).toBeUndefined()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('starts a capture a scroll asked for only at an offset the renderer has drawn', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const order: string[] = []
  const answers: ((drawn: boolean) => void)[] = []
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  // The list is already at 1200 pt; its scroll event (and the renderer's offset) still says 1150.
  const scroller = { scrollTop: 1200, scrollLeft: 0 }
  const prepare = vi.fn(async () => {
    order.push(`capture at ${scroller.scrollTop}`)
  })
  Object.assign(runtime, {
    attached: true,
    options: { elements: { scroller } },
    lastScrollAt: performance.now(),
    postedScroll: { top: 1150, left: 0 },
    postScroll(top: number, left: number) {
      order.push(`offset ${top} posted`)
      this.postedScroll = { top, left }
    },
    searchGeometry: () => {},
    prepare,
    // The renderer answers whether a submitted frame has drawn the offset asked for.
    send: vi.fn(
      (request: { type: string; y: number }) =>
        new Promise(resolve => {
          expect(request.type).toBe('frame-drawn')
          answers.push(drawn => {
            order.push(`${request.y} ${drawn ? 'drawn' : 'not drawn'}`)
            resolve({ drawn })
          })
        }),
    ),
  })
  const settle = () => new Promise(resolve => setTimeout(resolve, 5))
  try {
    // A window that moved mid-scroll asks for a capture in the scroll's own frame.
    runtime.schedulePrepare('coverage-demand')
    frames.shift()!(0)
    await settle()
    // Its measure and paint must not run before the renderer has drawn the list's offset.
    expect(prepare).not.toHaveBeenCalled()
    // A renderer that could not draw 1200 (an install cancelled its loop) is asked again.
    answers.shift()!(false)
    await settle()
    expect(prepare).not.toHaveBeenCalled()
    answers.shift()!(true)
    await settle()
    expect(order).toEqual(['offset 1200 posted', '1200 not drawn', '1200 drawn', 'capture at 1200'])
    // A list that moved on during the wait is still moving: it is captured at once.
    order.length = 0
    runtime.schedulePrepare('coverage-demand')
    frames.shift()!(0)
    await settle()
    scroller.scrollTop = 1260
    answers.shift()!(true)
    await settle()
    expect(order).toEqual(['1200 drawn', 'capture at 1260'])
  } finally {
    vi.unstubAllGlobals()
  }
})
