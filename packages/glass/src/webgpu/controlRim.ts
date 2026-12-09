/** Control optics calibrated against stock regular glass on iPadOS 27.0,
 * at 2 physical pixels/pt. See the implementation contract and the
 * default-setting remeasurement notes. The exterior line, directional interior shade,
 * bright specular and broad shadow are measured separately.
 */
export function controlRimUniform(appearance: 'light' | 'dark'): [number, number, number, number] {
  // Exterior support in points, coverage, appearance blend, vertical response.
  return appearance === 'light' ? [0.5, 1, 0, 0.3] : [0.5, 1, 1, 0]
}

/** Regular glass face luminance changes with the short side.
 * - Dark: hardware 44/62 pt white interiors are about 185; 80 pt is about 160 before edge
 *   attenuation, growing across 64..100 pt.
 * - Light: controls up to 80 pt match the base face matrix (measured flat grey 28..208 on
 *   62 pt within 0.5 levels); larger cards lift mid-tones smoothly across 80..160 pt and hold
 *   at 160 pt and above (validated 120..320 pt on physical iPhone 16e).
 */
export function controlSizeResponse(
  appearance: 'light' | 'dark',
  width: number,
  height: number,
): number {
  const side = Math.min(width, height)
  if (appearance === 'dark') {
    return (1.58676747 / 255) * Math.min(36, Math.max(0, side - 64))
  }
  const t = Math.min(1, Math.max(0, (side - 80) / 80))
  return t * t * (3 - 2 * t)
}

/** Hardware white exterior: 44 pt dark circle 113, 80 pt rectangle 87.
 * The boundary and interior size terms were jointly fitted to the default material. */
export function controlBoundarySizeResponse(
  appearance: 'light' | 'dark',
  width: number,
  height: number,
): number {
  return appearance === 'dark'
    ? (1.67783661 / 255) * Math.min(36, Math.max(0, Math.min(width, height) - 64))
    : 0
}

/** White-room shadow fit, independently of the narrow line. Recipe radius
 * 6.09035917 and offset 8.05076614 give RMS 0.37 levels over 1.25..9.75 pt.
 * The recipe opacity is 0.04, hence 10.2 code levels before this scale.
 */
export function controlShadowScale(
  appearance: 'light' | 'dark',
  width: number,
  height: number,
): number {
  const growth = Math.min(16, Math.max(0, Math.min(width, height) - 64)) / 16
  return (3.14116032 + (appearance === 'dark' ? 6.94374306 : 4.42720708) * growth) / 10.2
}

/** Native stripe phase across 44/62/80 pt controls follows the short side.
 * The material refraction profile is expressed at the 62 pt tab reference.
 * Keep this separate from the SDF used to clip and shade the actual contour.
 */
export function controlOpticalScale(width: number, height: number): number {
  return Math.max(0, Math.min(width, height)) / 62
}

/** Unified appearance-independent quarter-circle refraction profile calibrated to
 * dense isolated 2-px impulse sweeps on physical iPhone 16e (iOS 27.2.1 build 24B156,
 * DPR 3; system glass setting 0.5 baseline) across 44 pt capsule/circle,
 * 62 pt tab bar, 72 pt card, 80 pt card, and 120 pt card.
 * Single short-side law:
 * - amplitude = min(0.476 * S, 57.12) (linear to 120 pt, then held; supported indirectly above
 *   120 pt by native 160/240 pt folds matching 120 pt, while Satin 120+ pt 2-px folds sit
 *   below the blur noise floor)
 * - support   = min(0.2535 * S, 20.0) (linear to ~78.9 pt, then capped at 20.0 pt; joint
 *   forward-model optimum on native 80 & 120 pt folds)
 * - onset     = 0.2 pt
 * Controls at S <= 64 pt (44 pt capsule/circle, 62 pt tab bar) and 72 pt stay bit-identical
 * (62 pt forward-model y_out RMS 0.073 pt, caustic min 11.99 pt), while capping support at
 * 20.0 pt cuts forward-model RMS on native 80 pt (0.276 -> 0.110 pt) and 120 pt (5.058 ->
 * 0.314 pt) and on-device 80 pt fold RMS (0.419 -> 0.146 pt light, 0.324 -> 0.164 pt dark).
 */
