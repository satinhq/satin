import { loadingFaces, waitForLoadingFonts } from '@satinhq/glass/internal'
import { launchFailure } from './launchFailure.ts'
import type { DownloadProgress } from './launchScreen.ts'
import { hiddenWithin } from '../image/contentReadiness.ts'
import { prepareDestinationImages } from '../image/resource.ts'

/** Resolves only after the worker has atomically installed the complete bundle.
 * An existing active worker is sufficient offline; never await an update fetch. */
export async function prepareOfflineBundle(
  scope: string,
  timeoutMs = 20_000,
  onProgress?: (progress: DownloadProgress | null) => void,
): Promise<boolean> {
  const online = navigator.onLine
  if (!('serviceWorker' in navigator)) {
    if (online === false)
      throw launchFailure(
        'Connect to open this app. Offline installation is unavailable in this browser.',
      )
    performance.mark('satin-connected-only-launch')
    console.info(
      'Satin: service workers are unavailable; launching connected-only. Offline launch is not available on this origin.',
    )
    performance.mark('satin-launch-connected-only')
    return true
  }
  const { existing, expectedScript } = await findOwnRegistration(scope)
  // Updates are optional. The worker activates a completed replacement after
  // all clients close; the next process launch then receives that bundle.
  if (existing?.active?.state === 'activated') {
    performance.mark('satin-worker-active')
    return true
  }
  // WebKit can expose the registration before its first worker is assigned.
  // Re-registering joins that job; update() requires a newest worker and throws
  // InvalidStateError in this interval. It also retries an empty failed install.
  let registration = existing
  if (!registration) {
    try {
      registration = await navigator.serviceWorker.register(`${scope}sw.js`, {
        scope,
        updateViaCache: 'none',
      })
    } catch (error) {
      if (navigator.onLine === false) {
        throw launchFailure(
          'Check your connection and try again.',
          'Check your connection and try again. Resource: ' + expectedScript,
          { cause: error },
        )
      }
      throw error
    }
  }
  if (registration.active?.state === 'activated') {
    performance.mark('satin-worker-active')
    return true
  }
  // Do not await this job: on WebKit it may resolve only after installation.
  // Attach the progress and updatefound listeners while the bytes are arriving.
  const registrationJob =
    existing && !existing.installing && !existing.waiting && !existing.active
      ? navigator.serviceWorker.register(`${scope}sw.js`, { scope, updateViaCache: 'none' })
      : null
  await waitForActivation(registration, registrationJob, timeoutMs, onProgress)
  performance.mark('satin-worker-active')
  return true
}

/** The scope's registration, when its worker is this app's script. Finishes a worker reset the
 * document head started first, and gives the lookup 3 s. */
async function findOwnRegistration(scope: string) {
  // The head may be replacing an interrupted first install. Finish that lookup
  // before subscribing, or this page could keep watching the discarded worker.
  const workerJob = (globalThis as typeof globalThis & { __SATIN_WORKER_LOOKUP__?: Promise<void> })
    .__SATIN_WORKER_LOOKUP__
  if (workerJob) await workerJob
  const lookupError = (globalThis as typeof globalThis & { __SATIN_WORKER_LOOKUP_ERROR__?: Error })
    .__SATIN_WORKER_LOOKUP_ERROR__
  if (lookupError) throw lookupError
  performance.mark('satin-worker-lookup-start')
  let lookupTimer: ReturnType<typeof setTimeout> | undefined
  let found: ServiceWorkerRegistration | undefined
  try {
    found = await Promise.race([
      navigator.serviceWorker.getRegistration(scope),
      new Promise<never>((_resolve, reject) => {
        lookupTimer = setTimeout(
          () => reject(launchFailure('Service worker lookup did not finish. Please retry.')),
          3000,
        )
      }),
    ])
  } finally {
    clearTimeout(lookupTimer)
  }
  const expectedScope = new URL(scope, location.href).href
  const expectedScript = new URL(scope + 'sw.js', location.href).href
  const newest = found?.installing ?? found?.waiting ?? found?.active
  const existing =
    found &&
    (!found.scope || found.scope === expectedScope) &&
    (!newest?.scriptURL || newest.scriptURL === expectedScript)
      ? found
      : undefined
  performance.mark('satin-worker-lookup-end')
  return { existing, expectedScript }
}

type InstallFailure = { stalled?: boolean; networkFailure?: boolean; url: string; reason: string }

