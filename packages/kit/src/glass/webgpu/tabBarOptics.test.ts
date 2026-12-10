import { expect, it } from 'vitest'
import type { SurfaceRenderSpec } from '../../../../glass/dist/renderSpecs.js'
import type { RasterSetup } from '../../../../glass/dist/worker/protocol.js'
import type { Target } from '../../../../glass/dist/webgpu/passes.js'
import {
  encodeTabSelection,
  tabMaterialBounds,
  usesAreaMips,
  usesBarKernel,
} from '../../../../glass/dist/webgpu/rasterMaterial.js'
import {
  materialUniforms,
  selectionBaseUniforms,
  usesTabBarOptics,
  type ResultLayout,
} from '../../../../glass/dist/webgpu/rasterUniforms.js'
import { materialUniformValues } from '../../../../glass/dist/lens/materialUniforms.js'
import { shaders } from '../../../../glass/dist/webgpu/shaders.js'
import { pressedRegionSpec } from '../../../../glass/dist/webgpu/regionScene.js'
import { controlBlur } from '../../../../glass/dist/webgpu/controlRim.js'
import {
  FIELD_MOTION_DURATION,
  ZERO_FIELD_VELOCITY,
  followFieldTarget,
  sampleFieldMember,
} from '../../../../glass/dist/fieldMotion.js'

// The tab bar's optics (fitted to the native tab bar) belong to the tab bar. The morph engine's
// glass (buttons, a merged group, a button opening into its menu) and every other bar surface keep
// the optics the morph build was approved on: with the tab bar's optics an open menu's backdrop
// read sharper and brighter than in that build.

const capsule = { centerX: 60, centerY: 22, halfWidth: 60, halfHeight: 22, radius: 22 }
const surface = (overrides: Partial<SurfaceRenderSpec>): SurfaceRenderSpec => ({
  id: 'dock',
  frameX: 20,
  frameY: 20,
  frameWidth: 120,
  frameHeight: 44,
  radius: 22,
  sampleWidth: 160,
  sampleHeight: 84,
  sampleInsetX: 20,
  sampleInsetY: 20,
  shaderAperture: true,
  materialMix: 1,
  materialProfile: 'chrome',
  shape: { blendRadius: 0, rimAlpha: 1, whiteMix: 0, first: capsule },
  ...overrides,
})
const tabBar = surface({ id: 'dock' })
const toolbarButton = surface({ id: 'right' })
const glassButton = surface({ id: 'region:button' })
const openMenu = surface({
  id: 'region:menu',
  shape: {
    blendRadius: 20,
    rimAlpha: 1,
    whiteMix: 0,
    first: capsule,
    members: [capsule, { ...capsule, centerY: 120, halfHeight: 94 }],
  },
})

it('bounds tab fragment work around every moving capsule without shrinking its sampled backdrop', () => {
  const spec = surface({
    sampleInsetY: 128,
    sampleHeight: 512,
    tabSelection: { capsule, materialMix: 1, blurSigmaCssPx: 4, lensMix: 0 },
    shape: {
      ...tabBar.shape,
      blendRadius: 40,
      members: [capsule, { ...capsule, centerY: 200, halfHeight: 30 }],
    },
  })
  expect(tabMaterialBounds(spec)).toEqual([-54, 54, 268, 378])
  expect(spec.sampleHeight).toBe(512)
  expect(spec.sampleInsetY).toBe(128)
  expect(tabMaterialBounds(openMenu)).toBeUndefined()
  expect(tabMaterialBounds(toolbarButton)).toBeUndefined()
})

function uniformsFor(spec: SurfaceRenderSpec, appearance: 'light' | 'dark' = 'dark') {
  const pyramid = { width: 80, height: 42 } as Target
  const layout = {
    spec,
    appearance,
    resolution: 1,
    sampleWidth: spec.sampleWidth,
    sampleHeight: spec.sampleHeight,
  } as ResultLayout
  return materialUniforms(layout, {} as RasterSetup, pyramid, 0.5)
}

