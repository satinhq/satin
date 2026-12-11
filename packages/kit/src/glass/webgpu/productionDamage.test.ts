// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { prepareLaunchContent } from '../../app/launch.ts'
import type { MirrorNode } from '../lens/Scene.tsx'
import { measureProductionSource } from './capture.ts'
import { PhotoRecovery } from './photoRecovery.ts'
import { ProductionGlassRuntime } from './production.ts'
import { measurePlane } from './productionPlanes.ts'

vi.mock('./capture.ts', () => ({ measureProductionSource: vi.fn() }))
vi.mock('./backdropLayers.ts', () => ({
  backdropClip: () => [0, 0, 440, 956],
  effectiveBackground: () => [0, 0, 0, 1],
  cssColor: vi.fn(),
}))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.body.replaceChildren()
})

function fixture(contentTop = 50, pinned = false) {
  const host = document.createElement('div')
  const row = document.createElement('div')
  host.style.display = 'block'
  row.style.display = 'block'
  host.append(row)
  document.body.append(host)
  host.scrollTop = 600
  Object.defineProperties(host, {
    clientHeight: { value: 956 },
    scrollHeight: { value: 5000 },
  })
  const rect = (top: number, height: number) =>
    ({ left: 0, top, right: 440, bottom: top + height, width: 440, height }) as DOMRect
  host.getBoundingClientRect = vi.fn(() => rect(0, 956))
  let rowHeight = 20
  row.getBoundingClientRect = vi.fn(() =>
    row.hidden ? rect(0, 0) : rect(contentTop - host.scrollTop, rowHeight),
  )
  let visibleY = 700
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(callback => {
      frame = callback
      return 1
    }),
  )
  const fire = vi.fn()
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    photoRecovery: new PhotoRecovery(() => {}),
    resident: { damage: vi.fn() },
    pendingDamage: new Map(),
    planes: new Map([
      [
        'list',
        {
          host,
          window: { top: 500, bottom: 2000, viewport: 956 },
          width: 440,
        },
      ],
    ]),
    preparingPlaneHosts: new Map(),
    pinnedTops: new Map(
      pinned
        ? [
            [
              'list',
              {
                window: { top: 0, bottom: 400, viewport: 956 },
                stale: false,
              },
            ],
          ]
        : [],
    ),
    damaged: new Set(),
    damageGenerations: new Map(),
    fire,
    nextTransport: () => 1,
    schedulePrepare: vi.fn(),
  })
  const queue = runtime as unknown as {
    queueSourceDamage: (target: Node, removed?: boolean) => void
    queueMutationDamage: (record: MutationRecord) => void
  }
  const capture = async () => {
    const node: MirrorNode = {
      id: 'visible',
      kind: 'text',
      text: 'Visible row',
      color: '#fff',
      x: 0,
      y: visibleY,
      width: 100,
      height: 20,
    }
    vi.mocked(measureProductionSource).mockResolvedValue({
      top: 0,
      left: 0,
      layout: { nodes: [node], contentHeight: 5000, width: 440, measuredAt: 0, screen: 'root' },
    })
    return measurePlane(
      host,
      { page: [0, 0, 0], resolution: 1, appearance: 'light' },
      () => 'list',
      false,
      undefined,
      runtime.planes.get('list')!.window,
    )
  }
  return {
    host,
    row,
    runtime,
    queue,
    fire,
    capture,
    flush: () => frame!(0),
    grow: () => {
      rowHeight = 120
      visibleY += 100
    },
    remove: () => {
      row.remove()
      visibleY -= rowHeight
    },
    hide: () => {
      row.hidden = true
      visibleY -= rowHeight
    },
  }
}

it('recaptures shifted visible content after a row above the window grows', async () => {
  const list = fixture()
  const before = await list.capture()
  list.grow()
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
  const after = await list.capture()
  expect(after!.measured.layout.nodes[0].y).toBe(800)
  expect(after!.signature).not.toBe(before!.signature)
})

it('recaptures visible content after removing an above-window row', async () => {
  const list = fixture()
  const before = await list.capture()
  list.remove()
  list.queue.queueMutationDamage({
    target: list.host,
    removedNodes: [list.row],
    addedNodes: [],
  } as unknown as MutationRecord)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
  const after = await list.capture()
  expect(after!.measured.layout.nodes[0].y).toBe(680)
  expect(after!.signature).not.toBe(before!.signature)
})

