// Kernels that give the same bytes in any render target (passes.ts, kernelDraw).
//
// The bar kernel and the selection pill draw either into the targets they always drew into (the
// material target, the result texture) or straight into a canvas pass (raster.ts,
// DirectMaterial). Two things in a fragment shader depend on where in its render target a pixel
// lies, not only on which surface pixel it is:
//
// - Interpolated coordinates. The rasterizer interpolates the quad's coordinates across a
//   differently placed quad with different rounding. These kernels compute their coordinates from
//   the pixel's position and the draw's pixel frame instead: (pixel + 0.5 - frame origin) / frame
//   size, which is the same arithmetic in every target.
// - Screen-space derivatives. `fwidth` differences a value with the neighbouring pixel in the same
//   2 x 2 quad, and quads start at even pixels of the render target (measured in Chromium and
//   WebKit on Apple GPUs: fine derivatives, the partner is pixel x ^ 1 and y ^ 1, and a partner
//   that returned early still contributes its value). A surface drawn at an odd offset pairs every
//   pixel with its other neighbour, which moved antialiased curves by up to 5/255. These kernels
//   take the derivative explicitly: the distance evaluated at the pixel the original target's
//   quad paired this one with. `uQuadOrigin` is where that target's pixel (0, 0) lies in this one.
//
// So the material pass, the pill's pass into the result and a canvas pass compute bit-identical
// values at any offset parity and any resolution; against the hardware derivative they differ
// only by float rounding of the coordinates.

/** How each exact kernel computes the distance it differentiates, as its own main function does
 * (same expressions, same order), and the one `fwidth` call it replaces. */
const exactKernels = {
  bar: {
    derivative: 'fwidth(_e289)',
    distance: `
    let p = filterCoord * global.uResolution_slot.xy;
    if (global.uMorphParams_slot.x > 0.5f) {
        return morphDistance(p);
    }
    return sdRoundRect(p - global.uShape_slot.xy, global.uShape_slot.zw, global.uRadius_slot.x);`,
  },
  pill: {
    derivative: 'fwidth(_e105)',
    distance: `
    let p = filterCoord * global.uResolution_slot.xy;
    if (global.uMorphParams_slot.x > 0.5f) {
        return morphDistance(p);
    }
    return sdRoundRect(p - global.uShape_slot.xy, global.uShape_slot.zw, global.uRadius_slot.x);`,
  },
} as const

export type ExactKernel = keyof typeof exactKernels

export function isExactKernel(name: string): name is ExactKernel {
  return name in exactKernels
}

/** Whether every `fwidth` other than `derivative` is inside a function nothing calls (the bar
 * kernel keeps an unused `materialLobe`): the exact variant must leave no hardware derivative
 * that runs. */