/** The worker's install failure as a message the launch screen can show. */
function installFailureMessage(failure: InstallFailure) {
  if (failure.stalled)
    return 'The server stopped responding. Resource: ' + failure.url + '. Please retry.'
  if (failure.networkFailure) return 'Check your connection and try again. Resource: ' + failure.url
  return (
    'Could not prepare ' +
    failure.url +
    ': ' +
    failure.reason +
    '. Deploy the complete matching build, then retry.'
  )
}

/** Resolves once the registration's worker is activated. Download progress (forwarded to
 * `onProgress`) extends the deadline; an install failure or a stall past `timeoutMs` rejects. */
function waitForActivation(
  registration: ServiceWorkerRegistration,
  registrationJob: Promise<ServiceWorkerRegistration> | null,
  timeoutMs: number,
  onProgress: ((progress: DownloadProgress | null) => void) | undefined,
) {
  return new Promise<void>((resolve, reject) => {
    let lastLoaded = 0
    let lastActivity = 0
    let timer: ReturnType<typeof setTimeout>
    let redundantTimer: ReturnType<typeof setTimeout> | undefined
    const deadline = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        cleanup()
        reject(
          launchFailure(
            'Offline installation timed out without download progress. Retry with a connection.',
          ),
        )
      }, timeoutMs)
    }
    const receive = (event: MessageEvent) => {
      if (!watched.has(event.source as ServiceWorker)) return
      const data = event.data
      if (data?.type === 'SATIN_INSTALL_FAILURE') {
        cleanup()
        reject(
          launchFailure(
            data.stalled
              ? 'The server stopped responding. Please retry.'
              : data.networkFailure
                ? 'Check your connection and try again.'
                : 'The app could not be installed. Please try again later.',
            installFailureMessage(data),
          ),
        )
        return
      }
      if (
        data?.type === 'SATIN_DOWNLOAD_PROGRESS' &&
        Number.isFinite(data.loaded) &&
        Number.isFinite(data.total)
      ) {
        if (data.downloading && (data.loaded > lastLoaded || (data.activity ?? 0) > lastActivity)) {
          lastLoaded = data.loaded
          lastActivity = data.activity ?? 0
          deadline()
        }
        onProgress?.(data.downloading ? data : null)
      }
    }
    navigator.serviceWorker.addEventListener?.('message', receive)
    // Worker messages are queued until DOMContentLoaded unless the queue is opened (see the head watchdog).
    navigator.serviceWorker.startMessages?.()
    const watched = new Set<ServiceWorker>()
    const cleanup = () => {
      clearTimeout(timer)
      clearTimeout(redundantTimer)
      navigator.serviceWorker.removeEventListener?.('message', receive)
      onProgress?.(null)
      registration.removeEventListener('updatefound', check)
      for (const worker of watched) worker.removeEventListener('statechange', check)
    }
    const check = () => {
      if (registration.active?.state === 'activated') {
        cleanup()
        resolve()
        return
      }
      for (const worker of [registration.installing, registration.waiting, registration.active]) {
        if (worker && !watched.has(worker)) {
          watched.add(worker)
          worker.addEventListener('statechange', check)
          worker.postMessage?.({ type: 'SATIN_DOWNLOAD_PROGRESS_REQUEST' })
        }
      }
      if (
        [...watched].some(worker => worker.state === 'redundant') &&
        !registration.installing &&
        !registration.active
      ) {
        // WebKit can report redundant before delivering this worker's failure message.
        // Keep listening briefly; persisted diagnostics belong to earlier attempts.
        if (redundantTimer === undefined) {
          clearTimeout(timer)
          redundantTimer = setTimeout(
            () => {
              cleanup()
              reject(launchFailure('The offline bundle did not finish installing.'))
            },
            Math.min(timeoutMs, 250),
          )
        }
      }
    }
    deadline()
    registration.addEventListener('updatefound', check)
    registrationJob?.catch(error => {
      cleanup()
      reject(error)
    })
    check()
  })
}

/** How long remote artwork (an `AsyncImage` loading its first bytes) visible on the first screen
 * may keep the launch cover up once everything else that screen needs is ready. A healthy
 * network delivers the first screen's artwork within this window, so the first frame is
 * complete; a slow one never holds the launch for longer. Measured on iPhone, November 2026,
 * across cold launches from the Home Screen. */
export const LAUNCH_ARTWORK_HOLD_MS = 250

