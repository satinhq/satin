import { submissionReceipt } from './canvasSubmission.ts'
import { morphFieldUniforms, morphFieldSampleBounds } from '../morphField.ts'
import { contextBackdropFit, contextPreviewShadow, contextMenuShadow } from './contextComposite.ts'
import type { FrameGraph } from './frameGraph.ts'
import {
  clampScissor,
  viewOf,
  type PassDraw,
  type Passes,
  type Target,
  type Values,
} from './passes.ts'
import { alertDiffusionUniforms, presentationMip } from './presentationDiffusion.ts'
import { presentationBlurUniforms, presentationUniforms } from './presentationMaterial.ts'
import { clearRestValues } from './restMaterial.ts'
import { fieldInkUniforms } from './fieldInk.ts'
import {
  barMaterialBounds,
  barMaterialParts,
  sampleRectPixels,
  selectionPillBounds,
  selectionReadBounds,
  type SampleRect,
} from './outputBounds.ts'
import { touchLightUniforms } from './touchLight.ts'
import {
  dockGlyphAnchors,
  glyphVibrancy,
  inputUniforms,
  outputUniforms,
  selectionBaseUniforms,
  selectionBlurUniforms,
  selectionPillUniforms,
  shapeUniform,
  type ResultLayout,
} from './rasterUniforms.ts'

// The material and tab-selection passes of a raster's result (raster.ts encodeResult).

/** The surface's material into the material target: a presentation treatment (context menu
 * backdrop/preview, alert, sheet), the clear variant, or the material bar/menu material with
 * its tint; a context menu then gets its shadow. */
/** Whether a surface's resting material is the bar kernel (not a menu, a presentation
 * treatment or clear glass). */
export function usesBarKernel(spec: ResultLayout['spec']) {
  const material = !spec.treatment || spec.treatment === 'contextMenu'
  return material && spec.variant !== 'clear' && spec.materialProfile !== 'menu'
}

/** Whether the blur pyramid is the bar material's (areaMips.ts): exact area averages over
 * storage padded to whole coarse texels, so the glass's interior brightness over a still
 * backdrop does not follow the surface's size. Every surface the bar kernel draws: the tab bar,
 * its accessory, toolbar and glass buttons. Menus and presentation treatments keep the chained
 * pyramid their materials were fitted on. */
export function usesAreaMips(spec: ResultLayout['spec']) {
  return usesBarKernel(spec)
}

/** How far the clear material reads its blurred input beyond the pixel it shades: the rim's
 * soften taps (bandBlurCssPx 4) plus a bilinear texel. Its refraction bends inward. */
const CLEAR_MATERIAL_READ_CSS_PX = 8
/** How far one clear blur pass reads beyond the pixel it shades: six taps at half the 1.6 px
 * sigma, plus a bilinear texel. */
const CLEAR_BLUR_READ_CSS_PX = 8
/** Material kept beyond the visible field for the result's own sampling (AA + 1 px bilinear). */
const CLEAR_MATERIAL_MARGIN_CSS_PX = 4

export type ClearDirectSource = {
  target: Target
  uvScale: readonly [number, number]
  uvOffset: readonly [number, number]
  logicalWidth: number
  logicalHeight: number
}

/** Scissors for a clear container field, in device px of the sample targets. A container
 * presenter can be far larger than its members (a lens inside a whole photograph); only the
 * field and what its passes read are shaded. Each earlier pass covers what the next one reads,
 * so every pixel inside the field is computed from exactly the same inputs as before. */
export function clearFieldScissors(fieldBounds: readonly number[] | undefined, resolution: number) {
  if (!fieldBounds) return undefined
  const grow = (rect: readonly number[], x: number, y: number) => [
    rect[0] - x,
    rect[1] - y,
    rect[2] + 2 * x,
    rect[3] + 2 * y,
  ]
  const material = grow(fieldBounds, CLEAR_MATERIAL_MARGIN_CSS_PX, CLEAR_MATERIAL_MARGIN_CSS_PX)
  const vertical = grow(material, CLEAR_MATERIAL_READ_CSS_PX, CLEAR_MATERIAL_READ_CSS_PX)
  const horizontal = grow(vertical, 0, CLEAR_BLUR_READ_CSS_PX)
  const device = (rect: readonly number[]) => rect.map(value => value * resolution)
  return { material: device(material), vertical: device(vertical), horizontal: device(horizontal) }
}

