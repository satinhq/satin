/// <reference types="@webgpu/types" />
import { warmupTextures } from './frameGraph.ts'
import { glassNow, glassTiming } from './profile.ts'

/** Tiny per-device scratch resources for forcing Apple Metal / iOS WebKit to finish
 * AGX GPU machine-code compilation (`MTLRenderPipelineState` / `MTLComputePipelineState`
 * backend realization) behind the launch cover instead of stalling the first real draw or scroll.
 *
 * Executing tiny 4x4 dummy passes in fixed chunks writes the binaries into Metal's on-disk cache
 * without extrapolating one pipeline's cache state to the rest. Each chunk runs inside a WebGPU
 * validation error scope so a single mismatched binding falls back to per-op realization and names
 * the culprit instead of silently dropping sibling pipelines. */
export type WarmupScratch = {
  readonly uniform: GPUBuffer
  readonly edgeUniform: GPUBuffer
  readonly sampler: GPUSampler
  readonly sampledView: GPUTextureView
  readonly storageView: GPUTextureView
  readonly targetView: GPUTextureView
}

export type RealizeOp =
  | {
      readonly kind: 'render'
      readonly pipeline: GPURenderPipeline
      readonly label: string
      readonly vertices: number
      readonly entries: (scratch: WarmupScratch) => GPUBindGroupEntry[]
    }
  | {
      readonly kind: 'compute'
      readonly pipeline: GPUComputePipeline
      readonly label: string
      readonly entries: (scratch: WarmupScratch) => GPUBindGroupEntry[]
    }

const deviceScratch = new WeakMap<GPUDevice, WarmupScratch>()
/** Fixed chunk size for GPU realization submits: keeps warm launches to 3-4 fast submits (~4-8 ms
 * total) while emitting periodic progress events on cold or partial-update caches. */
export const REALIZE_CHUNK_SIZE = 8

function scratchFor(device: GPUDevice): WarmupScratch | undefined {
  if (
    typeof device.createCommandEncoder !== 'function' ||
    typeof device.createBuffer !== 'function' ||
    typeof device.createTexture !== 'function' ||
    typeof device.createSampler !== 'function' ||
    typeof device.createBindGroup !== 'function' ||
    typeof device.queue?.submit !== 'function' ||
    typeof device.queue?.onSubmittedWorkDone !== 'function' ||
    typeof GPUBufferUsage === 'undefined' ||
    typeof GPUTextureUsage === 'undefined'
  )
    return undefined
  let scratch = deviceScratch.get(device)
  if (!scratch) {
    const uniform = device.createBuffer({
      label: 'prewarm-uniform',
      size: 4096,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    const edgeUniform = device.createBuffer({
      label: 'prewarm-edge-uniform',
      size: 4096,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    // Safe non-zero blur parameters (axis=[1,0,sigma=1,step=1], size=[4,4,wide=1,share=0])
    // so blurAt() runs a bounded 3-tap loop without 0/0.
    const edgeInit = new Float32Array(16)
    edgeInit.set([1, 0, 1, 1, 4, 4, 1, 0])
    device.queue.writeBuffer?.(edgeUniform, 0, edgeInit)
    const sampler = device.createSampler({
      minFilter: 'linear',
      magFilter: 'linear',
      mipmapFilter: 'linear',
    })
    const { sampledView, storageView, targetView } = warmupTextures(device)
    scratch = {
      uniform,
      edgeUniform,
      sampler,
      sampledView,
      storageView,
      targetView,
    }
    deviceScratch.set(device, scratch)
  }
  return scratch
}

function encodeRealizeBatch(
  device: GPUDevice,
  scratch: WarmupScratch,
  batch: readonly RealizeOp[],
) {
  const label =
    batch.length === 1 ? `prewarm:${batch[0].label}` : `prewarm-batch:${batch.length}`
  const encoder = device.createCommandEncoder({ label })
  for (const op of batch) {
    if (typeof op.pipeline.getBindGroupLayout !== 'function') continue
    const group = device.createBindGroup({
      layout: op.pipeline.getBindGroupLayout(0),
      entries: op.entries(scratch),
    })
    if (op.kind === 'render') {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: scratch.targetView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 0],
          },
        ],
      })
      pass.setPipeline(op.pipeline)
      pass.setBindGroup(0, group)
      pass.draw(op.vertices)
      pass.end()
    } else {
      const pass = encoder.beginComputePass()
      pass.setPipeline(op.pipeline)
      pass.setBindGroup(0, group)
      pass.dispatchWorkgroups(1, 1)
      pass.end()
    }
  }
  return encoder.finish()
}

function formatGpuError(error: GPUError): string {
  const name = error.constructor?.name || 'GPUError'
  return error.message ? `${name}: ${error.message}` : name
}

async function submitRealizeBatch(
  device: GPUDevice,
  scratch: WarmupScratch,
  batch: readonly RealizeOp[],
): Promise<string | null> {
  const started = glassNow()
  const scoped =
    typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function'
  if (scoped) device.pushErrorScope('validation')
  let validationError: GPUError | null = null
  let scopePopped = false
  try {
    const buffer = encodeRealizeBatch(device, scratch, batch)
    device.queue.submit([buffer])
    if (scoped) {
      scopePopped = true
      validationError = await device.popErrorScope()
    }
    await device.queue.onSubmittedWorkDone()
  } finally {
    if (scoped && !scopePopped) {
      void device.popErrorScope().catch(() => {})
    }
  }
  const message = validationError ? formatGpuError(validationError) : null
  const label =
    batch.length === 1
      ? `${batch[0].label}:realize`
      : `batch(${batch.map(op => op.label).join(',')}):realize`
  glassTiming('prewarm-pipeline', started, label, message ?? undefined)
  return message
}

/** Realize a list of newly prewarmed pipelines in fixed GPU chunks. If a chunk triggers a WebGPU
 * validation error (e.g. a mismatched binding on one pipeline), retry each op in that chunk
 * individually so valid sibling pipelines still realize, then throw naming every failing op. */
export async function realizePipelines(device: GPUDevice, ops: readonly RealizeOp[]) {
  if (!ops.length) return
  const scratch = scratchFor(device)
  if (!scratch) return
  const failed: string[] = []
  for (let i = 0; i < ops.length; i += REALIZE_CHUNK_SIZE) {
    const chunk = ops.slice(i, i + REALIZE_CHUNK_SIZE)
    const error = await submitRealizeBatch(device, scratch, chunk)
    if (error) {
      if (chunk.length === 1) {
        failed.push(`${chunk[0].label}: ${error}`)
      } else {
        for (const op of chunk) {
          const opError = await submitRealizeBatch(device, scratch, [op])
          if (opError) failed.push(`${op.label}: ${opError}`)
        }
      }
    }
  }
  if (failed.length) {
    throw new Error(`Glass pipeline realization failed: ${failed.join('; ')}`)
  }
}
