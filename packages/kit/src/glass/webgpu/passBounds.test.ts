import { expect, it, vi } from 'vitest'
import { barOutputReach } from '../../../../glass/dist/webgpu/outputBounds.js'
import { WebGPURaster } from '../../../../glass/dist/webgpu/raster.js'
import { encodeMaterial, encodeTabSelection } from '../../../../glass/dist/webgpu/rasterMaterial.js'
import { withHighlight } from '../../../../glass/dist/lens/interactivePress.js'
import type { FrameGraph } from '../../../../glass/dist/webgpu/frameGraph.js'
import type { Passes, Target } from '../../../../glass/dist/webgpu/passes.js'
import type { ResultLayout } from '../../../../glass/dist/webgpu/rasterUniforms.js'

// Every pass shades only the pixels it reads or writes: a glass button's sample rectangle is its
// frame plus 20 pt on every side, and the tab bar's runs 128 pt above and below the bar, but the
// bar kernel draws nothing beyond its shape's shadow and rim.

type Encoded = {
  name: string
  scissor?: readonly number[]
  pass: number
  rounded?: boolean
  tint?: readonly number[]
}

/** Passes that record each kernel and copy with its scissor and the render pass it is drawn in. */
function recordingPasses() {
  const encoded: Encoded[] = []
  let pass = 0
  const passes = {
    kernel: (
      _encoder: unknown,
      name: string,
      _output: unknown,
      values: Record<string, unknown>,
      _textures: unknown,
      _blend?: boolean,
      scissor?: readonly number[],
      rounded?: boolean,
    ) =>
      encoded.push({
        name,
        scissor,
        pass: ++pass,
        rounded,
        tint: values.__roundedTint as readonly number[] | undefined,
      }),
    copy: (...args: unknown[]) =>
      encoded.push({
        name: 'copy',
        scissor: args[7] as readonly number[] | undefined,
        pass: ++pass,
      }),
    kernelDraw: (name: string, ...args: unknown[]) => ({ name, rounded: !!args[3] }),
    copyDraw: () => ({ name: 'copy' }),
    drawPass: (_encoder: unknown, _output: unknown, _load: boolean, draws: Encoded[]) => {
      pass++
      for (const draw of draws) encoded.push({ ...draw, pass })
    },
    uniform: () => ({}),
  } as unknown as Passes
  return { passes, encoded }
}

const target = (width: number, height: number) =>
  ({ texture: { createView: () => ({}) }, width, height, levels: 1 }) as unknown as Target

const RESOLUTION = 3

/** A 44 pt glass button in its 84 pt sample rectangle (20 pt inset). */
function buttonLayout(tint?: readonly [number, number, number, number]): ResultLayout {
  const spec = {
    id: 'region:button',
    materialProfile: 'chrome',
    frameX: 20,
    frameY: 20,
    frameWidth: 44,
    frameHeight: 44,
    sampleWidth: 84,
    sampleHeight: 84,
    sampleInsetX: 20,
    sampleInsetY: 20,
    radius: 22,
    tint,
    shape: {
      first: { centerX: 22, centerY: 22, halfWidth: 22, halfHeight: 22, radius: 22 },
      blendRadius: 0,
    },
  }
  return layoutFor(spec, 84, 84)
}

function layoutFor(spec: Record<string, unknown>, sampleWidth: number, sampleHeight: number) {
  const size = (scale: number) =>
    target(sampleWidth * RESOLUTION * scale, sampleHeight * RESOLUTION * scale)
  return {
    spec,
    appearance: 'light',
    resolution: RESOLUTION,
    width: 390,
    height: 844,
    sampleWidth,
    sampleHeight,
    local: true,
    resultSampleX: 0,
    resultSampleY: 0,
    result: size(1),
  } as unknown as ResultLayout
}

function targetsFor(layout: ResultLayout) {
  const full = target(layout.sampleWidth * RESOLUTION, layout.sampleHeight * RESOLUTION)
  const quarter = target(
    layout.sampleWidth * RESOLUTION * 0.25,
    layout.sampleHeight * RESOLUTION * 0.25,
  )
  return {
    source: full,
    pyramid: target(layout.sampleWidth * RESOLUTION * 0.5, layout.sampleHeight * RESOLUTION * 0.5),
    material: full,
    tinted: full,
    composed: full,
    result: full,
    glyphs: full,
    horizontal: quarter,
    vertical: quarter,
  } as Record<string, Target>
}