it('gives the tab bar its optics and keeps every other bar surface on the morph build optics', () => {
  for (const spec of [tabBar, toolbarButton, glassButton, openMenu])
    expect(usesBarKernel(spec)).toBe(true)
  expect(usesTabBarOptics(tabBar)).toBe(true)
  expect(uniformsFor(tabBar).uTabBarOptics).toEqual([1, 1])
  for (const spec of [toolbarButton, glassButton, openMenu]) {
    expect(usesTabBarOptics(spec)).toBe(false)
    expect(uniformsFor(spec).uTabBarOptics).toEqual([0, 1])
  }
})

it('builds every bar surface on the same size-independent pyramid (areaMips.ts)', () => {
  for (const spec of [tabBar, toolbarButton, glassButton, openMenu])
    expect(usesAreaMips(spec)).toBe(true)
})

it('builds the area-average pyramid only for a surface the bar kernel draws', () => {
  expect(usesAreaMips(surface({ id: 'dock', materialProfile: 'menu' }))).toBe(false)
  expect(usesAreaMips(surface({ id: 'dock', variant: 'clear' }))).toBe(false)
  expect(usesAreaMips(surface({ id: 'dock', treatment: 'sheet' }))).toBe(false)
})

it('keeps the bar optics uniforms at the end of the packed layout', () => {
  expect(shaders.bar.uniforms.slice(-7)).toEqual([
    'uTabBarOptics',
    'uControlRim',
    'uControlSpecular',
    'uControlSize',
    'uControlTransmission',
    'uSearchMixture',
    'uControlBlur',
  ])
})

it('switches each tab bar optic in the bar shader on uTabBarOptics', () => {
  const wgsl = shaders.bar.wgsl
  expect(wgsl).toContain('return (global.uTabBarOptics_slot.x > 0.5f);')
  // Half-resolution detail: every bar surface samples the 0.5x pyramid once at lod 0 without
  // bypassing to the full-resolution source texture.
  expect(wgsl).toContain('if (level_2 <= 0f) {\n        return materialMip(uv_2, 0f);\n    }')
  expect(wgsl).not.toContain('materialSharp')
  expect(shaders.bar.textures).toEqual(['uTexture'])
  // Wide fill is shared by regular controls; the independently measured search row opts out.
  expect(wgsl).toContain('if (global.uTabBarOptics_slot.y > 0.5)')
  expect(wgsl).toContain('fill = materialFill(uv_7, lod);')
  expect(wgsl).toContain('fill = materialTwoTapFill(uv_7, lod);')
  expect(
    uniformsFor(surface({ id: 'region:search', materialProfile: 'searchField' })).uTabBarOptics,
  ).toEqual([0, 0])
  // Highlight band: the 0.25 floor stays everywhere but the tab bar.
  expect(wgsl).toContain('select((0.25f + (0.75f * _e135)), _e135, tabBarOptics())')
  // Hardware interior shading is shared by all regular controls.
  expect(wgsl).toContain('P = P * (1.0 - controlInteriorShade(signedPt_7, n_9))')
  // Dark bar bright-detail suppression matches dark-menu ([8, 0, 0.9, 0.5] -> 5% passthrough),
  // aligning dark interior white-text contrast with measured iPhone 16e iOS 27 captures.
  expect(materialUniformValues('bar', 'dark').uMaterialBlurFill).toEqual([8, 0, 0.9, 0.5])
  expect(materialUniformValues('menu', 'dark').uMaterialBlurFill.map(v => +v.toFixed(4))).toEqual([
    8, 0, 0.9, 0.5,
  ])
  // Resting regular bar and menu surfaces carry zero chromatic aberration, so the spectrum pass
  // takes its single-diagonal fast path on every resting pixel.
  for (const surfaceKind of ['bar', 'menu'] as const) {
    for (const appearance of ['light', 'dark'] as const) {
      expect(materialUniformValues(surfaceKind, appearance).uMaterialAberration[0]).toBe(0)
    }
  }
})

it('hands the resting selection to a separately rendered lens without changing its rest material', () => {
  const pill = surface({
    tabSelection: {
      capsule,
      materialMix: 1,
      blurSigmaCssPx: 4,
      lensMix: 0,
    },
  })
  const layout = {
    spec: pill,
    appearance: 'dark',
    resolution: 1,
    sampleWidth: 160,
    sampleHeight: 84,
  } as ResultLayout
  const target = { width: 160, height: 84 } as Target
  expect(selectionBaseUniforms(layout, target).uMaterialMix).toBe(1)
  layout.spec = {
    ...pill,
    tabSelection: { ...pill.tabSelection!, restMix: 0 },
  } as SurfaceRenderSpec
  expect(selectionBaseUniforms(layout, target).uMaterialMix).toBe(0)
})

