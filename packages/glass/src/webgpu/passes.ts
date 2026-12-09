import { renderPipeline, shaderModule } from './errors.ts'
import { glassNow, glassTiming } from './profile.ts'
import { realizePipelines, type RealizeOp } from './pipelineWarmup.ts'
/// <reference types="@webgpu/types" />
import { shaders as generatedShaders } from './shaders.ts'
import { EXACT_SLOTS, exactKernelWGSL, isExactKernel } from './exactKernels.ts'
import { contextComposite } from './contextComposite.ts'
import { stageUniforms, unstageUniforms } from './uniformWrites.ts'
import { presentationDiffusion, sheetDiffusion } from './presentationDiffusion.ts'
import { ledgerLabel, passLedgerEnabled, tallyComputePass, tallyRenderPass } from './passLedger.ts'
const shaders = { ...generatedShaders, contextComposite, presentationDiffusion, sheetDiffusion }
export type Values = Record<string, number | readonly number[]>
/** One draw inside a pass that `Passes.drawPass` encodes: [x,y,w,h] scissor in attachment pixels. */
export type PassDraw = {
  pipeline: GPURenderPipeline
  group: GPUBindGroup
  vertices: number
  scissor?: readonly number[]
}
export type Target = { texture: GPUTexture; width: number; height: number; levels: number }
export function assertViewport(width: number, height: number, viewport: readonly number[]) {
  const [x, y, w, h] = viewport
  if (
    ![x, y, w, h].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    w < 0 ||
    h < 0 ||
    x + w > width ||
    y + h > height
  )
    throw Error(
      `WebGPU viewport validation failed: [${viewport.join(',')}] exceeds ${width}x${height} attachment`,
    )
}
const vertex = `struct Vertex { @builtin(position) position: vec4f, @location(0) uv: vec2f, @location(1) filterCoord: vec2f }
@vertex fn vertex(@builtin(vertex_index) i: u32) -> Vertex {
 let p = array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(1,1),vec2f(0,0),vec2f(1,1),vec2f(0,1))[i];
 return Vertex(vec4f(p.x*2-1,1-p.y*2,0,1),p,p);
}`
const copyVertex = vertex.replace(
  'array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(1,1),vec2f(0,0),vec2f(1,1),vec2f(0,1))',
  'array<vec2f,3>(vec2f(0,0),vec2f(2,0),vec2f(0,2))',
)
const copy = `${copyVertex}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@fragment fn fragment(v: Vertex) -> @location(0) vec4f { return textureSampleLevel(source,linearSampler,v.uv,0); }`

/** Scissor [x,y,w,h] snapped outward to whole pixels and clamped inside the attachment.
 * WebGPU rejects a scissor that extends past its attachment; in WebKit the rejected pass
 * leaves its command encoder locked, so the whole frame fails at finish(). A surface
 * wholly outside the attachment (moved off-screen, or a shrunken viewport) yields an
 * empty rectangle at the attachment edge, never an invalid one. */
export function clampScissor(
  rect: readonly number[],
  width: number,
  height: number,
): [number, number, number, number] {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
  const x = clamp(Math.floor(rect[0]), 0, width),
    y = clamp(Math.floor(rect[1]), 0, height)
  const right = clamp(Math.ceil(rect[0] + rect[2]), x, width),
    bottom = clamp(Math.ceil(rect[1] + rect[3]), y, height)
  return [x, y, right - x, bottom - y]
}
/** Default whole-texture views, created once per texture instead of per pass per frame. */
const views = new WeakMap<GPUTexture, GPUTextureView>()
export function viewOf(texture: GPUTexture) {
  let view = views.get(texture)
  if (!view) {
    view = texture.createView()
    views.set(texture, view)
  }
  return view
}

/** A pipeline's bind group layout, read once: in WebKit every `getBindGroupLayout` call is a new
 * object and a call into the GPU process. */
const pipelineLayouts = new WeakMap<GPUPipelineBase, GPUBindGroupLayout>()
export function bindGroupLayoutOf(pipeline: GPUPipelineBase) {
  let layout = pipelineLayouts.get(pipeline)
  if (!layout) {
    layout = pipeline.getBindGroupLayout(0)
    pipelineLayouts.set(pipeline, layout)
  }
  return layout
}

/** A stable number per GPU object, for bind group cache keys. */
const objectIds = new WeakMap<object, number>()
let nextObjectId = 0
function objectId(object: object) {
  let id = objectIds.get(object)
  if (id === undefined) {
    id = ++nextObjectId
    objectIds.set(object, id)
  }
  return id
}

