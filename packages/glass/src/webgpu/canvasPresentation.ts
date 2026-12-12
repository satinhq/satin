import type { GlassCanvas } from '../rendererContract.ts'
import { batchDraws } from './drawBatch.ts'
import { reportGpuError } from './errors.ts'

type Present = () => void
type SettlingPicture = {
  device: GPUDevice
  present: Present
  due: number
  remaining: number
}

const pageContexts = new WeakMap<HTMLCanvasElement, GPUCanvasContext>()
const directContexts = new WeakSet<GPUCanvasContext>()
const acceptedPictures = new WeakMap<GPUCanvasContext, SettlingPicture>()
// A resize waits for the canvas, even when its device is replaced before the final redraw.
const waiters = new WeakMap<GPUCanvasContext, Set<(accepted: boolean) => void>>()
const pending = new WeakMap<GPUCommandEncoder, Map<GPUCanvasContext, Present>>()
const settling = new Map<GPUCanvasContext, SettlingPicture>()
// Let consecutive input frames and short scroll pauses supersede the pending picture before
// settling. At 32 ms, settling fired mid-scroll (1,527 of 1,851 presentations in a 600-drag run).
// Explicit resize handoffs (`settleViewportCanvases`) still set `due = 0` immediately.
const quietMs = 100
const drawableCount = 3
let timer: ReturnType<typeof setTimeout> | undefined
let frame = 0
let settlingFrame = false

export function presentationContext(canvas: GlassCanvas) {
  const context = canvas.getContext('webgpu')
  if (context && typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement &&
      navigator.vendor === 'Apple Computer, Inc.') {
    pageContexts.set(canvas, context)
    directContexts.add(context)
  }
  return context
}

function finish(context: GPUCanvasContext, accepted = true) {
  settling.delete(context)
  waiters.get(context)?.forEach(resolve => resolve(accepted))
  waiters.delete(context)
}

/** Drop callbacks that close over lost resources. Keep the direct canvas registered and any
 * resize waiting for the next accepted submission or detach. */
export function invalidatePresentation(context: GPUCanvasContext) {
  settling.delete(context)
  acceptedPictures.delete(context)
}

export function forgetPresentation(context: GPUCanvasContext) {
  finish(context)
  directContexts.delete(context)
  acceptedPictures.delete(context)
}

/** Only accepted draws can become the final picture. Recording the live renderer
 * operation lets it reacquire current uniforms and images when a shared target was reused. */
export function recordPresentation(encoder: GPUCommandEncoder, context: GPUCanvasContext, present: Present) {
  if (settlingFrame || !directContexts.has(context)) return
  let writes = pending.get(encoder)
  if (!writes) {
    writes = new Map()
    pending.set(encoder, writes)
  }
  writes.set(context, present)
}

export function acceptPresentations(device: GPUDevice, encoder: GPUCommandEncoder) {
  const writes = pending.get(encoder)
  if (!writes) return
  pending.delete(encoder)
  const due = performance.now() + quietMs
  for (const [context, present] of writes) {
    if (!directContexts.has(context)) continue
    const picture = acceptedPictures.get(context)
    if (picture) {
      picture.present = present
      picture.remaining = drawableCount
      picture.due = due
      settling.set(context, picture)
    } else {
      const accepted = { device, present, remaining: drawableCount, due }
      acceptedPictures.set(context, accepted)
      settling.set(context, accepted)
    }
  }
  if (!timer && !frame) timer = setTimeout(schedule, quietMs)
}

function schedule() {
  timer = undefined
  let next = Infinity
  for (const picture of settling.values()) next = Math.min(next, picture.due)
  if (next === Infinity) return
  const delay = next - performance.now()
  if (delay > 0) timer = setTimeout(schedule, Math.ceil(delay))
  else frame = requestAnimationFrame(presentSettled)
}

/** WebKit's direct canvas can replay a three-picture cycle at rest. After input
 * stops, fill the whole set on separate frame boundaries. The last input write
 * may share a drawable with the first of these presentations. */
function presentSettled() {
  frame = 0
  const now = performance.now()
  const due = [...settling].filter(([, picture]) => picture.due <= now)
  settlingFrame = true
  try {
    batchDraws(() => {
      for (const [, picture] of due) picture.present()
    })
    // The last redraw counts only after the device accepted the batch.
    for (const [context, picture] of due)
      if (!--picture.remaining) finish(context)
  } catch (error) {
    for (const [context] of due) finish(context, false)
    for (const device of new Set(due.map(([, picture]) => picture.device)))
      reportGpuError(device, 'settle canvas presentation', error)
  } finally {
    settlingFrame = false
    schedule()
  }
}

/** The live material covers an acknowledged resize until its own canvases have
 * their settled picture. A different animating control cannot delay the handoff. */
export function settleViewportCanvases(canvases: readonly HTMLCanvasElement[]) {
  const waits: Promise<boolean>[] = []
  for (const canvas of canvases) {
    const context = pageContexts.get(canvas)
    const picture = context && settling.get(context)
    if (!picture) continue
    picture.due = 0
    const listeners = waiters.get(context) ?? new Set<(accepted: boolean) => void>()
    waiters.set(context, listeners)
    waits.push(new Promise(resolve => listeners.add(resolve)))
  }
  if (waits.length && !frame) {
    clearTimeout(timer)
    schedule()
  }
  return Promise.all(waits).then(results => results.every(Boolean))
}

/** Visibility can change which drawable WebKit displays. The submission made
 * under the resize cover cannot count as one of the three visible pictures. */
export function settleRevealedCanvases(canvases: readonly HTMLCanvasElement[]) {
  for (const canvas of canvases) {
    const context = pageContexts.get(canvas)
    const picture = context && acceptedPictures.get(context)
    if (!context || !picture) continue
    picture.remaining = drawableCount
    settling.set(context, picture)
  }
  return settleViewportCanvases(canvases)
}
