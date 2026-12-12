// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { ProductionGlassRuntime } from './production.ts'
import type { PrepareReason } from './preparePolicy.ts'
import { observeNavigationEdge } from '../../navigation/navigationEdge.ts'
import type { ScrollEdge } from './scrollEdge.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('tracks scroll-edge fade animations to strength 1 on fade-in and removes the edge (strength 0) after fade-out', async () => {
  const rafQueue: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return rafQueue.length
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  if (!document.fonts)
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { addEventListener() {}, removeEventListener() {} },
    })

  document.body.innerHTML = `
    <div id="scene" data-satin-scene-paint-layer="true">
      <div id="edge-host" data-satin-navigation-edge-host="true">
        <div id="edge" data-satin-scroll-edge="true"></div>
      </div>
      <div id="scroller">
        <div data-satin-scroll-content="true">
          <h1 data-satin-scroll-title="true">Edge</h1>
          <div id="body">Body</div>
        </div>
      </div>
    </div>`

  const scene = document.getElementById('scene')!
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('scroller')!
  const body = document.getElementById('body')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 101))
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844))
  // Inline-title geometry (content 4 pt below the edge): the edge fades out there, while a
  // large-title edge clears at once.
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 105 - scroller.scrollTop, 390, 1200),
  )

  type FakeAnimation = {
    playState: AnimationPlayState
    cancel: ReturnType<typeof vi.fn>
    onfinish?: () => void
    finished: Promise<void>
    resolve: () => void
  }
  const activeAnims: FakeAnimation[] = []
  edge.getAnimations = () => activeAnims as unknown as Animation[]
  edge.animate = vi.fn(() => {
    let resolve!: () => void
    const anim: FakeAnimation = {
      playState: 'running',
      cancel: vi.fn(() => {
        anim.playState = 'idle'
        const index = activeAnims.indexOf(anim)
        if (index >= 0) activeAnims.splice(index, 1)
      }),
      finished: new Promise<void>(r => {
        resolve = r
      }),
      resolve,
    }
    activeAnims.push(anim)
    return anim as unknown as Animation
  })

  const posted: ScrollEdge[][] = []
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    installedSource: {},
    installedEdges: undefined,
    edgeFrame: 0,
    navigationRoutes: [],
    options: {
      appearance: 'dark',
      recovery: true,
      elements: { contentHost: scene, scroller, chrome: { dock: null, left: null, right: null } },
    },
    appRegions: { bind: vi.fn(), unbind: vi.fn() },
    scrollScopes: [],
    scene,
    schedulePrepare: vi.fn(),
    viewportResized: vi.fn(),
    bindAppearance: () => {},
    scroll: () => {},
    searchGeometry: () => {},
    visibility: () => {},
    fontsChanged: () => {},
    keyboardGeometry: () => {},
    scrolled: () => {},
    queueMutationDamage: () => {},
    sourceLoaded: () => {},
    barEdgeChanged: () => {},
    prepareScrollToTop: () => undefined,
    fire: (message: { type: string; edges?: ScrollEdge[] }) => {
      if (message.type === 'backdrop-edges' && message.edges) posted.push(message.edges)
    },
  })
  ;(runtime as unknown as { bind: () => void }).bind()

  const releaseEdge = observeNavigationEdge(edge, scroller, false)
  const flushNextFrame = () => {
    const next = rafQueue.shift()
    if (next) next(performance.now())
  }
  const flushMutations = () => new Promise(resolve => setTimeout(resolve, 0))

  // Fade-in: scroll crosses threshold; first read sees opacity 0 while animation is running.
  edge.style.opacity = '0'
  scroller.scrollTop = 60
  scroller.dispatchEvent(new Event('scroll'))
  await flushMutations()
  expect(activeAnims).toHaveLength(1)
  // Frame 1 at opacity 0: edge is dropped on this tick, yet another rAF stays scheduled.
  flushNextFrame()
  expect(rafQueue.length).toBeGreaterThan(0)
  // Frame 2 mid-fade at opacity 0.5.
  edge.style.opacity = '0.5'
  flushNextFrame()
  expect(posted.at(-1)?.[0]?.strength).toBe(0.5)
  expect(rafQueue.length).toBeGreaterThan(0)
  // Mid-test finish: animation completes and opacity settles at 1.
  edge.style.opacity = '1'
  const fadeIn = activeAnims[0]!
  fadeIn.playState = 'finished'
  activeAnims.length = 0
  fadeIn.onfinish?.()
  fadeIn.resolve()
  flushNextFrame()
  expect(posted.at(-1)?.[0]?.strength).toBe(1)
  // Settled at rest: no further rAF loop scheduled.
  expect(rafQueue).toHaveLength(0)

  // Fade-out: scroll returns above threshold; fake WAAPI animation holds opacity at 1 on first frame.
  scroller.scrollTop = 2
  scroller.dispatchEvent(new Event('scroll'))
  edge.style.opacity = '1'
  await flushMutations()
  expect(edge.getAttribute('data-satin-scroll-edge-fading')).toBe('true')
  expect(activeAnims).toHaveLength(1)
  flushNextFrame()
  expect(posted.at(-1)?.[0]?.strength).toBe(1)
  expect(rafQueue.length).toBeGreaterThan(0)
  // Mid-fade at 0.4.
  edge.style.opacity = '0.4'
  flushNextFrame()
  expect(posted.at(-1)?.[0]?.strength).toBe(0.4)
  // Finish fade-out: onfinish removes data-satin-scroll-edge-fading and cancels the animation.
  edge.style.opacity = '0'
  const fadeOut = activeAnims[0]!
  fadeOut.playState = 'finished'
  fadeOut.onfinish?.()
  fadeOut.resolve()
  await flushMutations()
  while (rafQueue.length) flushNextFrame()
  expect(posted.at(-1)).toEqual([])
  expect(rafQueue).toHaveLength(0)

  releaseEdge()
})