it('recaptures after a hidden toggle leaves an empty current box', async () => {
  const list = fixture(700)
  const before = await list.capture()
  list.hide()
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
  const after = await list.capture()
  expect(after!.measured.layout.nodes[0].y).toBe(680)
  expect(after!.signature).not.toBe(before!.signature)
})

it('skips updates below both the capture and the pin in a top-down block host', () => {
  const list = fixture(2200, true)
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).not.toHaveBeenCalled()
  expect(list.fire).not.toHaveBeenCalled()
})

it.each(['column-reverse', 'row-reverse'])(
  'recaptures downstream updates in a %s host',
  direction => {
    const list = fixture(2200)
    list.host.style.display = 'flex'
    list.host.style.flexDirection = direction
    list.queue.queueSourceDamage(list.row)
    list.flush()
    expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
  },
)

it.each(['flex-end', 'center'])('recaptures in a column host with %s alignment', alignment => {
  const list = fixture(2200)
  list.host.style.display = 'flex'
  list.host.style.flexDirection = 'column'
  list.host.style.justifyContent = alignment
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
})

it('detaches a sticky pin even when its current box lies below the pin window', () => {
  const list = fixture(700, true)
  list.row.style.position = 'sticky'
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.fire.mock.calls[0][0].removePinned).toEqual(['list'])
})

it('damages an in-window descendant painted by an otherwise downstream parent', () => {
  const list = fixture(2200)
  const child = document.createElement('div')
  child.getBoundingClientRect = () => ({ top: 100, left: 0, width: 100, height: 20 }) as DOMRect
  list.row.append(child)
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
})

it('damages unmeasurable targets and a detached plane host', () => {
  const list = fixture(2200)
  list.row.getBoundingClientRect = () => {
    throw new Error('unmeasurable')
  }
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
  vi.mocked(list.runtime.schedulePrepare).mockClear()
  list.host.remove()
  list.queue.queueMutationDamage({
    target: document.body,
    removedNodes: [list.host],
    addedNodes: [],
  } as unknown as MutationRecord)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
})

it('posts one pin detach and one preparation for N distinct row updates in a frame', () => {
  const list = fixture(50, true)
  for (let index = 0; index < 50; index++) {
    const row = list.row.cloneNode() as HTMLElement
    row.getBoundingClientRect = () =>
      ({ top: -550 + index, left: 0, width: 100, height: 20 }) as DOMRect
    list.host.append(row)
    list.queue.queueSourceDamage(row)
  }
  list.flush()
  expect(list.fire).toHaveBeenCalledOnce()
  expect(list.fire.mock.calls[0][0].removePinned).toEqual(['list'])
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
})

it('keeps a newer mutation damaged while a capture is in flight', () => {
  const list = fixture(2200)
  list.runtime.preparingPlaneHosts.set('list', list.host)
  list.runtime.preparingPlaneWindows = new Map([
    [
      'list',
      {
        host: list.host,
        width: 440,
        window: { top: 2000, bottom: 3500, viewport: 956 },
      },
    ],
  ])
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
  expect(list.runtime.damageGenerations.get('list')).toBe(1)
})

it('skips downstream updates in a non-shrinking top-down flex column', () => {
  const list = fixture(2200)
  list.host.style.display = 'flex'
  list.host.style.flexDirection = 'column'
  list.host.style.position = 'relative'
  list.row.style.flexShrink = '0'
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).not.toHaveBeenCalled()
})

it('recaptures a downstream row in a bottom-anchored host', () => {
  const list = fixture(2200)
  list.host.style.position = 'relative'
  list.host.style.bottom = '0px'
  list.queue.queueSourceDamage(list.row)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
})

it('keeps capture-window damage skipping inactive on WebKit position:relative 0px/0px hosts (parity with strict check)', () => {
  for (const variant of ['abs-sibling', 'fit-content', 'gradient'] as const) {
    const list = fixture(2200)
    // Simulate real WebKit CSSOM resolved values for unshifted position:relative on Satin scrollers.
    list.host.style.position = 'relative'
    list.host.style.top = '0px'
    list.host.style.bottom = '0px'

    const wrap = document.createElement('div')
    wrap.style.display = 'block'
    wrap.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 440, bottom: 2500, width: 440, height: 2500 }) as DOMRect
    if (variant === 'abs-sibling') {
      wrap.style.position = 'relative'
      wrap.style.top = '0px'
      wrap.style.bottom = '0px'
      const badge = document.createElement('div')
      badge.style.position = 'absolute'
      badge.style.top = '30%'
      wrap.append(badge)
    } else if (variant === 'fit-content') {
      wrap.style.width = 'fit-content'
    } else {
      wrap.style.backgroundImage = 'linear-gradient(#f00, #00f)'
    }
    list.host.append(wrap)
    wrap.append(list.row)

    list.queue.queueSourceDamage(list.row)
    list.flush()
    expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
  }
})

