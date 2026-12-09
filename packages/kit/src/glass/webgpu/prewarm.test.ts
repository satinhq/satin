import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import {
  ALL_EXACT_KERNELS,
  Passes,
  kernelVariants,
  prewarmKernels,
} from '../../../../glass/dist/webgpu/passes.js'
import { prewarmScrollEdges } from '../../../../glass/dist/webgpu/edgePass.js'
import { prewarmRasterPipelines, rasterPipelines } from '../../../../glass/dist/webgpu/rasterShaders.js'
import { prewarmAreaMips } from '../../../../glass/dist/webgpu/areaMips.js'
import { REALIZE_CHUNK_SIZE, realizePipelines, type RealizeOp } from '../../../../glass/dist/webgpu/pipelineWarmup.js'

const device = (fail: boolean) => {
  const counts = {
    shaderModules: 0,
    layouts: 0,
    pipelines: [] as string[],
    computePipelines: [] as string[],
  }
  return {
    counts,
    gpu: {
      createBindGroupLayout: () => {
        counts.layouts++
        return {}
      },
      createPipelineLayout: () => ({}),
      createShaderModule: () => {
        counts.shaderModules++
        return { getCompilationInfo: async () => ({ messages: [] }) }
      },
      pushErrorScope: () => {},
      popErrorScope: async () => null,
      createRenderPipelineAsync: async (descriptor: { label?: string }) => {
        counts.pipelines.push(descriptor.label ?? '')
        if (fail) throw Error('pipeline rejected')
        return {}
      },
      createComputePipelineAsync: async (descriptor: { label?: string }) => {
        counts.computePipelines.push(descriptor.label ?? '')
        if (fail) throw Error('compute pipeline rejected')
        return {}
      },
    } as unknown as GPUDevice,
  }
}

vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 })
vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 })
vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, STORAGE_BINDING: 16 })

it('prewarm compiles every used kernel variant and reports a pipeline failure loudly', async () => {
  const ok = device(false)
  await expect(prewarmKernels(ok.gpu)).resolves.toBeUndefined()
  // Only the blend variants each kernel actually draws (bar: 2 single-region + 2 morph = 4,
  // other 15 kernels: 1 each = 19), plus both rgba8unorm copy blend variants (2) = 21 render
  // pipelines, plus menu mips compute.
  expect(ok.counts.pipelines.length).toBe(21)
  expect(ok.counts.pipelines.filter(label => label === 'bar:rounded:morph')).toHaveLength(2)
  expect(ok.counts.computePipelines).toEqual(['mips'])
  expect(ok.counts.layouts).toBe(17)
  expect(ok.counts.shaderModules).toBe(36)
  await expect(prewarmKernels(device(true).gpu)).rejects.toThrow(
    /Glass kernel pipelines failed to compile: .*pipeline rejected/,
  )
})

it('prewarms bar:rounded:morph (opaque and blended) so first grouped glass draw never compiles synchronously', async () => {
  let syncPipelines = 0
  const labels: string[] = []
  const gpu = {
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBuffer: () => ({ destroy() {} }),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
      finish: () => ({}),
    }),
    queue: { writeBuffer() {}, submit() {}, onSubmittedWorkDone: async () => {} },
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createRenderPipelineAsync: async (descriptor: { label?: string }) => {
      labels.push(descriptor.label ?? '')
      return { label: descriptor.label, getBindGroupLayout: () => ({}) }
    },
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: () => {
      syncPipelines++
      return { getBindGroupLayout: () => ({}) }
    },
  } as unknown as GPUDevice

  await prewarmKernels(gpu, ['bar'])
  expect(labels.filter(label => label === 'bar:rounded')).toHaveLength(2)
  expect(labels.filter(label => label === 'bar:rounded:morph')).toHaveLength(2)

  const passes = new Passes(gpu)
  const values = new Proxy({} as Record<string, number[]>, {
    get: (_, key) =>
      key === 'uMorphParams'
        ? [2, 24, 0, 0]
        : String(key).startsWith('__')
          ? undefined
          : [0, 0, 0, 0],
  })
  const textures = { uTexture: { texture: { createView: () => ({}) }, width: 4, height: 4 } as never }
  try {
    const opaqueMorph = passes.kernelDraw('bar', values, textures, false, true, [300, 120])
    const blendedMorph = passes.kernelDraw('bar', values, textures, true, true, [300, 120])
    expect(syncPipelines).toBe(0)
    expect((opaqueMorph.pipeline as unknown as { label?: string }).label).toBe('bar:rounded:morph')
    expect((blendedMorph.pipeline as unknown as { label?: string }).label).toBe('bar:rounded:morph')
    expect(opaqueMorph.pipeline).not.toBe(blendedMorph.pipeline)
  } finally {
    passes.destroy()
  }
})

