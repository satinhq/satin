// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { resolveViewportFit, supportsStatusColumn } from './viewportValue.ts'
import { installViewportPolicy, syncViewportPolicy } from './viewport.ts'
import { ADAPTIVE_LAYOUT_POLICY as policy } from '../layout/layoutClass.ts'
const fit = (ua: string, width: number, height: number, platform = 'iPhone') =>
  resolveViewportFit(
    'adaptive',
    ua,
    platform,
    5,
    width,
    height,
    policy.horizontal.regularMinimum,
    policy.vertical.regularMinimum,
    supportsStatusColumn(ua),
  )
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.head.innerHTML = ''
  document.documentElement.removeAttribute('data-satin-viewport-fit')
})
it('keeps both phone orientations fitted; opens regular phone windows without model tables', () => {
  expect(fit('iPhone', 440, 894)).toBe('auto')
  expect(fit('iPhone', 956, 440)).toBe('auto')
  expect(fit('iPhone Duo', 667, 900)).toBe('auto')
  expect(fit('iPhone Duo', 668, 900)).toBe('cover')
  expect(fit('iPhone Duo', 800, 499)).toBe('auto')
  expect(fit('iPhone Duo', 800, 500)).toBe('cover')
})
it('fits iPad in both orientations, compact split and Stage Manager windows', () => {
  for (const width of [320, 409, 667, 668, 744, 1032]) {
    expect(fit('iPad', width, 420, 'iPad')).toBe('auto')
    expect(fit('Macintosh', width, 420, 'MacIntel')).toBe('auto')
  }
  expect(fit('iPad', 1032, 1376, 'iPad')).toBe('auto')
  expect(fit('iPad', 1376, 1032, 'iPad')).toBe('auto')
  expect(fit('Macintosh', 440, 894, 'Mac')).toBe('cover')
})
it('respects every explicit override', () => {
  for (const override of ['auto', 'cover', 'contain'] as const) {
    expect(resolveViewportFit(override, 'iPhone', 'iPhone', 5, 440, 894, 668, 500, true)).toBe(
      override,
    )
    expect(resolveViewportFit(override, 'iPad', 'MacIntel', 5, 1032, 1376, 668, 500, true)).toBe(
      override,
    )
  }
})
it('owns resize and cleanup without deleting other viewport directives', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  vi.stubGlobal('innerWidth', 440)
  vi.stubGlobal('innerHeight', 894)
  const meta = document.createElement('meta')
  meta.name = 'viewport'
  meta.content = 'original'
  document.head.append(meta)
  const restore = installViewportPolicy(document.createElement('div'))
  expect(meta.content).toContain('viewport-fit=auto')
  expect(meta.content).toContain('maximum-scale=1, user-scalable=no')
  vi.stubGlobal('innerWidth', 800)
  vi.stubGlobal('innerHeight', 900)
  window.dispatchEvent(new Event('resize'))
  expect(meta.content).toContain('viewport-fit=cover')
  restore()
  expect(meta.content).toBe('original')
  expect(document.documentElement.hasAttribute('data-satin-viewport-fit')).toBe(false)
})

it('preserves the keyboard adapter baseline when a regular phone window focuses a field', async () => {
  const adapter = await import('../keyboard/adapter.ts')
  vi.spyOn(adapter, 'readKeyboardLayoutHeight').mockReturnValue(900)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  vi.stubGlobal('innerWidth', 800)
  vi.stubGlobal('innerHeight', 400)
  const restore = installViewportPolicy(document.createElement('div'))
  expect(document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content).toContain(
    'viewport-fit=cover',
  )
  restore()
})

it('publishes both scene dimensions before window resize consumers in either direction', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 797)
  const root = document.createElement('div')
  const size = () => [
    root.style.getPropertyValue('--satin-viewport-width'),
    root.style.getPropertyValue('--satin-viewport-height'),
  ]
  const consumer = vi.fn(size)
  window.addEventListener('resize', consumer)
  const restore = installViewportPolicy(root)
  try {
    expect(size()).toEqual(['390px', '797px'])
    vi.stubGlobal('innerWidth', 750)
    vi.stubGlobal('innerHeight', 390)
    window.dispatchEvent(new Event('resize'))
    vi.stubGlobal('innerWidth', 390)
    vi.stubGlobal('innerHeight', 797)
    window.dispatchEvent(new Event('resize'))
    expect(consumer.mock.results.map(result => result.value)).toEqual([
      ['750px', '390px'],
      ['390px', '797px'],
    ])
  } finally {
    restore()
    window.removeEventListener('resize', consumer)
  }
  expect(size()).toEqual(['', ''])
})