it('damages a style change even if removing a transform leaves the new box below the window', () => {
  const list = fixture(2200)
  list.queue.queueMutationDamage({
    type: 'attributes',
    attributeName: 'style',
    target: list.row,
    removedNodes: [],
    addedNodes: [],
  } as unknown as MutationRecord)
  list.flush()
  expect(list.runtime.schedulePrepare).toHaveBeenCalledOnce()
})

// Lab sheet trace (Nov 25): damage written just before a capture was applied in the frame after
// it, marked the planes that capture had just taken, and every plane was captured a second time.
it("applies damage queued before a held presentation's first capture to that capture", () => {
  const list = fixture(50)
  // Without a held presentation the damage stays queued for its frame.
  list.queue.queueSourceDamage(list.row)
  list.runtime.flushSourceDamage()
  expect(list.runtime.damageGenerations.get('list')).toBeUndefined()
  const sheet = document.createElement('div')
  sheet.innerHTML = '<div data-satin-presentation-content></div>'
  sheet.setAttribute('data-satin-glass-hold', '3')
  document.body.append(sheet)
  list.runtime.flushSourceDamage()
  expect(list.runtime.damageGenerations.get('list')).toBe(1)
  // The queued frame finds nothing left: no second damage and no second preparation.
  list.flush()
  expect(list.runtime.damageGenerations.get('list')).toBe(1)
  expect(list.runtime.schedulePrepare).not.toHaveBeenCalled()
})

it('skips redundant re-prepare when innerWidth/Height converges after client moved first on unfold', () => {
  let clientW = 382
  let clientH = 678
  vi.stubGlobal('innerWidth', 382)
  vi.stubGlobal('innerHeight', 678)
  const cwSpy = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockImplementation(() => clientW)
  const chSpy = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockImplementation(() => clientH)
  const materialCreates = vi.fn()
  const schedulePrepare = vi.fn()
  const dropRetained = vi.fn()
  const runtime = Object.assign(Object.create(ProductionGlassRuntime.prototype), {
    layoutWidth: 382,
    layoutHeight: 678,
    revision: 1,
    preparedSignature: 'sig-1',
    options: {},
    currentSpecs: () => [],
    dropRetained,
    schedulePrepare,
    ViewportMaterial: class {
      constructor() {
        materialCreates()
      }
      update() {}
      dispose() {}
    },
  }) as ProductionGlassRuntime
  try {
    // t=0 unfold: client jumps to 867x669 while inner lags at 382x596.
    clientW = 867
    clientH = 669
    vi.stubGlobal('innerWidth', 382)
    vi.stubGlobal('innerHeight', 596)
    runtime.handleViewportResize()
    expect(schedulePrepare).toHaveBeenCalledTimes(1)
    expect(dropRetained).toHaveBeenCalledTimes(1)
    expect(materialCreates).toHaveBeenCalledTimes(1)
    expect(runtime.revision).toBe(2)

    // t=74 ms: inner converges to 867x669 while client is unchanged. Since every glass reader
    // already reads live client size via readLayoutViewport(), converging inner must NOT bump
    // revision, drop retained textures, or cancel/restart the in-flight t=0 prepare (REVIEW-12 S1).
    vi.stubGlobal('innerWidth', 867)
    vi.stubGlobal('innerHeight', 669)
    runtime.handleViewportResize()
    expect(schedulePrepare).toHaveBeenCalledTimes(1)
    expect(dropRetained).toHaveBeenCalledTimes(1)
    expect(materialCreates).toHaveBeenCalledTimes(1)
    expect(runtime.revision).toBe(2)

    // Steady state: a duplicate resize event does nothing.
    runtime.handleViewportResize()
    expect(schedulePrepare).toHaveBeenCalledTimes(1)
    expect(runtime.revision).toBe(2)
  } finally {
    cwSpy.mockRestore()
    chSpy.mockRestore()
  }
})