/** Bind groups by layout and resources, per device. A surface encodes the same passes over the
 * same textures and uniform slots in every frame, so its bind groups repeat; creating one is the
 * largest single cost of encoding a pass in WebKit. A bind group with the same layout and the
 * same resources is the same binding, so reusing it cannot change what a pass reads. Textures
 * that are destroyed and replaced come with new views (new keys); the cache is emptied when it
 * grows past its bound, which releases bind groups of destroyed textures. */
const bindGroupCaches = new WeakMap<GPUDevice, Map<string, GPUBindGroup>>()
const BIND_GROUP_CACHE_LIMIT = 1024

/** A bind group whose entries are `resources` at bindings 0, 1, 2… in order. */
export function bindGroup(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  resources: readonly GPUBindingResource[],
) {
  let key = String(objectId(layout))
  for (const resource of resources) {
    if ('buffer' in resource) {
      const binding = resource as GPUBufferBinding
      key += `|${objectId(binding.buffer)}@${binding.offset ?? 0}+${binding.size ?? ''}`
    } else key += '|' + objectId(resource)
  }
  let cache = bindGroupCaches.get(device)
  if (!cache) {
    cache = new Map()
    bindGroupCaches.set(device, cache)
  }
  let group = cache.get(key)
  if (!group) {
    if (cache.size >= BIND_GROUP_CACHE_LIMIT) cache.clear()
    group = device.createBindGroup({
      layout,
      entries: resources.map((resource, binding) => ({ binding, resource })),
    })
    cache.set(key, group)
  }
  return group
}

/** One region of a Passes' uniform storage, bound by offset. */
export type UniformBinding = { buffer: GPUBuffer; offset: number; size: number }
/** Uniform slots are aligned to WebGPU's largest permitted `minUniformBufferOffsetAlignment`. */
const UNIFORM_SLOT_ALIGNMENT = 256
/** Bytes per uniform buffer: a surface's whole frame (about 10 to 30 slots) fits in one. */
const UNIFORM_CHUNK_BYTES = 16384
type UniformChunk = { buffer: GPUBuffer; staging: Float32Array<ArrayBuffer>; used: number }
/** Per-pass GPU timing for the frame probe: while `set` is armed, each pass writes its
 * begin/end timestamps under a label (device must have `timestamp-query`). */
export const passTimer: { set?: GPUQuerySet; labels: string[]; capacity: number } = {
  labels: [],
  capacity: 0,
}
/** Every pass is ended even when encoding throws: an open pass locks its encoder.
 * `primitive` is where the pass's draws rasterize when that is less than the attachment (an
 * output-frame quad), for the pass ledger (passLedger.ts) only. */
export function encodePass(
  encoder: GPUCommandEncoder,
  descriptor: GPURenderPassDescriptor,
  body: (pass: GPURenderPassEncoder) => void,
  label = 'pass',
  primitive?: readonly number[],
) {
  let timerIndex = -1
  if (
    passTimer.set &&
    !descriptor.timestampWrites &&
    passTimer.labels.length < passTimer.capacity
  ) {
    timerIndex = passTimer.labels.length
    passTimer.labels.push(label)
    descriptor = {
      ...descriptor,
      timestampWrites: {
        querySet: passTimer.set,
        beginningOfPassWriteIndex: 2 * timerIndex,
        endOfPassWriteIndex: 2 * timerIndex + 1,
      },
    }
  }
  const pass = encoder.beginRenderPass(descriptor)
  const tally = passLedgerEnabled() ? tallyRenderPass(pass, primitive) : undefined
  try {
    body(tally ? (tally as unknown as GPURenderPassEncoder) : pass)
  } finally {
    if (tally) labelPass(pass, timerIndex, ledgerLabel(label, tally))
    pass.end()
  }
}
/** Pass ledger: the label on the encoder and in the frame probe's timing. */
function labelPass(
  pass: GPURenderPassEncoder | GPUComputePassEncoder,
  timerIndex: number,
  label: string,
) {
  pass.label = label
  if (timerIndex >= 0) passTimer.labels[timerIndex] = label
}
const mipCompute = `@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var destination: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id: vec3u) {
 let size=textureDimensions(destination);
 if(id.x>=size.x||id.y>=size.y){return;}
 textureStore(destination,id.xy,textureSampleLevel(source,linearSampler,(vec2f(id.xy)+.5)/vec2f(size),0));
}`
const deviceMips = new WeakMap<GPUDevice, GPUComputePipeline>()
/** Cached per-level views of a mip chain (sampled and storage). */
const levelCache = new WeakMap<
  GPUTexture,
  { sampled: GPUTextureView; storage: GPUTextureView; width: number; height: number }[]
