import { acceptPresentations } from './canvasPresentation.ts'
import { writePendingUniforms } from './uniformWrites.ts'

/** Full drawable attachment area in queue-accepted command buffers. This is not
 * compositor scanout: screen cadence is measured independently by the recorder. */
const pending = new WeakMap<GPUCommandEncoder, Map<object, number>>()
const totals = { submittedPixels: 0, submittedCommandBuffers: 0 }

export function trackCanvasWrite(encoder: GPUCommandEncoder, canvas: object, pixels: number) {
  let canvases = pending.get(encoder)
  if (!canvases) {
    canvases = new Map()
    pending.set(encoder, canvases)
  }
  canvases.set(canvas, pixels)
}

// A diffusion encoded into an abandoned command buffer must never become a cache hit.
// Retain just the receipt, not the encoder or the resources it references.
const receipts = new WeakMap<GPUCommandEncoder, { submitted: boolean }>()
export function submissionReceipt(encoder: GPUCommandEncoder) {
  let receipt = receipts.get(encoder)
  if (!receipt) {
    receipt = { submitted: false }
    receipts.set(encoder, receipt)
  }
  return receipt
}

export function submitCanvasCommands(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  commands: GPUCommandBuffer,
) {
  // The commands read uniform values staged while they were encoded.
  writePendingUniforms()
  device.queue.submit([commands])
  const receipt = receipts.get(encoder)
  if (receipt) receipt.submitted = true
  const canvases = pending.get(encoder)
  pending.delete(encoder)
  if (!canvases?.size) return
  acceptPresentations(device, encoder)
  totals.submittedPixels += [...canvases.values()].reduce((sum, pixels) => sum + pixels, 0)
  totals.submittedCommandBuffers++
}

export const canvasSubmissionCosts = () => ({ ...totals })