it('registers fractional bar contours on output pixels independently of pyramid rounding', () => {
  for (const resolution of [2, 3])
    for (const sampleWidth of [124.5, 124 + 1 / 3, 160]) {
      const spec = surface({ id: 'region:button', sampleWidth })
      const layout = {
        spec,
        appearance: 'dark',
        resolution,
        sampleWidth,
        sampleHeight: spec.sampleHeight,
      } as ResultLayout
      const pyramid = { width: 256, height: 128 } as Target
      const values = materialUniforms(layout, {} as RasterSetup, pyramid, 0.5)
      const filterScale = values.__filterScale as readonly number[]
      // The pixel centre at x=19.75 pt must stay there; coarse source storage
      // previously moved it inward, attenuating the half-point exterior line.
      expect((19.75 / sampleWidth) * filterScale[0]! * sampleWidth).toBeCloseTo(19.75, 10)
      expect(filterScale).toEqual([1, 1])
    }
})

it('enables the constant search mixture only for the light field', () => {
  const search = surface({ id: 'region:search', materialProfile: 'searchField' })
  expect(uniformsFor(search, 'light').uTabBarOptics).toEqual([0, 1])
  expect((uniformsFor(search, 'light').uSearchMixture as readonly number[])[2]).toBe(1)
  expect((uniformsFor(search, 'dark').uSearchMixture as readonly number[])[2]).toBe(0)
  expect(uniformsFor(search, 'dark').uTabBarOptics).toEqual([0, 0])
  for (const appearance of ['light', 'dark'] as const) {
    expect((uniformsFor(toolbarButton, appearance).uSearchMixture as readonly number[])[2]).toBe(0)
    expect(uniformsFor(search, appearance).uControlTransmission).toEqual([0, 1, 0, 0])
    expect(
      (uniformsFor(toolbarButton, appearance).uControlTransmission as readonly number[])[3],
    ).toBe(1)
    expect(uniformsFor(toolbarButton, appearance).uControlBlur).toEqual([0, 0, 0, 0])
    expect(uniformsFor(tabBar, appearance).uControlBlur).toEqual([0, 0, 0, 0])
    expect(uniformsFor(search, appearance).uControlBlur).toEqual([0, 0, 0, 0])
    expect(uniformsFor(openMenu, appearance).uControlBlur).toEqual([0, 0, 0, 0])
  }
  const cardSpec = (shortSide: number) =>
    surface({
      id: `region:card-${shortSide}`,
      frameWidth: 300,
      frameHeight: shortSide,
      sampleWidth: 340,
      sampleHeight: shortSide + 40,
      shape: {
        blendRadius: 0,
        rimAlpha: 1,
        whiteMix: 0,
        first: {
          centerX: 150,
          centerY: shortSide / 2,
          halfWidth: 150,
          halfHeight: shortSide / 2,
          radius: 24,
        },
      },
    })
  const card72 = cardSpec(72)
  const card80 = cardSpec(80)
  const card120 = cardSpec(120)
  const card160 = cardSpec(160)
  const card240 = cardSpec(240)
  for (const appearance of ['light', 'dark'] as const) {
    const b72 = uniformsFor(card72, appearance).uControlBlur as readonly number[]
    const b80 = uniformsFor(card80, appearance).uControlBlur as readonly number[]
    const b120 = uniformsFor(card120, appearance).uControlBlur as readonly number[]
    const b160 = uniformsFor(card160, appearance).uControlBlur as readonly number[]
    const b240 = uniformsFor(card240, appearance).uControlBlur as readonly number[]
    expect(b72[0]).toBeGreaterThan(0)
    expect(b80[0]).toBeGreaterThan(b72[0]!)
    expect(b120[0]).toBeGreaterThanOrEqual(b80[0]!)
    expect(b120[1]).toBeGreaterThan(b80[1]!)
    expect(b120[2]).toBeGreaterThan(b80[2]!)
    expect(b160[1]).toBeGreaterThan(b120[1]!)
    expect(b160[2]).toBeGreaterThan(b120[2]!)
    expect(b240).toEqual(b160)
    expect(b80).toEqual(uniformsFor(card80, 'dark').uControlBlur)
    // Rim-bend support caps at 20.0 pt above ~78.9 pt and amplitude holds at 57.12 pt above 120 pt.
    const t80 = uniformsFor(card80, appearance).uControlTransmission as readonly number[]
    const t120 = uniformsFor(card120, appearance).uControlTransmission as readonly number[]
    const t160 = uniformsFor(card160, appearance).uControlTransmission as readonly number[]
    const t240 = uniformsFor(card240, appearance).uControlTransmission as readonly number[]
    expect(t80[1]).toBe(20.0)
    expect(t120[1]).toBe(20.0)
    expect(t120[0]).toBeCloseTo(57.12, 6)
    expect(t160).toEqual(t120)
    expect(t240).toEqual(t120)
  }
  const largeSearch = surface({
    id: 'region:search',
    materialProfile: 'searchField',
    frameWidth: 300,
    frameHeight: 80,
    shape: card80.shape,
  })
  expect(uniformsFor(largeSearch, 'light').uControlBlur).toEqual([0, 0, 0, 0])
  expect(uniformsFor(largeSearch, 'dark').uControlBlur).toEqual([0, 0, 0, 0])

  // S1: a 60 x 56 pt interactive button grows past 64 pt during press-and-hold (including spring
  // overshoot), and a 68 x 68 pt surface squished below 64 pt via negative pose keeps its resting
  // frame's uControlBlur so blur never fades in or drops out mid-drag on single regions.
  const button56 = surface({
    id: 'region:button-56',
    frameWidth: 60,
    frameHeight: 56,
    sampleWidth: 100,
    sampleHeight: 96,
    shape: {
      blendRadius: 0,
      rimAlpha: 1,
      whiteMix: 0,
      first: { centerX: 30, centerY: 28, halfWidth: 30, halfHeight: 28, radius: 28 },
    },
  })
  for (const amount of [1.0, 1.2]) {
    const held = pressedRegionSpec(button56, amount, 'button')
    expect(held.shape.first.halfHeight * 2).toBeGreaterThan(64)
    expect(uniformsFor(held, 'dark').uControlBlur).toEqual([0, 0, 0, 0])
    expect(uniformsFor(held, 'light').uControlBlur).toEqual([0, 0, 0, 0])
  }
  const card68 = cardSpec(68)
  const squished = pressedRegionSpec(card68, 0, 'surface', 0, { x: 0, y: 0, width: -6, height: -6 })
  expect(squished.shape.first.halfHeight * 2).toBeLessThan(64)
  expect(uniformsFor(squished, 'dark').uControlBlur).toEqual(
    uniformsFor(card68, 'dark').uControlBlur,
  )
  expect(uniformsFor(squished, 'light').uControlBlur).toEqual(
    uniformsFor(card68, 'light').uControlBlur,
  )

  // Multi-member morph fields carry every member's resting short side in uMorphRest0..3 so the
  // bar shader evaluates per-pixel blur, refraction, and size response commutatively across
  // mixed-size members and preserves resting blur across press growth inside containers.
  const smallMember = {
    centerX: 22,
    centerY: 22,
    halfWidth: 22,
    halfHeight: 22,
    radius: 22,
    restShortSide: 44,
  }
  const button56Member = {
    centerX: 30,
    centerY: 28,
    halfWidth: 30,
    halfHeight: 28,
    radius: 28,
    restShortSide: 56,
  }
  const cardFirstMorph = surface({
    id: 'region:morph-card-first',
    frameWidth: 300,
    frameHeight: 140,
    shape: {
      blendRadius: 20,
      rimAlpha: 1,
      whiteMix: 0,
      first: card80.shape.first,
      members: [card80.shape.first, smallMember],
    },
  })
  const smallFirstMorph = surface({
    id: 'region:morph-small-first',
    frameWidth: 300,
    frameHeight: 140,
    shape: {
      blendRadius: 20,
      rimAlpha: 1,
      whiteMix: 0,
      first: smallMember,
      members: [smallMember, card80.shape.first],
    },
  })
  expect(uniformsFor(cardFirstMorph, 'dark').uMorphRest0).toEqual([80, 44, 0, 0])
  expect(uniformsFor(smallFirstMorph, 'dark').uMorphRest0).toEqual([44, 80, 0, 0])
  // Pressing a 56 pt grouped button past 64 pt keeps its resting short side (56 pt) in uMorphRest0.
  const groupedButton = surface({
    id: 'region:morph-grouped-btn',
    frameWidth: 300,
    frameHeight: 140,
    shape: {
      blendRadius: 20,
      rimAlpha: 1,
      whiteMix: 0,
      first: card80.shape.first,
      members: [card80.shape.first, button56Member],
    },
  })
  const pressedGrouped = pressedRegionSpec(groupedButton, 1.2, 'button', 1)
  expect(pressedGrouped.shape.members![1]!.halfHeight * 2).toBeGreaterThan(64)
  expect(uniformsFor(pressedGrouped, 'dark').uMorphRest0).toEqual([80, 56, 0, 0])
  expect(uniformsFor(pressedGrouped, 'light').uMorphRest0).toEqual([80, 56, 0, 0])

  // Behavioural check: only light bar surfaces cross the > 12 two-scale
  // fill gate (with uTabBarOptics[1] > 0.5); dark bar and light/dark searchField do not.
  const entersTwoScale = (spec: SurfaceRenderSpec, appearance: 'light' | 'dark') => {
    const u = uniformsFor(spec, appearance)
    return (
      (u.uTabBarOptics as readonly number[])[1]! > 0.5 &&
      (u.uMaterialBlurFill as readonly number[])[0]! > 12
    )
  }
  expect(entersTwoScale(tabBar, 'light')).toBe(true)
  expect(entersTwoScale(toolbarButton, 'light')).toBe(true)
  expect(entersTwoScale(glassButton, 'light')).toBe(true)
  expect(entersTwoScale(card80, 'light')).toBe(true)
  expect(entersTwoScale(card160, 'light')).toBe(true)
  expect(entersTwoScale(tabBar, 'dark')).toBe(false)
  expect(entersTwoScale(toolbarButton, 'dark')).toBe(false)
  expect(entersTwoScale(glassButton, 'dark')).toBe(false)
  expect(entersTwoScale(card160, 'dark')).toBe(false)
  expect(entersTwoScale(largeSearch, 'light')).toBe(false)
  expect(entersTwoScale(largeSearch, 'dark')).toBe(false)
})

