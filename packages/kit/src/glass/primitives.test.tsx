import { describe, expect, it } from 'vitest'
import type { GlassBarProps } from './GlassBar.tsx'
import { type TabBarItem, type TabBarProps } from './TabBar.tsx'
import { resolveTabBarModel, tabBarGeometry } from './tabBarModel.ts'

const items: readonly TabBarItem[] = [
  { icon: 'A', id: 'alpha', label: 'Alpha' },
  { icon: 'B', id: 'beta', label: 'Beta' },
  { icon: 'C', id: 'gamma', label: 'Gamma' },
]

describe('glass primitive props', () => {
  it('lays out any bar with its end selections inside the bar and the tabs evenly between', () => {
    for (const width of [188, 274, 320, 348, 360, 378, 398, 640])
      for (let count = 2; count <= 5; count++)
        for (const intrinsic of [false, true])
          for (const search of [false, true]) {
            const { centres, selectionWidth, row } = tabBarGeometry({
              width,
              count,
              intrinsic,
              search,
            })
            expect(centres[0]! - selectionWidth / 2).toBeCloseTo(4, 9)
            expect(centres.at(-1)! + selectionWidth / 2).toBeCloseTo(width - 4, 9)
            const spacing = centres[1]! - centres[0]!
            centres.forEach((centre, index) => {
              expect(centre - centres[0]!).toBeCloseTo(spacing * index, 9)
              // Each tappable cell is centred on its selection and inside the bar.
              expect(row.x + (row.cell + row.gap) * index + row.cell / 2).toBeCloseTo(centre, 9)
            })
            expect(row.x).toBeGreaterThanOrEqual(-1e-9)
            expect(row.x + row.width).toBeLessThanOrEqual(width + 1e-9)
            expect(row.gap).toBeGreaterThanOrEqual(-1e-9)
          }
  })

  it('matches native bars measured at 375, 390, 393, 402, 420 and 440 pt', () => {
    // [bar width, items, hugs its items, has Search, native selection width, native first label
    // centre from the bar's left edge]
    // 390: iPhone 16e (device and native frames); 375, 393: iPhone 13 mini and 16; 402, 420, 440:
    // the 402, 420 and 440 pt iPhones of the iPhone 17 line (native frames).
    const native = [
      [333, 4, false, false, 88.25, 48.13],
      [348, 4, false, false, 92.07, 49.94],
      [351, 4, false, false, 92.75, 50.38],
      [360, 4, false, false, 95, 51.66],
      [378, 4, false, false, 99.5, 53.66],
      [398, 4, false, false, 104.5, 56.34],
      // Five short labels (widest 20.67 pt): 20 pt overlap up to 351 pt, proportional from 360.
      [333, 5, false, false, 81, 44.5],
      [348, 5, false, false, 84, 46],
      [351, 5, false, false, 84.6, 46.3],
      [360, 5, false, false, 77, 42.66],
      [378, 5, false, false, 80.6, 44.34],
      [398, 5, false, false, 84.6, 46.34],
      [398, 5, false, true, 84.6, 46.34],
      [348, 4, false, true, 95.06, 51.5],
      [360, 4, false, true, 98, 53],
      [378, 4, false, true, 102.5, 55.34],
      [398, 4, false, true, 107.5, 57.66],
      [188, 2, true, false, 94, 51],
      [274, 3, true, false, 94, 51],
      [360, 3, true, false, 122.67, 65.34],
      [378, 3, true, false, 128.67, 68.34],
      [392, 3, true, false, 133.33, 70.66],
    ] as const
    for (const [width, count, intrinsic, search, selection, first] of native) {
      const geometry = tabBarGeometry({ width, count, intrinsic, search })
      expect(Math.abs(geometry.selectionWidth - selection)).toBeLessThan(0.15)
      expect(Math.abs(geometry.centres[0]! - first)).toBeLessThan(0.2)
    }
    // Native also widens five-item selections for longer labels, which this rule does not
    // follow: with "Specular" (44.67 pt) 77.67 on 360 pt, and on 348 pt that tab's 85.57
    // beside 83.61.
    expect(tabBarGeometry({ width: 360, count: 5, intrinsic: false }).selectionWidth).toBe(77)
    expect(tabBarGeometry({ width: 348, count: 5, intrinsic: false }).selectionWidth).toBe(84)
  })

  it('resolves a controlled tab selection without mutating item order', () => {
    expect(resolveTabBarModel(items, 'beta')).toEqual({ selectedIndex: 1 })
    expect(items.map(item => item.id)).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('rejects ambiguous or unregistered controlled tab props', () => {
    expect(() =>
      resolveTabBarModel([...items, { ...items[0]!, label: 'Duplicate' }], 'alpha'),
    ).toThrow('duplicated')
    expect(() => resolveTabBarModel(items, 'missing')).toThrow('not registered')
    expect(() => resolveTabBarModel(items.slice(0, 1), 'alpha')).toThrow('between two and five')
  })

  it('keeps material variants and controlled selection explicit in the type surface', () => {
    const bar: GlassBarProps = { title: 'Title', variant: 'clear' }
    const tabs: TabBarProps = {
      items,
      onSelect() {},
      selected: 'alpha',
      variant: 'regular',
    }
    const compileInvalidProps = () => {
      // @ts-expect-error GlassBar exposes only measured semantic variants.
      const invalidBar: GlassBarProps = { title: 'Title', variant: 'thick' }
      // @ts-expect-error TabBar is controlled and requires onSelect.
      const invalidTabs: TabBarProps = { items, selected: 'alpha' }
      return { invalidBar, invalidTabs }
    }

    expect(bar.variant).toBe('clear')
    expect(tabs.selected).toBe('alpha')
    expect(compileInvalidProps).toBeTypeOf('function')
  })
})