>()
function levelViews(target: Target) {
  let levels = levelCache.get(target.texture)
  if (!levels) {
    levels = Array.from({ length: target.levels }, (_, i) => ({
      sampled: target.texture.createView({ baseMipLevel: i, mipLevelCount: 1 }),
      storage: target.texture.createView({ baseMipLevel: i, mipLevelCount: 1 }),
      width: Math.max(1, target.width >> i),
      height: Math.max(1, target.height >> i),
    }))
    levelCache.set(target.texture, levels)
  }
  return levels
}
/** Compute passes follow the same rules: always ended, optionally timed. */
export function encodeComputePass(
  encoder: GPUCommandEncoder,
  body: (pass: GPUComputePassEncoder) => void,
  label = 'compute',
) {
  let descriptor: GPUComputePassDescriptor = {}
  let timerIndex = -1
  if (passTimer.set && passTimer.labels.length < passTimer.capacity) {
    timerIndex = passTimer.labels.length
    passTimer.labels.push(label)
    descriptor = {
      timestampWrites: {
        querySet: passTimer.set,
        beginningOfPassWriteIndex: 2 * timerIndex,
        endOfPassWriteIndex: 2 * timerIndex + 1,
      },
    }
  }
  const pass = encoder.beginComputePass(descriptor)
  const tally = passLedgerEnabled() ? tallyComputePass(pass) : undefined
  try {
    body(tally ? (tally as unknown as GPUComputePassEncoder) : pass)
  } finally {
    if (tally) labelPass(pass, timerIndex, ledgerLabel(label, tally))
    pass.end()
  }
}
const deviceKernels = new WeakMap<GPUDevice, Map<string, { pipeline: GPURenderPipeline }>>()
type KernelProgram = {
  readonly layout: GPUPipelineLayout
  readonly vertex: GPUShaderModule
  readonly fragment: GPUShaderModule
}
const devicePrograms = new WeakMap<GPUDevice, Map<string, KernelProgram>>()

function kernelProgram(
  device: GPUDevice,
  name: keyof typeof shaders,
  rounded: boolean,
  morph = false,
): KernelProgram {
  let programs = devicePrograms.get(device)
  if (!programs) {
    programs = new Map()
    devicePrograms.set(device, programs)
  }
  const key = name + (rounded ? ':rounded' : '') + (morph ? ':morph' : '')
  const cached = programs.get(key)
  if (cached) return cached
  const shader = shaders[name]
  if (rounded && name !== 'bar') throw Error(`Glass kernel ${name} has no rounded variant`)
  if (morph && name !== 'bar') throw Error(`Glass kernel ${name} has no morph variant`)
  const entries: GPUBindGroupLayoutEntry[] = [
    {
      binding: 0,
      visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
      buffer: { type: 'uniform' },
    },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ...shader.textures.map((_, i) => ({
      binding: i + 2,
      visibility: GPUShaderStage.FRAGMENT,
      texture: { sampleType: 'float' as const },
    })),
  ]
  const layout = device.createPipelineLayout({
    bindGroupLayouts: [device.createBindGroupLayout({ entries })],
  })
  const exact = isExactKernel(name)
  const vertexSlotCount = shader.uniforms.length + (exact ? 3 : 4)
  const uvExpr = exact
    ? `p*vp.slots[${shader.uniforms.length}].xy`
    : `p*vp.slots[${shader.uniforms.length}].xy+vp.slots[${shader.uniforms.length + 3}].xy`
  const program: KernelProgram = {
    layout,
    vertex: shaderModule(device, {
      label: name + ':vertex',
      code:
        `struct VParams { slots:array<vec4f,${vertexSlotCount}> } @group(0) @binding(0) var<uniform> vp:VParams;\n` +
        vertex.replace(
          'return Vertex(vec4f(p.x*2-1,1-p.y*2,0,1),p,p);',
          `var position=vec4f(p.x*2-1,1-p.y*2,0,1); if(vp.slots[${shader.uniforms.length + 2}].w>0){let frame=vp.slots[${shader.uniforms.length + 1}];let output=vp.slots[${shader.uniforms.length + 2}];let point=p*frame.zw+frame.xy;position=vec4f(point.x*(2/output.x)-1,-(point.y*(2/output.y)-1),0,1);}return Vertex(position,${uvExpr},p*vp.slots[${shader.uniforms.length}].zw);`,
        ),
    }),
    fragment: shaderModule(device, {
      label: name + (rounded ? ':fragment-rounded' : ':fragment') + (morph ? ':morph' : ''),
      code: isExactKernel(name)
        ? exactKernelWGSL(name, shader.wgsl, shader.uniforms.length, rounded, morph)
        : shader.wgsl,
    }),
  }
  programs.set(key, program)
  return program
}

