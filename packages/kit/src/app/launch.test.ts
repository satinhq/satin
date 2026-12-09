// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareOfflineBundle, prepareLaunchContent, LAUNCH_ARTWORK_HOLD_MS } from './launch.ts'

beforeEach(() => vi.stubGlobal('location', { href: 'https://example.com/' }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
describe('offline launch barrier', () => {
  it('looks up the replacement only after the head finishes discarding a stalled first install', async () => {
    let finishReset!: () => void
    vi.stubGlobal(
      '__SATIN_WORKER_LOOKUP__',
      new Promise<void>(resolve => {
        finishReset = resolve
      }),
    )
    const getRegistration = vi.fn(async () => ({
      scope: 'https://example.com/',
      active: { state: 'activated', scriptURL: 'https://example.com/sw.js' },
    }))
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration } })
    const launch = prepareOfflineBundle('/')
    expect(getRegistration).not.toHaveBeenCalled()
    finishReset()
    await expect(launch).resolves.toBe(true)
    expect(getRegistration).toHaveBeenCalledOnce()
  })
  it('explains an offline first registration failure', async () => {
    vi.stubGlobal('navigator', {
      onLine: false,
      serviceWorker: {
        getRegistration: async () => undefined,
        register: async () => {
          throw new TypeError('Load failed')
        },
      },
    })
    await expect(prepareOfflineBundle('/')).rejects.toMatchObject({
      message: 'Check your connection and try again. Resource: https://example.com/sw.js',
      satinLaunchReason: 'Check your connection and try again.',
    })
  })
  it('launches connected-only when the origin has no service worker API', async () => {
    vi.stubGlobal('navigator', {})
    const note = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      expect(await prepareOfflineBundle('/')).toBe(true)
      expect(note).toHaveBeenCalledWith(expect.stringContaining('connected-only'))
    } finally {
      note.mockRestore()
    }
  })
  it('preserves genuine registration failures when the API is available', async () => {
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => undefined,
        register: async () => {
          throw new Error('precache failed')
        },
      },
    })
    await expect(prepareOfflineBundle('/')).rejects.toThrow('precache failed')
  })
  it('opens an installed bundle without registering over the network', async () => {
    const register = vi.fn(() => new Promise(() => {}))
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => ({ active: { state: 'activated' } }),
        register,
      },
    })
    await prepareOfflineBundle('/')
    expect(register).not.toHaveBeenCalled()
  })
  it('holds first launch until atomic install has activated', async () => {
    const worker = Object.assign(new EventTarget(), { state: 'installing' })
    const registration = Object.assign(new EventTarget(), {
      installing: worker,
      active: null as typeof worker | null,
      waiting: null,
    })
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } })
    let ready = false
    const preparation = prepareOfflineBundle('/').then(() => {
      ready = true
    })
    await Promise.resolve()
    expect(ready).toBe(false)
    registration.active = worker
    registration.installing.state = 'activated'
    worker.dispatchEvent(new Event('statechange'))
    await preparation
    expect(ready).toBe(true)
  })
  it('keeps a waiting update for the next process launch without a reload', async () => {
    const waiting = { state: 'installed', postMessage: vi.fn() }
    vi.stubGlobal('navigator', {
      serviceWorker: { getRegistration: async () => ({ active: { state: 'activated' }, waiting }) },
    })
    expect(await prepareOfflineBundle('/')).toBe(true)
    expect(waiting.postMessage).not.toHaveBeenCalled()
  })
  it('fails visibly rather than accepting a partial installation', async () => {
    vi.useFakeTimers()
    const registration = Object.assign(new EventTarget(), {
      installing: null,
      active: null,
      waiting: null,
    })
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => registration,
        register: async () => registration,
      },
    })
    const pending = expect(prepareOfflineBundle('/', 50)).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(50)
    await pending
  })
})

/** A laid-out launch screen holding the given images, and `document.fonts` replaced by `fonts`. */
function launchScreen(fonts: object) {
  const root = document.createElement('div')
  document.body.append(root)
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844))
  const original = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  const image = (box: DOMRect, decode: () => Promise<void>, parent: HTMLElement = root) => {
    const element = document.createElement('img')
    element.loading = 'lazy'
    // Still loading (happy-dom reports an image without bytes as complete).
    Object.defineProperty(element, 'complete', { configurable: true, value: false })
    vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => box)
    vi.spyOn(element, 'decode').mockImplementation(decode)
    parent.append(element)
    return element
  }
  const restore = () => {
    if (original) Object.defineProperty(document, 'fonts', original)
    else Reflect.deleteProperty(document, 'fonts')
    root.remove()
  }
  return { root, image, restore }
}

