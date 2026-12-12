import { expect, it, vi } from 'vitest'
import { Backdrop } from '../../../../glass/dist/webgpu/backdrop.js'
import { encodeScrollEdges, prewarmScrollEdges } from '../../../../glass/dist/webgpu/edgePass.js'
import { Passes } from '../../../../glass/dist/webgpu/passes.js'
import { shaders } from '../../../../glass/dist/webgpu/shaders.js'
import { WebGPURaster } from '../../../../glass/dist/webgpu/raster.js'
import { setResultPathForced } from '../../../../glass/dist/webgpu/passLedger.js'
import type { Target } from '../../../../glass/dist/webgpu/passes.js'
import type { ScrollEdge } from '../../../../glass/dist/webgpu/scrollEdge.js'
import { surfaceViewport } from './productionViewport.ts'

// A bar surface's material draws straight into its canvas when the result texture would only hold
// a texel-for-texel copy of it: one pass instead of the material, the copy into the result and the
// canvas present. Anything that reads or draws into the result keeps the result.

type Recorded = { pass: number; name: string; rounded?: boolean; label?: string }

// WebGPU's constant namespaces, which Node does not define.
Object.assign(globalThis, {
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  GPUBufferUsage: { COPY_DST: 8, UNIFORM: 64 },
})
const shaderModule = () => ({ getCompilationInfo: () => Promise.resolve({ messages: [] }) })

const target = (width: number, height: number) =>
  ({ texture: { createView: () => ({}) }, width, height, levels: 1 }) as unknown as Target

/** A raster on its own canvas (or a layer canvas) with recording passes; the backdrop capture
 * (composite and blur pyramid) is stubbed, so the recorded passes are what follows it. */
function surface(spec: Record<string, unknown>, layer: [number, number], sample: [number, number]) {
  const recorded: Recorded[] = []
  let pass = 0
  const passes = {
    sampler: {},
    draws: 0,
    uniform: () => ({}),
    submitted: vi.fn(),
    kernel: (_e: unknown, name: string) => recorded.push({ pass: ++pass, name }),
    copy: () => recorded.push({ pass: ++pass, name: 'copy' }),
    kernelDraw: (name: string, ...args: unknown[]) => ({
      name,
      rounded: !!args[3],
      pipeline: { name },
      vertices: 6,
    }),
    copyDraw: () => ({ name: 'copy', pipeline: { name: 'copy' }, vertices: 3 }),
    drawPass: (_e: unknown, _o: unknown, _l: boolean, draws: Recorded[], label: string) => {
      pass++
      for (const draw of draws) recorded.push({ ...draw, pass, label })
    },
    clear: () => recorded.push({ pass: ++pass, name: 'clear' }),
  }
  const resolution = 3
  const [width, height] = [layer[0] * resolution, layer[1] * resolution]
  const canvas = { width, height }
  // Sample-sized targets, each its own texture.
  const full = () => target(sample[0] * resolution, sample[1] * resolution)
  const source = full()
  const quarter = target(sample[0] * resolution * 0.25, sample[1] * resolution * 0.25)
  const local = sample[0] * sample[1] * 2 < layer[0] * layer[1]
  const pyramid = target(sample[0] * resolution * 0.5, sample[1] * resolution * 0.5)
  const published = vi.fn()
  // What each target last held (FrameGraph keys).
  const held = new Map<unknown, string>()
  const graph = {
    overlayReading: false,
    matches: (texture: Target, key: string) => held.get(texture) === key,
    mark: (texture: Target, key: string) => held.set(texture, key),
    publish: published,
    unpublish: vi.fn(),
    publishedResult: () => undefined,
    publishedReadWithin: () => graph.overlayReading,
  }
  const raster = new WebGPURaster()
  Object.assign(raster, {
    canvas,
    context: {
      canvas,
      getCurrentTexture: () => ({ width, height, createView: () => ({}) }),
    },
    owner: { subscribe: () => () => {} },
    device: {
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({ finish: () => ({}) }),
      queue: { submit: vi.fn(), writeBuffer: vi.fn() },
      pushErrorScope: vi.fn(),
      popErrorScope: () => Promise.resolve(null),
    },
    passes,
    graph,
    presentPipeline: { getBindGroupLayout: () => ({}) },
    compositePipeline: { getBindGroupLayout: () => ({}) },
    // The capture marks what its source and pyramid hold, as the real one does.
    encodeCapture: () => {
      Reflect.set(raster, 'captureKey', 'capture')
      graph.mark(source, 'capture')
      graph.mark(pyramid, 'capture')
    },
    // Presents into the result and onto the canvas, by name.
    custom: (...args: unknown[]) =>
      recorded.push({ pass: ++pass, name: (args[8] as string) ?? 'present' }),
    targets: {
      front: full(),
      rear: full(),
      source,
      composed: full(),
      material: full(),
      tinted: full(),
      pyramid,
      horizontal: quarter,
      vertical: quarter,
      clearHorizontal: full(),
      clearVertical: full(),
      glyphs: full(),
      result: local
        ? target(sample[0] * resolution + 1, sample[1] * resolution + 1)
        : target(width, height),
    },
    setup: { width: layer[0], height: layer[1], resolution, appearance: 'light', spec },
  })
  Reflect.set(raster, 'localResult', local)
  const names = () => recorded.map(entry => entry.label ?? entry.name)
  return { raster, recorded, names, graph, published }
}

