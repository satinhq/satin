import { expect, it } from 'vitest'
import type { SurfaceRenderSpec } from '../../../../glass/dist/renderSpecs.js'
import { liftLighting, sharedLiftUniforms } from '../../../../glass/dist/webgpu/rasterUniforms.js'
import { shaders } from '../../../../glass/dist/webgpu/shaders.js'
import { createRenderSpecs, type RuntimeGeometry } from '../../../../glass/dist/renderSpecs.js'
import { LensPress } from '../../../../glass/dist/lens/lensPress.js'

// A held Toggle/Slider thumb is the tab selection's lens with its own fitted parameters, not a
// second material. Native (control-lift r3, 3x native reference stills) samples outward along the capsule
// normal (~3.5 pt at 9 pt inside), so the track reads slightly minified with the row showing as dark
// bands inside the rim; the tab lens pulls inward (magnifies) with an outward edge band.
const spec = {} as SurfaceRenderSpec

it('gives the control lens an outward field and leaves the tab lens unchanged', () => {
  const tab = liftLighting({ amount: 1, source: 'transmissive' }, spec, 'dark')
  expect(tab.lensMap).toEqual([9, 36, -17.5])
  expect(tab.fieldGain).toEqual([1, 1, 1, 1])
  // r4 (3x Catalyst vs 3x native reference): only the control rim has the dark outer line and a device-pixel edge.
  expect([tab.rimLineGain, tab.rimLineWidthPt]).toEqual([0, 0])
  // r7: only the control lens has native's top inner shadow.
  expect(tab.topShade[0]).toBe(0)
  for (const appearance of ['light', 'dark'] as const) {
    const control = liftLighting(
      { amount: 1, source: 'transmissive', profile: 'control' },
      spec,
      appearance,
    )
    expect(control.lensMap[0]).toBeLessThan(0)
    expect(control.lensMap[2]).toBe(0)
    // The broad map fades out at the medial axis: a Slider's 6 pt track passes the lens centre.
    expect(control.lensMap[3]).toBeGreaterThan(0)
    expect(control.fieldGain[0]).toBe(0)
    expect(control.diffusionSigmaPt).toBe(0)
    expect(control.rimLineGain).toBeGreaterThan(0)
    expect(control.rimLineWidthPt).toBeGreaterThan(0)
    // r7 (3x native reference stills, Toggle and Slider, light and dark): the upper half darkens below the
    // top rim, deepest ≈ 9 pt in; the lower half does not.
    expect(control.topShade[0]).toBeLessThan(0)
    expect(control.topShade[1]).toBeGreaterThan(6)
    expect(control.topShade[1]).toBeLessThan(12)
  }
})

it('uses the shared-lift field and top shade in the shader', () => {
  expect(shaders.sharedLift.wgsl).toContain('global.uLensMap_slot.x * _e217.x')
  expect(shaders.sharedLift.wgsl).toContain('(global.uLensCrestVertical_slot.w > 0f)')
  expect(shaders.sharedLift.wgsl).toContain('(global.uLensMap_slot.w > 0f)')
  // The top shade follows depth below the top edge, so it never curls through the caps.
  expect(shaders.sharedLift.wgsl).toContain('((global.uShape_slot.w + p.y) - topShade.y)')
})

it('moves tab ink with the lens rim, never by travel direction', () => {
  // Owner, Oct 10: a sign(travel) fold shifted ink up to 6.8 pt near the leading cap. Glyph
  // halves left the lens, and the fold flipped off whenever the drag paused.
  const wgsl = shaders.sharedLift.wgsl
  const ink = wgsl.slice(wgsl.indexOf('fn tabInkPlane('), wgsl.indexOf('struct Parameters'))
  expect(ink).not.toContain('uTravelWarpPt')
  expect(ink).not.toContain('sign(')
  // The rim displacement is the fitted edge field (the tab bar compresses it into its band), not
  // the tab bar's backdrop rim profile, so the ink keeps its fitted placement and magnification.
  expect(wgsl).toContain('var glyphRim = (edgeRefraction - edgeMap);')
  expect(wgsl).toContain('let rimShift = ((outward * glyphRim)')
  expect(wgsl).toContain('tabGlyphInk(point_3, p, rimShift, outward, inside)')
})