export function controlTransmission(
  width: number,
  height: number,
): [number, number, number, number] {
  const side = Math.max(0, Math.min(width, height))
  return [Math.min(0.476 * side, 57.12), Math.max(0.001, Math.min(0.2535 * side, 20.0)), 0.2, 1]
}

/** Continuous backdrop blur for large regular glass controls (S > 64 pt),
 * calibrated on physical iPhone 16e (iOS 27.2.1 build 24B156, DPR 3; system glass setting 0.5
 * baseline): 68 / 72 / 80 pt fitted to stripes & dense lines, 104 / 120 / 136 / 148 / 160 pt
 * fitted with a C1-continuous transition from 92 pt into the 160 pt plateau and validated across
 * 200 / 240 / 320 pt plus shape-axis (300x120 vs 150x240 vs 120x300, proving short side S governs
 * rather than area or height).
 * - S <= 64 pt: returns [0, 0, 0, 0] so small controls stay on the 1-tap lod-0 fast path.
 * - 64 < S < ~91.94 pt (blur.x < 0.999; 68/72/80 pt): uniform 5-tap cross + sharp lod-0 blend
 *   (11 reads/px).
 * - S >= ~91.94 pt (blur.x >= 0.999; 104..160+ pt): 9-tap mip-capped octagonal ring (14 reads/px,
 *   skipping sharp lod-0). Both offsetPt and texelPt join the 64..92 pt branch with C1 slope
 *   continuity at S = 92 pt and level into the 160 pt plateau (o = 6.95, t = 5.333).
 *   texelPt <= 5.333 pt keeps the shader's half-resolution pyramid sample at lod <= 3.0 at DPR 3
 *   (equivalent to lod <= 4.0 at full resolution; never samples half-res mip 4 or 5), preventing
 *   the 64-pt mip-5 stripe crawl jump on >= 160 pt cards.
 *   controlBackdropBlur modulates kernel scale with a normalized-depth concave ramp
 *   depthT = 1 - (1 - t)^1.6 over u = edgeDist / max(32, halfShort) in [0.06, 0.98]
 *   (C1 at the u = 0.98 plateau end; rim scales ramp smoothly across 92..104 pt to 0.48 / 0.58
 *   at 104 pt and relax across 104..148 pt to 0.785 dark / 0.76 light with dark centre scale
 *   0.968 and tRimScale = 1.00 at >= 148 pt via explicit uControlRim_slot.z < 0.5f, keeping
 *   >= 160 pt at the same half-res lod (~3.0 / 2.9999 at DPR 3) as uniform blur; DPR 2 uses
 *   fractional lod ~2.415).
 *   Sizes above 160 pt hold the 160 pt plateau (validated across 200 / 240 / 320 pt on physical
 *   16e). Onset across 62..68 pt and DPR 1/2 mottling/beat behavior remain unmeasured.
 */
export function controlBlur(width: number, height: number): [number, number, number, number] {
  const excess = Math.min(96, Math.max(0, Math.min(width, height) - 64))
  if (excess <= 0) return [0, 0, 0, 0]
  const mix = Math.min(1, (excess / 28) ** 0.45)
  if (excess <= 28) {
    const offsetPt = 0.85 + 0.042 * excess + 0.00045 * excess * excess
    const texelPt = 1.35 + 0.02 * excess + 0.00132 * excess * excess
    return [mix, offsetPt, texelPt, 0.25]
  }
  const u = (excess - 28) / 68
  const om = 1 - u
  const om2 = om * om
  const u2 = u * u
  const bubble = 16 * u2 * om2
  const offsetPt =
    2.3788 * (2 * u + 1) * om2 +
    4.5696 * u * om2 +
    6.95 * u2 * (3 - 2 * u) +
    0.3 * bubble -
    2.4 * bubble * (u - 0.5)
  const texelPt = Math.min(
    5.333,
    2.94488 + (2.38812 * (u * 1.59726)) / (u + 0.59726) - 0.25 * bubble,
  )
  const wRamp = Math.min(1, Math.max(0, (excess - 28) / 28))
  const smoothW = wRamp * wRamp * (3 - 2 * wRamp)
  const centerWeight = 0.25 - 0.09 * smoothW
  return [1, offsetPt, texelPt, centerWeight]
}