describe('initial content preparation', () => {
  it('starts eager image decoding while fonts are pending and waits for both', async () => {
    let finishFonts!: () => void
    let finishImage!: () => void
    const fonts = new Promise<void>(resolve => {
      finishFonts = resolve
    })
    const decoded = new Promise<void>(resolve => {
      finishImage = resolve
    })
    const screen = launchScreen({ status: 'loading', ready: fonts })
    try {
      // Not laid out yet: an unsized image may be visible, so launch waits for it.
      const image = screen.image(new DOMRect(), () => decoded)
      let ready = false
      const pending = prepareLaunchContent(screen.root).then(() => {
        ready = true
      })
      expect(image.loading).toBe('eager')
      expect(image.decode).toHaveBeenCalledOnce()
      finishImage()
      await Promise.resolve()
      expect(ready).toBe(false)
      finishFonts()
      await pending
      expect(ready).toBe(true)
    } finally {
      screen.restore()
    }
  })
})

it('bounds unresolved optional content decoding without treating the app as failed', async () => {
  vi.useFakeTimers()
  const screen = launchScreen({ status: 'loading', ready: new Promise(() => {}) })
  try {
    screen.image(new DOMRect(), () => new Promise(() => {}))
    let ready = false
    const pending = prepareLaunchContent(screen.root).then(() => {
      ready = true
    })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(ready).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(ready).toBe(true)
  } finally {
    vi.useRealTimers()
    screen.restore()
  }
})

describe('connected-only launch', () => {
  it('does not strand a connected browser without service workers', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    expect(await prepareOfflineBundle('/')).toBe(true)
  })
  it('does not promise an offline bundle when service workers are absent', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    await expect(prepareOfflineBundle('/')).rejects.toThrow('Connect to open')
  })
})

it.each(['installing', 'redundant'])(
  'opens the cached offline bundle through a %s update',
  async state => {
    vi.useFakeTimers()
    const next = Object.assign(new EventTarget(), { state, postMessage: vi.fn() })
    const registration = { active: { state: 'activated' }, installing: next }
    vi.stubGlobal('navigator', {
      onLine: false,
      serviceWorker: { getRegistration: async () => registration },
    })
    const progress = vi.fn()
    expect(await prepareOfflineBundle('/app/', 50, progress)).toBe(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(progress).not.toHaveBeenCalled()
    expect(next.postMessage).not.toHaveBeenCalled()
  },
)

it('joins a first registration exposed by WebKit before it has a newest worker', async () => {
  const worker = Object.assign(new EventTarget(), { state: 'installing' })
  const registration = Object.assign(new EventTarget(), {
    installing: null as typeof worker | null,
    active: null as typeof worker | null,
    waiting: null,
    update: vi.fn(() => {
      throw new DOMException('newestWorker is null', 'InvalidStateError')
    }),
  })
  const register = vi.fn(async () => {
    registration.installing = worker
    return registration
  })
  vi.stubGlobal('navigator', {
    serviceWorker: { getRegistration: async () => registration, register },
  })
  let ready = false
  const pending = prepareOfflineBundle('/app/').then(() => {
    ready = true
  })
  await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
  expect(register).toHaveBeenCalledWith('/app/sw.js', { scope: '/app/', updateViaCache: 'none' })
  expect(ready).toBe(false)
  registration.installing = null
  registration.active = worker
  worker.state = 'activated'
  worker.dispatchEvent(new Event('statechange'))
  await pending
  expect(ready).toBe(true)
  expect(registration.update).not.toHaveBeenCalled()
})

it('reports progress while WebKit keeps the re-registration promise pending', async () => {
  const worker = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() })
  const registration = Object.assign(new EventTarget(), {
    installing: null as typeof worker | null,
    active: null as typeof worker | null,
    waiting: null,
  })
  const workers = Object.assign(new EventTarget(), {
    getRegistration: async () => registration,
    register: vi.fn(() => new Promise<never>(() => {})),
  })
  const progress = vi.fn()
  vi.stubGlobal('navigator', { serviceWorker: workers })
  const pending = prepareOfflineBundle('/app/', 1000, progress)
  await vi.waitFor(() => expect(workers.register).toHaveBeenCalledOnce())
  registration.installing = worker
  registration.dispatchEvent(new Event('updatefound'))
  workers.dispatchEvent(
    Object.assign(new Event('message'), {
      source: worker,
      data: { type: 'SATIN_DOWNLOAD_PROGRESS', loaded: 40, total: 100, downloading: true },
    }),
  )
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ loaded: 40, total: 100 }))
  registration.installing = null
  registration.active = worker
  worker.state = 'activated'
  worker.dispatchEvent(new Event('statechange'))
  expect(await pending).toBe(true)
})