/** The tab material does not paint its 128 pt backdrop overscan. Keep a generous
 * 64 pt output margin around every capsule; the fitted bar shadow has radius 4 pt
 * and offset 8 pt. The source and blur pyramid still retain their full sample area. */
export function tabMaterialBounds(spec: ResultLayout['spec']) {
  if (!spec.tabSelection || spec.materialProfile !== 'chrome' || spec.treatment) return undefined
  const members = spec.shape.members?.length
    ? spec.shape.members
    : [spec.shape.first, ...(spec.shape.second ? [spec.shape.second] : [])]
  const margin = 64 + (Math.max(0, spec.shape.blendRadius) * (members.length - 1)) / 4
  const left = Math.min(...members.map(s => s.centerX - s.halfWidth)) + spec.sampleInsetX - margin
  const right = Math.max(...members.map(s => s.centerX + s.halfWidth)) + spec.sampleInsetX + margin
  const top = Math.min(...members.map(s => s.centerY - s.halfHeight)) + spec.sampleInsetY - margin
  const bottom =
    Math.max(...members.map(s => s.centerY + s.halfHeight)) + spec.sampleInsetY + margin
  return [left, top, right - left, bottom - top]
}

/** A tint this faint cannot move any 8-bit channel by half a step (the tint pass mixes by at most
 * its alpha), so its pass is not encoded. Interactive glass carries such a floor at rest
 * (regionScene's HIGHLIGHT_FLOOR) so that its tint target exists before the first press; a press
 * crosses this level in its first frames and the pass runs from then until the release fades. */
export const INVISIBLE_TINT_ALPHA = 0.5 / 255

/** Whether a surface's resting material encodes a tint pass. */
export function encodesTint(spec: ResultLayout['spec']) {
  return (spec.tint?.[3] ?? 0) >= INVISIBLE_TINT_ALPHA
}

/** Where the material passes write, in device px of the sample targets: the bar kernel's reach
 * (outputBounds.ts) or the field's bounds; undefined for the whole sample. */
export function materialScissor(layout: ResultLayout) {
  const { spec, appearance, resolution, sampleWidth, sampleHeight } = layout
  const fieldBounds = tabMaterialBounds(spec) ?? morphFieldSampleBounds(spec)
  // The bar kernel's passes shade only where its output can be non-zero (outputBounds.ts).
  const materialBounds = barMaterialBounds(
    spec,
    appearance,
    resolution,
    (fieldBounds as SampleRect | undefined) ?? [0, 0, sampleWidth, sampleHeight],
  )
  return (materialBounds ?? fieldBounds)?.map(value => value * resolution)
}

/** The bar kernel's scissor split per group of shape members that lie apart (outputBounds.ts,
 * `barMaterialParts`), in device px of the sample targets; undefined when `materialScissor` is one
 * rectangle. */
export function materialScissorParts(layout: ResultLayout) {
  const { spec, appearance, resolution, sampleWidth, sampleHeight } = layout
  const fieldBounds = tabMaterialBounds(spec) ?? morphFieldSampleBounds(spec)
  return barMaterialParts(
    spec,
    appearance,
    resolution,
    (fieldBounds as SampleRect | undefined) ?? [0, 0, sampleWidth, sampleHeight],
  )?.map(part => part.map(value => value * resolution))
}

/** Whether the material draws a pressed member's highlight (a tint pass over one member). */
export function drawsMemberHighlight(spec: ResultLayout['spec']) {
  const highlight = spec.memberHighlight
  const member = highlight && spec.shape.members?.[highlight.member]
  return !!member && (highlight.amount > 0 || (highlight.light?.intensity ?? 0) > 0)
}

/** The tint the bar kernel's rounded variant draws: the surface's tint pass, or none. */
export function barTint(spec: ResultLayout['spec']) {
  return spec.tint && encodesTint(spec) ? spec.tint : [0, 0, 0, 0]
}