// Native tab bar lens (iPhone, held and dragged over a photo and a flat card): the rim band spreads
// backdrop edges into a rainbow, and its outline is darker at the rounded ends. The shader takes
// those paths only when uLensSpectrum is non-zero, so a zero there keeps every other lens as it was.
const layout = (appearance: 'light' | 'dark') =>
  ({
    spec: {
      frameX: 0,
      frameY: 0,
      sampleInsetX: 0,
      sampleInsetY: 0,
      frameHeight: 62,
      shape: { first: { centerX: 60, centerY: 31, halfWidth: 56, halfHeight: 36, radius: 36 } },
    },
    appearance,
    resolution: 3,
    width: 390,
    height: 100,
    sampleWidth: 390,
    sampleHeight: 100,
    local: false,
    resultSampleX: 0,
    resultSampleY: 0,
    result: { width: 1170, height: 300 },
  }) as unknown as Parameters<typeof sharedLiftUniforms>[0]
const optics = (heldMix: number) =>
  ({
    foregroundChroma: 0,
    foregroundScaleX: 0,
    foregroundScaleY: 0,
    foregroundLabelScaleX: 0,
    foregroundLabelScaleY: 0,
    motionMix: 0,
    travelWarpPt: 0,
    heldMix,
  }) as Parameters<typeof sharedLiftUniforms>[2]
const capsule = { centerX: 60, centerY: 31, halfWidth: 56, halfHeight: 36, radius: 36 }
const lensSpectrum = (
  profile: 'tabBar' | 'button' | 'control' | undefined,
  source: 'composed' | 'transmissive',
  appearance: 'light' | 'dark',
  heldMix = 1,
) =>
  sharedLiftUniforms(
    layout(appearance),
    { amount: 1, source, profile, capsule } as Parameters<typeof sharedLiftUniforms>[1],
    optics(heldMix),
    capsule as Parameters<typeof sharedLiftUniforms>[3],
    0,
    1,
  ).uLensSpectrum as number[]

it('turns the spectrum and the end-darkened rim on for the tab bar lens only', () => {
  for (const appearance of ['light', 'dark'] as const) {
    // The search scope thumb (a transmissive lift with no profile resolves to the tab fit), a glass
    // button (composed, no tab selection) and held controls.
    const others = [
      [undefined, 'transmissive'],
      [undefined, 'composed'],
      ['button', 'composed'],
      ['control', 'transmissive'],
    ] as const
    for (const [profile, source] of others)
      expect(lensSpectrum(profile, source, appearance)).toEqual([0, 0, 0])
    const bar = lensSpectrum('tabBar', 'composed', appearance)
    expect(bar[0]).toBeGreaterThan(0)
    expect(bar[2]).toBeGreaterThan(0)
    // A quick tap (no hold yet) shows no end darkening, like the rest of its outline.
    expect(lensSpectrum('tabBar', 'composed', appearance, 0)[2]).toBe(0)
  }
})