it.each([
  { offline: false, networkFailure: false },
  { offline: true, networkFailure: false },
  { offline: false, networkFailure: true },
])(
  'classifies a first-install resource failure per operation: %j',
  async ({ offline, networkFailure }) => {
    const worker = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() })
    const registration = Object.assign(new EventTarget(), {
      installing: worker,
      waiting: null,
      active: null,
    })
    const workers = Object.assign(new EventTarget(), { getRegistration: async () => registration })
    vi.stubGlobal('navigator', { serviceWorker: workers, onLine: !offline })
    const pending = prepareOfflineBundle('/app/', 1000)
    const rejected = expect(pending).rejects.toThrow(
      networkFailure ? 'Check your connection' : '/secondary.js: HTTP 404',
    )
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled())
    workers.dispatchEvent(
      Object.assign(new Event('message'), {
        source: worker,
        data: {
          type: 'SATIN_INSTALL_FAILURE',
          url: '/secondary.js',
          reason: 'HTTP 404',
          networkFailure,
        },
      }),
    )
    await rejected
  },
)

it.each(['network', 'http', 'missing'])(
  'classifies only this attempt after redundant state before a %s failure message',
  async cause => {
    vi.useFakeTimers()
    const worker = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() })
    const registration = Object.assign(new EventTarget(), {
      installing: worker as typeof worker | null,
      waiting: null,
      active: null,
    })
    const serviceWorker = Object.assign(new EventTarget(), {
      getRegistration: async () => registration,
    })
    vi.stubGlobal('navigator', { onLine: false, serviceWorker })
    vi.stubGlobal('localStorage', {
      getItem: () =>
        JSON.stringify({
          buildId: 'stale',
          url: '/stale.js',
          reason: 'HTTP 404',
          networkFailure: false,
        }),
    })
    const outcome = prepareOfflineBundle('/app/', 1000).then(
      () => null,
      error => error as Error,
    )
    const message =
      cause === 'network'
        ? 'Check your connection and try again. Resource: /current.js'
        : cause === 'http'
          ? '/current.js: HTTP 404. Deploy the complete matching build'
          : 'The offline bundle did not finish installing.'
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.postMessage).toHaveBeenCalled()
    registration.installing = null
    worker.state = 'redundant'
    worker.dispatchEvent(new Event('statechange'))
    await vi.advanceTimersByTimeAsync(50)
    if (cause !== 'missing') {
      serviceWorker.dispatchEvent(
        Object.assign(new Event('message'), {
          source: worker as unknown as ServiceWorker,
          data: {
            type: 'SATIN_INSTALL_FAILURE',
            buildId: 'current',
            url: '/current.js',
            reason: cause === 'network' ? 'fetch failed' : 'HTTP 404',
            networkFailure: cause === 'network',
          },
        }),
      )
    }
    await vi.advanceTimersByTimeAsync(250)
    const error = await outcome
    expect(error).toBeInstanceOf(Error)
    expect(error?.message).toContain(message)
    expect(error?.message).not.toContain('/stale.js')
  },
)

it('identifies a hung registration lookup separately from a failed reset', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', {
    serviceWorker: { getRegistration: () => new Promise(() => {}) },
  })
  const rejected = expect(prepareOfflineBundle('/')).rejects.toThrow(
    'Service worker lookup did not finish. Please retry.',
  )
  await vi.advanceTimersByTimeAsync(3001)
  await rejected
})