/** A 44 pt glass button in its 84 pt sample rectangle (20 pt inset) on its own region canvas. */
function button(overrides: Record<string, unknown> = {}) {
  return surface(
    {
      id: 'region:button',
      materialProfile: 'chrome',
      frameX: 20,
      frameY: 20,
      sampleWidth: 84,
      sampleHeight: 84,
      sampleInsetX: 20,
      sampleInsetY: 20,
      shape: {
        first: { centerX: 22, centerY: 22, halfWidth: 22, halfHeight: 22, radius: 22 },
        blendRadius: 0,
      },
      ...overrides,
    },
    [84, 84],
    [84, 84],
  )
}

it('a resting glass button draws its material straight into its canvas, in one pass', () => {
  const { raster, recorded, names, published } = button()
  raster.draw(0)
  // No bar pass into the material target, no copy into the result, no canvas present.
  expect(names()).toEqual(['canvas-material'])
  expect(recorded[0]).toMatchObject({ name: 'bar', rounded: true })
  // Nothing to share with a lift overlay: no result was written.
  expect(published).not.toHaveBeenCalled()
})

it('a tinted button draws its tint in the same pass', () => {
  const { raster, names } = button({ tint: [1, 1, 1, 0.2] })
  raster.draw(0)
  expect(names()).toEqual(['canvas-material'])
})

it('a faded button still draws its material straight into its canvas in one pass', () => {
  const { raster, names } = button({ opacity: 0.5 })
  raster.draw(0)
  expect(names()).toEqual(['canvas-material'])
})

it('a button keeps its result where something reads it or the copies would resample', () => {
  const cases: [string, Record<string, unknown>, (s: ReturnType<typeof button>) => void][] = [
    ['with a lift overlay reading its result', {}, s => (s.graph.overlayReading = true)],
    [
      'pressed (lifted)',
      {},
      s =>
        Reflect.set(s.raster, 'setup', {
          ...Reflect.get(s.raster, 'setup'),
          lift: { amount: 1, source: 'transmissive' },
        }),
    ],
  ]
  for (const [, overrides, arrange] of cases) {
    const state = button(overrides)
    arrange(state)
    state.raster.draw(0)
    expect(state.names()).not.toContain('canvas-material')
    expect(state.names()).toContain('present-canvas')
  }
})

it('a button at a sub-pixel position still draws its material straight into its canvas', () => {
  // Exact kernels evaluate at float pixel frames, so sub-pixel positions draw directly in one
  // pass instead of writing and resampling the material target.
  const { raster, names } = button({ frameX: 20.2 })
  raster.draw(0)
  expect(names()).toEqual(['canvas-material'])
})

it('a lift overlay reading the result gets it published again', () => {
  const state = button()
  state.graph.overlayReading = true
  state.raster.draw(0)
  expect(state.names().slice(0, 1)).toEqual(['bar'])
  expect(state.published).toHaveBeenCalled()
})

/** The tab bar: a 360 × 62 pt capsule with its resting selection pill, on the chrome layer. */
const tabBarSpec = {
  id: 'dock',
  materialProfile: 'chrome',
  frameX: 79,
  frameY: 600,
  sampleWidth: 488,
  sampleHeight: 318,
  sampleInsetX: 64,
  sampleInsetY: 128,
  shape: {
    first: { centerX: 180, centerY: 31, halfWidth: 180, halfHeight: 31, radius: 31 },
    blendRadius: 0,
  },
  tabSelection: {
    capsule: { centerX: 60, centerY: 31, halfWidth: 54, halfHeight: 27, radius: 27 },
    materialMix: 1,
    lensMix: 0,
  },
}

function tabBar() {
  return surface(tabBarSpec, [390, 844], [488, 318])
}

it('the resting tab bar draws its material and blurred pill straight into its layer canvas pass', () => {
  const { raster, recorded, names } = tabBar()
  const canvasDraws: string[] = []
  const encoder = {
    beginRenderPass: () => ({
      setScissorRect: vi.fn(),
      setPipeline: (draw: { name: string }) => canvasDraws.push(draw.name),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }),
  } as unknown as GPUCommandEncoder
  Reflect.get(raster, 'encodeResult').call(raster, encoder, 0)
  WebGPURaster.presentLayer(encoder, [raster])
  expect(canvasDraws).toEqual(['bar', 'pill'])
  // The pill's blurred scratch is still prepared (composed + 2x quarter-res gaussian) so resting
  // and pressed pills render identically with zero jump at press start/release.
  expect(names()).toEqual(['composed', 'composed', 'gaussian', 'gaussian'])
  expect(recorded.filter(r => r.label === 'composed')).toHaveLength(2)
  const direct = Reflect.get(raster, 'directMaterial') as {
    pill?: unknown
  }
  expect(direct.pill).toBeDefined()
})

