import { expect, it } from 'vitest'
import { WebGPURaster } from '../../../../glass/dist/webgpu/raster.js'
import type { RasterSetup } from '../../../../glass/dist/worker/protocol.js'

// A list window that moves gives the plane a new capture (a new source key) of the same size.
// Nothing else about a surface over it changes: its shape, material, canvas and scratch storage.

type Lease = { key: string; value: { width: number; height: number }; release: () => void }

function harness() {
  const raster = new WebGPURaster()
  const targets: string[] = []
  const released: string[] = []
  const uploads: string[] = []
  const draws: number[] = []
  const textures = new Map<string, object>()
  const lease = (key: string, value: Lease['value'], log = released): Lease => ({
    key,
    value,
    release: () => log.push(key),
  })
  Object.assign(raster, {
    device: { pushErrorScope() {}, popErrorScope: () => Promise.resolve(null) },
    graph: {
      image: (key: string, image: Lease['value']) => lease(key, image, []),
      target: (name: string, width: number, height: number, _mip: boolean, source?: string) => {
        const key = `${name}:${source ?? 'scratch'}`
        targets.push(key)
        const value = { width, height, texture: { createView: () => ({}) } }
        textures.set(key, value)
        return { ...lease(key, value), value }
      },
      upload: (_image: unknown, target: { width: number }) => uploads.push(String(target.width)),
      owns: () => true,
    },
    draw: (x: number) => draws.push(x),
  })
  return { raster, targets, released, uploads, draws, textures }
}

const capture = { width: 1170, height: 8192, close() {} } as unknown as ImageBitmap
const glyphs = { width: 1170, height: 180, close() {} } as unknown as ImageBitmap
const setup = (sourceKey: string, extra: Partial<RasterSetup> = {}): RasterSetup =>
  ({
    width: 390,
    height: 844,
    resolution: 3,
    appearance: 'light',
    sourceKey,
    glyphKey: 'glyphs:1',
    contentLayer: 'plane-2',
    sourceScrollY: 0,
    spec: {
      id: 'dock',
      variant: 'regular',
      materialProfile: 'chrome',
      sampleWidth: 390,
      sampleHeight: 120,
      sampleInsetX: 0,
      sampleInsetY: 0,
      frameX: 0,
      frameY: 0,
      frameWidth: 390,
      frameHeight: 120,
    },
    ...extra,
  }) as RasterSetup

it('takes a new capture of the same size by swapping its source texture alone, drawing it with the next frame', () => {
  const { raster, targets, released, draws, textures } = harness()
  expect(raster.install(setup('backdrop:plane-2:1'), capture, capture, glyphs, true)).toBe(false)
  const allocated = targets.length
  expect(targets).toContain('front:backdrop:plane-2:1:front')
  expect(draws).toEqual([0])
  targets.length = 0
  released.length = 0
  // The window moved: a new capture key, the same size, the same glyphs and spec.
  const swapped = raster.install(
    setup('backdrop:plane-2:2', { sourceScrollY: 1200 }),
    capture,
    capture,
    glyphs,
    true,
  )
  expect(swapped).toBe(true)
  // Only the new capture's texture is taken, and only the old capture's is given back.
  expect(targets).toEqual(['front:backdrop:plane-2:2:front'])
  expect(released).toEqual(['front:backdrop:plane-2:1:front'])
  expect(allocated).toBeGreaterThan(5)
  // Nothing is drawn here: the caller's next frame draws it, at the install's scroll offset.
  expect(draws).toEqual([0])
  expect(Reflect.get(raster, 'scrollY')).toBe(1200)
  expect(raster.stats.sourceSwaps).toBe(1)
  // The next frame reads the new capture's texture over the storage it already has: nothing is
  // allocated for it, and its storage matches what is installed.
  const targetsBefore = targets.length
  raster.draw(0)
  expect(draws).toEqual([0, 0])
  expect(targets.length).toBe(targetsBefore)
  const front = (Reflect.get(raster, 'targets') as Record<string, object>).front
  expect(front).toBe(textures.get('front:backdrop:plane-2:2:front'))
  const installed = Reflect.get(raster, 'imageLeases') as { key: string }[]
  expect(installed.map(lease => lease.key)).toEqual([
    'backdrop:plane-2:2:front',
    'backdrop:plane-2:2:front',
    'glyphs:1',
  ])
  const storageKey = Reflect.get(raster, 'storageKey') as (...args: unknown[]) => string
  expect(storageKey.call(raster, Reflect.get(raster, 'setup'), installed)).toBe(
    Reflect.get(raster, 'allocatedStorage'),
  )
})

it('installs in full a capture of another size, other glyphs, or a navigation route', () => {
  const taller = { width: 1170, height: 4096, close() {} } as unknown as ImageBitmap
  const cases: [string, (raster: WebGPURaster) => boolean][] = [
    ['another size', raster => raster.install(setup('backdrop:plane-2:2'), taller, taller, glyphs)],
    [
      'other glyphs',
      raster =>
        raster.install(
          setup('backdrop:plane-2:2', { glyphKey: 'glyphs:2' }),
          capture,
          capture,
          glyphs,
        ),
    ],
    [
      'a navigation route',
      raster =>
        raster.install(
          setup('backdrop:plane-2:2', {
            navigationAtlas: 2,
            navigationCoverage: { width: 390, height: 844, rows: [{ top: 0, bottom: 844 }] },
          }),
          capture,
          capture,
          glyphs,
        ),
    ],
  ]
  for (const [name, install] of cases) {
    const { raster, targets, draws } = harness()
    raster.install(setup('backdrop:plane-2:1'), capture, capture, glyphs)
    targets.length = 0
    expect(install(raster), name).toBe(false)
    expect(targets.length, name).toBeGreaterThan(1)
    expect(draws.length, name).toBe(2)
  }
})