function kernelDescriptor(
  device: GPUDevice,
  name: keyof typeof shaders,
  blend: boolean,
  rounded = false,
  morph = false,
): GPURenderPipelineDescriptor {
  const program = kernelProgram(device, name, rounded, morph)
  return {
    label: name + (rounded ? ':rounded' : '') + (morph ? ':morph' : ''),
    layout: program.layout,
    vertex: {
      module: program.vertex,
      entryPoint: 'vertex',
    },
    fragment: {
      module: program.fragment,
      entryPoint: 'main',
      targets: [
        {
          format: 'rgba8unorm',
          blend: blend
            ? {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              }
            : undefined,
        },
      ],
    },
  }
}
/** The exact pipelines each kernel is actually drawn with (raster.ts, rasterMaterial.ts):
 * - `bar` runs its single-region rounded variant and its multi-member morph variant, each opaque
 *   (into targets.material) and blended (direct canvas and composed scratch).
 * - `pill`, `ink`, `lens`, and `sharedLift` always blend onto their attachment.
 * - All other kernels always draw opaque (`blend: false`).
 * Prewarming only the used blend variant(s) avoids compiling & realizing unused Metal PSOs. */
type KernelVariant = {
  name: keyof typeof shaders
  blend: boolean
  rounded: boolean
  morph?: boolean
}
const BLENDED_ONLY_KERNELS = new Set<keyof typeof shaders>(['pill', 'ink', 'lens', 'sharedLift'])
export const kernelVariants = (name: keyof typeof shaders): KernelVariant[] =>
  name === 'bar'
    ? [
        { name, blend: false, rounded: true, morph: false },
        { name, blend: true, rounded: true, morph: false },
        { name, blend: false, rounded: true, morph: true },
        { name, blend: true, rounded: true, morph: true },
      ]
    : [{ name, blend: BLENDED_ONLY_KERNELS.has(name), rounded: false, morph: false }]
export const ALL_EXACT_KERNELS = Object.keys(shaders) as readonly (keyof typeof shaders)[]
const kernelKey = (name: string, blend: boolean, rounded: boolean, morph = false) =>
  name + blend + (rounded ? ':rounded' : '') + (morph ? ':morph' : '')
const isMorphBar = (name: keyof typeof shaders, values: Values) =>
  name === 'bar' && Array.isArray(values.uMorphParams) && Number(values.uMorphParams[0]) > 0.5
const deviceCopyModules = new WeakMap<GPUDevice, GPUShaderModule>()

function copyShaderModule(device: GPUDevice) {
  let module = deviceCopyModules.get(device)
  if (!module) {
    module = shaderModule(device, { label: 'copy', code: copy })
    deviceCopyModules.set(device, module)
  }
  return module
}

function copyPipelineDescriptor(
  device: GPUDevice,
  format: GPUTextureFormat,
  blend: boolean,
): GPURenderPipelineDescriptor {
  const module = copyShaderModule(device)
  return {
    label: 'copy:' + format + blend,
    layout: 'auto',
    vertex: { module, entryPoint: 'vertex' },
    fragment: {
      module,
      entryPoint: 'fragment',
      targets: [
        {
          format,
          blend: blend
            ? {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              }
            : undefined,
        },
      ],
    },
  }
}

/** Compiles the requested material kernels asynchronously (all kernels by default), plus the
 * shared copy blend variants and mip pyramid compute shader when `bar`/`menu` are included, so
 * first use never compiles synchronously on the GPU queue. A kernel already created synchronously
 * keeps its pipeline. When `collectRealize` is provided, compiled ops are appended for the caller
 * to realize together (even if a sibling pipeline rejects). */