/** Ink inside the field (a menu's rows and trigger glyph), lensed by its rim, over the material. */
function drawMaterialInk(
  encoder: GPUCommandEncoder,
  passes: Passes,
  targets: Record<string, Target>,
  spec: ResultLayout['spec'],
  resolution: number,
  fieldScissor: readonly number[] | undefined,
) {
  if (!spec.ink || !spec.shape.members?.length) return
  const field = morphFieldUniforms(spec)
  for (const layer of spec.ink.layers)
    passes.kernel(
      encoder,
      'ink',
      targets.material,
      fieldInkUniforms(spec, spec.ink.atlas, layer, field, resolution),
      { uTexture: targets.glyphs },
      true,
      fieldScissor,
    )
}

// A vertical target is shared scratch. Its last writer owns the cache entry, including
// across equal-sized rasters. Device replacement creates a different texture. The capture
// key fixes the pyramid content, sample grid, resolution (hence LOD) and treatment.
// Sheet opacity, corner shape and tint are applied only by the following presentation pass.
const sheetDiffusions = new WeakMap<
  GPUTexture,
  {
    capture: object
    receipt: ReturnType<typeof submissionReceipt>
  }
>()

export function encodeMaterial(
  encoder: GPUCommandEncoder,
  passes: Passes,
  targets: Record<string, Target>,
  layout: ResultLayout,
  material: Values,
  directTextures?: { uTexture: Target },
  clearSource?: ClearDirectSource,
  sheetCapture?: object,
) {
  const { spec, appearance, resolution, sampleWidth, sampleHeight } = layout
  const fieldBounds = tabMaterialBounds(spec) ?? morphFieldSampleBounds(spec)
  const fieldScissor = materialScissor(layout)
  const first = spec.shape.first
  const vertical = targets.presentationVertical?.texture
  if (vertical && (spec.treatment !== 'sheet' || !sheetCapture)) sheetDiffusions.delete(vertical)
  if (spec.treatment === 'contextBackdrop' || spec.treatment === 'contextPreview') {
    const fit = contextBackdropFit[appearance]
    const preview = spec.treatment === 'contextPreview'
    const values = {
      uResolution: [sampleWidth, sampleHeight],
      uShape: shapeUniform(spec, first),
      uRadius: first.radius,
      uFilter: [preview ? 0 : fit.sigma, 1, 0, 0],
      uAxis: [1, 0],
      uShadow: [0, 0, 0],
    }
    passes.kernel(encoder, 'contextComposite', targets.presentationHorizontal, values, {
      uTexture: preview ? targets.glyphs : targets.source,
    })
    passes.kernel(
      encoder,
      'contextComposite',
      targets.material,
      {
        ...values,
        uAxis: [0, 1],
        uShadow: preview ? contextPreviewShadow : [0, 0, 0],
        uFilter: [preview ? 0 : fit.sigma, preview ? 1 : fit.gain, preview ? 0 : fit.bias, 0],
      },
      { uTexture: targets.presentationHorizontal },
    )
  } else if (
    spec.treatment === 'alert' ||
    spec.treatment === 'confirmation' ||
    spec.treatment === 'sheet'
  ) {
    const diffusion = spec.treatment === 'sheet' ? 'sheetDiffusion' : 'presentationDiffusion'
    const cached = sheetDiffusions.get(vertical)
    if (!cached?.receipt.submitted || cached.capture !== sheetCapture) {
      sheetDiffusions.delete(vertical)
      const mip = presentationMip(resolution)
      passes.kernel(
        encoder,
        diffusion,
        targets.presentationHorizontal,
        alertDiffusionUniforms(
          sampleWidth,
          sampleHeight,
          [1, 0],
          targets.pyramid.width,
          targets.pyramid.height,
          resolution * 0.5,
          mip,
        ),
        { uTexture: targets.pyramid },
      )
      passes.kernel(
        encoder,
        diffusion,
        targets.presentationVertical,
        alertDiffusionUniforms(
          sampleWidth,
          sampleHeight,
          [0, 1],
          targets.presentationHorizontal.width,
          targets.presentationHorizontal.height,
        ),
        { uTexture: targets.presentationHorizontal },
      )
      if (spec.treatment === 'sheet' && sheetCapture)
        sheetDiffusions.set(vertical, {
          capture: sheetCapture,
          receipt: submissionReceipt(encoder),
        })
    }
    passes.kernel(
      encoder,
      'presentation',
      targets.material,
      presentationUniforms(spec, appearance),
      {
        uTexture: targets.presentationVertical,
      },
    )
  } else if (spec.treatment && spec.treatment !== 'contextMenu') {
    passes.kernel(
      encoder,
      'presentationBlur',
      targets.presentationHorizontal,
      presentationBlurUniforms(spec, [1, 0]),
      { uTexture: targets.source },
    )
    passes.kernel(
      encoder,
      'presentationBlur',
      targets.presentationVertical,
      presentationBlurUniforms(spec, [0, 1]),
      { uTexture: targets.presentationHorizontal },
    )
    passes.kernel(
      encoder,
      'presentation',
      targets.material,
      presentationUniforms(spec, appearance),
      {
        uTexture: targets.presentationVertical,
      },
    )
  } else if (spec.variant === 'clear') {
    const rest = clearRestValues(spec)
    const sampleInputs = inputUniforms(targets.clearHorizontal, sampleWidth, sampleHeight)
    const horizontalValues = clearSource
      ? {
          ...rest,
          ...inputUniforms(clearSource.target, clearSource.logicalWidth, clearSource.logicalHeight),
          __uvScale: clearSource.uvScale,
          __uvOffset: clearSource.uvOffset,
          uAxis: [1, 0],
        }
      : {
          ...rest,
          ...inputUniforms(targets.source, sampleWidth, sampleHeight),
          uAxis: [1, 0],
        }
    const verticalValues = { ...rest, ...sampleInputs }
    const scissors = clearFieldScissors(fieldBounds, resolution)
    passes.kernel(
      encoder,
      'clearBlur',
      targets.clearHorizontal,
      horizontalValues,
      { uTexture: clearSource ? clearSource.target : targets.source },
      false,
      scissors?.horizontal,
    )
    passes.kernel(
      encoder,
      'clearBlur',
      targets.clearVertical,
      { ...verticalValues, uAxis: [0, 1] },
      { uTexture: targets.clearHorizontal },
      false,
      scissors?.vertical,
    )
    passes.kernel(
      encoder,
      'clear',
      targets.material,
      verticalValues,
      { uTexture: targets.clearVertical },
      false,
      scissors?.material,
    )
  } else if (usesBarKernel(spec)) {
    // The bar kernel's rounded variant with its tint pass (exactKernels.ts): the same kernel, at
    // the same coordinates, as a material drawn straight into its canvas (raster.ts), so both
    // paths give the same bytes.
    passes.kernel(
      encoder,
      'bar',
      targets.material,
      { ...material, __roundedTint: barTint(spec) },
      directTextures ?? { uTexture: targets.pyramid },
      false,
      fieldScissor,
      true,
    )
    drawMaterialInk(encoder, passes, targets, spec, resolution, fieldScissor)
  } else {
    passes.kernel(
      encoder,
      'menu',
      targets.material,
      material,
      { uTexture: targets.pyramid },
      false,
      fieldScissor,
    )
    if (spec.tint && encodesTint(spec)) {
      passes.kernel(
        encoder,
        'tint',
        targets.tinted,
        {
          ...morphFieldUniforms(spec),
          uTint: spec.tint,
          uResolution: [sampleWidth, sampleHeight],
          uShape: shapeUniform(spec, first),
          uRadius: first.radius,
          ...touchLightUniforms(undefined, 0, 0),
        },
        { uTexture: targets.material },
        false,
        fieldScissor,
      )
      const previousMaterial = targets.material
      targets.material = targets.tinted
      targets.tinted = previousMaterial
    }
    drawMaterialInk(encoder, passes, targets, spec, resolution, fieldScissor)
  }
  const highlight = spec.memberHighlight
  const highlightedMember = highlight && spec.shape.members?.[highlight.member]
  if (highlightedMember && drawsMemberHighlight(spec)) {
    // Reuse the tint kernel with a singleton mask. The material and final aperture
    // remain the complete blended field, including all untouched neighbours. The member's
    // touch light is drawn here too, so it stays inside the pressed member.
    const mask = {
      ...spec,
      shape: {
        ...spec.shape,
        first: highlightedMember,
        members: [highlightedMember],
        blendRadius: 0,
      },
    }
    passes.kernel(
      encoder,
      'tint',
      targets.tinted,
      {
        ...morphFieldUniforms(mask),
        uTint: [1, 1, 1, highlight.amount],
        uResolution: [sampleWidth, sampleHeight],
        uShape: shapeUniform(spec, highlightedMember),
        uRadius: highlightedMember.radius,
        ...touchLightUniforms(highlight.light, spec.sampleInsetX, spec.sampleInsetY),
      },
      { uTexture: targets.material },
      false,
      fieldScissor,
    )
    const previousMaterial = targets.material
    targets.material = targets.tinted
    targets.tinted = previousMaterial
  }
  if (spec.treatment === 'contextMenu') {
    passes.kernel(
      encoder,
      'contextComposite',
      targets.presentationVertical,
      {
        uResolution: [sampleWidth, sampleHeight],
        uShape: shapeUniform(spec, first),
        uRadius: [first.radius, 1],
        uFilter: [0, 1, 0, 0],
        uAxis: [0, 0],
        uShadow: contextMenuShadow,
      },
      { uTexture: targets.material },
    )
    passes.copy(
      encoder,
      viewOf(targets.presentationVertical.texture),
      viewOf(targets.material.texture),
    )
  }
}

