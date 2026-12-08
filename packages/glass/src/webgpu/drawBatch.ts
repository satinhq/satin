import { submitCanvasCommands } from './canvasSubmission.ts'
import { openGpuScope, reportGpuError } from './errors.ts'

/**
 * Batched canvas draws. Each surface draw used to create its own command encoder, submit it and
 * open and close its own error scopes: while content scrolls under a Satin app's bars, three or
 * four canvases each did that in every frame. Inside `batchDraws`, the draws of each device
 * encode into one command encoder, in the order they are asked for, under one set of error
 * scopes, and the encoder is submitted once when the batch ends. Commands of one command buffer
 * run in order, as consecutive submissions did, so every draw reads and writes the same pixels.
 * A batch is synchronous: nothing waits or submits other work between its draws.
 */
type BatchedDraw = { submitted(): void }
type DeviceBatch = {
  encoder: GPUCommandEncoder
  draws: BatchedDraw[]
  closeScope: () => void
}

let batch: Map<GPUDevice, DeviceBatch> | undefined

export function batchDraws(work: () => void) {
  if (batch) return work()
  const devices = new Map<GPUDevice, DeviceBatch>()
  batch = devices
  try {
    work()
  } finally {
    batch = undefined
    submitBatch(devices)
  }
}

function submitBatch(devices: Map<GPUDevice, DeviceBatch>) {
  let failure: { error: unknown } | undefined
  for (const [device, { encoder, draws, closeScope }] of devices) {
    try {
      submitCanvasCommands(device, encoder, encoder.finish())
      for (const draw of draws) draw.submitted()
    } catch (error) {
      reportGpuError(device, 'draw', error)
      failure ??= { error }
    } finally {
      closeScope()
    }
  }
  if (failure) throw failure.error
}

/** The open batch's command encoder for `device` (created, with its error scopes, on first use),
 * or undefined outside a batch. */
export function batchEncoder(device: GPUDevice) {
  if (!batch) return undefined
  let entry = batch.get(device)
  if (!entry) {
    const closeScope = openGpuScope(device, 'draw')
    let encoder: GPUCommandEncoder
    try {
      encoder = device.createCommandEncoder()
    } catch (error) {
      closeScope()
      throw error
    }
    entry = { encoder, draws: [], closeScope }
    batch.set(device, entry)
  }
  return entry.encoder
}

/** Records a draw encoded into the batch: `submitted` runs after the batch's submission. */
export function batchSubmitted(device: GPUDevice, draw: BatchedDraw) {
  batch?.get(device)?.draws.push(draw)
}