it('surfaces a failed head reset after its lookup handshake resolves', async () => {
  vi.stubGlobal('__SATIN_WORKER_LOOKUP__', Promise.resolve())
  vi.stubGlobal(
    '__SATIN_WORKER_LOOKUP_ERROR__',
    new Error('Service worker reset did not finish. Please retry.'),
  )
  const getRegistration = vi.fn()
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration } })
  await expect(prepareOfflineBundle('/')).rejects.toThrow('Service worker reset did not finish')
  expect(getRegistration).not.toHaveBeenCalled()
})

it('names the resource when the worker ends a stalled install', async () => {
  const worker = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() })
  const registration = Object.assign(new EventTarget(), {
    installing: worker,
    active: null,
    waiting: null,
  })
  const workers = Object.assign(new EventTarget(), { getRegistration: async () => registration })
  vi.stubGlobal('navigator', { serviceWorker: workers })
  const pending = prepareOfflineBundle('/app/')
  const rejected = expect(pending).rejects.toThrow(
    'The server stopped responding. Resource: /secondary.js. Please retry.',
  )
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled())
  workers.dispatchEvent(
    Object.assign(new Event('message'), {
      source: worker,
      data: {
        type: 'SATIN_INSTALL_FAILURE',
        url: '/secondary.js',
        stalled: true,
        networkFailure: true,
      },
    }),
  )
  await rejected
})

it('fails a stuck required first mount at the launch deadline and cancels disposed attempts', async () => {
  vi.useFakeTimers()
  const host = document.createElement('div')
  host.innerHTML = '<img fetchpriority="high" data-satin-content-pending="">'
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve() },
  })
  const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue()
  try {
    const deadline = expect(prepareLaunchContent(host)).rejects.toMatchObject({
      satinLaunchReason: 'Artwork did not finish preparing. Please retry.',
    })
    await vi.advanceTimersByTimeAsync(5000)
    await deadline
    const controller = new AbortController()
    const disposed = prepareLaunchContent(host, controller.signal)
    controller.abort()
    await expect(disposed).resolves.toBeUndefined()
    // A hidden non-priority prewarm must not hold a later launch.
    host.innerHTML = '<span hidden><img data-satin-content-pending=""></span>'
    await expect(prepareLaunchContent(host)).resolves.toBeUndefined()
  } finally {
    decode.mockRestore()
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  }
})

it('marks safe worker install reasons while retaining resource diagnostics', async () => {
  const cases = [
    { stalled: true, networkFailure: true, reason: 'The server stopped responding. Please retry.' },
    { networkFailure: true, reason: 'Check your connection and try again.' },
    { reason: 'The app could not be installed. Please try again later.' },
  ]
  for (const failure of cases) {
    const worker = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() })
    const registration = Object.assign(new EventTarget(), { installing: worker })
    const workers = Object.assign(new EventTarget(), { getRegistration: async () => registration })
    vi.stubGlobal('navigator', { serviceWorker: workers })
    const error = prepareOfflineBundle('/app/').catch(error => error)
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalled())
    workers.dispatchEvent(
      Object.assign(new Event('message'), {
        source: worker,
        data: {
          type: 'SATIN_INSTALL_FAILURE',
          url: 'https://example.test/private.js',
          reason: 'Internal fetch stage: raw exception',
          stalled: failure.stalled,
          networkFailure: failure.networkFailure,
        },
      }),
    )
    const rejected = await error
    expect(rejected.satinLaunchReason).toBe(failure.reason)
    expect(rejected.satinLaunchReason).not.toMatch(/https:|Internal fetch stage|raw exception/)
    expect(rejected.message).toContain('https://example.test/private.js')
    if (!failure.stalled && !failure.networkFailure)
      expect(rejected.message).toContain('Internal fetch stage: raw exception')
  }
})

const settledWithin = async (promise: Promise<unknown>, ms: number) => {
  const result = Promise.race([
    promise.then(() => 'prepared'),
    new Promise(resolve => setTimeout(() => resolve('pending'), ms)),
  ])
  await vi.advanceTimersByTimeAsync(ms)
  return result
}
const box = (y: number, width = 80, height = 80) => new DOMRect(16, y, width, height)
const never = () => new Promise<void>(() => {})
// WebKit keeps fonts.ready pending until the load event even when no face is loading.
const idleFonts = () => ({
  status: 'loaded',
  ready: never(),
  [Symbol.iterator]: () => [][Symbol.iterator](),
})