/** How long after a lift overlay last looked for the bar's published result the bar keeps its
 * composed scratch whole. A press lifts the overlay for several frames: only its first frame
 * re-encodes the overlay's own copy. */
export const LIFT_OVERLAY_HOLD_MS = 500

/** Where the sample rectangle's origin is in the result texture (device px). */
export function resultSampleOrigin(layout: ResultLayout): [number, number] {
  const { spec, resolution } = layout
  return layout.local
    ? [layout.resultSampleX, layout.resultSampleY]
    : [
        (spec.frameX - spec.sampleInsetX) * resolution,
        (spec.frameY - spec.sampleInsetY) * resolution,
      ]
}

/** A kernel draw kept for a later pass: its uniforms, textures and scissor (device px of the
 * target it was meant for; undefined for the whole target). */
export type KernelDrawSpec = {
  values: Values
  textures: Record<string, Target>
  scissor?: readonly number[]
}

/** The tab bar's selection pill (native selection recipe) and, while the pill lifts, its lens,
 * over a composed scratch of the backdrop and the bar material.
 *
 * `directBar` is the bar kernel when the bar's material draws straight into its canvas (raster.ts,
 * DirectMaterial): it then draws into the composed scratch itself, rounded to the 8-bit steps of
 * the material target it no longer writes, and the pill is returned for the canvas pass instead of
 * being drawn into the result. Returns that pill and what the composed scratch now holds (its
 * FrameGraph key). */