it('realizes prewarmed pipelines in fixed unconditional GPU chunks (REVIEW-5 S1)', async () => {
  const submitted: string[] = []
  let workDoneCalls = 0
  const fullDevice = {
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBuffer: () => ({ destroy() {} }),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: ({ label }: { label?: string } = {}) => ({
      beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      }),
      finish: () => label ?? '',
    }),
    queue: {
      writeBuffer() {},
      submit(buffers: string[]) {
        submitted.push(...buffers)
      },
      onSubmittedWorkDone: async () => {
        workDoneCalls++
      },
    },
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
  } as unknown as GPUDevice

  // 12 ops split unconditionally into fixed chunks of REALIZE_CHUNK_SIZE (8 + 4).
  const ops: RealizeOp[] = Array.from({ length: REALIZE_CHUNK_SIZE + 4 }, (_, index) => ({
    kind: 'render',
    pipeline: { getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline,
    label: `op-${index}`,
    vertices: 3,
    entries: scratch => [{ binding: 0, resource: { buffer: scratch.uniform } }],
  }))
  await realizePipelines(fullDevice, ops)
  expect(submitted).toEqual([`prewarm-batch:${REALIZE_CHUNK_SIZE}`, 'prewarm-batch:4'])
  expect(workDoneCalls).toBe(2)

  // Standalone family calls still realize cleanly in a single submit when <= REALIZE_CHUNK_SIZE.
  submitted.length = 0
  await prewarmKernels(fullDevice, ['bar'])
  await prewarmAreaMips(fullDevice)
  await prewarmScrollEdges(fullDevice, ['blur'])
  expect(submitted).toEqual([
    'prewarm-batch:6',
    'prewarm:area-mips',
    'prewarm:scroll-edge-blur',
  ])
})

it('falls back to per-op realization when a chunk triggers a validation error (REVIEW-5 S4)', async () => {
  const submitted: string[] = []
  const realizedIndividually: string[] = []
  let activeLabels: string[] = []
  const badPipeline = { getBindGroupLayout: () => ({ bad: true }) } as unknown as GPURenderPipeline
  const goodPipeline = (name: string) =>
    ({ name, getBindGroupLayout: () => ({ name }) }) as unknown as GPURenderPipeline
  const fullDevice = {
    createBuffer: () => ({ destroy() {} }),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createBindGroup: ({ layout }: { layout: { bad?: boolean; name?: string } }) => {
      if (layout.bad) activeLabels.push('BAD')
      else if (layout.name) activeLabels.push(layout.name)
      return {}
    },
    createCommandEncoder: ({ label }: { label?: string } = {}) => {
      activeLabels = []
      return {
        beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {},
          end() {},
        }),
        finish: () => label ?? '',
      }
    },
    queue: {
      writeBuffer() {},
      submit(buffers: string[]) {
        submitted.push(...buffers)
        if (!activeLabels.includes('BAD') && activeLabels.length === 1) {
          realizedIndividually.push(activeLabels[0]!)
        }
      },
      onSubmittedWorkDone: async () => {},
    },
    pushErrorScope: () => {},
    popErrorScope: async () =>
      activeLabels.includes('BAD')
        ? Object.assign(Object.create({ constructor: { name: 'GPUValidationError' } }), {
            message: 'binding mismatch',
          })
        : null,
  } as unknown as GPUDevice

  const ops: RealizeOp[] = [
    {
      kind: 'render',
      pipeline: goodPipeline('ok-a'),
      label: 'ok-a',
      vertices: 3,
      entries: scratch => [{ binding: 0, resource: { buffer: scratch.uniform } }],
    },
    {
      kind: 'render',
      pipeline: badPipeline,
      label: 'broken-op',
      vertices: 3,
      entries: scratch => [{ binding: 0, resource: { buffer: scratch.uniform } }],
    },
    {
      kind: 'render',
      pipeline: goodPipeline('ok-b'),
      label: 'ok-b',
      vertices: 3,
      entries: scratch => [{ binding: 0, resource: { buffer: scratch.uniform } }],
    },
  ]
  await expect(realizePipelines(fullDevice, ops)).rejects.toThrow(
    'Glass pipeline realization failed: broken-op: GPUValidationError: binding mismatch',
  )
  expect(submitted).toEqual([
    'prewarm-batch:3',
    'prewarm:ok-a',
    'prewarm:broken-op',
    'prewarm:ok-b',
  ])
  expect(realizedIndividually).toEqual(['ok-a', 'ok-b'])
})