/** Low-backdrop exterior coverage; the bright-backdrop correction differs by appearance. */
export const CONTROL_RIM_LOW_LUMA_GAIN = 0.95
export const CONTROL_RIM_HIGH_LUMA_GAIN = [0.05, 0.114] as const

/** Joint fit on hardware flat-room and photo interior profiles. Distances are points.
 * Narrow support/amount, diffuse support/amount. Colour response remains in
 * the native SDF matrix; the refraction mapping is independent of these terms.
 */
export const CONTROL_SPECULAR = [1.25, 1.46970299, 6.4, 0.35554162] as const

/** Lateral, vertical and top attenuation, then lateral falloff end in points. */
export const CONTROL_INTERIOR_SHADE = [0.01828576, 0.0104923, 0.01663575, 14] as const

export const controlRimWGSL = /* wgsl */ `
fn materialBoundary(distance: f32, normal: vec2<f32>, uv: vec2<f32>) -> vec4<f32> {
    let rim = global.uControlRim_slot;
    let angular = normal.x * normal.x + rim.w * normal.y * normal.y;
    let backdrop = materialMip(uv, 0.0);
    let luminance = dot(backdrop, vec3f(0.2126, 0.7152, 0.0722));
    let opacity = rim.y + ${CONTROL_RIM_LOW_LUMA_GAIN} * max(0.5 - luminance, 0.0)
        + mix(${CONTROL_RIM_HIGH_LUMA_GAIN[0]}, ${CONTROL_RIM_HIGH_LUMA_GAIN[1]}, rim.z) * max(2.0 * luminance - 1.0, 0.0);
    let radial = opacity * clamp(1.0 - max(distance, 0.0) / rim.x, 0.0, 1.0);
    // Size sweep: exterior contrast changes linearly above mid-grey, while the face
    // changes quadratically. Normalizing by luminance expresses that contrast as coverage.
    let sizeContrast = effControlSize.z * max(2.0 * luminance - 1.0, 0.0);
    let sizeCoverage = sizeContrast / max(0.6 * luminance, 0.001);
    let coverage = clamp(radial * angular * (1.0 + sizeCoverage), 0.0, 1.0);
    // Nine-level native sweep: light reflects a quadratic colour transform;
    // dark retains a small highlight in the upper half of the backdrop range.
    let lightColour = clamp(backdrop * (backdrop - vec3f(0.5)), vec3f(0.0), vec3f(1.0));
    let darkColour = 0.6 * max(backdrop - vec3f(0.5), vec3f(0.0)) * (vec3f(1.0) - backdrop);
    let colour = mix(lightColour, darkColour, rim.z);
    return vec4f(colour * coverage, coverage);
}
// iPad regular glass, black/grey/white room. The face has a shallow
// lateral attenuation and a separate band inside its top edge. These terms
// depend on the surface normal and depth, independently of the bright lobe.
fn controlInteriorShade(distance: f32, normal: vec2<f32>) -> f32 {
    let depth = max(-distance, 0.0);
    let shade = global.uInnerShade_slot;
    let lateral = shade.x * normal.x * normal.x
        * smoothstep(0.0, 0.75, depth) * (1.0 - smoothstep(4.0, shade.w, depth));
    let vertical = shade.y * normal.y * normal.y
        * smoothstep(0.0, 1.0, depth) * (1.0 - smoothstep(3.0, 7.0, depth));
    let topFacing = max(-normal.y, 0.0);
    let top = shade.z * topFacing * topFacing
        * smoothstep(0.0, 8.0, depth) * (1.0 - smoothstep(11.0, 20.0, depth));
    return lateral + vertical + top;
}
fn controlSpecular(distance: f32, normal: vec2<f32>) -> f32 {
    let profile = global.uControlSpecular_slot;
    let depth = max(-distance, 0.0);
    let narrow = profile.y * max(1.0 - depth / profile.x, 0.0);
    let diffuse = profile.w * max(1.0 - depth / profile.z, 0.0);
    let facing = clamp((abs(normal.y) - 0.16) / 0.84, 0.0, 1.0);
    return (narrow + diffuse) * facing * facing * facing;
}
`