it('lifts the launch cover without waiting for covered or offscreen artwork, or idle fonts', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  try {
    const covered = document.createElement('div')
    covered.dataset.satinCovered = 'true'
    screen.root.append(covered)
    screen.image(box(120), () => Promise.resolve())
    screen.image(box(1200), never)
    screen.image(box(120), never, covered)
    await expect(settledWithin(prepareLaunchContent(screen.root), 200)).resolves.toBe('prepared')
    // An image with no size yet may be visible: it still holds the cover until it decodes.
    let decoded!: () => void
    screen.image(box(0, 0, 0), () => new Promise<void>(resolve => (decoded = resolve)))
    const preparation = prepareLaunchContent(screen.root)
    await expect(settledWithin(preparation, 100)).resolves.toBe('pending')
    decoded()
    await expect(settledWithin(preparation, 200)).resolves.toBe('prepared')
  } finally {
    screen.restore()
  }
})

it('does not hold the launch for an unsized image in a hidden tab or below the screen', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  try {
    const tab = document.createElement('section')
    tab.dataset.satinTabActive = 'false'
    tab.style.display = 'none'
    screen.root.append(tab)
    // Hidden tabs lay out nothing: the image reports an empty box at the origin.
    const hidden = screen.image(new DOMRect(), never, tab)
    const below = screen.image(new DOMRect(16, 900, 0, 0), never)
    await expect(settledWithin(prepareLaunchContent(screen.root), 200)).resolves.toBe('prepared')
    expect(hidden.loading).toBe('lazy')
    expect(below.loading).toBe('lazy')
  } finally {
    screen.restore()
  }
})

it('promotes an image that moves into view while the update check runs, and waits for it', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  try {
    let position = box(1200)
    let decoded!: () => void
    const image = screen.image(position, () => new Promise<void>(resolve => (decoded = resolve)))
    vi.mocked(image.getBoundingClientRect).mockImplementation(() => position)
    let finishUpdate!: () => void
    const update = new Promise<void>(resolve => (finishUpdate = resolve))
    const preparation = prepareLaunchContent(screen.root, undefined, update)
    await expect(settledWithin(preparation, 50)).resolves.toBe('pending')
    expect(image.loading).toBe('lazy')
    // A banner above it went away while the update check ran.
    position = box(120)
    finishUpdate()
    await expect(settledWithin(preparation, 50)).resolves.toBe('pending')
    expect(image.loading).toBe('eager')
    expect(image.decode).toHaveBeenCalledOnce()
    decoded()
    await expect(settledWithin(preparation, 200)).resolves.toBe('prepared')
  } finally {
    screen.restore()
  }
})

it('holds the cover briefly for visible remote artwork, never past the hold', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  try {
    const artwork = (y: number) => {
      const image = screen.image(box(y), () => Promise.resolve())
      image.setAttribute('data-satin-image-concealed', '')
      return image
    }
    // Artwork that shows within the hold completes the first frame.
    const quick = artwork(120)
    artwork(1200)
    const preparation = prepareLaunchContent(screen.root)
    await expect(settledWithin(preparation, 50)).resolves.toBe('pending')
    quick.removeAttribute('data-satin-image-concealed')
    await expect(settledWithin(preparation, 50)).resolves.toBe('prepared')
    // Artwork on a slow network: the cover lifts once the hold has passed.
    artwork(220)
    const started = performance.now()
    const finished = prepareLaunchContent(screen.root).then(() => performance.now() - started)
    await vi.advanceTimersByTimeAsync(LAUNCH_ARTWORK_HOLD_MS + 150)
    const held = await finished
    expect(held).toBeGreaterThanOrEqual(LAUNCH_ARTWORK_HOLD_MS - 5)
    expect(held).toBeLessThan(LAUNCH_ARTWORK_HOLD_MS + 150)
  } finally {
    screen.restore()
  }
})