it('pops the validation error scope if encodeRealizeBatch throws synchronously (REVIEW-6 MF1)', async () => {
  const pushErrorScope = vi.fn()
  const popErrorScope = vi.fn(async () => null)
  const fullDevice = {
    createBuffer: () => ({ destroy() {} }),
    createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}) }),
    createBindGroup: () => {
      throw new TypeError('malformed bind group')
    },
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
      finish: () => 'cmd',
    }),
    queue: {
      writeBuffer() {},
      submit() {},
      onSubmittedWorkDone: async () => {},
    },
    pushErrorScope,
    popErrorScope,
  } as unknown as GPUDevice
  const ops: RealizeOp[] = [
    {
      kind: 'render',
      pipeline: { getBindGroupLayout: () => ({}) } as unknown as GPURenderPipeline,
      label: 'throws-op',
      vertices: 3,
      entries: scratch => [{ binding: 0, resource: { buffer: scratch.uniform } }],
    },
  ]
  await expect(realizePipelines(fullDevice, ops)).rejects.toThrow('malformed bind group')
  expect(pushErrorScope).toHaveBeenCalledWith('validation')
  expect(popErrorScope).toHaveBeenCalledTimes(1)
})

it('Passes constructed before menu prewarm reuses the prewarmed mips compute pipeline lazily', async () => {
  const syncCompute = vi.fn(() => ({ getBindGroupLayout: () => ({}) }))
  const asyncCompute = vi.fn(async () => ({ getBindGroupLayout: () => ({}) }))
  const gpu = {
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createComputePipeline: syncCompute,
    createComputePipelineAsync: asyncCompute,
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    pushErrorScope: () => {},
    popErrorScope: async () => null,
  } as unknown as GPUDevice

  // Chrome raster constructs Passes during init before menu prewarm populates deviceMips.
  const passes = new Passes(gpu)
  await prewarmKernels(gpu, ['menu'])
  expect(asyncCompute).toHaveBeenCalledTimes(1)

  const fakeTexture = { createView: () => ({}) } as unknown as GPUTexture
  const fakeEncoder = {
    beginRenderPass: () => ({
      setPipeline() {},
      setBindGroup() {},
      setViewport() {},
      setScissorRect() {},
      draw() {},
      end() {},
    }),
    beginComputePass: () => ({
      setPipeline() {},
      setBindGroup() {},
      dispatchWorkgroups() {},
      end() {},
    }),
  } as unknown as GPUCommandEncoder
  passes.pyramid(
    fakeEncoder,
    { texture: fakeTexture, width: 16, height: 16, levels: 1 },
    { texture: fakeTexture, width: 16, height: 16, levels: 3 },
  )
  expect(syncCompute).not.toHaveBeenCalled()
})

it('prewarmScrollEdges compiles only the requested uncached edge pipelines', async () => {
  const ok = device(false)
  await prewarmScrollEdges(ok.gpu, ['blur', 'blurComposite'])
  expect(ok.counts.pipelines).toEqual(['scroll-edge-blur', 'scroll-edge-blur-composite'])
  // Calling again for all edges compiles only the remaining composite pipeline.
  await prewarmScrollEdges(ok.gpu)
  expect(ok.counts.pipelines).toEqual([
    'scroll-edge-blur',
    'scroll-edge-blur-composite',
    'scroll-edge-composite',
  ])
})

it('prewarmRasterPipelines and prewarmAreaMips populate the device caches asynchronously', async () => {
  const ok = device(false)
  await prewarmRasterPipelines(ok.gpu, 'rgba8unorm')
  await prewarmAreaMips(ok.gpu)
  // composite + backdrop-overlay share one shader module; present uses a second.
  expect(ok.counts.pipelines).toEqual(['composite', 'backdrop-overlay', 'present'])
  expect(ok.counts.computePipelines).toEqual(['area-mips'])
  expect(ok.counts.shaderModules).toBe(3)
  // Subsequent synchronous lookup returns the prewarmed pipelines without creating new ones.
  const cached = rasterPipelines(ok.gpu, 'rgba8unorm')
  expect(cached.composite).toBeDefined()
  expect(ok.counts.shaderModules).toBe(3)
})

