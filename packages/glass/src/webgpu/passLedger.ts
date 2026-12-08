/// <reference types="@webgpu/types" />

/** Diagnostics: what every GPU pass of the renderer shades, by surface.
 *
 * Off (the default) the renderer pays one boolean test per pass. On, every render and compute
 * pass gets a label `surface|pass|shaded` when it ends:
 * - `surface` is the spec id of the surface being encoded (`setLedgerSurface`), or `canvas:<id>`
 *   for a layer canvas present;
 * - `pass` is the pass name the renderer already uses for its frame probe ('bar', 'tint', …);
 * - `shaded` is the pixels the pass's draws rasterize: each draw covers its scissor, viewport and
 *   primitive (an output-frame quad) clipped to each other. A draw with none of those covers the
 *   whole attachment, which the label writes as a count of `F` (the reader knows the attachment
 *   size). A compute pass counts its invocations. `shaded` ignores discarded fragments.
 *
 * The label is on the pass encoder (`GPURenderPassEncoder.label`) and replaces the frame probe's
 * pass name, so GPU captures, the frame probe and API-level probes all see it.
 *
 * Enable before the renderer loads, in the realm it runs in: `globalThis.__SATIN_PASS_LEDGER__ = true`. */

let enabled: boolean | undefined
let surface = ''

export function passLedgerEnabled() {
  enabled ??= (globalThis as { __SATIN_PASS_LEDGER__?: unknown }).__SATIN_PASS_LEDGER__ === true
  return enabled
}

/** Diagnostics: every glass surface takes the result path (raster.ts: no DirectMaterial and no
 * MaterialTail), so that the two paths can be compared byte for byte. Like the ledger it is read
 * once and is inert unless set before the renderer loads, in its realm:
 * `globalThis.__SATIN_GLASS_RESULT_PATH__ = true`. */
let resultPath: boolean | undefined
export function resultPathForced() {
  resultPath ??=
    (globalThis as { __SATIN_GLASS_RESULT_PATH__?: unknown }).__SATIN_GLASS_RESULT_PATH__ === true
  return resultPath
}

/** Tests only: force the result path without a global. */
export function setResultPathForced(value: boolean) {
  resultPath = value
}

/** Ledger only: the canvas offset parity of each direct draw (`surface x-parity,y-parity`), in
 * `globalThis.__SATIN_PASS_LEDGER_ORIGINS__`, so that a harness can show which parities it covered. */
export function recordDirectOrigin(surface: string, x: number, y: number) {
  const store = globalThis as { __SATIN_PASS_LEDGER_ORIGINS__?: Record<string, number> }
  const key = `${surface} ${x & 1},${y & 1}`
  const origins = (store.__SATIN_PASS_LEDGER_ORIGINS__ ??= {})
  origins[key] = (origins[key] ?? 0) + 1
}

/** Tests only: switch the ledger without a global. */
export function setPassLedger(value: boolean) {
  enabled = value
}

/** The surface whose passes follow. Call only when `passLedgerEnabled()`. */
export function setLedgerSurface(id: string) {
  surface = id
}

type Rect = readonly [number, number, number, number]

function intersect(a: Rect | undefined, b: Rect | undefined): Rect | undefined {
  if (!a) return b
  if (!b) return a
  const left = Math.max(a[0], b[0])
  const top = Math.max(a[1], b[1])
  const right = Math.min(a[0] + a[2], b[0] + b[2])
  const bottom = Math.min(a[1] + a[3], b[1] + b[3])
  return [left, top, Math.max(0, right - left), Math.max(0, bottom - top)]
}

/** Counts what one pass's draws rasterize, forwarding every call to the real encoder. Only the
 * encoder methods the renderer uses are forwarded. */
class RenderPassTally {
  private scissor?: Rect
  private viewport?: Rect
  private pixels = 0
  private wholeAttachments = 0
  private readonly pass: GPURenderPassEncoder
  private readonly primitive?: Rect
  constructor(pass: GPURenderPassEncoder, primitive?: readonly number[]) {
    this.pass = pass
    if (primitive) this.primitive = [primitive[0], primitive[1], primitive[2], primitive[3]]
  }
  setViewport(x: number, y: number, width: number, height: number, min: number, max: number) {
    this.viewport = [x, y, width, height]
    this.pass.setViewport(x, y, width, height, min, max)
  }
  setScissorRect(x: number, y: number, width: number, height: number) {
    this.scissor = [x, y, width, height]
    this.pass.setScissorRect(x, y, width, height)
  }
  setPipeline(pipeline: GPURenderPipeline) {
    this.pass.setPipeline(pipeline)
  }
  setBindGroup(index: number, group: GPUBindGroup) {
    this.pass.setBindGroup(index, group)
  }
  draw(vertexCount: number) {
    const rect = intersect(intersect(this.scissor, this.viewport), this.primitive)
    if (rect) this.pixels += Math.round(rect[2]) * Math.round(rect[3])
    else this.wholeAttachments++
    this.pass.draw(vertexCount)
  }
  get shaded() {
    return this.wholeAttachments ? `${this.pixels}+${this.wholeAttachments}F` : String(this.pixels)
  }
}

class ComputePassTally {
  private invocations = 0
  private readonly pass: GPUComputePassEncoder
  constructor(pass: GPUComputePassEncoder) {
    this.pass = pass
  }
  setPipeline(pipeline: GPUComputePipeline) {
    this.pass.setPipeline(pipeline)
  }
  setBindGroup(index: number, group: GPUBindGroup) {
    this.pass.setBindGroup(index, group)
  }
  /** Every compute kernel of the renderer runs 8×8 workgroups. */
  dispatchWorkgroups(x: number, y = 1, z = 1) {
    this.invocations += x * y * z * 64
    this.pass.dispatchWorkgroups(x, y, z)
  }
  get shaded() {
    return String(this.invocations)
  }
}

/** A tallying stand-in for a render pass encoder. */
export function tallyRenderPass(pass: GPURenderPassEncoder, primitive?: readonly number[]) {
  return new RenderPassTally(pass, primitive)
}

/** A tallying stand-in for a compute pass encoder. */
export function tallyComputePass(pass: GPUComputePassEncoder) {
  return new ComputePassTally(pass)
}

/** The ledger label of a pass that has encoded its draws. */
export function ledgerLabel(pass: string, tally: RenderPassTally | ComputePassTally) {
  return `${surface || '?'}|${pass}|${tally.shaded}`
}