it('waits for a face that starts loading while the update check runs', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const faces: { status: FontFaceLoadStatus; loaded: Promise<void> }[] = []
  const screen = launchScreen({
    status: 'loaded',
    ready: never(),
    [Symbol.iterator]: () => faces[Symbol.iterator](),
  })
  try {
    let finishUpdate!: () => void
    const update = new Promise<void>(resolve => (finishUpdate = resolve))
    const preparation = prepareLaunchContent(screen.root, undefined, update)
    // A stylesheet arrives after the first look at the fonts, and its face starts loading.
    let finishFace!: () => void
    const face = {
      status: 'loading' as FontFaceLoadStatus,
      loaded: new Promise<void>(resolve => (finishFace = resolve)),
    }
    faces.push(face)
    finishUpdate()
    await expect(settledWithin(preparation, 50)).resolves.toBe('pending')
    face.status = 'loaded'
    finishFace()
    await expect(settledWithin(preparation, 100)).resolves.toBe('prepared')
  } finally {
    screen.restore()
  }
})

it('follows each image to its current request: a removed image stops counting, a new source counts', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  try {
    const removed = screen.image(box(120), never)
    let finishOld!: () => void
    const replaced = screen.image(
      box(220),
      () => new Promise<void>(resolve => (finishOld = resolve)),
    )
    replaced.setAttribute('src', '/old.jpg')
    let finishUpdate!: () => void
    const update = new Promise<void>(resolve => (finishUpdate = resolve))
    let prepared = false
    void prepareLaunchContent(screen.root, undefined, update).then(() => (prepared = true))
    await vi.advanceTimersByTimeAsync(0)
    // While the update check runs, one row goes away and another shows a new picture.
    removed.remove()
    let finishNew!: () => void
    vi.mocked(replaced.decode).mockImplementation(
      () => new Promise<void>(resolve => (finishNew = resolve)),
    )
    replaced.setAttribute('src', '/new.jpg')
    finishOld()
    finishUpdate()
    await vi.advanceTimersByTimeAsync(100)
    expect(replaced.decode).toHaveBeenCalledTimes(2)
    expect(prepared).toBe(false)
    finishNew()
    await vi.advanceTimersByTimeAsync(0)
    expect(prepared).toBe(true)
  } finally {
    vi.useRealTimers()
    screen.restore()
  }
})

it('notices an image leaving the screen or selecting a new candidate when nothing else settles', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  try {
    // The only image the launch waits for goes away; its decode never settles.
    const removed = screen.image(box(120), never)
    let prepared = false
    void prepareLaunchContent(screen.root).then(() => (prepared = true))
    await vi.advanceTimersByTimeAsync(100)
    expect(prepared).toBe(false)
    removed.remove()
    await vi.advanceTimersByTimeAsync(0)
    expect(prepared).toBe(true)

    // A viewport change makes a responsive image select another candidate. Its attributes stay
    // the same; the newly selected source is what the first frame shows.
    let finishFirst!: () => void
    const responsive = screen.image(
      box(120),
      () => new Promise<void>(resolve => (finishFirst = resolve)),
    )
    responsive.setAttribute('srcset', '/small.jpg 1x, /large.jpg 2x')
    const selected = (source: string) =>
      Object.defineProperty(responsive, 'currentSrc', { configurable: true, value: source })
    selected('http://localhost/small.jpg')
    prepared = false
    void prepareLaunchContent(screen.root).then(() => (prepared = true))
    await vi.advanceTimersByTimeAsync(0)
    let finishSecond!: () => void
    vi.mocked(responsive.decode).mockImplementation(
      () => new Promise<void>(resolve => (finishSecond = resolve)),
    )
    selected('http://localhost/large.jpg')
    window.dispatchEvent(new Event('resize'))
    await vi.advanceTimersByTimeAsync(0)
    expect(responsive.decode).toHaveBeenCalledTimes(2)
    finishFirst()
    await vi.advanceTimersByTimeAsync(100)
    expect(prepared).toBe(false)
    finishSecond()
    await vi.advanceTimersByTimeAsync(0)
    expect(prepared).toBe(true)
  } finally {
    vi.useRealTimers()
    screen.restore()
  }
})