it('covers every passes.kernel() and kernelDraw() call site across glass/src/webgpu (REVIEW-5 S5, REVIEW-6 SF4)', () => {
  // Lightweight balanced-paren scanner (avoids pulling the full TypeScript compiler API into kit
  // tests) over every non-test source file in glass/src/webgpu. Verifies that (1) every drawn
  // kernel name is in ALL_EXACT_KERNELS and (2) every drawn (name, blend, rounded) tuple is
  // present in kernelVariants(name), failing loudly on dynamic names or rounded flags.
  const glassWebgpuDir = fileURLToPath(new URL('../../../../glass/src/webgpu/', import.meta.url))
  const collectTsFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) return collectTsFiles(full)
      if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) return [full]
      return []
    })
  const files = collectTsFiles(glassWebgpuDir)
  const expectedVariants = new Map<string, Set<string>>()
  for (const name of ALL_EXACT_KERNELS) {
    expectedVariants.set(
      name,
      new Set(kernelVariants(name).map(v => `${v.blend}:${v.rounded}`)),
    )
  }

  const callRe = /\b(passes\.kernel|passes\.kernelDraw)\s*\(/g
  const observed: { name: string; blend: boolean[]; rounded: boolean; site: string }[] = []
  let directDrawSites = 0
  for (const file of files) {
    // `passes.ts` defines kernel()/kernelDraw() and delegates generically from kernel() -> kernelDraw().
    if (file.endsWith('/passes.ts')) continue
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(callRe)) {
      const callee = match[1]!
      let depth = 1
      let i = match.index! + match[0].length
      const start = i
      while (i < source.length && depth > 0) {
        if (source[i] === '(') depth++
        else if (source[i] === ')') depth--
        i++
      }
      const body = source.slice(start, i - 1)
      const args: string[] = []
      let cur = ''
      let paren = 0
      let brace = 0
      let bracket = 0
      for (const ch of body) {
        if (ch === '(') paren++
        else if (ch === ')') paren--
        else if (ch === '{') brace++
        else if (ch === '}') brace--
        else if (ch === '[') bracket++
        else if (ch === ']') bracket--
        if (ch === ',' && paren === 0 && brace === 0 && bracket === 0) {
          args.push(cur.trim())
          cur = ''
        } else {
          cur += ch
        }
      }
      if (cur.trim()) args.push(cur.trim())
      const isDirect = callee === 'passes.kernelDraw'
      if (isDirect) directDrawSites++
      const nameArg = (isDirect ? args[0] : args[1]) ?? ''
      const blendArg = isDirect ? args[3] : args[5]
      const roundedArg = isDirect ? args[4] : args[7]
      const literal = /^'([a-zA-Z]+)'$/.exec(nameArg)
      // `diffusion` in rasterMaterial.ts:217 is `presentation ? 'presentationDiffusion' : 'sheetDiffusion'`.
      const names = literal
        ? [literal[1]!]
        : nameArg === 'diffusion'
          ? ['sheetDiffusion', 'presentationDiffusion']
          : []
      expect(names.length, `Unrecognized ${callee} name arg in ${file}: ${nameArg}`).toBeGreaterThan(
        0,
      )
      const blends =
        blendArg === 'true'
          ? [true]
          : blendArg === 'false' || blendArg === undefined
            ? [false]
            : [false, true]
      expect(
        roundedArg === undefined || roundedArg === 'true' || roundedArg === 'false',
        `Dynamic rounded arg in ${callee} (${file}): ${roundedArg}`,
      ).toBe(true)
      const rounded = roundedArg === 'true'
      for (const name of names) observed.push({ name, blend: blends, rounded, site: `${file}:${callee}` })
    }
  }

  expect(directDrawSites).toBeGreaterThanOrEqual(3)
  expect(observed.length).toBeGreaterThanOrEqual(23)
  for (const call of observed) {
    const variants = expectedVariants.get(call.name)
    expect(variants, `Kernel "${call.name}" missing from ALL_EXACT_KERNELS (${call.site})`).toBeDefined()
    for (const blend of call.blend) {
      expect(
        variants!.has(`${blend}:${call.rounded}`),
        `Drawn variant (${call.name}, blend=${blend}, rounded=${call.rounded}) missing from kernelVariants (${call.site})`,
      ).toBe(true)
    }
  }
})