/** The shader's five-tap spectrum, evaluated on a 1-D backdrop along the outward normal. */
function spectrumOnCpu(backdrop: (offset: number) => [number, number, number], spread: number) {
  const wgsl = shaders.sharedLift.wgsl
  const body = wgsl.slice(wgsl.indexOf('fn lensSpectrum('), wgsl.indexOf('fn movingLens('))
  const js = body
    .replace(/^fn [^{]*\{/, '')
    .replace(/\}\s*$/, '')
    .replace(
      /let (\w+) = textureSampleLevel\(uClearSource_texture, sourceSampler, clamp\((.+?), vec2\(0f\), vec2\(1f\)\), 0f\)\.xyz;/g,
      'const $1 = tex($2);',
    )
    .replace(/return vec3<f32>\((.*)\);/, 'return [$1];')
    .replace(/(\w+)\.([xyz])\b/g, (_, v: string, c: string) => `${v}[${'xyz'.indexOf(c)}]`)
    .replace(/(\d+(?:\.\d+)?)f\b/g, '$1')
  return new Function('tex', 'uv', 'spread', 'c', js)(backdrop, 0, spread, backdrop(0)) as number[]
}

it('keeps a flat backdrop exact and puts the blue image of an edge inside the red one', () => {
  const flat = spectrumOnCpu(() => [0.3, 0.55, 0.8], 2)
  flat.forEach((value, i) => expect(value).toBeCloseTo([0.3, 0.55, 0.8][i], 6))
  // Blue samples furthest outward (refracted most). Bright backdrop just outside the pixel: the
  // blue image of the edge reaches in first, so the transition is blue on its inner side.
  const brightOutside = spectrumOnCpu(offset => (offset > 0.25 ? [1, 1, 1] : [0, 0, 0]), 1)
  expect(brightOutside[2]).toBeGreaterThan(brightOutside[1])
  expect(brightOutside[1]).toBeGreaterThan(brightOutside[0])
  // Bright backdrop just inside: the red image extends furthest out, so the outer side is red.
  const brightInside = spectrumOnCpu(offset => (offset < -0.25 ? [1, 1, 1] : [0, 0, 0]), 1)
  expect(brightInside[0]).toBeGreaterThan(brightInside[1])
  expect(brightInside[1]).toBeGreaterThan(brightInside[2])
})

// Native tab bar lens held over a photo (iPhone 16e, light and dark): the backdrop bends through a
// band ~8 pt deep all round, and the bar's own edge (4.3-4.9 pt inside the lens outline) shows
// 8-9 pt in at about its true width, with no fold at the rim.
const heldOptics = (appearance: 'light' | 'dark') =>
  ({
    ...optics(1),
    motionMix: 1,
    foregroundScaleX: 0.2,
    [appearance === 'dark' ? 'lensDark' : 'lensLight']: [-10.5, 7, 11.2, 3.68],
  }) as Parameters<typeof sharedLiftUniforms>[2]
const barLens = (
  appearance: 'light' | 'dark',
  profile: 'tabBar' | 'button' | 'control' | undefined,
) =>
  sharedLiftUniforms(
    layout(appearance),
    { amount: 1, source: 'composed', profile, capsule } as Parameters<typeof sharedLiftUniforms>[1],
    heldOptics(appearance),
    capsule as Parameters<typeof sharedLiftUniforms>[3],
    0,
    1,
  )
type Uniforms = Record<string, unknown>

/** The shader's own scalar field chain (from the band blend through the tab bar's rim branch),
 * run on the CPU: the rim terms along the outward normal at `inside` points from the outline. */
const fieldOnCpu = (() => {
  const wgsl = shaders.sharedLift.wgsl
  const start = wgsl.indexOf('    let _e161 = verticalBand;')
  const end = wgsl.indexOf('    let _e237 = point_3;')
  if (start < 0 || end <= start)
    throw Error('sharedLift no longer has the field chain this test runs')
  const js = wgsl
    .slice(start, end)
    .replace(/(\d+(?:\.\d+)?)f\b/g, '$1')
    .replace(/global\.(\w+)_slot/g, 'G.$1')
    .replace(/\b(\w+)\.([xyzw])\b/g, (_, v: string, c: string) => `${v}[${'xyzw'.indexOf(c)}]`)
    .replace(/\bvar\b/g, 'let')
  const run = new Function(
    'G',
    'verticalBand',
    'capWeight',
    'inside',
    'mix',
    'max',
    'pow',
    'clamp',
    'sqrt',
    'select',
    'smoothstep',
    'exp',
    'let band, opticalDistance, displacementProfile, depth, edgeRefraction, mode, allTerms, broadMap, edgeMap;\n' +
      js +
      '\nreturn [edgeRefraction - broadMap - edgeMap, glyphRim];',
  )
  const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
  const helpers = [
    (a: number, b: number, t: number) => a + (b - a) * t,
    Math.max,
    Math.pow,
    clamp,
    Math.sqrt,
    (f: number, t: number, c: boolean) => (c ? t : f),
    (e0: number, e1: number, x: number) => {
      const t = clamp((x - e0) / (e1 - e0), 0, 1)
      return t * t * (3 - 2 * t)
    },
    Math.exp,
  ]
  const tables = new WeakMap<Uniforms, Record<string, number[]>>()
  return (u: Uniforms, verticalBand: number, capWeight: number, inside: number) => {
    let G = tables.get(u)
    if (!G) {
      G = Object.fromEntries(
        Object.entries(u).map(([k, v]) => {
          const a = typeof v === 'number' ? [v] : Array.isArray(v) ? [...v] : [0]
          while (a.length < 4) a.push(0)
          return [k, a]
        }),
      )
      tables.set(u, G)
    }
    // [backdrop displacement along the outward normal (+ = samples further out), ink rim shift]
    return run(G, verticalBand, capWeight, inside, ...helpers) as [number, number]
  }
})()

it('composes the backdrop source from those terms with the signs the CPU field assumes', () => {
  const wgsl = shaders.sharedLift.wgsl
  // Broad map and edge map sample inward (subtracted along the outward normal), edge refraction outward.
  expect(wgsl).toContain('let _e250 = broadMap;\n        sourcePoint = (_e248 - (_e249 * _e250));')
  expect(wgsl).toContain('let _e264 = edgeMap;\n        sourcePoint = (_e262 - (_e263 * _e264));')
  expect(wgsl).toContain('let _e278 = edgeRefraction;')
  expect(wgsl).toContain(
    'sourcePoint = (_e276 + ((_e277 * _e278) + vec2<f32>((_e280.x * _e282), 0f)));',
  )
  // The straight edges take the top band scale above the centre and the bottom one below it.
  expect(wgsl).toContain('let _e153 = global.uLensBandDirections_slot;\n        local_2 = _e153.y;')
  expect(wgsl).toContain('let _e156 = global.uLensBandScale_slot;\n        local_2 = _e156.x;')
  // The ink takes the band-confined rim shift; the face treatment brightens only the bar.
  expect(wgsl).toContain('let rimShift = ((outward * glyphRim)')
  expect(wgsl).toContain('let _e476 = (faceClock * barFace);')
})

/** Seen-depth -> source-depth curve along one edge (points inside the outline). */
function sourceDepths(u: Uniforms, verticalBand: number, capWeight: number, step = 0.1, to = 30) {
  const depths = Array.from({ length: Math.round(to / step) + 1 }, (_, i) => i * step)
  return { depths, source: depths.map(d => d - fieldOnCpu(u, verticalBand, capWeight, d)[0]) }
}
const edges = (u: Uniforms) => {
  const [, bottom] = u.uLensBandDirections as number[]
  const top = u.uLensBandScale as number
  return [
    ['top', top, 0],
    ['bottom', bottom, 0],
    ['end', top, 1],
  ] as const
}

it('bends the tab bar band over ~8 pt with no fold, showing the bar edge at about its width', () => {
  for (const appearance of ['light', 'dark'] as const) {
    for (const profile of [undefined, 'button', 'control'] as const)
      expect((barLens(appearance, profile).uLensRim as number[])[0]).toBe(0)
    const u = barLens(appearance, 'tabBar')
    for (const [, band, cap] of edges(u)) {
      const { depths, source } = sourceDepths(u, band, cap)
      // Monotonic: no backdrop content is folded back or repeated across the band.
      for (let i = 1; i < source.length; i++) expect(source[i]).toBeGreaterThan(source[i - 1])
      // The outline samples just outside the lens (tree tips above the bar stay out of the band).
      expect(Math.abs(source[0])).toBeLessThan(2)
      // The bar's edge, 4.3 pt inside the outline, shows 7.5-9.5 pt in...
      const seen = depths.find((_, i) => source[i] >= 4.3)!
      expect(seen).toBeGreaterThan(7.5)
      expect(seen).toBeLessThan(9.5)
      // ...at about its true width: the local scale stays between 0.7x and 1.6x.
      const at = (d: number) => d - fieldOnCpu(u, band, cap, d)[0]
      const scale = (at(seen + 0.25) - at(seen - 0.25)) / 0.5
      expect(scale).toBeGreaterThan(0.7)
      expect(scale).toBeLessThan(1.6)
    }
  }
})

it('never folds the band through a press, a hold and a release, at any blend or lift', () => {
  // The real press clocks (LensPress) drive the edge refraction amplitude and the rim width
  // separately; a fold appears only when the amplitude clock runs well ahead of the width clock.
  for (const appearance of ['light', 'dark'] as const) {
    const base = barLens(appearance, 'tabBar')
    const fields: (readonly number[])[] = []
    for (const upAt of [40, 100, 400]) {
      const press = new LensPress()
      press.down(0)
      for (let t = 0; t <= upAt; t += 10) fields.push(press.sample(t, appearance))
      press.up(upAt)
      for (let t = upAt; t <= upAt + 1000; t += 20) fields.push(press.sample(t, appearance))
    }
    let minSlope = Infinity
    for (const field of fields)
      for (const lift of [0, 0.5, 1, 1.1]) {
        const u = { ...base, uLensField: [...field], uLiftMix: lift }
        for (const [, band] of edges(base).slice(0, 2))
          for (const cap of [0, 0.25, 0.5, 0.75, 1]) {
            const { source } = sourceDepths(u, band, cap, 0.25, 16)
            for (let i = 1; i < source.length; i++)
              minSlope = Math.min(minSlope, (source[i] - source[i - 1]) / 0.25)
          }
      }
    // Held, the outline slope is ~0.36-0.59; keep a margin above zero for any refit.
    expect(minSlope).toBeGreaterThan(0.2)
  }
}, 30_000)

it('squeezes tab bar ink only inside the rim band, so ink 10 pt in stays whole on every edge', () => {
  // Native mid-drag (lens bottom 825.7 pt): the label 10-13 pt above the rim is intact.
  for (const appearance of ['light', 'dark'] as const) {
    const u = barLens(appearance, 'tabBar')
    for (const [, band, cap] of edges(u)) {
      for (const depth of [8.5, 10, 11, 13, 16])
        expect(Math.abs(fieldOnCpu(u, band, cap, depth)[1])).toBeLessThan(0.5)
      expect(Math.abs(fieldOnCpu(u, band, cap, 2)[1])).toBeGreaterThan(2)
    }
  }
})

// The shader's ink mapping (tabInkPlane), whose x terms the anchor tests below evaluate.
it('maps tab ink about its anchor, shifted by the lens past the outer anchors', () => {
  const wgsl = shaders.sharedLift.wgsl
  expect(wgsl).toContain(
    'let edgeShift = max(0.0, anchors.x - shape.x) - max(0.0, shape.x - anchors.y);',
  )
  expect(wgsl).toContain(
    'let source = vec2<f32>(anchor + (point.x - anchor) / scale.x, shape.y + local.y / scale.y) + rimShift;',
  )
  expect(wgsl).toContain(
    'let uv = (source + vec2<f32>(edgeShift / scale.x - shift * global.uMotionMix_slot.x, 0.0)) / resolution;',
  )
})

/** Seen x of ink drawn at `ink` (sample points), per the tabInkPlane lines asserted above. */
function seenInk(u: Uniforms, ink: number, scale: number) {
  const [a0, a1] = u.uGlyphAnchors as number[]
  const lensX = (u.uShape as number[])[0]
  const shift = (u.uForegroundShiftPt as number[])[0] * ((u.uMotionMix as number) ?? 0)
  const edgeShift = Math.max(0, a0 - lensX) - Math.max(0, lensX - a1)
  // Ink near the first anchor: source = a0 + (x - a0) / s + edgeShift / s - shift = ink.
  return a0 + scale * (ink - a0) - edgeShift + scale * shift
}

const tabGeometry: RuntimeGeometry = {
  bottomInset: 34,
  physicalTopInset: 62,
  circleSize: 44,
  circleY: 8,
  dockHeight: 62,
  dockRadius: 30.8,
  dockWidth: 348,
  dockX: 21,
  dockY: 761,
  height: 844,
  leftX: 16,
  rightX: 342,
  surfaceMode: 'chrome',
  width: 390,
  tabBarSelectedIndex: 0,
  tabBarCentres: [49.5, 132.5, 215.5, 298.5],
}

/** The tab bar lens over the dock spec from renderSpecs, its glass grown by a press. */
function pressedDockLens(geometry: RuntimeGeometry) {
  const spec = createRenderSpecs(geometry).find(s => s.id === 'dock')!
  const first = spec.shape.first
  const grown = {
    ...spec,
    shape: {
      ...spec.shape,
      first: { ...first, halfWidth: first.halfWidth * 1.04, halfHeight: first.halfHeight * 1.042 },
    },
  }
  const lens = {
    centerX: 45,
    centerY: first.centerY,
    halfWidth: 56,
    halfHeight: 36.5,
    radius: 36.5,
  }
  const base = layout('dark')
  return {
    spec,
    u: sharedLiftUniforms(
      { ...base, spec: grown } as unknown as Parameters<typeof sharedLiftUniforms>[0],
      { amount: 1, source: 'composed', profile: 'tabBar', capsule: lens } as Parameters<
        typeof sharedLiftUniforms
      >[1],
      heldOptics('dark'),
      lens as Parameters<typeof sharedLiftUniforms>[3],
      0,
      1,
    ),
  }
}

it('keeps the held tab ink anchored to its laid-out tab while the pressed bar grows', () => {
  const { spec, u } = pressedDockLens(tabGeometry)
  const inset = spec.sampleInsetX
  expect(u.uGlyphAnchors).toEqual([inset + 49.5, inset + 298.5])
  // Ink drawn at the first tab's centre lands on the lens centre, like native (iPhone 16e: held
  // icon 65.7 vs lens centre 65.8; rest 70.9).
  const lensX = (u.uShape as number[])[0]
  expect(Math.abs(seenInk(u, inset + 49.5, 1.2) - lensX)).toBeLessThan(1.5)
})

it('orders the tab anchors left to right whatever order the layout lists its tabs', () => {
  const { spec, u } = pressedDockLens({
    ...tabGeometry,
    tabBarCentres: [...tabGeometry.tabBarCentres!].reverse(),
  })
  const [a0, a1] = u.uGlyphAnchors as number[]
  expect([a0, a1]).toEqual([spec.sampleInsetX + 49.5, spec.sampleInsetX + 298.5])
})