it('keeps waiting for a local image found during the artwork hold, and never for hidden artwork', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  const artwork = (y: number, parent?: HTMLElement) => {
    const image = screen.image(box(y), () => Promise.resolve(), parent)
    image.setAttribute('data-satin-image-concealed', '')
    return image
  }
  try {
    // Priority loads early; it does not make covered artwork part of the first frame.
    const covered = document.createElement('div')
    covered.dataset.satinCovered = 'true'
    screen.root.append(covered)
    artwork(120, covered).setAttribute('fetchpriority', 'high')
    let prepared = false
    void prepareLaunchContent(screen.root).then(() => (prepared = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(prepared).toBe(true)

    const visible = artwork(120)
    let position = box(1200)
    let decoded!: () => void
    const local = screen.image(position, () => new Promise<void>(resolve => (decoded = resolve)))
    vi.mocked(local.getBoundingClientRect).mockImplementation(() => position)
    prepared = false
    void prepareLaunchContent(screen.root).then(() => (prepared = true))
    await vi.advanceTimersByTimeAsync(100)
    // The artwork shows and the layout moves a local image into view.
    position = box(220)
    visible.removeAttribute('data-satin-image-concealed')
    await vi.advanceTimersByTimeAsync(LAUNCH_ARTWORK_HOLD_MS)
    expect(local.decode).toHaveBeenCalledOnce()
    expect(prepared).toBe(false)
    decoded()
    await vi.advanceTimersByTimeAsync(0)
    expect(prepared).toBe(true)
  } finally {
    vi.useRealTimers()
    screen.restore()
  }
})

it('signals onInitialContentSettled as soon as above-the-fold images and fonts settle, without waiting for launchWork (update check)', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  try {
    // 1. App with no images pays nothing even while launchWork (update check) is pending.
    let finishNoImageUpdate!: () => void
    const noImageUpdate = new Promise<void>(resolve => (finishNoImageUpdate = resolve))
    let noImageSettled = false
    const noImagePrep = prepareLaunchContent(screen.root, undefined, noImageUpdate, () => {
      noImageSettled = true
    })
    await expect(settledWithin(noImagePrep, 20)).resolves.toBe('pending')
    expect(noImageSettled).toBe(true)
    finishNoImageUpdate()
    await noImagePrep

    // 2. Visible image settles while slow update check is still running: callback fires right away,
    // while prepareLaunchContent continues waiting for the update check.
    let decoded!: () => void
    screen.image(box(120), () => new Promise<void>(resolve => (decoded = resolve)))
    let finishUpdate!: () => void
    const slowUpdate = new Promise<void>(resolve => (finishUpdate = resolve))
    let settledCount = 0
    const prep = prepareLaunchContent(screen.root, undefined, slowUpdate, () => {
      settledCount++
    })
    await expect(settledWithin(prep, 20)).resolves.toBe('pending')
    expect(settledCount).toBe(0)

    decoded()
    await expect(settledWithin(prep, 20)).resolves.toBe('pending')
    expect(settledCount).toBe(1)

    finishUpdate()
    await prep
    expect(settledCount).toBe(1)

    // 3. Aborted launch preparation still signals onInitialContentSettled cleanly.
    const abort = new AbortController()
    screen.image(box(140), () => new Promise<void>(() => {}))
    let abortedSettled = false
    const abortedPrep = prepareLaunchContent(screen.root, abort.signal, undefined, () => {
      abortedSettled = true
    })
    await Promise.resolve()
    expect(abortedSettled).toBe(false)
    abort.abort()
    await abortedPrep
    expect(abortedSettled).toBe(true)
  } finally {
    screen.restore()
  }
})