export async function prewarmKernels(
  device: GPUDevice,
  names: readonly (keyof typeof shaders)[] = ALL_EXACT_KERNELS,
  collectRealize?: RealizeOp[],
) {
  const kernels = deviceKernels.get(device) ?? new Map<string, { pipeline: GPURenderPipeline }>()
  deviceKernels.set(device, kernels)
  const failures: string[] = []
  const realizeOps: RealizeOp[] = collectRealize ?? []
  const tasks: Promise<void>[] = []

  for (const { name, blend, rounded, morph = false } of names.flatMap(kernelVariants)) {
    const key = kernelKey(name, blend, rounded, morph)
    if (kernels.has(key)) continue
    tasks.push(
      (async () => {
        try {
          const started = glassNow()
          const pipeline = await device.createRenderPipelineAsync(
            kernelDescriptor(device, name, blend, rounded, morph),
          )
          if (!collectRealize) glassTiming('prewarm-pipeline', started, key)
          if (!kernels.has(key)) {
            kernels.set(key, { pipeline })
            const textureCount = shaders[name].textures.length
            realizeOps.push({
              kind: 'render',
              pipeline,
              label: key,
              vertices: 6,
              entries: scratch => [
                { binding: 0, resource: { buffer: scratch.uniform } },
                { binding: 1, resource: scratch.sampler },
                ...Array.from({ length: textureCount }, (_, index) => ({
                  binding: index + 2,
                  resource: scratch.sampledView,
                })),
              ],
            })
          }
        } catch (error) {
          failures.push(
            `${name}${blend ? ' (blend)' : ''}${rounded ? ' (rounded)' : ''}${morph ? ' (morph)' : ''}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      })(),
    )
  }

  // When bar is prewarmed behind the launch cover, also prewarm both rgba8unorm copy blend
  // variants (shared copy shader module) so first-scroll non-direct bar/minimize draws never
  // compile copy:rgba8unormtrue synchronously on the GPU queue.
  if (names.includes('bar')) {
    const copies = deviceCopies.get(device) ?? new Map<string, GPURenderPipeline>()
    deviceCopies.set(device, copies)
    for (const blend of [false, true]) {
      const key = 'rgba8unorm' + blend
      if (copies.has(key)) continue
      tasks.push(
        (async () => {
          try {
            const started = glassNow()
            const pipeline = await device.createRenderPipelineAsync(
              copyPipelineDescriptor(device, 'rgba8unorm', blend),
            )
            if (!collectRealize) glassTiming('prewarm-pipeline', started, 'copy:' + key)
            if (!copies.has(key)) {
              copies.set(key, pipeline)
              realizeOps.push({
                kind: 'render',
                pipeline,
                label: 'copy:' + key,
                vertices: 3,
                entries: scratch => [
                  { binding: 0, resource: scratch.sampledView },
                  { binding: 1, resource: scratch.sampler },
                ],
              })
            }
          } catch (error) {
            failures.push(`copy:${key}: ${error instanceof Error ? error.message : String(error)}`)
          }
        })(),
      )
    }
  }

  if (
    names.includes('menu') &&
    !deviceMips.get(device) &&
    typeof device.createComputePipelineAsync === 'function'
  ) {
    tasks.push(
      (async () => {
        try {
          const started = glassNow()
          const module = shaderModule(device, { label: 'mips', code: mipCompute })
          const pipeline = await device.createComputePipelineAsync({
            label: 'mips',
            layout: 'auto',
            compute: { module, entryPoint: 'main' },
          })
          if (!collectRealize) glassTiming('prewarm-pipeline', started, 'mips')
          if (!deviceMips.get(device)) {
            deviceMips.set(device, pipeline)
            realizeOps.push({
              kind: 'compute',
              pipeline,
              label: 'mips',
              entries: scratch => [
                { binding: 0, resource: scratch.sampledView },
                { binding: 1, resource: scratch.sampler },
                { binding: 2, resource: scratch.storageView },
              ],
            })
          }
        } catch (error) {
          failures.push(`mips: ${error instanceof Error ? error.message : String(error)}`)
        }
      })(),
    )
  }

  await Promise.all(tasks)
  if (!collectRealize && realizeOps.length) await realizePipelines(device, realizeOps)
  // Loud: a kernel that cannot compile is a renderer failure, reported now, not at first use.
  if (failures.length)
    throw Error(`Glass kernel pipelines failed to compile: ${failures.join('; ')}`)
}
/** An exact kernel's pixel frame (exactKernels.ts): `__pixelFrame` when the caller gives it in
 * pixels, else the output frame scaled to the attachment, else the viewport or whole attachment. */
function pixelFrame(values: Values, attachment: readonly [number, number]) {
  const given = values.__pixelFrame as readonly number[] | undefined
  if (given) return given
  const frame = values.__outputFrame as readonly number[] | undefined
  const texture = values.__outputTexture as readonly number[] | undefined
  if (frame && texture) {
    const scaleX = attachment[0] / texture[0]
    const scaleY = attachment[1] / texture[1]
    return [frame[0] * scaleX, frame[1] * scaleY, frame[2] * scaleX, frame[3] * scaleY]
  }
  const viewport = values.__viewport as readonly number[] | undefined
  return viewport ? [0, 0, viewport[0], viewport[1]] : [0, 0, attachment[0], attachment[1]]
}
/** A kernel's output frame (in the units of `__outputTexture`) in attachment pixels, for the pass
 * ledger. */
function outputFramePixels(values: Values, output: Target) {
  const frame = values.__outputFrame as readonly number[] | undefined
  const texture = values.__outputTexture as readonly number[] | undefined
  if (!frame || !texture) return undefined
  const scaleX = output.width / texture[0]
  const scaleY = output.height / texture[1]
  return [frame[0] * scaleX, frame[1] * scaleY, frame[2] * scaleX, frame[3] * scaleY]
}
const deviceCopies = new WeakMap<GPUDevice, Map<string, GPURenderPipeline>>()
/** Explicit graph with RGBA8 intermediates, matching reference's quantization boundaries. */
export class Passes {
  readonly sampler: GPUSampler
  private kernels = new Map<string, { pipeline: GPURenderPipeline }>()
  private copyPipelines = new Map<string, GPURenderPipeline>()
  draws = 0
  readonly device: GPUDevice
  constructor(device: GPUDevice) {
    this.device = device
    this.kernels = deviceKernels.get(device) ?? new Map()
    deviceKernels.set(device, this.kernels)
    this.copyPipelines = deviceCopies.get(device) ?? new Map()
    deviceCopies.set(device, this.copyPipelines)
    this.sampler = device.createSampler({
      minFilter: 'linear',
      magFilter: 'linear',
      mipmapFilter: 'linear',
    })
    this.mipPipeline = deviceMips.get(device)
  }
  kernel(
    encoder: GPUCommandEncoder,
    name: keyof typeof shaders,
    output: Target,
    values: Values,
    textures: Record<string, Target>,
    blend = false,
    scissor?: readonly number[],
    rounded = false,
  ) {
    const viewport = values.__viewport as readonly number[] | undefined
    if (viewport) assertViewport(output.width, output.height, [0, 0, ...viewport])
    const { pipeline, group } = this.kernelDraw(name, values, textures, blend, rounded, [
      output.width,
      output.height,
    ])
    encodePass(
      encoder,
      {
        colorAttachments: [
          { view: viewOf(output.texture), loadOp: blend ? 'load' : 'clear', storeOp: 'store' },
        ],
      },
      pass => {
        if (viewport) {
          pass.setViewport(0, 0, viewport[0], viewport[1], 0, 1)
          pass.setScissorRect(
            ...clampScissor(
              [0, 0, viewport[0] - 0.5, viewport[1] - 0.5],
              output.width,
              output.height,
            ),
          )
        }
        if (scissor) pass.setScissorRect(...clampScissor(scissor, output.width, output.height))
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.draw(6)
      },
      name,
      outputFramePixels(values, output),
    )
    this.draws++
  }
  /** A kernel's pipeline and bind group, for a draw inside a pass that `drawPass` encodes, into a
   * render target of `attachment` pixels. `rounded` selects the bar kernel's variant that keeps the
   * 8-bit steps of the targets it used to write, with its tint (exactKernels.ts). */
  kernelDraw(
    name: keyof typeof shaders,
    values: Values,
    textures: Record<string, Target>,
    blend: boolean,
    rounded: boolean,
    attachment: readonly [number, number],
  ) {
    const shader = shaders[name]
    const morph = isMorphBar(name, values)
    const key = kernelKey(name, blend, rounded, morph)
    let kernel = this.kernels.get(key)
    if (!kernel) {
      kernel = {
        pipeline: renderPipeline(
          this.device,
          kernelDescriptor(this.device, name, blend, rounded, morph),
        ),
      }
      this.kernels.set(key, kernel)
    }
    const count = shader.uniforms.length
    const exact = isExactKernel(name)
    const packed = new Float32Array(
      (count + (rounded ? EXACT_SLOTS.occluderShape + 1 : exact ? EXACT_SLOTS.quadOrigin + 1 : 4)) *
        4,
    )
    if (exact) {
      packed.set(pixelFrame(values, attachment), (count + EXACT_SLOTS.pixelFrame) * 4)
      packed.set(
        (values.__quadOrigin ?? [0, 0]) as readonly number[],
        (count + EXACT_SLOTS.quadOrigin) * 4,
      )
      if (values.__uvOffset)
        packed.set(values.__uvOffset as readonly number[], (count + EXACT_SLOTS.quadOrigin) * 4 + 2)
    } else if (values.__uvOffset) {
      packed.set(values.__uvOffset as readonly number[], (count + 3) * 4)
    }
    if (rounded) {
      packed.set(
        (values.__roundedTint ?? [0, 0, 0, 0]) as readonly number[],
        (count + EXACT_SLOTS.roundedTint) * 4,
      )
      if (values.__occluderParams)
        packed.set(
          values.__occluderParams as readonly number[],
          (count + EXACT_SLOTS.occluderParams) * 4,
        )
      if (values.__occluderShape)
        packed.set(
          values.__occluderShape as readonly number[],
          (count + EXACT_SLOTS.occluderShape) * 4,
        )
    }
    shader.uniforms.forEach((key, i) => {
      const value = values[key]
      if (value === undefined) throw Error(`Missing ${name}.${key}`)
      packed.set(typeof value === 'number' ? [value] : value, i * 4)
    })
    packed.set((values.__uvScale ?? [1, 1]) as readonly number[], shader.uniforms.length * 4)
    packed.set(
      (values.__filterScale ?? [1, 1]) as readonly number[],
      shader.uniforms.length * 4 + 2,
    )
    if (values.__outputFrame) {
      packed.set(values.__outputFrame as readonly number[], (shader.uniforms.length + 1) * 4)
      packed.set(values.__outputTexture as readonly number[], (shader.uniforms.length + 2) * 4)
    }
    const group = bindGroup(this.device, bindGroupLayoutOf(kernel.pipeline), [
      this.uniform(packed),
      this.sampler,
      ...shader.textures.map(key => viewOf(textures[key].texture)),
    ])
    return { pipeline: kernel.pipeline, group, vertices: 6 }
  }
  /** The copy shader's pipeline and bind group (see `copy`), for a draw inside `drawPass`. */
  copyDraw(source: GPUTextureView, blend = false, format: GPUTextureFormat = 'rgba8unorm') {
    const pipeline = this.copyPipeline(format, blend)
    return {
      pipeline,
      group: bindGroup(this.device, bindGroupLayoutOf(pipeline), [source, this.sampler]),
      vertices: 3,
    }
  }
  /** Several draws in ONE render pass over `output`: one clear (or load) and one store of the
   * attachment, where separate passes would each load and store all of it on a tile GPU. Draws
   * run in order, so each blend sees the stored result of the draws before it, exactly as a later
   * pass loading the attachment did. Each draw's scissor is clamped to the attachment; a draw with
   * an empty scissor is skipped. */
  drawPass(
    encoder: GPUCommandEncoder,
    output: { view: GPUTextureView; width: number; height: number },
    load: boolean,
    draws: readonly PassDraw[],
    label: string,
  ) {
    encodePass(
      encoder,
      {
        colorAttachments: [
          { view: output.view, loadOp: load ? 'load' : 'clear', storeOp: 'store' },
        ],
      },
      pass => {
        for (const draw of draws) {
          const rect: [number, number, number, number] = draw.scissor
            ? clampScissor(draw.scissor, output.width, output.height)
            : [0, 0, output.width, output.height]
          if (!rect[2] || !rect[3]) continue
          pass.setScissorRect(...rect)
          pass.setPipeline(draw.pipeline)
          pass.setBindGroup(0, draw.group)
          pass.draw(draw.vertices)
          this.draws++
        }
      },
      label,
    )
  }
  clear(encoder: GPUCommandEncoder, output: Target) {
    encodePass(
      encoder,
      {
        colorAttachments: [
          {
            view: viewOf(output.texture),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 0],
          },
        ],
      },
      () => {},
      'clear',
    )
  }
  private chunks: UniformChunk[] = []
  private chunkIndex = 0
  /** A slot for `values` in this submission's uniform storage. The values are staged and written
   * before the submission (uniformWrites.ts), all slots of a buffer at once. A slot keeps the
   * 256-byte size the per-pass buffers had; bytes past the values are zero. */
  uniform(values: Float32Array<ArrayBuffer>): UniformBinding {
    const size = Math.ceil(values.byteLength / UNIFORM_SLOT_ALIGNMENT) * UNIFORM_SLOT_ALIGNMENT
    let chunk = this.chunks[this.chunkIndex]
    if (chunk && chunk.used + size > chunk.staging.byteLength) {
      this.chunkIndex++
      chunk = this.chunks[this.chunkIndex]
    }
    if (!chunk) {
      const bytes = Math.max(UNIFORM_CHUNK_BYTES, size)
      chunk = {
        buffer: this.device.createBuffer({
          size: bytes,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        }),
        staging: new Float32Array(bytes / 4),
        used: 0,
      }
      this.chunks[this.chunkIndex] = chunk
    }
    const offset = chunk.used
    chunk.staging.set(values, offset / 4)
    chunk.staging.fill(0, offset / 4 + values.length, (offset + size) / 4)
    chunk.used += size
    stageUniforms(this)
    return { buffer: chunk.buffer, offset, size }
  }
  /** Writes the staged slots of this submission (see uniformWrites.ts). */
  writeUniforms() {
    for (const chunk of this.chunks) {
      if (!chunk.used) break
      this.device.queue.writeBuffer(chunk.buffer, 0, chunk.staging.buffer, 0, chunk.used)
    }
  }
  // Different passes in one submission have different slots. Reusing slots on
  // the next submission is safe because queue writes retain submission order.
  submitted() {
    for (const chunk of this.chunks) chunk.used = 0
    this.chunkIndex = 0
  }
  copy(
    encoder: GPUCommandEncoder,
    source: GPUTextureView,
    target: GPUTextureView,
    format: GPUTextureFormat = 'rgba8unorm',
    blend = false,
    load = false,
    viewport?: readonly number[],
    // Already clamped to the target (clampScissor): a copy knows its target only as a view, and a
    // rectangle outside it fails validation and locks the encoder.
    scissor?: readonly [number, number, number, number],
  ) {
    const pipeline = this.copyPipeline(format, blend)
    const group = bindGroup(this.device, bindGroupLayoutOf(pipeline), [source, this.sampler])
    encodePass(
      encoder,
      { colorAttachments: [{ view: target, loadOp: load ? 'load' : 'clear', storeOp: 'store' }] },
      pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        if (viewport) {
          pass.setViewport(viewport[0], viewport[1], viewport[2], viewport[3], 0, 1)
          pass.setScissorRect(0, 0, Math.ceil(viewport[2] - 0.5), Math.ceil(viewport[3] - 0.5))
        }
        if (scissor) pass.setScissorRect(...scissor)
        pass.draw(3)
      },
      viewport ? 'pyramid' : 'copy',
    )
    this.draws++
  }
  private copyPipeline(format: GPUTextureFormat, blend: boolean) {
    const key = format + blend
    let pipeline = this.copyPipelines.get(key)
    if (!pipeline) {
      pipeline = renderPipeline(this.device, copyPipelineDescriptor(this.device, format, blend))
      this.copyPipelines.set(key, pipeline)
    }
    return pipeline
  }
  pyramid(
    encoder: GPUCommandEncoder,
    source: Target,
    target: Target,
    viewport?: readonly number[],
  ) {
    if (viewport) assertViewport(target.width, target.height, viewport)
    const levels = levelViews(target)
    this.copy(
      encoder,
      viewOf(source.texture),
      levels[0].sampled,
      'rgba8unorm',
      false,
      false,
      viewport,
    )
    if (target.levels < 2) return
    // Every further mip level in ONE compute pass (one dispatch per level) instead of one
    // render pass per level: each tiny render pass costs a tile load/store and a GPU pass
    // boundary on a phone. Same sampler at the same texel centres as the copy pass.
    let pipeline = (this.mipPipeline ??= deviceMips.get(this.device))
    if (!pipeline) {
      const module = shaderModule(this.device, { label: 'mips', code: mipCompute })
      pipeline = this.mipPipeline = this.device.createComputePipeline({
        label: 'mips',
        layout: 'auto',
        compute: { module, entryPoint: 'main' },
      })
      deviceMips.set(this.device, pipeline)
    }
    const layout = bindGroupLayoutOf(pipeline)
    const groups = levels.slice(1).map((level, i) => ({
      level,
      group: bindGroup(this.device, layout, [levels[i].sampled, this.sampler, level.storage]),
    }))
    encodeComputePass(
      encoder,
      pass => {
        pass.setPipeline(pipeline!)
        for (const { level, group } of groups) {
          pass.setBindGroup(0, group)
          pass.dispatchWorkgroups(Math.ceil(level.width / 8), Math.ceil(level.height / 8))
        }
      },
      'mips',
    )
    this.draws++
  }
  private mipPipeline?: GPUComputePipeline
  destroy() {
    unstageUniforms(this)
    for (const chunk of this.chunks) chunk.buffer.destroy()
    this.chunks = []
    this.chunkIndex = 0
  }
}
