import { expect, it } from 'vitest'
import { footprint, PYRAMID_GRID, pyramidContent, pyramidStorage } from '../../../../glass/dist/webgpu/areaMips.js'

/** One level of the bar pyramid as the compute shader builds it (one axis): each destination
 * texel averages the source texels under it, weighted by overlap and by how much is content. */
function downsample(source: number[], content: number, size: number) {
  const ratio = source.length / size
  return Array.from({ length: size }, (_, index) => {
    const taps = footprint(index, ratio, content)
    const weight = taps.reduce((sum, tap) => sum + tap.weight, 0)
    if (!weight) return source[Math.min(Math.floor(index * ratio), Math.ceil(content) - 1)]
    return taps.reduce((sum, tap) => sum + source[tap.texel] * tap.weight, 0) / weight
  })
}

/** Level `levels` of a pyramid over the first `content` texels of `backdrop`, `storage` texels
 * wide, the rest cleared to 0 as the content copy leaves it. */
function coarse(backdrop: number[], content: number, storage: number, levels: number) {
  let level = [...backdrop.slice(0, content), ...new Array<number>(storage - content).fill(0)]
  let filled = content
  for (let step = 0; step < levels; step++) {
    const size = Math.max(1, level.length >> 1)
    const next = downsample(level, filled, size)
    filled = (filled * size) / level.length
    level = next
  }
  return level
}

it('keeps the coarse levels under a fixed point unchanged while the surface grows', () => {
  // A row of tiles under a growing accessory: orange, a dark gap, pastel, in level-0 texels.
  const backdrop = Array.from({ length: 900 }, (_, x) =>
    x < 255 ? 140 : x < 272 ? 0 : x < 527 ? 200 : x < 545 ? 0 : 60,
  )
  // Level-0 content widths of a capsule growing by about a point per frame (1.5 texels).
  const widths = Array.from({ length: 40 }, (_, frame) => 560 + frame * 1.5)
  const firstTexels = (storage: (content: number) => number) =>
    widths.map(width => coarse(backdrop, pyramidContent(width), storage(width), 5).slice(0, 12))
  const spread = (rows: number[][]) =>
    Math.max(
      ...rows[0].map((_, texel) => {
        const values = rows.map(row => row[texel])
        return Math.max(...values) - Math.min(...values)
      }),
    )
  // Storage on the coarse grid: the twelve level-5 texels (the first 384 level-0 texels, far
  // from the growing edge) never change.
  expect(spread(firstTexels(pyramidStorage))).toBeLessThan(1e-9)
  // Storage that followed the width (the content rounded up) rescaled every level.
  expect(spread(firstTexels(Math.ceil))).toBeGreaterThan(10)
})

it('rounds pyramid storage up to whole coarse texels and counts the content the copy writes', () => {
  expect(pyramidStorage(1)).toBe(PYRAMID_GRID)
  expect(pyramidStorage(64)).toBe(64)
  expect(pyramidStorage(64.2)).toBe(128)
  expect(pyramidContent(100.3)).toBe(100)
  expect(pyramidContent(100.7)).toBe(101)
})

it('keeps the ordered nonzero footprint and fallback across moving partial windows and odd tails', async () => {
  const { prewarmAreaMips } = await import('../../../../glass/dist/webgpu/areaMips.js')
  let code = ''
  await prewarmAreaMips({
    createShaderModule: (descriptor: GPUShaderModuleDescriptor) => {
      code = descriptor.code
      return { getCompilationInfo: async () => ({ messages: [] }) }
    },
    createComputePipeline: () => ({}),
  } as unknown as GPUDevice, [])
  expect(code).toContain('let halved = sourceSize == vec2i(size) * 2;')
  // The two-tap span is only safe when start and end are exact integers, which GPU
  // division does not guarantee: the halved ratio must be the literal 2.
  expect(code).toContain('select(vec2f(sourceSize) / vec2f(size), vec2f(2.0), halved)')
  expect(code).toContain('select(vec2i(4), vec2i(2), halved)')
  expect(code).toContain('dy < span.y')
  expect(code).toContain('dx < span.x')
  // The 2D weights are products of these independent axis weights. Compare ordered
  // terms, not just the average of one particular input image.
  for (const width of [128, 64, 12, 11, 7, 5, 3, 2, 1]) {
    const size = Math.max(1, width >> 1)
    const ratio = Math.fround(width / size)
    for (const content of [width, width - 0.25, width / 2, 0.125]) {
      for (let x = 0; x < size; x++) {
        const start = Math.fround(x * ratio)
        const end = Math.fround(start + ratio)
        const first = Math.floor(start)
        const terms = (span: number) => {
          const taps = []
          for (let i = first; i < Math.min(width, first + span); i++) {
            const overlap = Math.max(0, Math.min(i + 1, end) - Math.max(i, start))
            const weight = overlap * Math.min(1, Math.max(0, content - i))
            if (weight) taps.push([i, weight])
          }
          return taps.length ? taps : [[Math.min(first, Math.ceil(content) - 1), 1]]
        }
        expect(terms(width === 2 * size ? 2 : 4)).toEqual(terms(4))
      }
    }
  }
  // Why the shader uses the literal 2: a quotient one ULP low floors start a texel early.
  const low = Math.fround(2 - 2 ** -23)
  expect(Math.floor(Math.fround(1 * low))).toBe(1)
  expect(Math.floor(Math.fround(5 * low))).toBe(9)
})