it('keeps the launch cover remote-artwork hold for up to LAUNCH_ARTWORK_HOLD_MS after slow launchWork without double-holding fast launchWork', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const screen = launchScreen(idleFonts())
  const artwork = (y: number) => {
    const image = screen.image(box(y), () => Promise.resolve())
    image.setAttribute('data-satin-image-concealed', '')
    return image
  }
  try {
    // 1. Slow update check (700 ms) + remote artwork arriving at 850 ms:
    //    onInitialContentSettled fires after the pass 1 hold (250 ms) so glass does not wait on
    //    the update check, while the launch cover still holds up to LAUNCH_ARTWORK_HOLD_MS after
    //    launchWork finishes and lifts as soon as the artwork shows (850 ms < 700 + 250 ms).
    const slowArt = artwork(120)
    let finishSlowWork!: () => void
    const slowWork = new Promise<void>(resolve => (finishSlowWork = resolve))
    let settledAt: number | undefined
    let preparedAt: number | undefined
    const t0 = performance.now()
    const prep = prepareLaunchContent(screen.root, undefined, slowWork, () => {
      settledAt = performance.now() - t0
    }).then(() => {
      preparedAt = performance.now() - t0
    })

    await vi.advanceTimersByTimeAsync(LAUNCH_ARTWORK_HOLD_MS)
    expect(settledAt).toBe(LAUNCH_ARTWORK_HOLD_MS)
    expect(preparedAt).toBeUndefined()

    await vi.advanceTimersByTimeAsync(450) // t = 700 ms
    finishSlowWork()
    await vi.advanceTimersByTimeAsync(100) // t = 800 ms: cover still holds for artwork
    expect(preparedAt).toBeUndefined()

    await vi.advanceTimersByTimeAsync(50) // t = 850 ms: artwork arrives inside the post-work hold
    slowArt.removeAttribute('data-satin-image-concealed')
    await vi.advanceTimersByTimeAsync(0)
    await prep
    expect(preparedAt).toBe(850)

    // 2. Slow update check (600 ms) + remote artwork that never arrives:
    //    cover lifts at 600 + LAUNCH_ARTWORK_HOLD_MS (not immediately when launchWork resolves).
    const stuckArt = artwork(220)
    let finishStuckWork!: () => void
    const stuckWork = new Promise<void>(resolve => (finishStuckWork = resolve))
    let stuckPrepared = false
    const stuckPrep = prepareLaunchContent(screen.root, undefined, stuckWork).then(() => {
      stuckPrepared = true
    })
    await vi.advanceTimersByTimeAsync(600)
    finishStuckWork()
    await vi.advanceTimersByTimeAsync(LAUNCH_ARTWORK_HOLD_MS - 10)
    expect(stuckPrepared).toBe(false)
    await vi.advanceTimersByTimeAsync(10)
    await stuckPrep
    expect(stuckPrepared).toBe(true)
    stuckArt.remove()

    // 3a. Fast update check (50 ms) after non-artwork content already settled at t = 0:
    //     max(content, work) is 50 ms, so the cover holds until 50 + LAUNCH_ARTWORK_HOLD_MS
    //     (matching the pre-split hold, never double-holding to 500 ms).
    const fastArt = artwork(320)
    let finishFastWork!: () => void
    const fastWork = new Promise<void>(resolve => (finishFastWork = resolve))
    let fastPreparedAt: number | undefined
    const tFast = performance.now()
    const fastPrep = prepareLaunchContent(screen.root, undefined, fastWork).then(() => {
      fastPreparedAt = performance.now() - tFast
    })
    await vi.advanceTimersByTimeAsync(50)
    finishFastWork()
    await vi.advanceTimersByTimeAsync(LAUNCH_ARTWORK_HOLD_MS)
    await fastPrep
    expect(fastPreparedAt).toBe(50 + LAUNCH_ARTWORK_HOLD_MS)
    fastArt.remove()

    // 3b. Fast update check (50 ms) finishing BEFORE a pass 1 local image (120 ms):
    //     max(content, work) is 120 ms, so pass 2 must add zero extra hold past pass 1's 120 + 250 ms.
    let decodeLocal!: () => void
    const localImg = screen.image(box(80), () => new Promise<void>(resolve => (decodeLocal = resolve)))
    const fastArt2 = artwork(340)
    let finishFastWork2!: () => void
    const fastWork2 = new Promise<void>(resolve => (finishFastWork2 = resolve))
    let fast2PreparedAt: number | undefined
    const tFast2 = performance.now()
    const fastPrep2 = prepareLaunchContent(screen.root, undefined, fastWork2).then(() => {
      fast2PreparedAt = performance.now() - tFast2
    })
    await vi.advanceTimersByTimeAsync(50)
    finishFastWork2()
    await vi.advanceTimersByTimeAsync(70) // t = 120 ms
    decodeLocal()
    await vi.advanceTimersByTimeAsync(LAUNCH_ARTWORK_HOLD_MS)
    await fastPrep2
    expect(fast2PreparedAt).toBe(120 + LAUNCH_ARTWORK_HOLD_MS)
    localImg.remove()
    fastArt2.remove()
  } finally {
    vi.useRealTimers()
    screen.restore()
  }
})
