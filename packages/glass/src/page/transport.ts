import type { GlassRendererRequest } from '../rendererContract.ts'
import type { Request } from '../worker/protocol.ts'
import { receiveGlassFrames } from '../webgpu/profile.ts'
import { pageFrames } from './frames.ts'

/** A request the renderer has not answered by then is rejected. */
const REQUEST_TIMEOUT_MS = 10000

/** What the renderer reports about its GPU device. When the device is lost (the GPU process can
 * drop it while the phone is locked), the renderer rebuilds it and then shows nothing until the
 * page answers `restored` with its appearance for that revision. */
export type DeviceEvents = { lost(): void; restored(appearanceRevision: number): void }

/** One provider owns the Current renderer on the document clock. This is the same execution
 * option used by Satin; scroll and DOM presentation must not acquire a worker-frame delay. */
export class PageTransport {
  private readonly starting: Promise<
    ReturnType<(typeof import('../webgpu/renderer.ts'))['createWebGPURenderer']>
  >
  private next = 0
  private closed = false
  /** In request order, so also in deadline order. */
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      type: string
      deadline: number
    }
  >()
  /** One timer guards every pending request. A lens drag sends about 650 requests per second,
   * each answered within its frame; a timer armed and cleared for each of them cost more than the
   * request. The timer is armed for the oldest request and moved on only when it fires. */
  private watchdog?: ReturnType<typeof setTimeout>
  private readonly view: Window
  private hiddenAt?: number
  private hiddenMs = 0
  // One foreground clock keeps deadlines ordered, including requests made while hidden.
  private visibleNow() {
    return (this.hiddenAt ?? performance.now()) - this.hiddenMs
  }
  private visibility = (event?: Event) => {
    if (event?.type === 'pagehide' || this.view.document.hidden) {
      this.hiddenAt ??= performance.now()
      clearTimeout(this.watchdog)
      this.watchdog = undefined
    } else if (this.hiddenAt !== undefined) {
      this.hiddenMs += performance.now() - this.hiddenAt
      this.hiddenAt = undefined
      this.armWatchdog()
    }
  }
  private readonly failure: (error: Error) => void
  private readonly device: DeviceEvents
  constructor(failure: (error: Error) => void, view: Window, device: DeviceEvents) {
    this.view = view
    view.document.addEventListener('visibilitychange', this.visibility)
    view.addEventListener('pagehide', this.visibility)
    view.addEventListener('pageshow', this.visibility)
    this.visibility()
    this.failure = failure
    this.device = device
    this.starting = import('../webgpu/renderer.ts').then(({ createWebGPURenderer }) => {
      const renderer = createWebGPURenderer(
        message =>
          this.receive(
            message as {
              id: number
              error?: string
              value?: unknown
              glassError?: { message: string }
              glassFrames?: readonly unknown[]
              adapterRecovery?: boolean
              appearanceRefresh?: boolean
              appearanceRevision?: number
            },
          ),
        {
          kind: 'page-raf',
          // Frame loops run before the page updates of the same frame (frames.ts).
          request: callback =>
            pageFrames(view).request('render', at => callback(view.performance.timeOrigin + at)),
          cancel: token => pageFrames(view).cancel(token),
        },
      )
      if (this.closed) void renderer.stop()
      return renderer
    })
  }
  private receive(data: {
    id: number
    error?: string
    value?: unknown
    glassError?: { message: string }
    glassFrames?: readonly unknown[]
    adapterRecovery?: boolean
    appearanceRefresh?: boolean
    appearanceRevision?: number
  }) {
    if (this.closed) return
    if (data.adapterRecovery) {
      this.device.lost()
      return
    }
    if (data.appearanceRefresh) {
      this.device.restored(data.appearanceRevision!)
      return
    }
    if (data.glassFrames) {
      receiveGlassFrames(data.glassFrames)
      return
    }
    if (data.glassError) {
      this.failure(new Error(data.glassError.message, { cause: data.glassError }))
      return
    }
    const pending = this.pending.get(data.id)
    if (!pending) return
    this.pending.delete(data.id)
    if (data.error) pending.reject(new Error(data.error))
    else pending.resolve(data.value)
  }
  request(request: Request, _transfer: Transferable[] = []) {
    if (this.closed) {
      if (request.type === 'source-images') for (const entry of request.images) entry.image?.close()
      return Promise.reject(new DOMException('Glass provider disposed', 'AbortError'))
    }
    const id = ++this.next
    return new Promise<unknown>((resolve, reject) => {
      const deadline = this.visibleNow() + REQUEST_TIMEOUT_MS
      this.pending.set(id, { resolve, reject, type: request.type, deadline })
      this.armWatchdog()
      try {
        void this.starting
          .then(renderer => {
            if (!this.closed) renderer.receive({ data: { id, request } } as MessageEvent)
            else if (request.type === 'source-images')
              for (const entry of request.images) entry.image?.close()
          })
          .catch(error => {
            this.pending.delete(id)
            reject(error)
          })
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }
  private armWatchdog() {
    if (this.watchdog !== undefined || this.closed || this.hiddenAt !== undefined) return
    const oldest = this.pending.values().next()
    if (oldest.done) return
    this.watchdog = setTimeout(this.expire, Math.max(0, oldest.value.deadline - this.visibleNow()))
  }
  private expire = () => {
    this.watchdog = undefined
    const now = this.visibleNow()
    for (const [id, pending] of this.pending) {
      if (pending.deadline > now) break
      this.pending.delete(id)
      pending.reject(new Error(`Glass worker request timed out: ${pending.type}`))
    }
    this.armWatchdog()
  }
  canonical(request: GlassRendererRequest, transfer: Transferable[] = []) {
    return this.request({ type: 'canonical', request }, transfer)
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.view.document.removeEventListener('visibilitychange', this.visibility)
    this.view.removeEventListener('pagehide', this.visibility)
    this.view.removeEventListener('pageshow', this.visibility)
    const drained = this.starting.then(renderer => renderer.stop())
    clearTimeout(this.watchdog)
    this.watchdog = undefined
    for (const pending of this.pending.values())
      pending.reject(new DOMException('Glass provider disposed', 'AbortError'))
    this.pending.clear()
    return drained
  }
}