it('a scroll edge is a horizontal blur and a vertical blur with the treatment: two passes', () => {
  const device = {
    createShaderModule: shaderModule,
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    pushErrorScope: vi.fn(),
    popErrorScope: () => Promise.resolve(null),
  } as unknown as GPUDevice
  let passes = 0
  const encoder = {
    beginRenderPass: () => {
      passes++
      return { setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() }
    },
    copyTextureToTexture: vi.fn(),
  } as unknown as GPUCommandEncoder
  const edge = {
    rect: [0, 0, 390, 100],
    sigma: 1.5,
    solid: 40,
    strength: 1,
    tint: [0, 0, 0, 0],
  } as unknown as ScrollEdge
  encodeScrollEdges(
    encoder,
    device,
    () => ({ buffer: {} as GPUBuffer, offset: 0, size: 256 }),
    {} as GPUSampler,
    target(252, 252),
    [target(252, 252), target(252, 252)],
    [0, 0, 84, 84],
    3,
    [edge],
  )
  expect(passes).toBe(2)
})

it("the bar kernel's exact variant takes its coordinates and derivative from the target pixel", () => {
  const modules: string[] = []
  const written: Float32Array[] = []
  const device = {
    createShaderModule: ({ code }: { code: string }) => (modules.push(code), shaderModule()),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createBuffer: () => ({ destroy() {} }),
    pushErrorScope: vi.fn(),
    popErrorScope: () => Promise.resolve(null),
  } as unknown as GPUDevice
  const passes = new Passes(device)
  const uniform = passes.uniform.bind(passes)
  passes.uniform = (values: Float32Array<ArrayBuffer>) => (written.push(values), uniform(values))
  const given: Record<string, number[]> = {
    __roundedTint: [0.1, 0.2, 0.3, 0.4],
    __pixelFrame: [237, 12, 252, 252],
    __quadOrigin: [237, 12],
  }
  const values = new Proxy({} as Record<string, number[]>, {
    get: (_, key) =>
      given[key as string] ?? (String(key).startsWith('__') ? undefined : [0, 0, 0, 0]),
  })
  const textures = { uTexture: target(4, 4) }
  passes.kernelDraw('bar', values, textures, true, true, [1170, 633])
  const fragment = modules.find(code => code.includes('fn kernelMain'))!
  // The derivative is the explicit quad difference; the one fwidth left is in a function nothing
  // calls.
  expect(fragment).toContain('quadWidth(_e289)')
  expect(fragment.split('fwidth(')).toHaveLength(2)
  expect(fragment.split('materialLobe(')).toHaveLength(2)
  expect(fragment).toContain('fn main(@builtin(position) position: vec4<f32>)')
  expect(fragment).toContain('round(saturate(colour) * 255.0) / 255.0')
  // Bar uniforms, the three vertex slots, then pixel frame, quad origin and tint.
  const exactStart = shaders.bar.uniforms.length + 3
  const slot = (index: number) => [...written[0].subarray(index * 4, index * 4 + 4)]
  try {
    expect(slot(exactStart)).toEqual([237, 12, 252, 252])
    expect(slot(exactStart + 1).slice(0, 2)).toEqual([237, 12])
    expect(slot(exactStart + 2).map(v => +v.toFixed(2))).toEqual([0.1, 0.2, 0.3, 0.4])
    // Single-region bar specialization omits morph-optics private globals and stack array;
    // multi-member morph fields select the `:morph` pipeline variant that retains them.
    expect(fragment).not.toContain('var<private> effControl')
    expect(fragment).not.toContain('fn initMorphOptics(')
    const singleDraw = passes.kernelDraw('bar', values, textures, true, true, [1170, 633])
    given.uMorphParams = [2, 24, 0, 0]
    const morphDraw = passes.kernelDraw('bar', values, textures, true, true, [1170, 633])
    expect(morphDraw.pipeline).not.toBe(singleDraw.pipeline)
    const morphFragment = modules.find(code => code.includes('fn initMorphOptics('))
    expect(morphFragment).toBeDefined()
    expect(morphFragment).toContain('var<private> effControlBlur: vec4<f32>;')
    given.uMorphParams = undefined as unknown as number[]
    // Without a given pixel frame, a draw covers its whole target from pixel (0, 0).
    given.__pixelFrame = undefined as unknown as number[]
    given.__quadOrigin = undefined as unknown as number[]
    passes.kernelDraw('bar', values, textures, false, true, [252, 252])
    expect([...written[3].subarray(exactStart * 4, (exactStart + 2) * 4)]).toEqual([
      0, 0, 252, 252, 0, 0, 0, 0,
    ])
  } finally {
    passes.destroy()
  }
})