it('schedules large-title-collapse recapture only on bar-overlapping collapse, keeps expand held, isolates per-element fades, and never sticks across deferred prepares', async () => {
  const rafQueue: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafQueue.push(cb)
    return rafQueue.length
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())

  document.body.innerHTML = `
    <div id="scene" data-satin-scene-paint-layer="true">
      <div id="edge" data-satin-scroll-edge="true"></div>
      <div id="scroller">
        <div id="content" data-satin-scroll-content="true">
          <h1 id="title-a" data-satin-scroll-title="true">Long Navigation Title A</h1>
          <h1 id="title-b" data-satin-scroll-title="true">Long Navigation Title B</h1>
          <div id="body">Body</div>
        </div>
      </div>
    </div>`
  const edge = document.getElementById('edge')!
  const scroller = document.getElementById('scroller')!
  const titleA = document.getElementById('title-a')!
  const titleB = document.getElementById('title-b')!
  const body = document.getElementById('body')!
  vi.spyOn(edge, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(edge, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 54))
  let titleARect = new DOMRect(20, 20, 340, 41) // overlaps bar (top 20 < 54, bottom 61 > 0)
  vi.spyOn(titleA, 'getBoundingClientRect').mockImplementation(() => titleARect)
  vi.spyOn(titleB, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 340, 41))

  let finishA!: () => void
  let finishB!: () => void
  const fadeA = {
    playState: 'running' as AnimationPlayState,
    pending: false,
    finished: new Promise<void>(resolve => {
      finishA = resolve
    }),
  } as unknown as Animation
  const fadeB = {
    playState: 'running' as AnimationPlayState,
    pending: false,
    finished: new Promise<void>(resolve => {
      finishB = resolve
    }),
  } as unknown as Animation
  let animsA: Animation[] = [fadeA]
  let animsB: Animation[] = [fadeB]
  titleA.getAnimations = vi.fn(() => [...animsA])
  titleB.getAnimations = vi.fn(() => [...animsB])

  const preparedReasons: string[] = []
  const runtime = Object.create(ProductionGlassRuntime.prototype) as unknown as {
    attached: boolean
    bind: () => void
    options: {
      elements: { scroller: HTMLDivElement; contentHost: HTMLDivElement }
      appearance: 'dark' | 'light'
      recovery: boolean
    }
    appRegions: { bind: () => void }
    minimize: { bind: () => void }
    bindAppearance: () => void
    navigationRoutes: []
    pendingDamage: Map<Node, boolean>
    pendingUnseenDamage: Set<Node>
    planes: Map<string, { host: HTMLElement; window?: unknown }>
    preparingPlaneHosts: Map<string, HTMLElement>
    pinnedTops: Map<string, unknown>
    resident: { damage: () => void }
    photoRecovery: { damage: () => void }
    damaged: Set<string>
    domDamaged: Set<string>
    damageGenerations: Map<string, number>
    cancelBackgroundYield: () => void
    schedulePrepare: (reason: PrepareReason) => void
    prepare: (reason: PrepareReason) => Promise<void>
    lastScrollAt: number
    lastContactAt: number
    scrollIdle: number
    deferredPrepareReason?: string
    pendingPrepareReason?: string
    prepareFrame: number
    prepareAfterFrame?: number
    initialPreparePending: boolean
    lifecycleHidden: boolean
    navigationActive: boolean
    installAfterMorph: boolean
    contentInstall?: number
    contentSwitchPending: boolean
    sourceViewportChanged: boolean
    heldPresentationCapture: () => boolean
  }
  runtime.attached = true
  runtime.navigationRoutes = []
  runtime.pendingDamage = new Map()
  runtime.pendingUnseenDamage = new Set()
  runtime.lastScrollAt = -Infinity
  runtime.lastContactAt = -Infinity
  runtime.planes = new Map([['main', { host: scroller }]])
  runtime.preparingPlaneHosts = new Map()
  runtime.pinnedTops = new Map()
  runtime.resident = { damage: vi.fn() }
  runtime.photoRecovery = { damage: vi.fn() }
  runtime.damaged = new Set()
  runtime.domDamaged = new Set()
  runtime.damageGenerations = new Map()
  runtime.cancelBackgroundYield = vi.fn()
  runtime.schedulePrepare = vi.fn(reason => preparedReasons.push(reason))
  runtime.options = {
    elements: {
      scroller: scroller as HTMLDivElement,
      contentHost: scroller as HTMLDivElement,
    },
    appearance: 'dark',
    recovery: true,
  }
  runtime.appRegions = { bind: vi.fn() }
  runtime.minimize = { bind: vi.fn() }
  runtime.bindAppearance = vi.fn()
  ;(runtime as unknown as { bind: () => void }).bind()

  // Mutation callbacks, then the idle-repair timer they always defer through.
  const flushMutations = () =>
    new Promise(resolve => setTimeout(resolve, 0)).then(
      () => new Promise(resolve => setTimeout(resolve, 0)),
    )
  const flushFrames = () => {
    while (rafQueue.length) rafQueue.shift()!(performance.now())
  }

  // 1. Per-element generations: two titles collapsing concurrently do not cancel each other's commits.
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  titleB.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  flushFrames()
  expect(preparedReasons).toEqual([])

  finishA()
  await flushMutations()
  flushFrames()
  expect(preparedReasons).toEqual(['large-title-collapse'])

  finishB()
  await flushMutations()
  flushFrames()
  expect(preparedReasons).toEqual(['large-title-collapse', 'large-title-collapse'])

  // 2. Expanding under the bar repairs atomically as ordinary DOM damage.
  preparedReasons.length = 0
  runtime.domDamaged.clear()
  animsA = []
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  flushFrames()
  expect(preparedReasons).toEqual(['dom-damage'])
  expect(runtime.domDamaged.size).toBe(1)

  // 2b. Expanding clear of the bar (the title back at rest below it) recaptures in the background
  // without marking domDamaged or cancelling yields.
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  flushFrames()
  preparedReasons.length = 0
  runtime.domDamaged.clear()
  ;(runtime.cancelBackgroundYield as ReturnType<typeof vi.fn>).mockClear()
  titleARect = new DOMRect(20, 60, 340, 41)
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  flushFrames()
  expect(preparedReasons).toEqual(['large-title-idle'])
  expect(runtime.domDamaged.size).toBe(0)
  expect(runtime.cancelBackgroundYield).not.toHaveBeenCalled()

  // 3. Collapsed title below the bar (box.top >= barBottom) uses background large-title-idle.
  preparedReasons.length = 0
  runtime.domDamaged.clear()
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  flushFrames()
  expect(preparedReasons).toEqual(['large-title-idle'])
  expect(runtime.domDamaged.size).toBe(0)

  // 3b. During active scrolling, expand defers queueing until scroll settles so zero damage/rAF
  // work runs on the threshold-crossing scroll frame, then schedules background large-title-idle.
  preparedReasons.length = 0
  runtime.domDamaged.clear()
  runtime.lastScrollAt = performance.now()
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  expect(rafQueue).toHaveLength(0)
  expect(preparedReasons).toEqual([])
  await new Promise(resolve => setTimeout(resolve, 180))
  flushFrames()
  expect(preparedReasons).toEqual(['large-title-idle'])
  expect(runtime.domDamaged.size).toBe(0)

  // 3c. A second change arriving before the first idle timer fires replaces it: one repair runs,
  // for the latest state.
  preparedReasons.length = 0
  runtime.domDamaged.clear()
  runtime.lastScrollAt = performance.now()
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  expect(preparedReasons).toEqual([])
  await new Promise(resolve => setTimeout(resolve, 180))
  flushFrames()
  expect(preparedReasons).toEqual(['large-title-idle'])

  // 3c2. A second expand and collapse inside the same idle wait (expand, collapse, expand): still
  // one repair, for the final state.
  preparedReasons.length = 0
  runtime.lastScrollAt = performance.now()
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  expect(preparedReasons).toEqual([])
  await new Promise(resolve => setTimeout(resolve, 180))
  flushFrames()
  expect(preparedReasons).toEqual(['large-title-idle'])

  // 3d. Torn down while a timer is pending: nothing is queued.
  preparedReasons.length = 0
  runtime.lastScrollAt = performance.now()
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  runtime.attached = false
  await new Promise(resolve => setTimeout(resolve, 180))
  flushFrames()
  expect(preparedReasons).toEqual([])
  runtime.attached = true

  // 3e. Page hidden while a timer is pending: the plane is still marked damaged when it fires,
  // so the preparation that runs on return repairs it.
  preparedReasons.length = 0
  runtime.damaged.clear()
  runtime.lastScrollAt = performance.now()
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await new Promise(resolve => setTimeout(resolve, 180))
  flushFrames()
  expect(runtime.damaged.has('main')).toBe(true)
  expect(preparedReasons).toEqual(['large-title-idle'])
  hidden.mockRestore()

  // 4. Non-sticky policy: a large-title-collapse deferred during sceneInMotion does NOT cause a
  // later unrelated dom-damage during active scroll to skip the scroll-idle hold.
  runtime.lastScrollAt = -Infinity
  titleA.removeAttribute('data-satin-large-title-collapsed')
  await flushMutations()
  flushFrames()
  const prepareCalls: string[] = []
  runtime.schedulePrepare = ProductionGlassRuntime.prototype.schedulePrepare.bind(
    runtime as unknown as ProductionGlassRuntime,
  )
  runtime.prepare = vi.fn(async reason => {
    prepareCalls.push(reason)
  })
  runtime.initialPreparePending = false
  runtime.lifecycleHidden = false
  runtime.navigationActive = false
  runtime.installAfterMorph = false
  runtime.contentSwitchPending = false
  Object.defineProperty(runtime, 'sourceViewportChanged', { value: false, configurable: true })
  runtime.prepareFrame = 0
  runtime.scrollIdle = 0
  runtime.lastContactAt = -Infinity
  runtime.lastScrollAt = performance.now()
  runtime.heldPresentationCapture = () => false

  // Trigger collapse overlapping the bar while sceneInMotion defers it.
  titleARect = new DOMRect(20, 20, 340, 41)
  scroller.setAttribute('data-satin-transition-active', 'true')
  titleA.setAttribute('data-satin-large-title-collapsed', 'true')
  await flushMutations()
  flushFrames()
  expect(prepareCalls).toEqual([])

  // Transition ends, still actively scrolling; unrelated DOM damage must stay held by scrollIdle.
  scroller.removeAttribute('data-satin-transition-active')
  runtime.lastScrollAt = performance.now()
  body.className = 'unrelated-update'
  await flushMutations()
  flushFrames()
  expect(prepareCalls).toEqual([])
  expect(runtime.deferredPrepareReason).toBe('dom-damage')
  clearTimeout(runtime.scrollIdle)
})

it('does not poll fades on a hidden page or a tab with no layout box', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  const scene = document.createElement('div')
  scene.innerHTML = '<div data-satin-scroll-edge data-satin-scroll-edge-fading="true"></div>'
  // Happy DOM returns a synthetic zero rect even for display:none.
  vi.spyOn(scene.firstElementChild!, 'getClientRects').mockReturnValue([] as unknown as DOMRectList)
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true, installedSource: {}, options: { appearance: 'light' },
    installedEdges: '[]', lifecycleHidden: true,
  })
  runtime.scheduleEdges(scene)
  expect(frames).toHaveLength(0)
  runtime.lifecycleHidden = false
  runtime.scheduleEdges(scene)
  frames.shift()!(0)
  expect(frames).toHaveLength(0)
})
