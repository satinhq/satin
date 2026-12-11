// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { GlassRegionRegistry } from '../../../../glass/dist/regionRegistry.js'
import { Glass } from '../../../../glass/dist/regions.js'
import type { WebGPUClient } from './client.ts'
import { RegionBridge } from './regionBridge.ts'

vi.mock('../../../../glass/dist/webgpu/foreground.js', () => ({
  captureRegionForeground: vi.fn(async () => document.createElement('canvas')),
}))

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

type Pose = Partial<
  Record<
    'scale' | 'rotate' | 'translate' | 'transform' | 'transformOrigin' | 'width' | 'height',
    string
  >
>

/** The element's computed style: its individual transform properties and layout box size. */
function withPose(element: Element, pose: Pose) {
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) => {
    const style = real(target, pseudo)
    if (target !== element) return style
    return new Proxy(style, {
      get(object, property) {
        if (typeof property === 'string' && property in pose) return pose[property as keyof Pose]
        if (property === 'scale' || property === 'rotate' || property === 'translate')
          return 'none'
        if (property === 'transform') return 'none'
        if (property === 'boxSizing') return 'border-box'
        const value = Reflect.get(object, property, object)
        return typeof value === 'function' ? value.bind(object) : value
      },
    })
  })
}

/** The axis-aligned bounds of a w x h box laid out at (16, 0), scaled (sx, sy) then rotated by r
 * radians about its centre, and moved by (tx, ty). */
function bounds(w: number, h: number, sx: number, sy: number, r = 0, tx = 0, ty = 0) {
  const cos = Math.abs(Math.cos(r)),
    sin = Math.abs(Math.sin(r))
  const width = w * sx * cos + h * sy * sin,
    height = w * sx * sin + h * sy * cos
  return new DOMRect(16 + w / 2 - width / 2 + tx, h / 2 - height / 2 + ty, width, height)
}

const circle = { width: '44px', height: '44px', transformOrigin: '22px 22px' }
const card = { width: '80px', height: '44px', transformOrigin: '40px 22px' }

// A bar item's entrance animates its `scale` property (an arriving back button starts at 1.2).
// Whenever the scene happens to be measured during it, the glass must get the item's resting
// box: the canvas inside the item is scaled with it on the compositor. A box measured
// mid-entrance otherwise stays oversized after the entrance ends, until something else
// refreshes the scene. `rotate` composes like `scale`; `translate` moves the item on screen.
it.each([
  [
    'a circle at scale 1.2',
    { ...circle, scale: '1.2' },
    bounds(44, 44, 1.2, 1.2),
    [16, 0, 44, 44],
  ],
  [
    'a circle at scale 1.068',
    { ...circle, scale: '1.068 1.068' },
    bounds(44, 44, 1.068, 1.068),
    [16, 0, 44, 44],
  ],
  [
    'a circle whose bounds lag its live scale',
    { ...circle, scale: '1.2' },
    bounds(44, 44, 1, 1),
    [16, 0, 44, 44],
  ],
  [
    'a circle scaled from its top left',
    { ...circle, scale: '1.2', transformOrigin: '0px 0px' },
    new DOMRect(16, 0, 52.8, 52.8),
    [16, 0, 44, 44],
  ],
  [
    'a card at scale 1.2 by 0.9',
    { ...card, scale: '1.2 0.9' },
    bounds(80, 44, 1.2, 0.9),
    [16, 0, 80, 44],
  ],
  [
    'a card rotated 30deg',
    { ...card, rotate: '30deg' },
    bounds(80, 44, 1, 1, Math.PI / 6),
    [16, 0, 80, 44],
  ],
  [
    'a card rotated 30deg and scaled 1.2',
    { ...card, rotate: '30deg', scale: '1.2' },
    bounds(80, 44, 1.2, 1.2, Math.PI / 6),
    [16, 0, 80, 44],
  ],
  [
    'a card under scale 1.2 and a transform matrix scaling 1.1',
    { ...card, scale: '1.2', transform: 'matrix(1.1, 0, 0, 1.1, 0, 0)' },
    bounds(80, 44, 1.32, 1.32),
    [16, 0, 80, 44],
  ],
  [
    'a card rotated 90deg about its top left',
    { ...card, rotate: '90deg', transformOrigin: '0px 0px' },
    new DOMRect(-28, 0, 44, 80),
    [16, 0, 80, 44],
  ],
  [
    'a card rotated 90deg about the reversed screen axis from its top left',
    { ...card, rotate: '0 0 -1 90deg', transformOrigin: '0px 0px' },
    new DOMRect(16, -80, 44, 80),
    [16, 0, 80, 44],
  ],
  [
    'a circle moved by translate',
    { ...circle, translate: '10px 5px' },
    bounds(44, 44, 1, 1, 0, 10, 5),
    [26, 5, 44, 44],
  ],
  ['a circle at rest', circle, bounds(44, 44, 1, 1), [16, 0, 44, 44]],
] as const)('gives glass on %s its resting frame', async (_, pose, box, expected) => {
  const registry = new GlassRegionRegistry()
  const source = document.createElement('div')
  const element = document.createElement('span')
  const canvas = document.createElement('canvas')
  element.append(canvas)
  source.append(element)
  document.body.append(source)
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(box)
  withPose(element, pose)
  Object.defineProperty(canvas, 'transferControlToOffscreen', { value: () => ({}) })
  registry.register({
    id: 'back',
    element,
    canvas,
    descriptor: { id: 'back', material: Glass.regular.interactive().material, shape: 'circle' },
  })
  const scenes: {
    regions: { id: string; frame: { x: number; y: number; width: number; height: number } }[]
  }[] = []
  const bridge = new RegionBridge(
    {
      request: async ({ request }: { request: { type: string; snapshot?: never } }) => {
        if (request.type === 'scene') scenes.push(request.snapshot!)
      },
      onEvent: () => () => {},
    } as unknown as WebGPUClient,
    'dark',
  )
  try {
    bridge.bind(registry, source)
    await bridge.refresh()
    const frame = scenes.at(-1)?.regions.find(region => region.id === 'back')?.frame
    expect(frame).toBeDefined()
    const [x, y, width, height] = expected
    expect(frame!.x).toBeCloseTo(x, 3)
    expect(frame!.y).toBeCloseTo(y, 3)
    expect(frame!.width).toBeCloseTo(width, 3)
    expect(frame!.height).toBeCloseTo(height, 3)
  } finally {
    bridge.unbind()
  }
})