it('converges fit and scene dimensions when innerWidth updates asynchronously after orientationchange or via visualViewport (Duo fold/unfold)', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  vi.stubGlobal('innerWidth', 466)
  vi.stubGlobal('innerHeight', 657)
  const queued: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    queued.push(cb)
    return queued.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const root = document.createElement('div')
  const restore = installViewportPolicy(root)
  try {
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')

    // Simulate iOS firing orientationchange while innerWidth is still folded (466),
    // then committing unfolded 951x648 before the next animation frame.
    window.dispatchEvent(new Event('orientationchange'))
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')

    vi.stubGlobal('innerWidth', 951)
    vi.stubGlobal('innerHeight', 648)
    while (queued.length) queued.shift()!(16)

    expect(document.documentElement.dataset.satinViewportFit).toBe('cover')
    expect(document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content).toContain(
      'viewport-fit=cover',
    )
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('951px')
    expect(root.style.getPropertyValue('--satin-viewport-height')).toBe('648px')

    // Simulate fold back caught by syncViewportPolicy (e.g. safe-area ResizeObserver commit).
    vi.stubGlobal('innerWidth', 466)
    vi.stubGlobal('innerHeight', 657)
    syncViewportPolicy(root)
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')
    expect(root.style.getPropertyValue('--satin-viewport-height')).toBe('657px')
  } finally {
    restore()
  }
})

it('handles ResizeObserver, visualViewport scale guards, and cancels scheduled rAF on cleanup', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  vi.stubGlobal('innerWidth', 466)
  vi.stubGlobal('innerHeight', 657)
  const queued = new Map<number, FrameRequestCallback>()
  let nextId = 0
  const cancelled: number[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = ++nextId
    queued.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    cancelled.push(id)
    queued.delete(id)
  })
  let observerCallback: ResizeObserverCallback | undefined
  const disconnect = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb
      }
      observe() {}
      disconnect() {
        disconnect()
      }
    },
  )
  const vvTarget = new EventTarget()
  let vvScale = 1
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: {
      get scale() {
        return vvScale
      },
      addEventListener: vvTarget.addEventListener.bind(vvTarget),
      removeEventListener: vvTarget.removeEventListener.bind(vvTarget),
    },
  })

  const root = document.createElement('div')
  const restore = installViewportPolicy(root)
  try {
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')

    // 1. Pinch-zoom (visualViewport.scale !== 1) must be ignored.
    vvScale = 2
    vi.stubGlobal('innerWidth', 800)
    vi.stubGlobal('innerHeight', 900)
    vvTarget.dispatchEvent(new Event('resize'))
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')
    expect(queued.size).toBe(0)

    // 2. Unzoomed visualViewport resize (scale === 1) updates synchronously.
    vvScale = 1
    vi.stubGlobal('innerWidth', 951)
    vi.stubGlobal('innerHeight', 648)
    vvTarget.dispatchEvent(new Event('resize'))
    expect(document.documentElement.dataset.satinViewportFit).toBe('cover')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('951px')
    for (const [id, cb] of [...queued]) {
      queued.delete(id)
      cb(16)
    }

    // 3. ResizeObserver applies synchronously and schedules a next-frame re-check.
    vi.stubGlobal('innerWidth', 466)
    vi.stubGlobal('innerHeight', 657)
    observerCallback?.([], {} as ResizeObserver)
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')
    expect(queued.size).toBe(1)
    for (const [id, cb] of [...queued]) {
      queued.delete(id)
      cb(32)
    }
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')

    // 4. Pending rAF is cancelled on cleanup.
    observerCallback?.([], {} as ResizeObserver)
    expect(queued.size).toBe(1)
    const pendingId = [...queued.keys()][0]!
    restore()
    expect(cancelled).toContain(pendingId)
    expect(queued.size).toBe(0)
    expect(disconnect).toHaveBeenCalledTimes(1)
  } finally {
    delete (window as { visualViewport?: unknown }).visualViewport
  }
})

