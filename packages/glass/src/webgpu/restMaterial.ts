import { morphFieldUniforms } from '../morphField.ts'
import { REFERENCE_LENS_PRESETS, referenceAmplitudeScale } from '../lens/referenceProfiles.ts'
import type { SurfaceRenderSpec } from '../renderSpecs.ts'
import { shaders } from './shaders.ts'
import type { Values } from './passes.ts'
/** Resting clear uses the frozen 7j operator. Interactive transmission remains
 * blur-free and tint-free in sharedLift, regardless of the resting variant. */
export function clearRestValues(spec: SurfaceRenderSpec): Values {
  const preset = REFERENCE_LENS_PRESETS.clear,
    first = spec.shape.first
  const shape = [
    spec.sampleInsetX + first.centerX,
    spec.sampleInsetY + first.centerY,
    first.halfWidth,
    first.halfHeight,
  ]
  const raw = Array.from({ length: 7 }, (_, i) => Math.exp(-0.5 * (i * 0.5) ** 2)),
    sum = raw[0] + 2 * raw.slice(1).reduce((a, b) => a + b, 0),
    weights = raw.map(v => v / sum)
  return {
    ...Object.fromEntries(shaders.clear.uniforms.map(name => [name, [0, 0, 0, 0]])),
    ...morphFieldUniforms(spec),
    uResolution: [spec.sampleWidth, spec.sampleHeight],
    uRadius: first.radius,
    uShapeA: shape,
    uShapeB: shape,
    uShapeRadii: [first.radius, first.radius],
    uShapeParams: [1, 0, 0, spec.shape.rimAlpha],
    uRimBand: spec.shape.rimBandCssPx ?? 0.75,
    uCoverageWidth: 0.75,
    uMotionMix: 1,
    uProfile: [
      preset.knotSpacingCssPx,
      referenceAmplitudeScale(first.radius, preset),
      0,
      preset.bandBlurCssPx,
    ],
    uKnotsA: preset.knotsCssPx.slice(0, 4),
    uKnotsB: preset.knotsCssPx.slice(4, 8),
    uKnotsC: preset.knotsCssPx.slice(8, 12),
    uKnotsD: preset.knotsCssPx.slice(12, 16),
    uMaterialGain: 1.12,
    uMaterialTint: spec.tint ?? [1, 1, 1, 0.075],
    uSpacing: (spec.blurSigmaCssPx ?? preset.blurSigmaCssPx) * 0.5,
    uWeightsA: weights.slice(0, 4),
    uWeightsB: [...weights.slice(4), 0],
  }
}