it("a direct draw keeps each kernel's result-path frame and quad pairing, moved onto the canvas", () => {
  const { raster } = tabBar()
  const draws: Record<string, unknown>[] = []
  Reflect.set(raster, 'passes', {
    ...Reflect.get(raster, 'passes'),
    kernelDraw: (name: string, values: Record<string, unknown>) => {
      draws.push({ name, frame: values.__pixelFrame, quad: values.__quadOrigin })
      return { pipeline: {}, group: {}, vertices: 6 }
    },
  })
  const encoder = {
    beginRenderPass: () => ({
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }),
  } as unknown as GPUCommandEncoder
  Reflect.get(raster, 'encodeResult').call(raster, encoder, 0)
  const direct = Reflect.get(raster, 'directMaterial')
  const shift: [number, number] = [7, 3]
  Reflect.get(raster, 'directDraws').call(raster, direct, shift, [1170, 2532], undefined)
  const [bar, pill] = draws.slice(-2)
  const frame = direct.frame as number[]
  // The bar kernel drew into the material target, whose pixel (0, 0) is its frame's origin;
  // the pill drew into the result texture, whose pixel (0, 0) is moved by `shift`.
  expect(bar.frame).toEqual([frame[0] + 7, frame[1] + 3, frame[2], frame[3]])
  expect(bar.quad).toEqual([frame[0] + 7, frame[1] + 3])
  expect(pill.quad).toEqual([7, 3])
})

it('the diagnostics switch sends every surface down the result path', () => {
  setResultPathForced(true)
  try {
    const { raster, names } = button()
    raster.draw(0)
    expect(names()).toEqual(['bar', 'present', 'present-canvas'])
  } finally {
    setResultPathForced(false)
  }
})

it("a region's material and its lift overlay share the inputs a direct material reads", () => {
  // The overlay reuses the surface's capture and composed scratch while it is lifted; other
  // surfaces of the same size do not share them.
  const keys = (id: string) => {
    const leased: Record<string, string | undefined> = {}
    const raster = new WebGPURaster()
    const image = { width: 10, height: 10 }
    Object.assign(raster, {
      graph: {
        target: (role: string, width: number, height: number, _mip: boolean, key?: string) => {
          leased[role] = key
          return { value: target(width, height), release() {} }
        },
      },
      bitmaps: { front: image, rear: image, glyphs: image },
      imageLeases: [{ key: 'front' }, { key: 'rear' }, { key: 'glyphs' }],
      setup: {
        width: 390,
        height: 844,
        resolution: 3,
        spec: { ...tabBarSpec, id },
      },
    })
    Reflect.get(raster, 'allocateScoped').call(raster)
    return leased
  }
  const material = keys('dock')
  const overlay = keys('dock')
  const other = keys('region:other')
  for (const role of ['source', 'pyramid', 'composed', 'vertical']) {
    expect(material[role]).toBeDefined()
    expect(overlay[role]).toBe(material[role])
    expect(other[role]).not.toBe(material[role])
  }
  // Results stay each raster's own.
  expect(overlay.result).not.toBe(material.result)
})

it('the scroll-edge pipelines compile before the first scroll edge needs them', async () => {
  const createRenderPipeline = vi.fn(() => ({ getBindGroupLayout: () => ({}) }))
  const device = {
    createShaderModule: shaderModule,
    createRenderPipeline,
    createRenderPipelineAsync: () => Promise.resolve({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    pushErrorScope: vi.fn(),
    popErrorScope: () => Promise.resolve(null),
  } as unknown as GPUDevice
  await prewarmScrollEdges(device)
  const encoder = {
    beginRenderPass: () => ({
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }),
    copyTextureToTexture: vi.fn(),
  } as unknown as GPUCommandEncoder
  encodeScrollEdges(
    encoder,
    device,
    () => ({ buffer: {} as GPUBuffer, offset: 0, size: 256 }),
    {} as GPUSampler,
    target(252, 252),
    [target(252, 252), target(252, 252)],
    [0, 0, 84, 84],
    3,
    [{ rect: [0, 0, 390, 100], sigma: 1.5, solid: 40, strength: 1, tint: [0, 0, 0, 0] } as never],
  )
  // No pipeline is compiled in the frame of the first edge.
  expect(createRenderPipeline).not.toHaveBeenCalled()
})

it('builds the blur pyramid for clear treatment sheets while skipping it for plain clear glass', () => {
  const runCapture = (specOverrides: Record<string, unknown>) => {
    const state = surface(
      {
        id: 'region:test',
        materialProfile: 'chrome',
        variant: 'clear',
        frameX: 20,
        frameY: 20,
        sampleWidth: 84,
        sampleHeight: 84,
        sampleInsetX: 20,
        sampleInsetY: 20,
        shape: {
          first: { centerX: 22, centerY: 22, halfWidth: 22, halfHeight: 22, radius: 22 },
          blendRadius: 0,
        },
        ...specOverrides,
      },
      [84, 84],
      [84, 84],
    )
    // Restore the real encodeCapture on this raster instance so we test its pyramid branch.
    delete (state.raster as unknown as Record<string, unknown>).encodeCapture
    const pyramidCalls: unknown[][] = []
    const device = {
      createShaderModule: shaderModule,
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBindGroup: () => ({}),
      pushErrorScope: vi.fn(),
      popErrorScope: () => Promise.resolve(null),
      queue: { submit: vi.fn(), writeBuffer: vi.fn() },
    }
    const pyramid = {
      texture: {
        createView: () => ({}),
      },
      width: 128,
      height: 128,
      levels: 3,
    } as unknown as Target
    Object.assign(state.raster, {
      device,
      bitmaps: { front: { width: 10, height: 10 }, rear: { width: 10, height: 10 } },
      imageLeases: [{ key: 'front' }, { key: 'rear' }],
      targets: { ...Reflect.get(state.raster, 'targets'), pyramid },
      passes: {
        ...Reflect.get(state.raster, 'passes'),
        pyramid: (...args: unknown[]) => pyramidCalls.push(args),
        uniform: () => ({ buffer: {} as GPUBuffer, offset: 0, size: 256 }),
      },
    })
    const encoder = {
      beginRenderPass: () => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
        end: vi.fn(),
      }),
      beginComputePass: () => ({
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        dispatchWorkgroups: vi.fn(),
        end: vi.fn(),
      }),
    } as unknown as GPUCommandEncoder
    const setup = Reflect.get(state.raster, 'setup')
    const layout = {
      spec: setup.spec,
      appearance: 'light',
      resolution: 3,
      width: 84,
      height: 84,
      sampleWidth: 84,
      sampleHeight: 84,
      local: false,
    }
    Reflect.get(state.raster, 'encodeCapture').call(
      state.raster,
      {
        encoder,
        x: 0,
        layout,
        backdrop: { installed: false, under: () => [], edgesUnder: () => [] },
        backdropRect: [0, 0, 84, 84],
        backdropKey: 'k',
        background: [1, 1, 1, 1],
      },
      0.5,
    )
    return {
      pyramidMarked: state.graph.matches(pyramid, Reflect.get(state.raster, 'captureKey')),
      pyramidCount: pyramidCalls.length,
    }
  }

  // Translucent-detent sheet (clear + treatment 'sheet') MUST build targets.pyramid.
  const sheet = runCapture({ treatment: 'sheet' })
  expect(sheet.pyramidMarked).toBe(true)
  expect(sheet.pyramidCount).toBe(1)

  // Plain clear glass without a treatment skips pyramid generation.
  const plainClear = runCapture({})
  expect(plainClear.pyramidMarked).toBe(false)
  expect(plainClear.pyramidCount).toBe(0)
})

