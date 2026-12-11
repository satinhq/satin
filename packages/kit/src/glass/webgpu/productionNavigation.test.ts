import { expect, it, vi } from 'vitest'
import { prepareNavigation } from './productionNavigation.ts'
import type { ProductionGlassRuntime } from './production.ts'
import type { NavigationGlassState } from '../../navigation/glassTransition.ts'

it('releases region admission when an unsupported route set fails before capture', async () => {
  const release = vi.fn()
  const runtime = {
    appRegions: { holdNavigation: () => release },
    tabInput: vi.fn(),
    scheduleEdges: vi.fn(),
    options: { geometry: {} },
    navigationRevision: 0,
  } as unknown as ProductionGlassRuntime
  const state = {
    active: true,
    width: 440,
    top: 'last',
    routes: Array.from({ length: 9 }, () => ({})),
  } as unknown as NavigationGlassState
  await expect(prepareNavigation(runtime, state)).rejects.toThrow('8 simultaneous route sources')
  expect(release).toHaveBeenCalledOnce()
  expect(runtime.navigationRelease).toBeUndefined()
})

it('copies the visible part of a deeply scrolled resident window into the navigation atlas', async () => {
  vi.stubGlobal('document', { querySelector: () => null })
  vi.stubGlobal('devicePixelRatio', 2)
  try {
    const routes = ['inbox', 'detail'].map(id => ({
      source: {
        id,
        isConnected: true,
        offsetWidth: 390,
        clientHeight: 800,
        scrollHeight: 20000,
        scrollTop: 2400,
      },
    }))
    const cells: unknown[] = []
    const runtime = {
      appRegions: { holdNavigation: () => () => {}, needsBackdrop: false },
      tabInput: vi.fn(),
      scheduleEdges: vi.fn(),
      cancelBackgroundYield: vi.fn(),
      options: { geometry: { width: 390, height: 900 }, appearance: 'light' },
      navigationRevision: 0,
      navigationCapture: 0,
      attached: true,
      serial: Promise.resolve(),
      specs: new Map([['dock', {}]]),
      glyphs: new Map([['dock', { key: 'ink' }]]),
      planeIds: new Map(routes.map(({ source }) => [source, source.id])),
      damaged: new Set(),
      planes: new Map(
        routes.map(({ source }) => [
          source.id,
          {
            key: source.id,
            appearance: 'light',
            text: '',
            width: 390,
            resolution: 2,
            // The scrollport starts at y=50. The plane starts 2000 points into its content.
            origin: { x: 0, y: 2050 },
            window: { top: 2000, bottom: 4000, viewport: 800 },
          },
        ]),
      ),
      nextTransport: () => 1,
      post: async (message: { type: string; cells: unknown[] }) => {
        if (message.type !== 'navigation-atlas') return
        cells.push(...message.cells)
        // Stop after the atlas submission, before motion tracking.
        runtime.attached = false
      },
    } as unknown as ProductionGlassRuntime
    await prepareNavigation(runtime, { active: true, routes } as unknown as NavigationGlassState)
    expect(cells).toEqual([
      { plane: 'inbox:front', dx: 0, dy: 100, sx: 0, sy: 800, w: 780, h: 1700 },
      { plane: 'detail:front', dx: 780, dy: 100, sx: 0, sy: 800, w: 780, h: 1700 },
    ])
  } finally {
    vi.unstubAllGlobals()
  }
})