it('skips full-plane backdrop damage for --satin-pinned-header-reach-only style writes on section headers', () => {
  const list = fixture(50)
  const header = document.createElement('div')
  header.setAttribute('data-satin-section-header', 'true')
  header.style.setProperty('--satin-pinned-header-reach', '54px')
  list.host.append(header)
  const queueMutation = (
    list.runtime as unknown as { queueMutationDamage: (record: MutationRecord) => void }
  ).queueMutationDamage.bind(list.runtime)

  // Reach-only change: skipped (scrollEdgeBackdrop draws pinned header edge on GPU).
  queueMutation({
    type: 'attributes',
    target: header,
    attributeName: 'style',
    oldValue: '--satin-pinned-header-reach: 52px;',
    addedNodes: [] as unknown as NodeList,
    removedNodes: [] as unknown as NodeList,
  } as unknown as MutationRecord)
  expect((list.runtime as unknown as { pendingDamage: Map<Node, boolean> }).pendingDamage.size).toBe(
    0,
  )

  // Visual style change on the same header still queues backdrop damage.
  header.style.backgroundColor = 'rgb(255, 0, 0)'
  queueMutation({
    type: 'attributes',
    target: header,
    attributeName: 'style',
    oldValue: '--satin-pinned-header-reach: 54px;',
    addedNodes: [] as unknown as NodeList,
    removedNodes: [] as unknown as NodeList,
  } as unknown as MutationRecord)
  list.flush()
  expect(list.runtime.damaged.has('list')).toBe(true)
  expect(list.runtime.schedulePrepare).toHaveBeenCalledTimes(1)
})

it('does not damage captured planes when data-satin-launch flips to ready on root, while still damaging concurrent content changes', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  if (!document.fonts)
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { addEventListener() {}, removeEventListener() {} },
    })
  let pendingRaf: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    pendingRaf = cb
    return 1
  })
  const root = document.createElement('div')
  root.setAttribute('data-satin-root', 'true')
  root.setAttribute('data-satin-launch', 'preparing')
  const scene = document.createElement('div')
  scene.setAttribute('data-satin-scene-paint-layer', 'true')
  const host = document.createElement('div')
  const row = document.createElement('div')
  row.textContent = 'initial'
  host.append(row)
  scene.append(host)
  root.append(scene)
  document.body.append(root)
  const box = new DOMRect(0, 0, 390, 844)
  host.getBoundingClientRect = () => box
  row.getBoundingClientRect = () => new DOMRect(0, 100, 390, 44)
  const schedulePrepare = vi.fn()
  const residentDamage = vi.fn()
  const runtime = Object.create(ProductionGlassRuntime.prototype) as unknown as {
    damaged: Set<string>
    pendingDamage: Map<Node, boolean>
    pendingUnseenDamage: Set<Node>
    planes: Map<string, { host: HTMLElement; window: undefined }>
    pinnedTops: Map<string, unknown>
    preparingPlaneHosts: Map<string, HTMLElement>
    preparingPlaneWindows: Map<string, unknown>
    resident: { damage: (node: Node) => void }
    damageGenerations: Map<string, number>
    photoRecovery: PhotoRecovery
    damageFrame: number
    bind: () => void
  }
  Object.assign(runtime, {
    options: {
      recovery: true,
      elements: { contentHost: host, scroller: host, chrome: { dock: null, left: null, right: null } },
    },
    appRegions: { bind: vi.fn(), unbind: vi.fn() },
    scrollScopes: [],
    damaged: new Set<string>(),
    pendingDamage: new Map<Node, boolean>(),
    pendingUnseenDamage: new Set<Node>(),
    planes: new Map([['plane-1', { host, window: undefined }]]),
    pinnedTops: new Map(),
    preparingPlaneHosts: new Map(),
    preparingPlaneWindows: new Map(),
    resident: { damage: residentDamage },
    damageGenerations: new Map(),
    photoRecovery: new PhotoRecovery(() => {}),
    damageFrame: 0,
    schedulePrepare,
    viewportResized: vi.fn(),
    bindAppearance: () => {},
    scroll: () => {},
    searchGeometry: () => {},
    visibility: () => {},
    fontsChanged: () => {},
    keyboardGeometry: () => {},
    scrolled: () => {},
    sourceLoaded: () => {},
    scheduleEdges: () => {},
    prepareScrollToTop: () => undefined,
  })
  runtime.bind()
  try {
    // 1. Launch attribute flipping to 'ready' on root schedules plane discovery without damaging planes.
    root.setAttribute('data-satin-launch', 'ready')
    await Promise.resolve()
    expect(schedulePrepare).toHaveBeenCalledTimes(1)
    expect(runtime.pendingDamage.size).toBe(0)
    expect(runtime.damaged.size).toBe(0)
    expect(residentDamage).not.toHaveBeenCalled()

    // 2. A genuine content change in the exact same mutation batch as data-satin-launch STILL damages the plane.
    schedulePrepare.mockClear()
    root.setAttribute('data-satin-launch', 'preparing')
    row.textContent = 'updated'
    await Promise.resolve()
    expect(runtime.pendingDamage.size).toBeGreaterThan(0)
    expect(pendingRaf).toBeDefined()
    pendingRaf!(0)
    expect(runtime.damaged.has('plane-1')).toBe(true)
    expect(residentDamage).toHaveBeenCalled()
    expect(schedulePrepare).toHaveBeenCalled()
  } finally {
    const bound = runtime as unknown as {
      resize?: ResizeObserver
      observer?: MutationObserver
      edgeObserver?: MutationObserver
      unsubscribeNativeScroll?: () => void
      unsubscribeScrollJump?: () => void
      unsubscribePresentationBackdrop?: () => void
    }
    bound.resize?.disconnect()
    bound.observer?.disconnect()
    bound.edgeObserver?.disconnect()
    bound.unsubscribeNativeScroll?.()
    bound.unsubscribeScrollJump?.()
    bound.unsubscribePresentationBackdrop?.()
  }
})

