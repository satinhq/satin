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

/** A glass button: its ink (a label) and the canvas its glass is drawn in. */
function button(registry: GlassRegionRegistry, source: HTMLElement, id: string, x: number) {
  const element = document.createElement('div')
  const ink = document.createElement('span')
  ink.textContent = id
  const canvas = document.createElement('canvas')
  element.append(canvas, ink)
  source.append(element)
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, 0, 44, 44))
  Object.defineProperty(canvas, 'transferControlToOffscreen', { value: () => ({}) })
  const animate = vi.fn(() => ({}) as Animation)
  Object.defineProperty(canvas, 'animate', { value: animate })
  const unregister = registry.register({
    id,
    element,
    canvas,
    descriptor: { id, material: Glass.regular.interactive().material, shape: 'circle' },
  })
  return { element, ink, canvas, animate, unregister }
}

type Operation = {
  type: string
  snapshot?: { regions: { id: string }[] }
  requests?: Operation[]
}

function setup() {
  const registry = new GlassRegionRegistry()
  const source = document.createElement('div')
  document.body.append(source)
  const bridge = new RegionBridge(
    {
      // The renderer draws every region of each scene it receives, alone or in a transaction.
      request: async ({ request }: { request: Operation }) => {
        const scene =
          request.type === 'scene'
            ? request
            : request.type === 'transaction'
              ? request.requests?.findLast(operation => operation.type === 'scene')
              : undefined
        return scene || request.type === 'transaction'
          ? { presented: scene?.snapshot?.regions.map(region => region.id) ?? [] }
          : undefined
      },
      onEvent: () => () => {},
    } as unknown as WebGPUClient,
    'dark',
  )
  bridge.bind(registry, source)
  return { registry, source, bridge }
}

const fadedIn = (animate: ReturnType<typeof vi.fn>) =>
  animate.mock.calls.some(
    ([frames]) =>
      Array.isArray(frames) &&
      (frames as Keyframe[])[0]?.opacity === 0 &&
      (frames as Keyframe[]).at(-1)?.opacity === 1,
  )

it('fades in glass that first appears after the first scene, once, without hiding its ink', async () => {
  const { registry, source, bridge } = setup()
  try {
    // The first scene is drawn under the launch cover: it appears as it is.
    const first = button(registry, source, 'sidebar', 0)
    await bridge.refresh()
    await vi.waitFor(() => expect(first.canvas.dataset.satinGlassPresented).toBe('true'))
    expect(fadedIn(first.animate)).toBe(false)

    // A button rendered once its data arrived: its glass fades in instead of popping in.
    const late = button(registry, source, 'checkmark', 60)
    await bridge.refresh()
    await vi.waitFor(() => expect(late.canvas.dataset.satinGlassPresented).toBe('true'))
    expect(fadedIn(late.animate)).toBe(true)
    // The control's ink stays fully visible the whole time.
    expect(late.ink.style.opacity).toBe('')
    expect(late.ink.style.visibility).toBe('')
    expect(late.element.style.opacity).toBe('')
    expect(fadedIn(first.animate)).toBe(false)

    // Drawn again later (revoked and re-presented, a new show): no second fade.
    late.animate.mockClear()
    delete late.canvas.dataset.satinGlassPresented
    await bridge.refresh()
    await vi.waitFor(() => expect(late.canvas.dataset.satinGlassPresented).toBe('true'))
    expect(fadedIn(late.animate)).toBe(false)
  } finally {
    bridge.unbind()
  }
})

it('shows late glass at once under Reduce Motion', async () => {
  const matchMedia = window.matchMedia.bind(window)
  vi.spyOn(window, 'matchMedia').mockImplementation(query =>
    query === '(prefers-reduced-motion: reduce)'
      ? ({ ...matchMedia(query), matches: true } as MediaQueryList)
      : matchMedia(query),
  )
  const { registry, source, bridge } = setup()
  try {
    button(registry, source, 'sidebar', 0)
    await bridge.refresh()
    const late = button(registry, source, 'checkmark', 60)
    await bridge.refresh()
    await vi.waitFor(() => expect(late.canvas.dataset.satinGlassPresented).toBe('true'))
    expect(fadedIn(late.animate)).toBe(false)
  } finally {
    bridge.unbind()
  }
})

it('fades glass that arrives after a first scene with no glass in it', async () => {
  const { registry, source, bridge } = setup()
  try {
    await bridge.refresh()
    const late = button(registry, source, 'checkmark', 60)
    await bridge.refresh()
    await vi.waitFor(() => expect(late.canvas.dataset.satinGlassPresented).toBe('true'))
    expect(fadedIn(late.animate)).toBe(true)
  } finally {
    bridge.unbind()
  }
})

it('counts a first scene drawn through a source transaction', async () => {
  const { registry, source, bridge } = setup()
  try {
    const first = button(registry, source, 'sidebar', 0)
    await bridge.sourceChanged('dark')
    await vi.waitFor(() => expect(first.canvas.dataset.satinGlassPresented).toBe('true'))
    expect(fadedIn(first.animate)).toBe(false)
    const late = button(registry, source, 'checkmark', 60)
    await bridge.refresh()
    await vi.waitFor(() => expect(late.canvas.dataset.satinGlassPresented).toBe('true'))
    expect(fadedIn(late.animate)).toBe(true)
  } finally {
    bridge.unbind()
  }
})