it('publishes live documentElement.client dimensions at t=0 on Duo unfold and fold while window.inner lags', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  vi.stubGlobal('innerWidth', 382)
  vi.stubGlobal('innerHeight', 678)
  let clientW = 382
  let clientH = 678
  const cwSpy = vi
    .spyOn(document.documentElement, 'clientWidth', 'get')
    .mockImplementation(() => clientW)
  const chSpy = vi
    .spyOn(document.documentElement, 'clientHeight', 'get')
    .mockImplementation(() => clientH)
  let observerCallback: ResizeObserverCallback | undefined
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb
      }
      observe() {}
      disconnect() {}
    },
  )
  const root = document.createElement('div')
  const restore = installViewportPolicy(root)
  try {
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('382px')
    expect(root.style.getPropertyValue('--satin-viewport-height')).toBe('678px')

    // Unfold t=0 (owner-satin-1.json Transition 0): window.resize fires with stale inner=382x596
    // while documentElement.client is already 867x669.
    vi.stubGlobal('innerWidth', 382)
    vi.stubGlobal('innerHeight', 596)
    clientW = 867
    clientH = 669
    window.dispatchEvent(new Event('resize'))
    expect(document.documentElement.dataset.satinViewportFit).toBe('cover')
    expect(document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content).toContain(
      'viewport-fit=cover',
    )
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('867px')
    expect(root.style.getPropertyValue('--satin-viewport-height')).toBe('669px')

    // Fold t=0 (owner-satin-1.json Transition 1): ResizeObserver fires while inner is still 867x669
    // and client is already 382x678.
    vi.stubGlobal('innerWidth', 867)
    vi.stubGlobal('innerHeight', 669)
    clientW = 382
    clientH = 678
    observerCallback?.([], {} as ResizeObserver)
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('382px')
    expect(root.style.getPropertyValue('--satin-viewport-height')).toBe('678px')
  } finally {
    restore()
    cwSpy.mockRestore()
    chSpy.mockRestore()
  }
})

it('guards quirks mode, requires both client axes, and caches readLayoutViewport per turn (REVIEW-10 S2/N2)', async () => {
  const { readLayoutViewport } = await import('./viewport.ts')
  vi.stubGlobal('innerWidth', 382)
  vi.stubGlobal('innerHeight', 678)
  let clientW = 867
  let clientH = 0
  let widthReads = 0
  const cwSpy = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockImplementation(() => {
    widthReads++
    return clientW
  })
  const chSpy = vi
    .spyOn(document.documentElement, 'clientHeight', 'get')
    .mockImplementation(() => clientH)
  const root = document.createElement('div')
  const onLayoutResize = vi.fn()
  const restore = installViewportPolicy(root, 'adaptive', onLayoutResize)
  try {
    expect(onLayoutResize).not.toHaveBeenCalled()
    // Clear the microtask cache primed by installViewportPolicy's initial apply (REVIEW-12 N5).
    await Promise.resolve()
    // Mixed axes (clientWidth > 0, clientHeight === 0) must not mix sources: falls back both to inner.
    const mixed = readLayoutViewport()
    expect(mixed).toEqual({ width: 382, height: 678 })
    expect(Object.isFrozen(mixed)).toBe(true)

    // Standards mode with both positive axes uses client and caches within the same turn.
    clientH = 669
    window.dispatchEvent(new Event('resize'))
    expect(onLayoutResize).toHaveBeenCalledTimes(1)
    widthReads = 0
    const live = readLayoutViewport()
    expect(live).toEqual({ width: 867, height: 669 })
    expect(Object.isFrozen(live)).toBe(true)
    expect(readLayoutViewport()).toBe(live)
    expect(widthReads).toBe(0) // Served from the policy resize's cached read.
    // Duplicate resize at the same dimensions does not re-notify onLayoutResize.
    window.dispatchEvent(new Event('resize'))
    expect(onLayoutResize).toHaveBeenCalledTimes(1)

    // Microtask clears the per-turn cache.
    widthReads = 0
    await Promise.resolve()
    expect(readLayoutViewport()).toEqual({ width: 867, height: 669 })
    expect(widthReads).toBe(1)

    // Quirks mode falls back to window.inner*.
    const origCompat = Object.getOwnPropertyDescriptor(document, 'compatMode')
    Object.defineProperty(document, 'compatMode', { value: 'BackCompat', configurable: true })
    try {
      await Promise.resolve()
      expect(readLayoutViewport()).toEqual({ width: 382, height: 678 })
    } finally {
      if (origCompat) Object.defineProperty(document, 'compatMode', origCompat)
      else delete (document as { compatMode?: string }).compatMode
    }
  } finally {
    restore()
    cwSpy.mockRestore()
    chSpy.mockRestore()
  }
})