it('orders ProductionGlassRuntime.initialize() initial prepare() on explicit launchContentReady without waiting for a slow update check, and stops cleanly on teardown', async () => {
  const root = document.createElement('div')
  const img = document.createElement('img')
  img.src = 'https://example.test/cover.jpg'
  let resolveDecode!: () => void
  img.decode = vi.fn(() => new Promise<void>(resolve => (resolveDecode = resolve)))
  img.getBoundingClientRect = () => new DOMRect(0, 120, 180, 180)
  root.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844)
  root.append(img)
  document.body.append(root)
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      status: 'loaded',
      ready: Promise.resolve(),
      [Symbol.iterator]: function* () {},
    },
  })
  const prepare = vi.fn(() => Promise.resolve())
  const raf = vi.fn(() => 1)
  vi.stubGlobal('requestAnimationFrame', raf)
  vi.stubGlobal('cancelAnimationFrame', vi.fn())

  // Explicit launchContentReady promise exists BEFORE prepareLaunchContent starts (no global race).
  let notifyContentSettled!: () => void
  const launchContentReady = new Promise<void>(resolve => {
    notifyContentSettled = resolve
  })
  let finishSlowUpdate!: () => void
  const slowUpdate = new Promise<void>(resolve => {
    finishSlowUpdate = resolve
  })

  const makeRuntime = (readyPromise: Promise<void>) => {
    let markBound!: () => void
    const bound = new Promise<void>(resolve => {
      markBound = resolve
    })
    const runtime = Object.create(ProductionGlassRuntime.prototype) as unknown as {
      attached: boolean
      options: { appearance: 'light'; launchContentReady?: Promise<void> }
      client: { init: ReturnType<typeof vi.fn>; attachLayer: ReturnType<typeof vi.fn> }
      canvas: HTMLCanvasElement
      liftCanvas: HTMLCanvasElement
      mount: ReturnType<typeof vi.fn>
      bind: ReturnType<typeof vi.fn>
      prepare: ReturnType<typeof vi.fn>
      schedulePrepare: (reason: import('./preparePolicy.ts').PrepareReason) => void
      damageFrame: number
      pendingDamage: Map<Node, boolean>
      pendingUnseenDamage: Set<Node>
      damaged: Set<string>
      unseenDamage: Set<string>
      initialize: () => Promise<void>
    }
    Object.assign(runtime, {
      attached: true,
      options: { appearance: 'light', launchContentReady: readyPromise },
      client: {
        init: vi.fn(() => Promise.resolve()),
        attachLayer: vi.fn(() => Promise.resolve()),
      },
      canvas: document.createElement('canvas'),
      liftCanvas: document.createElement('canvas'),
      mount: vi.fn(),
      bind: vi.fn(() => markBound()),
      prepare,
      damageFrame: 0,
      pendingDamage: new Map(),
      pendingUnseenDamage: new Set(),
      damaged: new Set(['plane-1']),
      unseenDamage: new Set(['plane-1']),
    })
    return { runtime, bound }
  }

  try {
    // 1. Start initialize() BEFORE prepareLaunchContent() has even been called.
    const { runtime, bound } = makeRuntime(launchContentReady)
    const initPromise = runtime.initialize()
    await bound
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(runtime.bind).toHaveBeenCalledOnce()
    expect(prepare).not.toHaveBeenCalled()

    // Intermediate schedulePrepare calls during launch wait must be suppressed.
    runtime.schedulePrepare('dom-damage')
    expect(raf).not.toHaveBeenCalled()

    // Start prepareLaunchContent with a slow update check that stays pending.
    const launchPrep = prepareLaunchContent(root, undefined, slowUpdate, notifyContentSettled)
    await Promise.resolve()
    expect(prepare).not.toHaveBeenCalled()

    // Once above-the-fold artwork finishes decoding, glass runs initial prepare() IMMEDIATELY
    // even though slowUpdate is still pending!
    resolveDecode()
    await initPromise
    expect(prepare).toHaveBeenCalledOnce()
    expect(runtime.damaged.size).toBe(0)
    expect(runtime.unseenDamage.size).toBe(0)

    finishSlowUpdate()
    await launchPrep

    // 2. Teardown during launchContentReady wait must not call prepare() after promise settles.
    prepare.mockClear()
    let releaseSecond!: () => void
    const secondReady = new Promise<void>(resolve => {
      releaseSecond = resolve
    })
    const second = makeRuntime(secondReady)
    const secondInit = second.runtime.initialize()
    await second.bound
    second.runtime.attached = false
    releaseSecond()
    await secondInit
    expect(prepare).not.toHaveBeenCalled()
  } finally {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
  }
})