export function encodeTabSelection(
  encoder: GPUCommandEncoder,
  passes: Passes,
  targets: Record<string, Target>,
  graph: FrameGraph,
  layout: ResultLayout,
  baseKey: string,
  lifted: boolean,
  directBar?: KernelDrawSpec,
  sourceDraw?: PassDraw,
): { pill?: KernelDrawSpec; composedKey: string } {
  const { spec, appearance, resolution, sampleWidth, sampleHeight } = layout
  const selection = spec.tabSelection!
  const lensMix = selection.lensMix ?? 0
  // At rest only the pill reads the scratch; a lens or a lift can read all of it, and so can a
  // lift overlay above the bar, which reuses this scratch while it is lifted (raster.ts).
  const read =
    lensMix > 0 || lifted || graph.publishedReadWithin(LIFT_OVERLAY_HOLD_MS)
      ? undefined
      : selectionReadBounds(spec, resolution, [0, 0, sampleWidth, sampleHeight])
  const composedScissor =
    read &&
    clampScissor(
      sampleRectPixels(read, resolution),
      targets.composed.width,
      targets.composed.height,
    )
  const blurScissor = read && sampleRectPixels(read, resolution * 0.25)
  // The composed scratch in one pass: the backdrop, then the bar material blended over it.
  const composed = targets.composed
  const materialOver: PassDraw = directBar
    ? {
        ...passes.kernelDraw('bar', directBar.values, directBar.textures, true, true, [
          composed.width,
          composed.height,
        ]),
        scissor: intersectRects(composedScissor, directBar.scissor),
      }
    : { ...passes.copyDraw(viewOf(targets.material.texture), true), scissor: composedScissor }
  const backdropCopy: PassDraw = sourceDraw
    ? { ...sourceDraw, scissor: composedScissor }
    : { ...passes.copyDraw(viewOf(targets.source.texture)), scissor: composedScissor }
  passes.drawPass(
    encoder,
    { view: viewOf(composed.texture), width: composed.width, height: composed.height },
    false,
    [backdropCopy, materialOver],
    'composed',
  )
  const base = selectionBaseUniforms(layout, targets.composed)
  let deferredPill: KernelDrawSpec | undefined
  if (lensMix < 1 && selection.materialMix * (selection.restMix ?? 1) > 0) {
    const blur = selectionBlurUniforms(layout, targets.composed)
    passes.kernel(
      encoder,
      'gaussian',
      targets.horizontal,
      {
        ...blur,
        __viewport: [sampleWidth * resolution * 0.25, sampleHeight * resolution * 0.25],
      },
      { uTexture: targets.composed },
      false,
      blurScissor,
    )
    passes.kernel(
      encoder,
      'gaussian',
      targets.vertical,
      {
        ...blur,
        ...inputUniforms(targets.horizontal, sampleWidth, sampleHeight),
        uStep: [0, 1 / targets.vertical.height],
        uCross: [0, 0],
      },
      { uTexture: targets.horizontal },
      false,
      blurScissor,
    )
    // The pill writes nothing beyond its capsule (outputBounds.ts).
    const bounds = selectionPillBounds(spec, resolution)
    const pill: KernelDrawSpec = {
      values: selectionPillUniforms(layout, base, targets.vertical),
      textures: { uTexture: targets.composed, uSelectionTexture: targets.vertical },
      scissor: bounds && sampleRectPixels(bounds, resolution, resultSampleOrigin(layout)),
    }
    if (directBar) deferredPill = pill
    else
      passes.kernel(encoder, 'pill', targets.result, pill.values, pill.textures, true, pill.scissor)
  }
  // Ink over a single-shape surface (the scope bar's labels, in its foreground atlas's sample
  // space) sits above the pill like the page text it replaces; the lens that follows bends it.
  if (spec.ink && !spec.shape.members?.length) {
    const field = morphFieldUniforms({
      ...spec,
      shape: { ...spec.shape, members: [spec.shape.first] },
    })
    for (const layer of spec.ink.layers)
      passes.kernel(
        encoder,
        'ink',
        targets.result,
        {
          ...fieldInkUniforms(spec, spec.ink.atlas, layer, field, resolution),
          ...outputUniforms(layout, sampleWidth, sampleHeight),
        },
        { uTexture: targets.glyphs },
        true,
      )
  }
  if (lensMix > 0) {
    const count = Math.max(1, selection.glyphCount ?? 4)
    passes.kernel(
      encoder,
      'lens',
      targets.result,
      {
        ...base,
        uMaterialMix: selection.materialMix * lensMix,
        uGlyphAnchors: selection.glyphAnchors
          ? selection.glyphAnchors.map(x => x + spec.sampleInsetX)
          : dockGlyphAnchors(spec, count),
        uGlyphCount: count,
        uGlyphVibrancy: glyphVibrancy(appearance),
      },
      {
        uTexture: targets.composed,
        uClearSource: targets.composed,
        uGlyphSource: targets.glyphs,
      },
      true,
    )
  }
  // A trimmed scratch is not the whole composed backdrop a lift overlay could reuse.
  const composedKey = read ? `${baseKey}|pill` : baseKey
  graph.mark(targets.composed, composedKey)
  return { pill: deferredPill, composedKey }
}

/** The overlap of two [x,y,w,h] rectangles; an undefined rectangle is unbounded. */
export function intersectRects(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): readonly number[] | undefined {
  if (!a) return b
  if (!b) return a
  const left = Math.max(a[0], b[0])
  const top = Math.max(a[1], b[1])
  const right = Math.min(a[0] + a[2], b[0] + b[2])
  const bottom = Math.min(a[1] + a[3], b[1] + b[3])
  return [left, top, Math.max(0, right - left), Math.max(0, bottom - top)]
}