afterEach(() => {
  delete (navigator as { standalone?: boolean }).standalone
})

/** An installed iOS app: the only place app-switcher pictures resize the page. */
function installedIOS() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
}

function stubVisibility() {
  let state: DocumentVisibilityState = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
  return (next: DocumentVisibilityState) => {
    state = next
    document.dispatchEvent(new Event('visibilitychange'))
  }
}

/** Frames run only when the test says so; a hidden page draws none. */
function stubFrames() {
  const queued: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => queued.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  return (count = 6) => {
    for (let frame = 0; frame < count && queued.length; frame++) {
      const pending = queued.splice(0)
      for (const callback of pending) callback(16)
    }
  }
}

function resizeTo(width: number, height: number) {
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('innerHeight', height)
  window.dispatchEvent(new Event('resize'))
  window.visualViewport?.dispatchEvent(new Event('resize'))
  window.dispatchEvent(new Event('orientationchange'))
}

it('keeps the committed scene while app-switcher snapshots resize a hidden page', () => {
  installedIOS()
  vi.stubGlobal('innerWidth', 951)
  vi.stubGlobal('innerHeight', 648)
  const setVisibility = stubVisibility()
  const runFrames = stubFrames()
  const root = document.createElement('div')
  const onResize = vi.fn()
  const restore = installViewportPolicy(root, 'adaptive', onResize)
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!
  const scene = () => ({
    fit: document.documentElement.dataset.satinViewportFit,
    meta: meta.content,
    width: root.style.getPropertyValue('--satin-viewport-width'),
    height: root.style.getPropertyValue('--satin-viewport-height'),
  })
  try {
    const original = scene()
    expect(original.fit).toBe('cover')
    setVisibility('hidden')
    // Unfolded portrait, folded portrait, folded landscape, then the restored window, all while
    // hidden: WebKit can report the restored size before visibilitychange.
    for (const [width, height] of [
      [669, 930],
      [466, 657],
      [678, 445],
      [951, 648],
    ] as const) {
      resizeTo(width, height)
      expect(scene()).toEqual(original)
    }
    expect(onResize).not.toHaveBeenCalled()
    setVisibility('visible')
    expect(scene()).toEqual(original)
    runFrames()
    expect(scene()).toEqual(original)
  } finally {
    restore()
  }
})

it('commits a window that really changed while hidden once the returning window settles', () => {
  installedIOS()
  vi.stubGlobal('innerWidth', 951)
  vi.stubGlobal('innerHeight', 648)
  const setVisibility = stubVisibility()
  const runFrames = stubFrames()
  const root = document.createElement('div')
  const onResize = vi.fn()
  const restore = installViewportPolicy(root, 'adaptive', onResize)
  try {
    setVisibility('hidden')
    resizeTo(669, 930)
    resizeTo(466, 657)
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('951px')
    // Folded while away: the previous layout stays until the returning window is still.
    setVisibility('visible')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('951px')
    runFrames(2)
    expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')
    expect(root.style.getPropertyValue('--satin-viewport-height')).toBe('657px')
    expect(onResize).toHaveBeenCalledTimes(1)
  } finally {
    restore()
  }
})

it('does not re-sync the scene from a hidden metrics commit', () => {
  installedIOS()
  vi.stubGlobal('innerWidth', 951)
  vi.stubGlobal('innerHeight', 648)
  const setVisibility = stubVisibility()
  stubFrames()
  const root = document.createElement('div')
  const restore = installViewportPolicy(root)
  try {
    setVisibility('hidden')
    vi.stubGlobal('innerWidth', 466)
    vi.stubGlobal('innerHeight', 657)
    syncViewportPolicy(root)
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('951px')
    expect(document.documentElement.dataset.satinViewportFit).toBe('cover')
  } finally {
    restore()
  }
})