function otherDerivativesUnreachable(wgsl: string, derivative: string) {
  const others = [...wgsl.matchAll(/fwidth\(/g)].filter(
    match => wgsl.slice(match.index, match.index + derivative.length) !== derivative,
  )
  return others.every(match => {
    const name = /fn (\w+)\(/g
    let enclosing = ''
    for (const fn of wgsl.slice(0, match.index).matchAll(name)) enclosing = fn[1]
    return !!enclosing && wgsl.split(`${enclosing}(`).length === 2
  })
}

/** The fragment entry of a material kernel, renamed so that the exact entry can wrap it. */
const KERNEL_ENTRY =
  /@fragment\s*\nfn main\(@location\(0\) vTextureCoord: vec2<f32>, @location\(1\) vFilterCoord: vec2<f32>\) -> FragmentOutput \{/

/** Uniform slots after a kernel's own uniforms: the vertex stage's uv/filter scale, output frame and
 * output texture (passes.ts), then these. */
export const EXACT_SLOTS = {
  /** [x, y, width, height] of the draw's quad in this render target's pixels. */
  pixelFrame: 3,
  /** [quadOriginX, quadOriginY, uvOffsetX, uvOffsetY]. */
  quadOrigin: 4,
  /** The bar kernel's rounded variant: its tint pass's colour (zero for none). */
  roundedTint: 5,
  /** Inline present alpha and capsule occluder (bar:rounded only; [1 - alpha, radius, 0, 0] and [cx, cy, hw, hh]). */
  occluderParams: 6,
  occluderShape: 7,
} as const

const BAR_MORPH_GLOBALS =
  'var<private> effControlSize: vec4<f32>;\n' +
  'var<private> effControlTransmission: vec4<f32>;\n' +
  'var<private> effControlBlur: vec4<f32>;\n' +
  'var<private> effHalfShort: f32;\n' +
  'var<private> effNormCoord: vec2<f32>;\n'

const BAR_MORPH_INIT_BLOCK =
  '    if (global.uMorphParams_slot.x > 0.5f) {\n' +
  '        initMorphOptics(vFilterCoord_1 * global.uResolution_slot.xy);\n' +
  '    } else {\n' +
  '        effControlSize = global.uControlSize_slot;\n' +
  '        effControlTransmission = global.uControlTransmission_slot;\n' +
  '        effControlBlur = global.uControlBlur_slot;\n' +
  '        effHalfShort = min(global.uShape_slot.z, global.uShape_slot.w);\n' +
  '        effNormCoord = p_20 / max(global.uShape_slot.zw, vec2<f32>(0.001f));\n' +
  '    }\n'

const BAR_MORPH_FN_RE = /fn initMorphOptics\(point: vec2<f32>\) \{[\s\S]*?\n\}\n\n/

/** Specializes the bar kernel for single-region draws (`uMorphParams.x <= 0.5`) by removing the
 * multi-member morph-optics private globals and `initMorphOptics` stack array so single-region
 * fragments keep the lowest register/occupancy tier on mobile tile GPUs. */
function singleRegionBarWGSL(wgsl: string) {
  if (
    !wgsl.includes(BAR_MORPH_GLOBALS) ||
    !wgsl.includes(BAR_MORPH_INIT_BLOCK) ||
    !BAR_MORPH_FN_RE.test(wgsl)
  )
    throw Error(
      'Glass kernel bar does not have the morph-optics blocks expected for specialization',
    )
  const stripped = wgsl
    .replace(BAR_MORPH_GLOBALS, '')
    .replace(BAR_MORPH_FN_RE, '')
    .replace(BAR_MORPH_INIT_BLOCK, '')
    .replaceAll('effControlSize', 'global.uControlSize_slot')
    .replaceAll('effControlTransmission', 'global.uControlTransmission_slot')
    .replaceAll('effControlBlur', 'global.uControlBlur_slot')
    .replaceAll('effHalfShort', 'min(global.uShape_slot.z, global.uShape_slot.w)')
    .replaceAll('effNormCoord', '(p_20 / max(global.uShape_slot.zw, vec2<f32>(0.001f)))')
  if (/\b(?:effControl|effHalfShort|effNormCoord|initMorphOptics)\b/.test(stripped))
    throw Error('Glass kernel bar specialization left an unresolved morph-optics identifier')
  return stripped
}

/** The exact entry for kernel `name`. `rounded` (the bar kernel only) also reproduces the RGBA8 store
 * of the material target and the tint pass that read it texel for texel, so that the kernel can
 * draw where those passes' results were read (a canvas, the composed scratch). `morph` (the bar
 * kernel only) retains multi-member morph-optics evaluation; single-region draws omit it to avoid
 * static per-thread register pressure. */
export function exactKernelWGSL(
  name: ExactKernel,
  wgsl: string,
  uniformCount: number,
  rounded: boolean,
  morph = false,
) {
  const source = name === 'bar' && !morph ? singleRegionBarWGSL(wgsl) : wgsl
  const kernel = exactKernels[name]
  const struct = /struct Parameters \{\n([^}]*)\}/.exec(source)
  const fields = struct ? (struct[1].match(/_slot: vec4<f32>,/g) ?? []).length : -1
  if (
    !struct ||
    fields < uniformCount ||
    fields > uniformCount + 3 ||
    !KERNEL_ENTRY.test(source) ||
    source.split(kernel.derivative).length !== 2 ||
    !otherDerivativesUnreachable(source, kernel.derivative)
  )
    throw Error(`Glass kernel ${name} does not have the shape its exact variant expects`)
  // Pad to the three vertex slots (a kernel names the ones it reads itself), then this file's.
  const names = [...struct[1].matchAll(/(\w+_slot): vec4<f32>,/g)].map(match => match[1])
  let slots = struct[1]
  for (let slot = fields; slot < uniformCount + 3; slot++) {
    names.push(`vertexSlot${slot}_slot`)
    slots += `    vertexSlot${slot}_slot: vec4<f32>,\n`
  }
  slots += '    uPixelFrame_slot: vec4<f32>,\n    uQuadOrigin_slot: vec4<f32>,\n'
  if (rounded)
    slots +=
      '    uRoundedTint_slot: vec4<f32>,\n' +
      '    uOccluderParams_slot: vec4<f32>,\n' +
      '    uOccluderShape_slot: vec4<f32>,\n'
  const body = source
    .replace(struct[0], `struct Parameters {\n${slots}}`)
    .replace(
      KERNEL_ENTRY,
      'fn kernelMain(vTextureCoord: vec2<f32>, vFilterCoord: vec2<f32>) -> FragmentOutput {',
    )
    .replace(kernel.derivative, 'quadWidth(_e' + kernel.derivative.slice(9))
  return (
    body +
    `
// --- exact entry (exactKernels.ts) ---
// The quad partners' filter coordinates, for quadWidth.
var<private> partnerFilterX: vec2<f32>;
var<private> partnerFilterY: vec2<f32>;

/** The distance kernelMain differentiates, at a pixel's filter coordinate. */
fn quadDistance(filterCoord: vec2<f32>) -> f32 {${kernel.distance}
}

/** fwidth of the distance, paired as the original target's 2 x 2 quads pair pixels. */
fn quadWidth(distance: f32) -> f32 {
    return abs(quadDistance(partnerFilterX) - distance) + abs(quadDistance(partnerFilterY) - distance);
}

/** A pixel's coordinates in the draw's frame: (pixel centre - frame origin) / frame size, times
 * the vertex stage's filter (zw) or texture (xy) scale. */
fn frameCoord(pixel: vec2<f32>) -> vec2<f32> {
    return (pixel + 0.5 - global.uPixelFrame_slot.xy) / global.uPixelFrame_slot.zw;
}

${
  rounded
    ? `fn rounded(colour: vec4<f32>) -> vec4<f32> {
    return round(saturate(colour) * 255.0) / 255.0;
}
`
    : ''
}@fragment
fn main(@builtin(position) position: vec4<f32>) -> FragmentOutput {
    let pixel = floor(position.xy);
    let scale = global.${names[uniformCount]};
    // The partner in the original target's quad: the next pixel from an even one, the previous
    // from an odd one (counted from that target's pixel (0, 0)).
    let index = vec2<i32>(pixel - global.uQuadOrigin_slot.xy);
    let odd = vec2<f32>(vec2<i32>(index.x & 1, index.y & 1));
    let toward = vec2<f32>(1.0) - 2.0 * odd;
    partnerFilterX = frameCoord(pixel + vec2<f32>(toward.x, 0.0)) * scale.zw;
    partnerFilterY = frameCoord(pixel + vec2<f32>(0.0, toward.y)) * scale.zw;
    let coord = frameCoord(pixel);
    let uvOffset = global.uQuadOrigin_slot.zw;
${
  rounded
    ? `    // Inline capsule occluder (matches presentPipeline in rasterShaders.ts) and opacity:
    // early-outs completely occluded fragments before running the bar kernel.
    var occMask = 1.0;
    if (global.uOccluderShape_slot.z > 0.0) {
        let oq = abs(position.xy - global.uOccluderShape_slot.xy) - global.uOccluderShape_slot.zw + vec2<f32>(global.uOccluderParams_slot.y);
        let od = length(max(oq, vec2<f32>(0.0))) + min(max(oq.x, oq.y), 0.0) - global.uOccluderParams_slot.y;
        occMask = smoothstep(-0.5, 0.5, od);
        if (occMask <= 0.0) {
            return FragmentOutput(vec4<f32>(0.0));
        }
    }
    // The bar pass, stored in its RGBA8 material target.
    let material = rounded(kernelMain(coord * scale.xy + uvOffset, coord * scale.zw).finalColor);
    let tint = global.uRoundedTint_slot;
    var outColor = material;
    if (tint.w > 0.0) {
        // The tint pass over that material (the tint kernel's mask and mix), stored in its RGBA8
        // target: the tint colour, premultiplied by the material's alpha, inside the shape.
        let point = coord * scale.zw * global.uResolution_slot.xy;
        let q = abs(point - global.uShape_slot.xy) - global.uShape_slot.zw + vec2(global.uRadius_slot.x);
        var distance = min(max(q.x, q.y), 0.0) + length(max(q, vec2(0.0))) - global.uRadius_slot.x;
        if (global.uMorphParams_slot.x > 0.5) {
            distance = morphDistance(point);
        }
        let amount = tint.w * (1.0 - step(0.0, distance));
        let tinted = mix(material.rgb, tint.rgb * material.a, vec3(amount));
        outColor = rounded(vec4<f32>(tinted, material.a));
    }
    let finalAlpha = (1.0 - global.uOccluderParams_slot.x) * occMask;
    return FragmentOutput(outColor * finalAlpha);`
    : `    return kernelMain(coord * scale.xy + uvOffset, coord * scale.zw);`
}
}
`
  )
}