it('interpolates restShortSide smoothly across field resize springs without breaking press invariance', () => {
  const small = {
    centerX: 100,
    centerY: 100,
    halfWidth: 30,
    halfHeight: 30,
    radius: 30,
    restShortSide: 60,
  }
  const large = {
    centerX: 100,
    centerY: 100,
    halfWidth: 60,
    halfHeight: 60,
    radius: 24,
    restShortSide: 120,
  }
  // Growing 60 -> 120 pt: frame 1 stays below 64 pt (no frame-1 blur pop), ramps smoothly, settles at 120.
  const grow16 = sampleFieldMember(small, large, ZERO_FIELD_VELOCITY, 16)
  const grow120 = sampleFieldMember(small, large, ZERO_FIELD_VELOCITY, 120)
  const grow260 = sampleFieldMember(small, large, ZERO_FIELD_VELOCITY, 260)
  const growDone = sampleFieldMember(small, large, ZERO_FIELD_VELOCITY, FIELD_MOTION_DURATION)
  expect(grow16.value.restShortSide!).toBeGreaterThan(60)
  expect(grow16.value.restShortSide!).toBeLessThan(64)
  expect(controlBlur(grow16.value.restShortSide!, grow16.value.restShortSide!)[0]).toBe(0)
  expect(grow120.value.restShortSide!).toBeGreaterThan(grow16.value.restShortSide!)
  expect(grow260.value.restShortSide!).toBeGreaterThan(grow120.value.restShortSide!)
  expect(grow120.velocity.restShortSide!).toBeGreaterThan(0)
  expect(growDone.value.restShortSide).toBe(120)

  // Shrinking 120 -> 60 pt: frame 1 keeps blur near 120 pt instead of dropping instantly to 0.
  const shrink16 = sampleFieldMember(large, small, ZERO_FIELD_VELOCITY, 16)
  const shrink120 = sampleFieldMember(large, small, ZERO_FIELD_VELOCITY, 120)
  const shrinkDone = sampleFieldMember(large, small, ZERO_FIELD_VELOCITY, FIELD_MOTION_DURATION)
  expect(shrink16.value.restShortSide!).toBeGreaterThan(115)
  expect(controlBlur(shrink16.value.restShortSide!, shrink16.value.restShortSide!)[0]).toBe(1)
  expect(shrink120.value.restShortSide!).toBeLessThan(shrink16.value.restShortSide!)
  expect(shrinkDone.value.restShortSide).toBe(60)

  // Reduced motion snaps immediately to target restShortSide.
  expect(sampleFieldMember(small, large, ZERO_FIELD_VELOCITY, 16, true).value.restShortSide).toBe(
    120,
  )

  // Mid-flight retarget keeps restShortSide continuous with carried velocity.
  const retargeted = sampleFieldMember(grow120.value, small, grow120.velocity, 16)
  expect(Math.abs(retargeted.value.restShortSide! - grow120.value.restShortSide!)).toBeLessThan(10)
  const retargetedFromRest = sampleFieldMember(grow120.value, small, ZERO_FIELD_VELOCITY, 16)
  expect(retargeted.value.restShortSide!).toBeGreaterThan(retargetedFromRest.value.restShortSide!)

  // followFieldTarget tracks moving targets on restShortSide.
  const followed = followFieldTarget(small, small, large)
  expect(followed.restShortSide).toBe(120)

  // Pressing a sampled member still preserves its interpolated restShortSide (no blur added by press).
  const btn56 = {
    centerX: 100,
    centerY: 100,
    halfWidth: 30,
    halfHeight: 28,
    radius: 28,
    restShortSide: 56,
  }
  const sampledBtn = sampleFieldMember(btn56, btn56, ZERO_FIELD_VELOCITY, 16).value
  const field = surface({
    id: 'region:morph-spring-press',
    frameWidth: 300,
    frameHeight: 140,
    shape: { blendRadius: 20, rimAlpha: 1, whiteMix: 0, first: sampledBtn, members: [sampledBtn] },
  })
  const pressed = pressedRegionSpec(field, 1.2, 'button', 0)
  expect(pressed.shape.members![0]!.halfHeight * 2).toBeGreaterThan(64)
  expect(pressed.shape.members![0]!.restShortSide).toBe(56)
  expect(uniformsFor(pressed, 'dark').uMorphRest0).toEqual([56, 0, 0, 0])
})