/** Admission owns the entire five-second launch deadline. A stuck required
 * Image reports the existing retry screen rather than revealing undecoded art.
 *
 * Optional content is what the first frame shows: loading fonts and the visible images. Covered
 * screens, inactive tabs and rows below the fold cannot be seen when the cover lifts, so they do
 * not delay it (they keep loading afterwards). The images are scanned again whenever something
 * settles, after `launchWork` (the update check), and on any DOM or layout change while something
 * is still awaited, because an image can move into view, out of view or onto a new source in the
 * meantime. Visible remote artwork holds the cover for at most `LAUNCH_ARTWORK_HOLD_MS` after
 * fonts, local images and `launchWork` are ready; everything else shares the five-second budget.
 *
 * `onInitialContentSettled`, when provided, is invoked once as soon as the initial above-the-fold
 * images (with at most `LAUNCH_ARTWORK_HOLD_MS` for remote artwork) and loading fonts settle (or
 * on timeout/abort), without waiting for `launchWork` (update check, download, or ring
 * confirmation). Apps with no images invoke it on the first scan. */
export async function prepareLaunchContent(
  root: HTMLElement,
  signal?: AbortSignal,
  launchWork?: Promise<unknown>,
  onInitialContentSettled?: () => void,
): Promise<void> {
  performance.mark('satin-content-prepare-start')
  let notifiedInitialContent = false
  const notifyInitialContent = () => {
    if (notifiedInitialContent) return
    notifiedInitialContent = true
    onInitialContentSettled?.()
  }
  const controller = new AbortController()
  const cancelled = () => controller.abort()
  signal?.addEventListener('abort', cancelled, { once: true })
  if (signal?.aborted) controller.abort()
  const aborted = new Promise<'aborted'>(resolve => {
    if (controller.signal.aborted) resolve('aborted')
    else controller.signal.addEventListener('abort', () => resolve('aborted'), { once: true })
  })
  const work = launchWork?.then(
    () => {},
    () => {},
  )
  const firstFrame = new FirstFrameContent(root, controller.signal)
  try {
    let requiredReady = false
    const required = prepareDestinationImages(root, controller.signal).then(() => {
      if (!controller.signal.aborted) requiredReady = true
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<'expired'>(resolve => {
      timer = setTimeout(() => resolve('expired'), 5_000)
    })
    let resolveInitialFirstFrame!: () => void
    const initialFirstFrame = new Promise<void>(resolve => {
      resolveInitialFirstFrame = resolve
    })
    // Signal glass as soon as initial above-the-fold images and fonts settle, independent of
    // `launchWork` (update check / download / ring animation).
    void Promise.race([Promise.all([required, initialFirstFrame]), expired, aborted]).then(
      notifyInitialContent,
      notifyInitialContent,
    )
    let artworkLoading: number | undefined
    const outcome = await Promise.race([
      Promise.all([
        required,
        firstFrame.prepare(
          waitForLoadingFonts(root.ownerDocument ?? document),
          work,
          resolveInitialFirstFrame,
        ),
      ]).then(([, loading]) => {
        artworkLoading = loading
        return 'ready' as const
      }),
      expired,
      aborted,
    ]).finally(() => clearTimeout(timer))
    notifyInitialContent()
    if (outcome === 'aborted') return
    if (outcome === 'expired') {
      if (!requiredReady) throw launchFailure('Artwork did not finish preparing. Please retry.')
      // Optional content ran out of time. The cover still waits for the rest of the launch;
      // whatever is visible then starts loading now rather than lazily.
      if (work && (await Promise.race([work, aborted])) === 'aborted') return
      firstFrame.scan()
    }
    // Visible artwork that was still loading when the cover lifted (undefined: content ran out of
    // its five seconds).
    if (!signal?.aborted) performance.mark('satin-content-prepared', { detail: { artworkLoading } })
  } finally {
    notifyInitialContent()
    controller.abort()
    signal?.removeEventListener('abort', cancelled)
  }
}

/** What the launch waits for on one image: the request it showed when last scanned. */
type ImageWait = {
  readonly request: string
  /** Remote artwork, which holds the cover only for `LAUNCH_ARTWORK_HOLD_MS`. */
  readonly artwork: boolean
  settled: boolean
  readonly done: Promise<void>
  /** Drops what the wait subscribed to, once its request or its element is gone. */
  readonly retire: () => void
}

/** The content the first frame shows, found by repeated scans. */
class FirstFrameContent {
  readonly #root: HTMLElement
  readonly #signal: AbortSignal
  readonly #seenFaces = new WeakSet<FontFace>()
  /** Loading fonts tracked across scans. */
  readonly #pending = new Set<Promise<void>>()
  readonly #images = new Map<HTMLImageElement, ImageWait>()
  /** The images visible at the last scan. Only their current waits count. */
  #visible = new Set<HTMLImageElement>()
  readonly #aborted: Promise<void>

  constructor(root: HTMLElement, signal: AbortSignal) {
    this.#root = root
    this.#signal = signal
    this.#aborted = new Promise(resolve => {
      if (signal.aborted) resolve()
      else signal.addEventListener('abort', () => resolve(), { once: true })
    })
  }

  /** Waits for fonts and visible images (pass 1), notifies `onInitialSettled` so glass can
   * capture without waiting on `work` (update check / download), then waits for `work` and
   * rescans in case layout revealed new visible images or fonts (pass 2). The launch cover keeps
   * its original hold timing: visible remote artwork gets at most `LAUNCH_ARTWORK_HOLD_MS` after
   * fonts, local images and `work` are all ready. */
  async prepare(
    fonts: Promise<unknown> | undefined,
    work?: Promise<unknown>,
    onInitialSettled?: () => void,
  ): Promise<number> {
    if (fonts) this.#track(fonts)
    let workDone = !work
    let workEndedAt: number | undefined
    const workWait = work?.then(() => {
      workDone = true
      workEndedAt = performance.now()
    })
    const changes = watchLayoutChanges(this.#root)
    const waitNonArtwork = async () => {
      let waited = false
      while (!this.#signal.aborted) {
        this.scan()
        const open = [...this.#pending, ...this.#openImages(false)]
        if (!open.length) break
        waited = true
        await Promise.race([...open, changes.next(), this.#aborted])
      }
      return waited
    }
    const waitArtworkUntil = async (deadline: () => number | undefined) => {
      while (!this.#signal.aborted) {
        this.scan()
        const content = [...this.#pending, ...this.#openImages(false)]
        const openArtwork = this.#openImages(true)
        const end = openArtwork.length ? deadline() : undefined
        const left = end === undefined ? 0 : end - performance.now()
        const artwork = left > 0 ? openArtwork : []
        if (!content.length && !artwork.length) break
        let timer: ReturnType<typeof setTimeout> | undefined
        const wakes = [...content, ...artwork, changes.next(), this.#aborted]
        if (artwork.length)
          wakes.push(
            new Promise<void>(resolve => {
              timer = setTimeout(resolve, left)
            }),
          )
        await Promise.race(wakes)
        clearTimeout(timer)
      }
    }
    try {
      await waitNonArtwork()
      if (!this.#signal.aborted) performance.mark('satin-content-ready-before-artwork')
      let initialHoldEnd: number | undefined
      await waitArtworkUntil(() => (initialHoldEnd ??= performance.now() + LAUNCH_ARTWORK_HOLD_MS))
      onInitialSettled?.()
      if (!workDone && workWait && !this.#signal.aborted) {
        await Promise.race([workWait, this.#aborted])
      }
      if (work && !this.#signal.aborted) {
        const waitedForNewContent = await waitNonArtwork()
        const coverHoldBase = waitedForNewContent
          ? performance.now()
          : (workEndedAt ?? performance.now())
        let coverHoldEnd: number | undefined
        await waitArtworkUntil(
          () => (coverHoldEnd ??= Math.max(initialHoldEnd ?? -Infinity, coverHoldBase + LAUNCH_ARTWORK_HOLD_MS)),
        )
      }
      return this.#openImages(true).length
    } finally {
      onInitialSettled?.()
      changes.stop()
      for (const wait of this.#images.values()) wait.retire()
    }
  }

  /** Finds what the first frame shows now. Each visible image is waited for in its current
   * request (remote artwork until Image shows it, any other image until it decodes, loading
   * eagerly); an image that changed source starts a new wait, one that left the screen stops
   * counting, and one removed from the screen's tree is forgotten. Each face that started loading
   * since the last scan (a stylesheet that
   * arrived late, text that moved into view) is waited for too. */
  scan() {
    for (const face of loadingFaces(this.#root.ownerDocument ?? document)) {
      if (this.#seenFaces.has(face)) continue
      this.#seenFaces.add(face)
      this.#track(face.loaded)
    }
    for (const [image, wait] of this.#images) {
      if (this.#root.contains(image)) continue
      wait.retire()
      this.#images.delete(image)
    }
    const visible = new Set<HTMLImageElement>()
    for (const image of this.#root.querySelectorAll('img')) {
      if (!visibleAtReveal(this.#root, image)) continue
      visible.add(image)
      const request = requestOf(image)
      const previous = this.#images.get(image)
      if (previous?.request === request) continue
      previous?.retire()
      this.#images.set(image, this.#waitFor(image, request))
    }
    this.#visible = visible
  }

  #waitFor(image: HTMLImageElement, request: string): ImageWait {
    const concealed = image.hasAttribute('data-satin-image-concealed')
    const artwork = concealed || image.hasAttribute('data-satin-async-image')
    if (!artwork) image.loading = 'eager'
    const retired = new AbortController()
    const shown = concealed ? revealed(image, [this.#signal, retired.signal]) : image.decode()
    const wait: ImageWait = {
      request,
      artwork,
      settled: false,
      retire: () => retired.abort(),
      done: shown.then(
        () => {
          wait.settled = true
        },
        () => {
          wait.settled = true
        },
      ),
    }
    return wait
  }

  #openImages(artwork: boolean) {
    const open: Promise<void>[] = []
    for (const image of this.#visible) {
      const wait = this.#images.get(image)
      if (wait && wait.artwork === artwork && !wait.settled) open.push(wait.done)
    }
    return open
  }

  #track(wait: Promise<unknown>) {
    const settled: Promise<void> = wait.then(
      () => {
        this.#pending.delete(settled)
      },
      () => {
        this.#pending.delete(settled)
      },
    )
    this.#pending.add(settled)
  }
}

/** The request an image element shows: the attributes that select or fetch its source, and the
 * source the browser selected. A responsive image can select another candidate (a viewport change)
 * with the same attributes. `currentSrc` can also catch up with a new `src` after the scan, which
 * at worst waits on the same request twice. */
function requestOf(image: HTMLImageElement) {
  return JSON.stringify([
    ...['src', 'srcset', 'sizes', 'crossorigin', 'referrerpolicy'].map(name =>
      image.getAttribute(name),
    ),
    image.currentSrc,
  ])
}

/** Attribute changes that can remove an image from the first frame, hide it, move it or give it a
 * new source. */
const layoutAttributes = [
  'src',
  'srcset',
  'sizes',
  'crossorigin',
  'referrerpolicy',
  'hidden',
  'style',
  'class',
  'data-satin-covered',
  'data-satin-tab-active',
]

/** Wakes the launch scan on DOM and layout changes under `root`. Without it, an image that leaves
 * the screen while its decode stays pending would hold the launch until the five-second budget, as
 * nothing it waits for settles. `next()` resolves on the next change after the call. */
function watchLayoutChanges(root: HTMLElement) {
  let wake = () => {}
  const changed = () => wake()
  const observer = new MutationObserver(changed)
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: layoutAttributes,
  })
  const view = root.ownerDocument.defaultView
  view?.addEventListener('resize', changed)
  root.addEventListener('scroll', changed, { capture: true, passive: true })
  return {
    next: () =>
      new Promise<void>(resolve => {
        wake = resolve
      }),
    stop: () => {
      observer.disconnect()
      view?.removeEventListener('resize', changed)
      root.removeEventListener('scroll', changed, { capture: true })
    },
  }
}

/** Whether the image can be on screen when the cover lifts: inside the screen, with nothing
 * hiding it. An image with no size yet (a raw img before its bytes arrive) may still appear where
 * it starts. `priority` does not make a hidden image visible; it only loads it early. */
function visibleAtReveal(root: HTMLElement, image: HTMLImageElement) {
  const rect = image.getBoundingClientRect()
  const screen = root.getBoundingClientRect()
  if (rect.top >= screen.bottom || rect.left >= screen.right) return false
  const sized = rect.width > 0 && rect.height > 0
  if (sized && (rect.bottom <= screen.top || rect.right <= screen.left)) return false
  if (!sized && image.complete) return false
  return !hiddenWithin(root, image)
}

/** Resolves when Image shows the artwork it was loading (or gives up on it), or when any of
 * `signals` aborts. */
function revealed(image: HTMLImageElement, signals: readonly AbortSignal[]) {
  return new Promise<void>(resolve => {
    const finish = () => {
      observer.disconnect()
      for (const signal of signals) signal.removeEventListener('abort', finish)
      resolve()
    }
    const observer = new MutationObserver(() => {
      if (!image.hasAttribute('data-satin-image-concealed')) finish()
    })
    observer.observe(image, { attributes: true, attributeFilter: ['data-satin-image-concealed'] })
    for (const signal of signals) signal.addEventListener('abort', finish, { once: true })
    if (signals.some(signal => signal.aborted) || !image.hasAttribute('data-satin-image-concealed'))
      finish()
  })
}