it('holds nothing outside an installed iOS app', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android')
  vi.stubGlobal('innerWidth', 951)
  vi.stubGlobal('innerHeight', 648)
  const setVisibility = stubVisibility()
  stubFrames()
  const root = document.createElement('div')
  const restore = installViewportPolicy(root)
  const scroll = vi.fn()
  vi.stubGlobal('scrollTo', scroll)
  vi.spyOn(document, 'scrollingElement', 'get').mockReturnValue(document.documentElement)
  vi.spyOn(document.documentElement, 'scrollTop', 'get').mockReturnValue(300)
  try {
    setVisibility('hidden')
    resizeTo(466, 657)
    expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')
    // A page that scrolls its document keeps its scroll.
    window.dispatchEvent(new Event('scroll'))
    expect(scroll).not.toHaveBeenCalled()
  } finally {
    restore()
  }
})

for (const release of ['visibilitychange', 'pageshow', 'resume', 'resize'] as const) {
  it(`releases the hidden hold on ${release}, whatever pagehide and freeze did before it`, () => {
    installedIOS()
    vi.stubGlobal('innerWidth', 951)
    vi.stubGlobal('innerHeight', 648)
    let state: DocumentVisibilityState = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
    const runFrames = stubFrames()
    const root = document.createElement('div')
    const onResize = vi.fn()
    const restore = installViewportPolicy(root, 'adaptive', onResize)
    try {
      state = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('pagehide'))
      document.dispatchEvent(new Event('freeze'))
      vi.stubGlobal('innerWidth', 466)
      vi.stubGlobal('innerHeight', 657)
      window.dispatchEvent(new Event('resize'))
      expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('951px')
      // Visible again; only this one event reports it.
      state = 'visible'
      if (release === 'visibilitychange' || release === 'resume')
        document.dispatchEvent(new Event(release))
      else window.dispatchEvent(new Event(release))
      runFrames(2)
      expect(root.style.getPropertyValue('--satin-viewport-width')).toBe('466px')
      expect(document.documentElement.dataset.satinViewportFit).toBe('auto')
      expect(onResize).toHaveBeenCalled()
    } finally {
      restore()
    }
  })
}

it('runs resume readers once per return, after the geometry commit, in phase order', async () => {
  const { afterResumeGeometry } = await import('./resumeGeometry.ts')
  installedIOS()
  vi.stubGlobal('innerWidth', 951)
  vi.stubGlobal('innerHeight', 648)
  let state: DocumentVisibilityState = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
  const runFrames = stubFrames()
  const order: string[] = []
  // Registered in the opposite order to the phases.
  const stopRenderer = afterResumeGeometry('renderer', () => order.push('renderer'))
  const stopScroll = afterResumeGeometry('scroll', () => order.push('scroll'))
  const restore = installViewportPolicy(document.createElement('div'), 'adaptive', () =>
    order.push('geometry'),
  )
  try {
    window.dispatchEvent(new Event('pageshow'))
    runFrames()
    expect(order).toEqual([])
    state = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    vi.stubGlobal('innerWidth', 466)
    window.dispatchEvent(new Event('resize'))
    state = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    expect(order).toEqual([])
    runFrames()
    expect(order).toEqual(['geometry', 'scroll', 'renderer'])
  } finally {
    restore()
    stopRenderer()
    stopScroll()
  }
})

it('keeps the 27.3 folded side column drawable through both fitted and cover resize reports', () => {
  for (const width of [382, 466]) {
    expect(fit('iPhone Version/27.3', width, 678)).toBe('cover')
    expect(fit('iPhone Version/27.2', width, 678)).toBe('auto')
    expect(fit('iPhone', width, 678)).toBe('auto')
    expect(fit('iPad Version/27.3', width, 678)).toBe('auto')
  }
  expect(fit('iPhone Version/27.3', 402, 874)).toBe('auto')
  expect(
    resolveViewportFit('auto', 'iPhone Version/27.3', 'iPhone', 5, 466, 678, 668, 500, true),
  ).toBe('auto')
})