it('skips resting-pill blur and pill passes when restMix reaches 0 under the lifted lens', () => {
  const makeTarget = (width: number, height: number) =>
    ({
      width,
      height,
      texture: { createView: () => ({}) },
    }) as unknown as Target
  const targets = {
    source: makeTarget(160, 84),
    material: makeTarget(160, 84),
    composed: makeTarget(160, 84),
    horizontal: makeTarget(40, 21),
    vertical: makeTarget(40, 21),
    result: makeTarget(160, 84),
  }
  const runForRestMix = (restMix: number) => {
    const kernels: string[] = []
    const passes = {
      copyDraw: () => ({ kind: 'copy' }),
      drawPass: () => {},
      kernel: (_enc: unknown, name: string) => {
        kernels.push(name)
      },
      kernelDraw: () => ({ kind: 'kernel' }),
    }
    const graph = {
      publishedReadWithin: () => false,
      publish: () => {},
      mark: () => {},
    }
    const spec = surface({
      tabSelection: { capsule, materialMix: 1, blurSigmaCssPx: 4, lensMix: 0, restMix },
    })
    encodeTabSelection(
      {} as GPUCommandEncoder,
      passes as never,
      targets,
      graph as never,
      {
        spec,
        appearance: 'dark',
        resolution: 1,
        width: spec.sampleWidth,
        height: spec.sampleHeight,
        sampleWidth: spec.sampleWidth,
        sampleHeight: spec.sampleHeight,
        local: false,
        resultSampleX: 0,
        resultSampleY: 0,
        resultWidth: spec.sampleWidth,
        resultHeight: spec.sampleHeight,
      } as unknown as ResultLayout,
      'base',
      restMix === 0,
    )
    return kernels
  }
  expect(runForRestMix(1)).toEqual(['gaussian', 'gaussian', 'pill'])
  expect(runForRestMix(0)).toEqual([])
})