it('uses directStaticPlane only for full non-edge planes and refuses banded bar planes and clear tab bars', () => {
  const makePlane = (rows?: readonly { top: number; bottom: number }[]) => ({
    layer: {
      id: 'content',
      owner: 'main',
      key: 'plane-key',
      resolution: 3,
      origin: { x: 0, y: 0 },
      scroll: { x: 0, y: 0 },
      width: 390,
      height: 844,
      clip: [0, 0, 390, 844] as readonly [number, number, number, number],
      fill: [1, 1, 1, 1] as readonly number[],
      rows,
    },
  })
  const makeFrame = (
    raster: WebGPURaster,
    plane: ReturnType<typeof makePlane>,
    edges: unknown[] = [],
  ) => {
    const setup = Reflect.get(raster, 'setup')
    return {
      encoder: {} as GPUCommandEncoder,
      x: 0,
      layout: {
        spec: setup.spec,
        appearance: 'light',
        resolution: 3,
        width: setup.width,
        height: setup.height,
        sampleWidth: setup.spec.sampleWidth,
        sampleHeight: setup.spec.sampleHeight,
        local: false,
      },
      backdrop: {
        installed: true,
        edgesUnder: () => edges,
        under: () => [{ plane, clip: [0, 0, 390, 844] }],
      },
      backdropRect: [
        setup.spec.frameX - setup.spec.sampleInsetX,
        setup.spec.frameY - setup.spec.sampleInsetY,
        setup.spec.sampleWidth,
        setup.spec.sampleHeight,
      ],
      sampleRect: [
        (setup.spec.frameX - setup.spec.sampleInsetX) * 3,
        (setup.spec.frameY - setup.spec.sampleInsetY) * 3,
        setup.spec.sampleWidth * 3,
        setup.spec.sampleHeight * 3,
      ],
      backdropKey: 'plane-key',
      background: [1, 1, 1, 1],
    }
  }

  // A resting bar over a full static plane with no scroll edge qualifies for directStaticPlane.
  const fullBar = button({ frameX: 100, frameY: 200 })
  expect(
    Reflect.get(fullBar.raster, 'directStaticPlane').call(
      fullBar.raster,
      makeFrame(fullBar.raster, makePlane()),
      'bar',
    ),
  ).toBeDefined()

  // A partially banded plane (gaps outside captured bands) is rejected for bar coarse mips.
  expect(
    Reflect.get(fullBar.raster, 'directStaticPlane').call(
      fullBar.raster,
      makeFrame(fullBar.raster, makePlane([{ top: 0, bottom: 320 }])),
      'bar',
    ),
  ).toBeUndefined()

  // An overlapping scroll edge forces the capture path so the edge composites into the backdrop.
  expect(
    Reflect.get(fullBar.raster, 'directStaticPlane').call(
      fullBar.raster,
      makeFrame(fullBar.raster, makePlane(), [
        { rect: [0, 0, 390, 120], solid: 118, sigma: 2, tint: [1, 1, 1, 0.5], strength: 1 },
      ]),
      'bar',
    ),
  ).toBeUndefined()

  // A clear-variant tab bar still runs encodeCapture so encodeTabSelection reads fresh source.
  const clearDock = surface({ ...tabBarSpec, variant: 'clear' }, [390, 844], [488, 318])
  const captureSpy = vi.fn()
  Reflect.set(clearDock.raster, 'encodeCapture', captureSpy)
  const frame = makeFrame(clearDock.raster, makePlane())
  frame.encoder = {
    beginRenderPass: () => ({
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }),
  } as unknown as GPUCommandEncoder
  ;(frame.backdrop as unknown as Record<string, unknown>).texture = vi.fn(() =>
    target(390 * 3, 844 * 3),
  )
  Reflect.get(clearDock.raster, 'encodeVisibleResult').call(
    clearDock.raster,
    frame,
    'material',
    'res',
  )
  expect(captureSpy).toHaveBeenCalledTimes(1)
})

