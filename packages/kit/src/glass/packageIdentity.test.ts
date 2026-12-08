import { describe, expect, it, vi } from 'vitest'
import { Glass as PackageGlass, defineNamespace as packageNamespace } from '@satinhq/glass'
import { Glass } from '../public/glassValue.ts'
import { defineNamespace } from '../motion/matchedGeometry.tsx'
import { announceAnimation } from '../motion/animate.ts'
import { observeAnimations } from '../../../glass/dist/motion/animate.js'
import { SupersededImage } from '../image/resource.ts'
import { SupersededImage as PackageSupersededImage } from '../../../glass/dist/supersededImage.js'
import { getGlassErrors } from './errors.ts'
import { getGlassErrors as packageErrors } from '../../../glass/dist/errors.js'

describe('glass package ownership', () => {
  it('shares public values and namespace constructors with Satin', () => {
    expect(Glass).toBe(PackageGlass)
    expect(defineNamespace).toBe(packageNamespace)
    expect(Glass.regular).toBe(PackageGlass.regular)
  })

  it('delivers Satin animation notifications to package observers', () => {
    const element = {} as Element
    const listener = vi.fn()
    const dispose = observeAnimations(element, listener)
    announceAnimation(element)
    expect(listener).toHaveBeenCalledTimes(1)
    dispose()
    announceAnimation(element)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('preserves cancellation identity and the error history owner', () => {
    expect(new SupersededImage('replaced')).toBeInstanceOf(PackageSupersededImage)
    expect(getGlassErrors).toBe(packageErrors)
  })
})
