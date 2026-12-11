import { tabGlyphContextStyle } from '../../../../glass/dist/lens/tabGlyphColours.js'
import selectionRecipes from '../../../../glass/dist/lens/selectionParameters.json'
import { describe, expect, it } from 'vitest'
import { glyphVibrancy, tabGlyphVibrancy } from '../../../../glass/dist/webgpu/rasterUniforms.js'
import {
  stableTabSelection,
  tabSelectionCapsule,
} from '../../../../glass/dist/lens/tabSelectionMaterial.js'

describe('resting tab selection material', () => {
  it('keeps the measured contour correction finite and narrower than one point', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const contour = selectionRecipes[appearance].contour
      expect(contour.width).toBeGreaterThan(0)
      expect(contour.width).toBeLessThan(1)
      expect(Number.isFinite(contour.center)).toBe(true)
      expect(contour.angular).toHaveLength(4)
      expect(contour.angular.every(Number.isFinite)).toBe(true)
    }
  })

  it('calibrates the SDF to the measured 98 by 54 visible capsule at each native tab centre', () => {
    expect(
      [0, 1, 2, 3].map(index => ({
        ...stableTabSelection('light'),
        capsule: tabSelectionCapsule(index),
      })),
    ).toMatchObject([
      {
        blurSigmaCssPx: 4.5,
        capsule: { centerX: 53, centerY: 31, halfHeight: 26, halfWidth: 48, radius: 26 },
      },
      { blurSigmaCssPx: 4.5, capsule: { centerX: 138 } },
      { blurSigmaCssPx: 4.5, capsule: { centerX: 223 } },
      { blurSigmaCssPx: 4.5, capsule: { centerX: 308 } },
    ])
  })

  it('matches the selected ink measured on iPhone over a flat dark card and a white card', () => {
    const channels = (value: string) => value.slice(4, -1).split(' ').map(Number)
    const near = (value: string, expected: number[]) =>
      channels(value).forEach((channel, i) =>
        expect(Math.abs(channel - expected[i]!)).toBeLessThan(3),
      )
    near(
      tabGlyphContextStyle('dark', [28 / 255, 28 / 255, 30 / 255])['--tab-selected-icon'],
      [21, 166, 255],
    )
    near(tabGlyphContextStyle('light', [1, 1, 1])['--tab-selected-icon'], [0, 131, 248])
    expect(tabGlyphContextStyle('light', [0, 0, 0])['--tab-unselected-icon']).toBe(
      'rgb(0.000 0.000 0.000)',
    )
    expect(tabGlyphContextStyle('dark', [10 / 255, 132 / 255, 1])).toMatchObject({
      '--tab-selected-icon': 'rgb(126.272 250.412 253.082)',
      '--tab-unselected-icon': 'rgb(241.943 254.490 254.738)',
    })
  })
})

it('preserves explicit app tint across appearance and sampled backdrops', () => {
  for (const appearance of ['light', 'dark'] as const) {
    for (const backdrop of [
      [0, 0, 0],
      [1, 1, 1],
      [0.1, 0.5, 1],
    ]) {
      const defaults = tabGlyphContextStyle(appearance, backdrop)
      const tinted = tabGlyphContextStyle(appearance, backdrop, '#d9480f')
      expect(tinted['--tab-selected-icon']).toBe('#d9480f')
      expect(tinted['--tab-selected-label']).toBe('#d9480f')
      expect(tinted['--tab-unselected-icon']).toBe(defaults['--tab-unselected-icon'])
      expect(tinted['--tab-unselected-label']).toBe(defaults['--tab-unselected-label'])
    }
  }
})

it('brightens the tab lens ink only for the default dark ink, leaving other lenses as they were', () => {
  const lift = (values: readonly number[]) => values[2] ?? 0
  expect(lift(tabGlyphVibrancy('dark'))).toBeGreaterThan(30 / 255)
  expect(lift(tabGlyphVibrancy('light'))).toBe(0)
  // An author tint keeps its own colour inside the lens.
  expect(lift(tabGlyphVibrancy('dark', false))).toBe(0)
  // Other lenses (a search scope thumb, buttons) keep the shared glass ink offsets.
  expect(glyphVibrancy('light')).toEqual([13 / 255, 10 / 255])
  expect(glyphVibrancy('dark')).toEqual([-4 / 255, 0])
})
