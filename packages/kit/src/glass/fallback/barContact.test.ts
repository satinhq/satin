// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { GlassRegionRegistry } from '../../../../glass/dist/regionRegistry.js'
import { FallbackRegions } from './regions.ts'
import { bindToolbarMaterialContent } from '../toolbarMaterialContext.ts'
import { FallbackBarContact } from './barContact.ts'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function clock() {
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++id, fn)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key))
  const tick = (ms: number) => {
    now = ms
    const queue = [...frames.values()]
    frames.clear()
    queue.forEach(fn => fn(ms))
  }
  return { tick, frames, epoch: () => performance.timeOrigin + now }
}

it('carries a vertical run and its ink about the capsule, keeps it readable, and releases to rest', () => {
  const { tick, frames, epoch } = clock()
  const owner = document.createElement('div')
  const material = document.createElement('div')
  const shape = document.createElement('div')
  material.append(shape)
  owner.append(material)
  const slot = document.createElement('div')
  slot.dataset.satinNavigationToolbarSlot = 'bottom'
  slot.innerHTML =
    '<div data-satin-toolbar-item="item"><div data-satin-glass-slot-content><button></button></div></div>'.repeat(
      2,
    )
  document.body.append(owner, slot)
  bindToolbarMaterialContent(
    owner,
    slot.querySelector<HTMLElement>('[data-satin-glass-slot-content]')!,
  )
  const buttons = [...slot.querySelectorAll('button')]
  material.getBoundingClientRect = () => new DOMRect(0, 0, 530, 100)
  shape.getBoundingClientRect = () => new DOMRect(458, 0, 48, 100)
  buttons.forEach((button, i) => {
    button.getBoundingClientRect = () => new DOMRect(458, 52 * i, 48, 48)
  })
  const bar = new FallbackBarContact(material)
  const input = (phase: 'pressed' | 'dragging' | 'releasing' | 'rest', x: number) =>
    bar.input({
      phase,
      regionId: 'bar',
      epoch: epoch(),
      contact: { x, y: 24 },
    })
  input('pressed', 24)
  tick(500)
  // The shared 16pt growth is measured across the 48pt width even in a vertical run.
  for (const node of [material, ...buttons])
    expect(parseFloat(node.style.scale) * 48).toBeCloseTo(64, 2)
  for (const button of buttons) expect(button.style.opacity).toBe('')
  expect(parseFloat(buttons[0]!.style.translate.split(' ')[1]!)).toBeLessThan(0)
  expect(parseFloat(buttons[1]!.style.translate.split(' ')[1]!)).toBeGreaterThan(0)
  input('dragging', -36)
  tick(530)
  expect(parseFloat(buttons[0]!.style.translate)).toBeLessThan(0)
  input('releasing', -36)
  tick(2000)
  for (const node of [material, ...buttons]) {
    expect(node.style.translate).toBe('')
    expect(node.style.scale).toBe('')
  }
  expect(frames.size).toBe(0)
  input('pressed', 24)
  tick(2150)
  input('rest', 24)
  expect(frames.size).toBe(0)
  expect(material.style.scale).toBe('')
})

it('uses the menu trigger growth for a single light menu and restores it on teardown', () => {
  const { tick, epoch } = clock()
  const host = document.createElement('div')
  const canvas = document.createElement('canvas')
  const button = document.createElement('button')
  host.append(canvas, button)
  document.body.append(host)
  Object.defineProperties(host, { offsetWidth: { value: 44 }, offsetHeight: { value: 44 } })
  const registry = new GlassRegionRegistry()
  registry.register({
    id: 'menu',
    element: host,
    canvas,
    descriptor: {
      id: 'menu',
      shape: 'circle',
      material: { variant: 'regular', interactive: true, press: 'menu' },
    },
  })
  const fallback = new FallbackRegions(registry, 'light')
  try {
    const material = host.querySelector<HTMLElement>('[data-satin-fallback-material]')!
    for (const node of [material, material.firstElementChild!, button])
      node.getBoundingClientRect = () => new DOMRect(0, 0, 44, 44)
    registry.interact({
      phase: 'pressed',
      regionId: 'menu',
      epoch: epoch(),
      contact: { x: 22, y: 22 },
    })
    tick(500)
    for (const node of [material, button])
      expect(parseFloat(node.style.scale) * 44).toBeCloseTo(48, 2)
    expect(button.style.opacity).toBe('')
  } finally {
    fallback.dispose()
  }
  expect(button.style.scale).toBe('')
  expect(button.style.translate).toBe('')
})

it.each(['bar', 'menu'] as const)(
  'restores a settled %s hold as soon as Reduce Motion turns on',
  kind => {
    const { tick, frames, epoch } = clock()
    const motion = Object.assign(new EventTarget(), { matches: false })
    const added = vi.spyOn(motion, 'addEventListener')
    const removed = vi.spyOn(motion, 'removeEventListener')
    vi.stubGlobal('matchMedia', () => motion)
    const host = document.createElement('div')
    const material = document.createElement('div')
    material.dataset.satinFallbackMaterial = 'true'
    const ink = document.createElement('span')
    ink.style.scale = '0.9'
    ink.style.translate = '2px 3px'
    host.append(material, ink)
    document.body.append(host)
    host.getBoundingClientRect = () => new DOMRect(0, 0, 44, 44)
    const bar = new FallbackBarContact(material, kind)
    const input = (phase: 'pressed' | 'releasing') =>
      bar.input({ phase, regionId: kind, epoch: epoch(), contact: { x: 22, y: 22 } })
    input('pressed')
    tick(500)
    tick(1000)
    expect(frames.size).toBe(0)
    expect(parseFloat(ink.style.scale)).toBeGreaterThan(1)
    motion.matches = true
    motion.dispatchEvent(new Event('change'))
    expect(material.style.scale).toBe('')
    expect(ink.style.scale).toBe('0.9')
    expect(ink.style.translate).toBe('2px 3px')
    expect(removed.mock.calls).toEqual(added.mock.calls)
    input('releasing')
    input('pressed')
    expect(frames.size).toBe(0)
    motion.matches = false
    motion.dispatchEvent(new Event('change'))
    input('pressed')
    tick(1500)
    expect(parseFloat(ink.style.scale)).toBeGreaterThan(1)
    input('releasing')
    tick(3500)
    expect(ink.style.scale).toBe('0.9')
    expect(added).toHaveBeenCalledTimes(2)
    expect(removed.mock.calls).toEqual(added.mock.calls)
  },
)
