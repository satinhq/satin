// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { ProductionGlassRuntime } from './production.ts'
import type { PlaneEntry } from './productionPlanes.ts'

// Every scroll of the content asks `searchGeometry` whether a search drawer moved the backdrop.
// The runtime is built without its renderer: only the members that method uses exist.
function runtime() {
  const element = document.createElement('div')
  document.body.append(element)
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 440, 1000))
  // A plane that does not scroll is captured in bands around the glass that samples it.
  const plane = {
    signature: 'signature',
    key: 'backdrop:plane-1:1',
    revision: 1,
    origin: { x: 0, y: 0 },
    width: 440,
    height: 1000,
    resolution: 3,
    host: element,
    appearance: 'light',
    text: '17px',
    bands: [{ top: 798, bottom: 900 }],
  } as PlaneEntry
  const sampleRects = vi.fn(() => [[0, 810, 440, 80] as const])
  // Its handlers are instance fields: construct it (nothing starts until `initialize`).
  const Runtime = ProductionGlassRuntime as unknown as new (
    options: unknown,
  ) => ProductionGlassRuntime
  const instance = new Runtime({
    appearance: 'light',
    elements: { band: { canvas: document.createElement('canvas') } },
  })
  Object.assign(instance, {
    planes: new Map([['plane-1', plane]]),
    appRegions: { sampleRects },
    coverageWaiters: [],
    record: vi.fn(),
    fire: vi.fn(),
    attached: true,
    searchGeometryWaiting: false,
  })
  return { instance, sampleRects }
}

it('measures no region for a scroll that no search drawer moved', () => {
  const { instance, sampleRects } = runtime()
  for (let index = 0; index < 20; index++) instance.searchGeometry()
  expect(sampleRects).not.toHaveBeenCalled()
})

it('still checks coverage when the drawer reports its geometry', () => {
  const { instance, sampleRects } = runtime()
  instance.searchGeometry(new Event('satin:search-geometry'))
  expect(sampleRects).toHaveBeenCalled()
})

it.each(['width', 'height'] as const)('holds covered rows after a change in viewport %s', async axis => {
  const { instance, sampleRects } = runtime()
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  instance.sourceViewport = { ...viewport, [axis]: viewport[axis] - 1 }
  vi.spyOn(instance, 'schedulePrepare').mockImplementation(() => {})
  const waiting = instance.coverFor(sampleRects)
  expect(waiting).toBeInstanceOf(Promise)
  instance.coverageInstalled()
  expect(instance.coverageWaiting).toBe(true)
  instance.sourceViewport = viewport
  instance.coverageInstalled()
  await waiting
  expect(instance.coverageWaiting).toBe(false)
  expect(instance.coverFor(sampleRects)).toBeUndefined()
})