it('a resting interactive button draws no tint; a pressed one draws it in its bar pass', () => {
  // Interactive glass carries an invisible highlight floor so its tint target exists before a press.
  const resting = buttonLayout(withHighlight(undefined, 1e-4))
  const rest = recordingPasses()
  encodeMaterial({} as GPUCommandEncoder, rest.passes, targetsFor(resting), resting, {})
  expect(rest.encoded.map(pass => [pass.name, pass.tint?.[3]])).toEqual([['bar', 0]])

  // The bar kernel's rounded variant draws the tint pass's mix itself (exactKernels.ts).
  const pressed = buttonLayout(withHighlight(undefined, 0.12))
  const press = recordingPasses()
  encodeMaterial({} as GPUCommandEncoder, press.passes, targetsFor(pressed), pressed, {})
  expect(press.encoded.map(pass => [pass.name, pass.rounded])).toEqual([['bar', true]])
  expect(press.encoded[0].tint?.[3]).toBeCloseTo(0.12, 6)
})

it('reads the bar kernel reach from its shadow and rim constants', () => {
  // Light bar recipe: shadow width 6.09, units (0.9546, _, 0.4846), offset (0, 8.05) points down.
  const reach = barOutputReach({ materialProfile: 'chrome' } as ResultLayout['spec'], 'light')
  expect(reach.bottom).toBeCloseTo(20.69, 1)
  expect(reach.left).toBeCloseTo(14.33, 1)
  expect(reach.right).toBeCloseTo(reach.left, 6)
  expect(reach.top).toBeCloseTo(4.45, 1)
})

it("a button's bar pass shades its shape and shadow, not its whole sample rectangle", () => {
  const layout = buttonLayout(withHighlight(undefined, 0.12))
  const { passes, encoded } = recordingPasses()
  encodeMaterial({} as GPUCommandEncoder, passes, targetsFor(layout), layout, {})
  const [bar] = encoded
  const margin = 2 / RESOLUTION
  // Shape 20..64 pt; 14.33 pt of shadow beside it, 4.45 pt above, and below to the rectangle's edge.
  expect(bar.scissor?.[0]).toBeCloseTo((20 - 14.33 - margin) * RESOLUTION, 0)
  expect(bar.scissor?.[1]).toBeCloseTo((20 - 4.45 - margin) * RESOLUTION, 0)
  expect(bar.scissor?.[2]).toBeCloseTo((44 + 2 * (14.33 + margin)) * RESOLUTION, 0)
  expect((bar.scissor?.[1] ?? 0) + (bar.scissor?.[3] ?? 0)).toBeCloseTo(84 * RESOLUTION, 3)
  const shaded = (bar.scissor?.[2] ?? 0) * (bar.scissor?.[3] ?? 0)
  expect(shaded / (84 * RESOLUTION) ** 2).toBeLessThan(0.75)
})

/** The tab bar: a 360 × 62 pt capsule, 64 pt of overscan beside it and 128 pt above and below. */
function dockLayout(lensMix: number) {
  const spec = {
    id: 'dock',
    materialProfile: 'chrome',
    frameX: 79,
    frameY: 128,
    frameWidth: 360,
    frameHeight: 62,
    sampleWidth: 488,
    sampleHeight: 318,
    sampleInsetX: 64,
    sampleInsetY: 128,
    radius: 31,
    shape: {
      first: { centerX: 180, centerY: 31, halfWidth: 180, halfHeight: 31, radius: 31 },
      blendRadius: 0,
    },
    tabSelection: {
      capsule: { centerX: 60, centerY: 31, halfWidth: 54, halfHeight: 27, radius: 27 },
      materialMix: 1,
      lensMix,
    },
  }
  return layoutFor(spec, 488, 318)
}

/** A frame graph; `overlayReading` says whether a lift overlay is reusing the bar's intermediates. */
const frameGraph = (overlayReading = false) =>
  ({ mark: vi.fn(), publishedReadWithin: () => overlayReading }) as unknown as FrameGraph
const graph = frameGraph()

