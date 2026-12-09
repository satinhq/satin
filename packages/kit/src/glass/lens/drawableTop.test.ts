import { expect, it } from 'vitest'
import { lowerShapeTop } from '../../../../glass/dist/lens/drawableTop.js'
it('lowers a growing lift lens instead of cutting it', () => {
  const lens = { centerY: 50, halfHeight: 32 }
  expect(lowerShapeTop(lens, -21)).toEqual({ centerY: 53, halfHeight: 32 })
  expect(lowerShapeTop(lens, 0)).toBe(lens)
})