it('caches Backdrop.areaPyramid once per plane capture key across repeated frames', () => {
  const held = new Map<unknown, string>()
  let createdPyramids = 0
  const graph = {
    retain: (key: string) => ({ value: { width: 120, height: 120, key }, release: vi.fn() }),
    target: (role: string, width: number, height: number) => {
      if (role === 'plane-pyramid') createdPyramids++
      return {
        value: {
          texture: { createView: () => ({}) },
          width,
          height,
          levels: 3,
        } as unknown as Target,
        release: vi.fn(),
      }
    },
    upload: vi.fn(),
    matches: (t: Target, key: string) => held.get(t) === key,
    mark: (t: Target, key: string) => held.set(t, key),
  }
  const backdrop = Backdrop.for({ subscribe: () => () => {} } as never)
  Reflect.set(backdrop, 'graph', graph)
  backdrop.setLayers([
    {
      id: 'content',
      owner: 'main',
      key: 'plane-v1',
      resolution: 3,
      origin: { x: 0, y: 0 },
      scroll: { x: 0, y: 0 },
      width: 40,
      height: 40,
      clip: [0, 0, 40, 40],
      fill: [1, 1, 1, 1],
    },
  ])
  const plane = backdrop.under([0, 0, 40, 40], undefined, false)[0]!.plane
  const copy = vi.fn()
  const passes = {
    copy,
    uniform: () => ({ buffer: {} as GPUBuffer, offset: 0, size: 256 }),
  }
  const device = {
    createShaderModule: shaderModule,
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    pushErrorScope: vi.fn(),
    popErrorScope: () => Promise.resolve(null),
  } as unknown as GPUDevice
  const encoder = {
    beginRenderPass: () => ({
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }),
    beginComputePass: () => ({
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      dispatchWorkgroups: vi.fn(),
      end: vi.fn(),
    }),
  } as unknown as GPUCommandEncoder

  const first = backdrop.areaPyramid(plane, encoder, passes as never, device)
  const second = backdrop.areaPyramid(plane, encoder, passes as never, device)
  expect(createdPyramids).toBe(1)
  expect(copy).toHaveBeenCalledTimes(1)
  expect(second.pyramid).toBe(first.pyramid)
})

it('caps resting chrome canvas headroom to 44 pt while preserving full sampleInsetY on chrome-lift', () => {
  const spec = {
    id: 'dock',
    frameX: 21,
    frameY: 750,
    sampleWidth: 476,
    sampleHeight: 318,
    sampleInsetX: 64,
    sampleInsetY: 128,
  } as never
  const geometry = { width: 390, height: 844 } as never
  expect(surfaceViewport(spec, geometry, false)).toEqual([0, 706, 390, 138])
  expect(surfaceViewport(spec, geometry, true)).toEqual([0, 622, 390, 222])
})

it("a minimized tab bar's direct draw puts one bar kernel draw per part inside its scissor", () => {
  // The selected tab's and search's circles at both ends of the bar, the accessory between them.
  const circle = (centerX: number) => ({
    centerX,
    centerY: 24,
    halfWidth: 24,
    halfHeight: 24,
    radius: 24,
  })
  const { raster } = surface(
    {
      ...tabBarSpec,
      tabSelection: undefined,
      shape: { first: circle(24), members: [circle(24), circle(312)], blendRadius: 11.5 },
    },
    [390, 844],
    [488, 318],
  )
  const scissors: number[][] = []
  const names: string[] = []
  const encoder = {
    beginRenderPass: () => ({
      setScissorRect: (...rect: number[]) => scissors.push(rect),
      setPipeline: (pipeline: { name: string }) => names.push(pipeline.name),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    }),
  } as unknown as GPUCommandEncoder
  Reflect.get(raster, 'encodeResult').call(raster, encoder, 0)
  const direct = Reflect.get(raster, 'directMaterial') as {
    scissor: number[]
    parts?: number[][]
  }
  expect(direct.parts).toHaveLength(2)
  for (const part of direct.parts!) {
    expect(part[0]).toBeGreaterThanOrEqual(direct.scissor[0])
    expect(part[1]).toBeGreaterThanOrEqual(direct.scissor[1])
    expect(part[0] + part[2]).toBeLessThanOrEqual(direct.scissor[0] + direct.scissor[2])
    expect(part[1] + part[3]).toBeLessThanOrEqual(direct.scissor[1] + direct.scissor[3])
  }
  const stats = Reflect.get(raster, 'stats') as {
    presentAttachmentPixels: number
    presentPixels: number
  }
  const before = { ...stats }
  WebGPURaster.presentLayer(encoder, [raster])
  expect(names).toEqual(['bar', 'bar'])
  // One attachment for the surface, and the pixels both scissors shade.
  expect(stats.presentAttachmentPixels - before.presentAttachmentPixels).toBe(390 * 3 * 844 * 3)
  expect(stats.presentPixels - before.presentPixels).toBe(
    scissors.reduce((sum, rect) => sum + rect[2] * rect[3], 0),
  )
  // Two scissors, side by side, neither reaching the other's start.
  const [a, b] = [...scissors].sort((p, q) => p[0] - q[0])
  expect(a[0] + a[2]).toBeLessThan(b[0])
})