it('starts glass after a short bound when the launch artwork never settles', async () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { status: 'loaded', ready: Promise.resolve(), [Symbol.iterator]: function* () {} },
  })
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const prepare = vi.fn(() => Promise.resolve())
  const runtime = Object.create(ProductionGlassRuntime.prototype) as unknown as {
    initialize: () => Promise<void>
  }
  Object.assign(runtime, {
    attached: true,
    // An image server that never answers: the launch's artwork never settles.
    options: { appearance: 'light', launchContentReady: new Promise<void>(() => {}) },
    client: { init: vi.fn(() => Promise.resolve()), attachLayer: vi.fn(() => Promise.resolve()) },
    canvas: document.createElement('canvas'),
    liftCanvas: document.createElement('canvas'),
    mount: vi.fn(),
    bind: vi.fn(),
    prepare,
    damageFrame: 0,
    pendingDamage: new Map(),
    pendingUnseenDamage: new Set(),
    damaged: new Set(),
    unseenDamage: new Set(),
  })
  try {
    const started = runtime.initialize()
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(prepare).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    await started
    expect(prepare).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
  }
})

it('bounds touch deferral to SCROLL_IDLE_MS under a held finger, clears on pointerup/pointercancel, exempts held presentations & tab switches, and cleans up on teardown (REVIEW-20/22)', () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  if (!document.fonts)
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { addEventListener() {}, removeEventListener() {} },
    })
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb)
    return frames.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const host = document.createElement('div')
  host.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844)
  document.body.append(host)
  const prepare = vi.fn(() => Promise.resolve())
  const runtime = Object.create(ProductionGlassRuntime.prototype) as unknown as {
    attached: boolean
    lifecycleHidden: boolean
    navigationActive: boolean
    contentInstall?: number
    contentSwitchPending: boolean
    lastScrollAt: number
    lastContactAt: number
    bind: () => void
    teardown: () => void
    schedulePrepare: (reason: import('./preparePolicy.ts').PrepareReason) => void
    unsubscribeContact?: () => void
  }
  Object.assign(runtime, {
    attached: true,
    lifecycleHidden: false,
    navigationActive: false,
    contentInstall: undefined,
    contentSwitchPending: false,
    lastScrollAt: -Infinity,
    lastContactAt: -Infinity,
    scrollScopes: [],
    prepareFrame: 0,
    damageFrame: 0,
    edgeFrame: 0,
    navigationFrame: 0,
    scrollIdle: 0,
    growTimer: 0,
    revision: 0,
    navigationRevision: 0,
    options: {
      recovery: true,
      elements: { contentHost: host, scroller: host, chrome: { dock: null, left: null, right: null } },
    },
    appRegions: { bind: vi.fn(), unbind: vi.fn() },
    photoRecovery: { dispose: vi.fn() },
    minimize: { unbind: vi.fn() },
    viewportResized: vi.fn(),
    bindAppearance: () => {},
    scroll: () => {},
    searchGeometry: () => {},
    visibility: () => {},
    fontsChanged: () => {},
    keyboardGeometry: () => {},
    scrolled: () => {},
    sourceLoaded: () => {},
    scheduleEdges: () => {},
    prepareScrollToTop: () => undefined,
    coverageInstalled: () => {},
    releasePinnedTops: () => {},
    prepare,
    fail: vi.fn(),
  })
  runtime.bind()
  const dispatchPointer = (type: string, pointerId = 7) => {
    const event = new Event(type, { bubbles: true }) as PointerEvent
    Object.defineProperty(event, 'pointerId', { value: pointerId })
    document.dispatchEvent(event)
  }
  const heldPresentation = document.createElement('div')
  heldPresentation.setAttribute('data-satin-glass-hold', '1')
  const heldContent = document.createElement('div')
  heldContent.setAttribute('data-satin-presentation-content', '')
  heldPresentation.append(heldContent)
  const removeListenerSpy = vi.spyOn(document, 'removeEventListener')
  try {
    // 1. Fresh pointerdown defers optional background capture, AND even if the finger stays down
    // indefinitely (no pointerup), capture runs once SCROLL_IDLE_MS (~155 ms) elapses — never 15 s!
    dispatchPointer('pointerdown', 7)
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(0)
    vi.advanceTimersByTime(100)
    expect(frames).toHaveLength(0)
    vi.advanceTimersByTime(60)
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(prepare).toHaveBeenCalledTimes(1)

    // 2. Both pointerup and pointercancel clear contact immediately so the next capture does not wait SCROLL_IDLE_MS.
    dispatchPointer('pointerdown', 8)
    dispatchPointer('pointerup', 8)
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(prepare).toHaveBeenCalledTimes(2)

    dispatchPointer('pointerdown', 9)
    dispatchPointer('pointercancel', 9)
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(prepare).toHaveBeenCalledTimes(3)

    // 3. Real 400 ms long-press menu opening while finger is held: contact deferral (150 ms) has
    // already elapsed without any menu-specific exemption, so capture schedules immediately.
    dispatchPointer('pointerdown', 10)
    vi.advanceTimersByTime(400)
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(prepare).toHaveBeenCalledTimes(4)

    // 4. Held presentations (presentationAwaitingSource) and tab/content switches
    // (contentSwitchPending) bypass fresh touch contact immediately.
    document.body.append(heldPresentation)
    dispatchPointer('pointerdown', 11)
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    vi.advanceTimersByTime(0) // flush prepareAfterFrame task for held presentations
    expect(prepare).toHaveBeenCalledTimes(5)
    heldPresentation.remove()

    dispatchPointer('pointerdown', 12)
    runtime.contentSwitchPending = true
    runtime.schedulePrepare('dom-damage')
    expect(frames).toHaveLength(1)
    frames.shift()!(0)
    expect(prepare).toHaveBeenCalledTimes(6)
    runtime.contentSwitchPending = false

    // 5. teardown() removes the three document contact listeners and resets lastContactAt.
    removeListenerSpy.mockClear()
    runtime.teardown()
    const removedTypes = removeListenerSpy.mock.calls.map(call => call[0])
    expect(removedTypes).toContain('pointerdown')
    expect(removedTypes).toContain('pointerup')
    expect(removedTypes).toContain('pointercancel')
    expect(runtime.unsubscribeContact).toBeUndefined()
    expect(runtime.lastContactAt).toBe(-Infinity)
    dispatchPointer('pointerdown', 13)
    expect(runtime.lastContactAt).toBe(-Infinity)
  } finally {
    removeListenerSpy.mockRestore()
    heldPresentation.remove()
    host.remove()
    runtime.teardown()
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('keeps retained glass across snapshot resizes of a hidden page and reconciles once on return', () => {
  let visibility: DocumentVisibilityState = 'visible'
  const visibilitySpy = vi
    .spyOn(document, 'visibilityState', 'get')
    .mockImplementation(() => visibility)
  const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => visibility === 'hidden')
  const resizeTo = (width: number, height: number) => {
    vi.stubGlobal('innerWidth', width)
    vi.stubGlobal('innerHeight', height)
  }
  resizeTo(951, 648)
  const materialCreates = vi.fn()
  const schedulePrepare = vi.fn()
  const dropRetained = vi.fn()
  const runtime = Object.assign(Object.create(ProductionGlassRuntime.prototype), {
    layoutWidth: 951,
    layoutHeight: 648,
    revision: 3,
    resumeFrame: 0,
    lifecycleCounts: { hidden: 0, visible: 0 },
    preparedSignature: 'sig-3',
    options: { appearance: 'dark', currentAppearance: () => 'dark' },
    appRegions: { invalidateSources: vi.fn(), setAppearance: vi.fn() },
    currentSpecs: () => [],
    dropRetained,
    schedulePrepare,
    fire: vi.fn(),
    ViewportMaterial: class {
      constructor() {
        materialCreates()
      }
      update() {}
      dispose() {}
    },
  }) as ProductionGlassRuntime
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  )
  try {
    visibility = 'hidden'
    runtime.handleVisibility(new Event('visibilitychange'))
    dropRetained.mockClear()
    const hiddenRevision = runtime.revision
    for (const [width, height] of [
      [669, 930],
      [466, 657],
      [678, 445],
      [951, 648],
    ] as const) {
      resizeTo(width, height)
      runtime.handleViewportResize()
    }
    expect(materialCreates).not.toHaveBeenCalled()
    expect(dropRetained).not.toHaveBeenCalled()
    expect(runtime.revision).toBe(hiddenRevision)
    // Back at the original window: no resize cover, no extra source refresh.
    visibility = 'visible'
    runtime.handleVisibility(new Event('visibilitychange'))
    expect(materialCreates).not.toHaveBeenCalled()
    expect(schedulePrepare).not.toHaveBeenCalledWith('viewport-resize')

    // A window that really changed while hidden is applied by the return itself.
    visibility = 'hidden'
    runtime.handleVisibility(new Event('visibilitychange'))
    resizeTo(466, 657)
    runtime.handleViewportResize()
    expect(materialCreates).not.toHaveBeenCalled()
    visibility = 'visible'
    runtime.handleVisibility(new Event('visibilitychange'))
    expect(materialCreates).toHaveBeenCalledTimes(1)
    expect(schedulePrepare).toHaveBeenCalledWith('viewport-resize')
  } finally {
    visibilitySpy.mockRestore()
    hiddenSpy.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('reconciles a size held while hidden in its own return when the owner commits first (focus before visibilitychange)', () => {
  let visibility: DocumentVisibilityState = 'visible'
  const visibilitySpy = vi
    .spyOn(document, 'visibilityState', 'get')
    .mockImplementation(() => visibility)
  const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => visibility === 'hidden')
  vi.stubGlobal('innerWidth', 951)
  vi.stubGlobal('innerHeight', 648)
  const materialCreates = vi.fn()
  const schedulePrepare = vi.fn()
  const runtime = Object.assign(Object.create(ProductionGlassRuntime.prototype), {
    layoutWidth: 951,
    layoutHeight: 648,
    revision: 3,
    resumeFrame: 0,
    lifecycleCounts: { hidden: 0, visible: 0 },
    preparedSignature: 'sig-3',
    options: { appearance: 'dark', currentAppearance: () => 'dark' },
    appRegions: { invalidateSources: vi.fn(), setAppearance: vi.fn() },
    currentSpecs: () => [],
    dropRetained: vi.fn(),
    schedulePrepare,
    fire: vi.fn(),
    ViewportMaterial: class {
      constructor() {
        materialCreates()
      }
      update() {}
      dispose() {}
    },
  }) as ProductionGlassRuntime
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  )
  try {
    visibility = 'hidden'
    runtime.handleVisibility(new Event('visibilitychange'))
    vi.stubGlobal('innerWidth', 867)
    vi.stubGlobal('innerHeight', 587)
    runtime.handleViewportResize()
    // Device order: the page is visible and the geometry owner commits at focus, running its
    // readers before glass has seen visibilitychange.
    visibility = 'visible'
    ;(runtime as unknown as { reconcileHeldViewport(): void }).reconcileHeldViewport()
    expect(materialCreates).not.toHaveBeenCalled()
    expect(schedulePrepare).not.toHaveBeenCalledWith('viewport-resize')
    // Glass's own return then applies the held size and schedules its prepare.
    runtime.handleVisibility(new Event('visibilitychange'))
    expect(materialCreates).toHaveBeenCalledTimes(1)
    expect(schedulePrepare).toHaveBeenCalledWith('viewport-resize')
  } finally {
    visibilitySpy.mockRestore()
    hiddenSpy.mockRestore()
    vi.unstubAllGlobals()
  }
})