it("at rest the tab bar's pill, composed copies and selection blur cover the pill and what it reads", () => {
  const layout = dockLayout(0)
  const { passes, encoded } = recordingPasses()
  encodeTabSelection(
    {} as GPUCommandEncoder,
    passes,
    targetsFor(layout),
    graph,
    layout,
    'key',
    false,
  )
  const byName = (name: string) => encoded.filter(pass => pass.name === name)
  const pill = byName('pill')[0].scissor!
  // Capsule 10..118 × 129..183 pt in sample space, plus two pixels.
  expect(pill[0]).toBeCloseTo((64 + 6 - 2 / RESOLUTION) * RESOLUTION, 3)
  expect(pill[2]).toBeCloseTo((108 + 4 / RESOLUTION) * RESOLUTION, 3)
  const copies = byName('copy')
  expect(copies).toHaveLength(2)
  // The backdrop and the material over it: one pass, one store of the scratch.
  expect(copies[0].pass).toBe(copies[1].pass)
  for (const copy of copies) {
    expect(copy.scissor).toBeDefined()
    // Far below the 1464 × 954 px sample rectangle.
    expect(copy.scissor![2] * copy.scissor![3]).toBeLessThan(0.1 * 488 * 318 * RESOLUTION ** 2)
  }
  for (const blur of byName('gaussian')) expect(blur.scissor).toBeDefined()
})

it('while the selection lens shows, the bar lifts or a lift overlay reuses it, the composed scratch stays whole', () => {
  for (const [lensMix, lifted, overlayReading] of [
    [0.5, false, false],
    [0, true, false],
    [0, false, true],
  ] as const) {
    const layout = dockLayout(lensMix)
    const { passes, encoded } = recordingPasses()
    encodeTabSelection(
      {} as GPUCommandEncoder,
      passes,
      targetsFor(layout),
      frameGraph(overlayReading),
      layout,
      'key',
      lifted,
    )
    for (const pass of encoded.filter(pass => pass.name === 'copy' || pass.name === 'gaussian'))
      expect(pass.scissor).toBeUndefined()
  }
})

it("the tab bar's bar pass covers the capsule and its shadow, not its 128 pt overscan", () => {
  const layout = dockLayout(0)
  const { passes, encoded } = recordingPasses()
  encodeMaterial({} as GPUCommandEncoder, passes, targetsFor(layout), layout, {})
  const bar = encoded.find(pass => pass.name === 'bar')!.scissor!
  expect(bar[1]).toBeCloseTo((128 - 4.45 - 2 / RESOLUTION) * RESOLUTION, 0)
  expect(bar[3]).toBeCloseTo((62 + 4.45 + 20.69 + 4 / RESOLUTION) * RESOLUTION, 0)
})

/** One surface on its own canvas, with its result encode stubbed. */
function singleSurface() {
  const canvas = { width: 252, height: 252 }
  const acquire = vi.fn(() => ({ width: 252, height: 252, createView: () => ({}) }))
  const raster = new WebGPURaster()
  const submit = vi.fn()
  Object.assign(raster, {
    canvas,
    context: { canvas, getCurrentTexture: acquire },
    device: {
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        }),
        finish: () => ({}),
      }),
      queue: { submit },
      pushErrorScope: vi.fn(),
      popErrorScope: () => Promise.resolve(null),
    },
    passes: { uniform: () => ({}), sampler: {}, draws: 0, submitted: vi.fn() },
    presentPipeline: { getBindGroupLayout: () => ({}) },
    targets: { result: { texture: { createView: () => ({}) }, width: 252, height: 252 } },
    setup: { resolution: 3, width: 84, height: 84, spec: { id: 'region:button' } },
    presentRect: [0, 0, 252, 252],
    encodeResult: () => true,
  })
  return { raster, acquire, submit }
}

it('a surface asked to draw an unchanged result again leaves its canvas alone', () => {
  const { raster, acquire, submit } = singleSurface()
  raster.draw(0)
  raster.draw(0)
  expect(acquire).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledTimes(1)
  // A re-encoded result is presented.
  const revision = Reflect.get(raster, 'resultRevision') as number
  Reflect.set(raster, 'resultRevision', revision + 1)
  raster.draw(0)
  expect(acquire).toHaveBeenCalledTimes(2)
  // So is anything after the canvas content changed by another path.
  raster.setCanvasViewport(undefined)
  raster.draw(0)
  expect(acquire).toHaveBeenCalledTimes(3)
})