// Keep the real capture and material paths. Replace only the GPU operations so each
// case observes the actual capture key, last vertical writer and submission receipt.
function sheetSurface() {
  const state = button({ treatment: 'sheet', variant: 'clear' })
  const { raster } = state
  Reflect.deleteProperty(raster, 'encodeCapture')
  const targets = Reflect.get(raster, 'targets')
  targets.presentationHorizontal = target(84, 84)
  targets.presentationVertical = target(84, 84)
  const passes = Reflect.get(raster, 'passes')
  passes.pyramid = vi.fn()
  const draws = vi.spyOn(passes, 'kernel')
  const images = [{ key: 'front' }, { key: 'rear' }]
  Object.assign(raster, { imageLeases: images })
  const draw = (spec = {}, setup = {}, x = 0) => {
    const current = Reflect.get(raster, 'setup')
    Reflect.set(raster, 'setup', {
      ...current,
      ...setup,
      spec: { ...current.spec, ...spec },
    })
    draws.mockClear()
    raster.draw(x)
    return draws.mock.calls.map(call => call[1])
  }
  return { ...state, targets, images, draws, draw }
}

it('reuses submitted sheet diffusion while reapplying the new opacity and corner shape', () => {
  const { draw, draws, targets } = sheetSurface()
  expect(draw()).toEqual(['sheetDiffusion', 'sheetDiffusion', 'presentation'])
  const vertical = targets.presentationVertical
  expect(draw({ sheetOpaqueMix: 0.75, radius: 17 })).toEqual(['presentation'])
  expect(draws.mock.calls[0]![3]).toMatchObject({ uSheetTreatment: 1.75 })
  expect(draws.mock.calls[0]![4]).toMatchObject({ uTexture: vertical })
})

it.each([
  ['sample width', { sampleWidth: 83.9 }],
  ['sample height', { sampleHeight: 83.9 }],
  ['fractional x', { frameX: 20.1 }],
  ['fractional y', { frameY: 20.1 }],
  ['horizontal inset', { sampleInsetX: 20.1 }],
  ['vertical inset', { sampleInsetY: 20.1 }],
  ['material profile', { materialProfile: 'searchField' }],
] as const)('recomputes sheet diffusion on changed %s', (_, spec) => {
  const { draw } = sheetSurface()
  draw()
  expect(draw(spec)).toContain('sheetDiffusion')
})

it.each([
  ['source width', { sourceWidth: 91 }],
  ['source origin', { sourceOrigin: { x: 1, y: 2 } }],
  ['appearance', { appearance: 'dark' }],
  ['resolution and LOD', { resolution: 2 }],
  ['layer width', { width: 85 }],
  ['navigation atlas', { navigationAtlas: 2 }],
] as const)('rejects a stale sheet when changing %s', (_, setup) => {
  const { draw } = sheetSurface()
  draw()
  expect(draw({ sheetOpaqueMix: 0.2 }, setup)).toContain('sheetDiffusion')
})

it.each([
  'front',
  'rear',
  'scroll',
  'navigation',
  'drag',
  'backdrop',
  'source',
  'pyramid',
  'vertical',
])('invalidates sheet diffusion after changing %s', input => {
  const { raster, graph, targets, images, draw } = sheetSurface()
  draw()
  if (input === 'front' || input === 'rear') images[input === 'front' ? 0 : 1]!.key += '2'
  if (input === 'scroll') Reflect.set(raster, 'scrollY', 1)
  if (input === 'navigation') Reflect.set(raster, 'navigation', { frontX: 1, rearX: -83 })
  if (input === 'backdrop') {
    const backdrop = Backdrop.for(Reflect.get(raster, 'owner'))
    Object.defineProperty(backdrop, 'installed', { value: true })
    backdrop.keyFor = () => 'different plane or edge'
    Reflect.set(raster, 'composeBackdrop', vi.fn())
  }
  if (input === 'source' || input === 'pyramid') graph.mark(targets[input], 'overwritten')
  if (input === 'vertical') targets.presentationVertical = target(84, 84)
  expect(draw({ sheetOpaqueMix: 0.5 }, {}, input === 'drag' ? 1 : 0)).toContain('sheetDiffusion')
})

it.each(['sheet', 'alert', 'confirmation', 'expandedSheet', 'contextMenu'])(
  'does not reuse vertical scratch overwritten by another %s',
  treatment => {
    const a = sheetSurface()
    const b = sheetSurface()
    b.targets.presentationVertical = a.targets.presentationVertical
    a.draw()
    b.draw({
      treatment,
      variant: 'regular',
      materialProfile: treatment === 'contextMenu' ? 'menu' : 'chrome',
    })
    expect(a.draw({ sheetOpaqueMix: 0.8 })).toContain('sheetDiffusion')
  },
)

