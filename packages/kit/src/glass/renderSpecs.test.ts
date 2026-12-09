import { describe, expect, it } from 'vitest'
import { createRenderSpecs, type RuntimeGeometry } from '../../../glass/dist/renderSpecs.js'
import { GLASS_OVERSCAN_X_PX, GLASS_OVERSCAN_Y_PX } from './lens/Scene.tsx'

const geometry: RuntimeGeometry = {
  bottomInset: 34,
  physicalTopInset: 62,
  circleSize: 44,
  circleY: 8,
  dockHeight: 60,
  dockRadius: 30,
  dockWidth: 370,
  dockX: 16,
  dockY: 706,
  height: 812,
  leftX: 16,
  rightX: 342,
  surfaceMode: 'chrome',
  width: 402,
}

// Moved from lens/directPresentLayout.test.ts with the render specs. The band, clip-band
// and mirror cases were removed with the WebGL runtime they tested.
describe('measured-reference lens-split geometry', () => {
  it('keeps dock and both circles in stable render order', () => {
    const specs = createRenderSpecs(geometry)
    expect(specs.map(spec => spec.id)).toEqual(['dock', 'left', 'right'])
  })

  it('keeps bridge overscan on every retained region texture', () => {
    for (const spec of createRenderSpecs(geometry)) {
      expect(spec.sampleWidth - spec.frameWidth).toBe(GLASS_OVERSCAN_X_PX * 2)
      expect(spec.sampleHeight - spec.frameHeight).toBe(GLASS_OVERSCAN_Y_PX * 2)
    }
  })

  it('adds the resting selection to the dock source without another surface texture', () => {
    const specs = createRenderSpecs({ ...geometry, tabBarSelectedIndex: 2 })
    expect(specs.map(spec => spec.id)).toEqual(['dock', 'left', 'right'])
    expect(specs[0].tabSelection).toMatchObject({
      blurSigmaCssPx: 4.5,
      capsule: { centerX: 223, centerY: 31, halfHeight: 26, halfWidth: 48, radius: 26 },
      materialMix: 1,
    })
    expect(specs.slice(1).every(spec => spec.tabSelection === undefined)).toBe(true)
  })

  it('omits the selection pass when the tab bar is not rendered', () => {
    expect(createRenderSpecs(geometry).every(spec => spec.tabSelection === undefined)).toBe(true)
  })
})