it('never reuses a diffusion from an abandoned encoder', () => {
  const { raster, draw } = sheetSurface()
  raster.encodeResult({} as GPUCommandEncoder, 0)
  expect(draw({ sheetOpaqueMix: 0.5 })).toContain('sheetDiffusion')
})

it.each([0, 0.5, 1])('keeps menu draw coordinates and inputs at recipe mix %s', recipeMix => {
  function render(forced: boolean) {
    const state = button({
      materialProfile: 'menu',
      variant: 'regular',
      recipeMix,
      frameX: 20.125,
      frameY: 19.875,
      sampleWidth: 83,
      sampleHeight: 81,
    })
    const { raster } = state
    const targets = Reflect.get(raster, 'targets')
    targets.pyramid = target(63, 61)
    targets.material = target(253, 245)
    targets.result = target(253, 245)
    Reflect.set(raster, 'localResult', true)
    const kernel = vi.spyOn(Reflect.get(raster, 'passes'), 'kernel')
    setResultPathForced(forced)
    try {
      raster.draw(0)
      const [, name, output, values, inputs, blend, scissor] = kernel.mock.calls[0]!
      expect(output).toBe(forced ? targets.material : targets.result)
      expect(inputs).toMatchObject({ uTexture: targets.pyramid })
      expect(state.names()).toEqual(
        forced ? ['menu', 'copy', 'present-canvas'] : ['menu', 'present-canvas'],
      )
      return { name, values, blend, scissor }
    } finally {
      setResultPathForced(false)
    }
  }
  expect(render(false)).toEqual(render(true))
  // Bound the old normalized equal-grid copy for any RGBA8 input. The sum of
  // the two axis errors bounds the bilinear contribution of other texels.
  const error = (size: number) =>
    Math.max(
      ...Array.from({ length: size }, (_, i) =>
        Math.abs(Math.fround((i + 0.5) / size) * size - (i + 0.5)),
      ),
    )
  expect(255 * (error(253) + error(245))).toBeLessThan(0.5)
})

it('keeps the menu copy for tint, ink or a differently sized attachment', () => {
  for (const extra of [{ tint: [1, 1, 1, 0.5] }, { ink: { layers: [] } }, {}]) {
    const { raster, names } = button({ materialProfile: 'menu', variant: 'regular', ...extra })
    if (!Object.keys(extra).length) Reflect.get(raster, 'targets').material = target(251, 252)
    raster.draw(0)
    expect(names()).toContain('copy')
  }
})

it.each([1, 2, 2.5, 3, 4, 4.25])('keeps every mip sampled by diffusion at %s×', resolution => {
  const { raster, draw, draws } = sheetSurface()
  Reflect.set(raster, 'regionPresenter', true)
  const levels = Reflect.get(raster, 'pyramidLevels').bind(raster)
  for (const treatment of ['sheet', 'alert', 'confirmation']) {
    draw({ treatment, sampleWidth: 83.125, sampleHeight: 82.75 }, { resolution })
    const count = levels({ treatment }, resolution)
    const horizontal = draws.mock.calls[0]![3] as { uAxis: number[] }
    const vertical = draws.mock.calls[1]![3] as { uAxis: number[] }
    const mip = Math.fround(horizontal.uAxis[2]!)
    expect(vertical.uAxis[2]).toBe(0)
    expect(count).toBe(1 + Math.ceil(mip))
    // Distinct sentinel values at every level. Compare both neighbours and weight.
    const chain = [251, 7, 221, 14, 194, 23, 167, 38]
    const sample = (values: number[]) => {
      const lo = Math.floor(mip),
        hi = Math.ceil(mip)
      return values[lo]! + (values[hi]! - values[lo]!) * (mip - lo)
    }
    expect(sample(chain.slice(0, count))).toBe(sample(chain))
  }
  expect(levels({ treatment: 'contextMenu' }, resolution)).toBe(true)
  expect(levels({}, resolution)).toBe(true)
})

it.each(['contextPreview', 'contextBackdrop'])(
  'skips only unread %s levels on region presenters',
  treatment => {
    const { raster, draw, draws, targets } = sheetSurface()
    const passes = Reflect.get(raster, 'passes')
    Reflect.set(raster, 'regionPresenter', true)
    expect(draw({ treatment, variant: 'regular' })).toEqual([
      'contextComposite',
      'contextComposite',
    ])
    expect(passes.pyramid).not.toHaveBeenCalled()
    const input = (i: number) => (draws.mock.calls[i]![4] as { uTexture: Target }).uTexture
    expect(input(0)).toBe(treatment === 'contextPreview' ? targets.glyphs : targets.source)
    expect(input(1)).toBe(targets.presentationHorizontal)
    // The root stage diagnostic can request any mip, regardless of treatment.
    Reflect.set(raster, 'regionPresenter', false)
    draw({ frameX: 21 })
    expect(passes.pyramid).toHaveBeenCalledOnce()
  },
)
