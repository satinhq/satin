import { materialUniformValues } from '../lens/materialUniforms.ts'
import { controlRimUniform } from './controlRim.ts'
import type { ResultLayout } from './rasterUniforms.ts'

// Where a surface's result can hold anything but transparent pixels, so that its last passes (the
// material, its tint, the copy into the result, the selection pill and the canvas present) shade
// only that part of the sample rectangle. The rest of the rectangle is cleared by every pass
// anyway, and it is transparent there in the full-size passes too: trimming changes no pixel.

type Spec = ResultLayout['spec']
/** [x, y, width, height] in points, in the surface's sample space (the sample rectangle's origin). */
export type SampleRect = readonly [number, number, number, number]
type Reach = { left: number; top: number; right: number; bottom: number }

/** Bar-kernel output is never trimmed closer than this to its support (device px): one pixel for
 * the edge's antialiasing width and one for rounding the rectangle to whole pixels. */
const MARGIN_PX = 2
/** The present into the result samples the material bilinearly at a sub-pixel phase: one more
 * pixel. */
const PRESENT_MARGIN_PX = 1
/** Directions sampled when bounding the shadow's support (one per degree). */
const SHADOW_DIRECTIONS = 360

/** Whether this surface's material is the bar kernel's output alone: the tab bar, its accessory,
 * toolbars and glass buttons. Ink drawn into the material, menus, clear glass and presentation
 * treatments keep their whole rectangles. */
function barKernelOnly(spec: Spec) {
  const barKernel = !spec.treatment && spec.variant !== 'clear' && spec.materialProfile !== 'menu'
  return barKernel && !spec.ink
}

const reaches = new Map<string, Reach>()

/** How far the bar kernel's output reaches beyond its shape's edge (points, per side).
 *
 * Outside the shape the kernel draws the rim and the shadow. The rim's coverage falls to zero at
 * `uControlRim.x`. The shadow's response is a smooth step of s / width over [-2, 2], with
 * s = (distance · units.x + units.z) − normal · offset, and stays at its 2.4e-4 floor beyond: with
 * the shadow's 0.04 response scale that is below a thousandth of an 8-bit step. So in the
 * direction of a normal n the shadow reaches (2 · width − units.z + n · offset) / units.x, which
 * reaches furthest below the shape (the offset points down). */
export function barOutputReach(spec: Spec, appearance: 'light' | 'dark'): Reach {
  const surface = spec.materialProfile === 'searchField' ? 'searchField' : 'bar'
  const key = `${surface}:${appearance}`
  const known = reaches.get(key)
  if (known) return known
  const recipe = materialUniformValues(surface, appearance) as Record<string, readonly number[]>
  const [unitsScale, , unitsBias] = recipe.uMaterialUnits
  const shadowWidth = recipe.uMaterialShadowResponse[0]
  const [offsetX, offsetY] = recipe.uMaterialShadowOffset
  const rim = controlRimUniform(appearance)[0]
  const reach: Reach = { left: rim, top: rim, right: rim, bottom: rim }
  for (let index = 0; index < SHADOW_DIRECTIONS; index++) {
    const angle = (2 * Math.PI * index) / SHADOW_DIRECTIONS
    const normalX = Math.cos(angle)
    const normalY = Math.sin(angle)
    const along = (2 * shadowWidth - unitsBias + normalX * offsetX + normalY * offsetY) / unitsScale
    if (along <= 0) continue
    reach.right = Math.max(reach.right, normalX * along)
    reach.left = Math.max(reach.left, -normalX * along)
    reach.bottom = Math.max(reach.bottom, normalY * along)
    reach.top = Math.max(reach.top, -normalY * along)
  }
  reaches.set(key, reach)
  return reach
}

function intersect(a: SampleRect, b: SampleRect): SampleRect {
  const left = Math.max(a[0], b[0])
  const top = Math.max(a[1], b[1])
  const right = Math.min(a[0] + a[2], b[0] + b[2])
  const bottom = Math.min(a[1] + a[3], b[1] + b[3])
  return [left, top, Math.max(0, right - left), Math.max(0, bottom - top)]
}

function union(a: SampleRect, b: SampleRect): SampleRect {
  const left = Math.min(a[0], b[0])
  const top = Math.min(a[1], b[1])
  const right = Math.max(a[0] + a[2], b[0] + b[2])
  const bottom = Math.max(a[1] + a[3], b[1] + b[3])
  return [left, top, right - left, bottom - top]
}

function grow(rect: SampleRect, by: number): SampleRect {
  return [rect[0] - by, rect[1] - by, rect[2] + 2 * by, rect[3] + 2 * by]
}

/** The shape's bounding box in sample space. A field's smooth union bulges by at most a quarter of
 * its blend radius per join (morphField.ts). */
function shapeBounds(spec: Spec): SampleRect {
  const members = spec.shape.members?.length ? spec.shape.members : [spec.shape.first]
  const bulge = (Math.max(0, spec.shape.blendRadius) * (members.length - 1)) / 4
  const left = Math.min(...members.map(member => member.centerX - member.halfWidth))
  const top = Math.min(...members.map(member => member.centerY - member.halfHeight))
  const right = Math.max(...members.map(member => member.centerX + member.halfWidth))
  const bottom = Math.max(...members.map(member => member.centerY + member.halfHeight))
  return [
    left + spec.sampleInsetX - bulge,
    top + spec.sampleInsetY - bulge,
    right - left + 2 * bulge,
    bottom - top + 2 * bulge,
  ]
}

/** Where the bar kernel's material can be non-zero (sample space, points), inside `within` (the
 * rectangle its pass already writes), or undefined when the surface keeps its whole rectangle. */
export function barMaterialBounds(
  spec: Spec,
  appearance: 'light' | 'dark',
  resolution: number,
  within: SampleRect,
): SampleRect | undefined {
  if (!barKernelOnly(spec)) return undefined
  const reach = barOutputReach(spec, appearance)
  const shape = shapeBounds(spec)
  const margin = MARGIN_PX / resolution
  const support: SampleRect = [
    shape[0] - reach.left - margin,
    shape[1] - reach.top - margin,
    shape[2] + reach.left + reach.right + 2 * margin,
    shape[3] + reach.top + reach.bottom + 2 * margin,
  ]
  return intersect(support, within)
}

/** Where the bar kernel's material can be non-zero, one rectangle per group of shape members that
 * lie apart (sample space, points), or undefined when one rectangle (`barMaterialBounds`) is all
 * there is. A minimized tab bar's members sit at both ends of its bar with the accessory between
 * them: their bounding box shades that whole gap, where the material is transparent.
 *
 * Each member's support is its box grown by the kernel's reach and by the field's bulge. The
 * smooth union is never more than that bulge inside the nearest member's distance. That alone does
 * not keep the gap empty: the shadow reaches about 14 pt sideways but about 21 pt downward (its
 * 8 pt offset), and in the gap below the members' centre line the union's normal points straight
 * down, toward the shadow's long reach. What keeps it empty is that the kernel's field
 * (morphDistance) divides the union's distance by clamp(|gradient|, 0.25, 1): where the union is
 * flat between members its distance grows, and the shadow stays at its response floor outside
 * the parts. Without that rescale, shadow well above its response floor would fall outside them
 * (passBounds.test.ts checks both). Rectangles that overlap are merged into their bounding box. */
export function barMaterialParts(
  spec: Spec,
  appearance: 'light' | 'dark',
  resolution: number,
  within: SampleRect,
): SampleRect[] | undefined {
  const members = spec.shape.members
  if (!barKernelOnly(spec) || !members || members.length < 2) return undefined
  const reach = barOutputReach(spec, appearance)
  const bulge = (Math.max(0, spec.shape.blendRadius) * (members.length - 1)) / 4
  const margin = MARGIN_PX / resolution
  const parts = members.map(member =>
    intersect(
      [
        member.centerX - member.halfWidth + spec.sampleInsetX - bulge - reach.left - margin,
        member.centerY - member.halfHeight + spec.sampleInsetY - bulge - reach.top - margin,
        2 * member.halfWidth + 2 * bulge + reach.left + reach.right + 2 * margin,
        2 * member.halfHeight + 2 * bulge + reach.top + reach.bottom + 2 * margin,
      ],
      within,
    ),
  )
  const merged = disjointRects(parts.filter(part => part[2] > 0 && part[3] > 0))
  return merged.length > 1 ? (merged as unknown as SampleRect[]) : undefined
}

/** `rects` ([x, y, width, height]) with every overlapping pair replaced by its bounding box, until
 * none overlap. */
export function disjointRects(rects: readonly (readonly number[])[]): number[][] {
  const out = rects.map(rect => [...rect])
  for (let merged = true; merged;) {
    merged = false
    for (let i = 0; i < out.length && !merged; i++)
      for (let j = i + 1; j < out.length && !merged; j++) {
        const a = out[i]!,
          b = out[j]!
        if (
          a[0]! < b[0]! + b[2]! &&
          b[0]! < a[0]! + a[2]! &&
          a[1]! < b[1]! + b[3]! &&
          b[1]! < a[1]! + a[3]!
        ) {
          const left = Math.min(a[0]!, b[0]!),
            top = Math.min(a[1]!, b[1]!)
          out[i] = [
            left,
            top,
            Math.max(a[0]! + a[2]!, b[0]! + b[2]!) - left,
            Math.max(a[1]! + a[3]!, b[1]! + b[3]!) - top,
          ]
          out.splice(j, 1)
          merged = true
        }
      }
  }
  return out
}

/** The tab selection pill's coverage (sample space, points): its capsule and one antialiased
 * pixel. The pill kernel writes exactly nothing beyond. */
export function selectionPillBounds(spec: Spec, resolution: number): SampleRect | undefined {
  const capsule = spec.tabSelection?.capsule
  if (!capsule) return undefined
  return grow(
    [
      spec.sampleInsetX + capsule.centerX - capsule.halfWidth,
      spec.sampleInsetY + capsule.centerY - capsule.halfHeight,
      2 * capsule.halfWidth,
      2 * capsule.halfHeight,
    ],
    MARGIN_PX / resolution,
  )
}

/** Where the copy of the material into the result can be non-zero (sample space, points). */
export function presentedMaterialBounds(
  spec: Spec,
  appearance: 'light' | 'dark',
  resolution: number,
  within: SampleRect,
): SampleRect | undefined {
  const material = barMaterialBounds(spec, appearance, resolution, within)
  return material && intersect(grow(material, PRESENT_MARGIN_PX / resolution), within)
}

/** Where a resting result can be non-zero (sample space, points): the material copied into it,
 * and the selection pill drawn over it. Undefined when the whole sample rectangle can hold pixels:
 * the tab selection's lens bends the backdrop anywhere in it. A lift's lens (raster.ts) is the
 * caller's to exclude. */
export function resultBounds(
  spec: Spec,
  appearance: 'light' | 'dark',
  resolution: number,
  within: SampleRect,
): SampleRect | undefined {
  if (spec.tabSelection && (spec.tabSelection.lensMix ?? 0) > 0) return undefined
  const material = barMaterialBounds(spec, appearance, resolution, within)
  if (!material) return undefined
  const presented = grow(material, PRESENT_MARGIN_PX / resolution)
  const pill = selectionPillBounds(spec, resolution)
  return intersect(pill ? union(presented, pill) : presented, within)
}

/** A sample-space rectangle (points) in device pixels of a target whose sample origin is at
 * `origin` (device px). */
export function sampleRectPixels(
  rect: SampleRect,
  resolution: number,
  origin: readonly [number, number] = [0, 0],
) {
  return [
    origin[0] + rect[0] * resolution,
    origin[1] + rect[1] * resolution,
    rect[2] * resolution,
    rect[3] * resolution,
  ] as const
}

/** How far the resting selection pill's inputs reach beyond the pill, in device px. The pill reads
 * the vertical selection blur at its own position (one quarter-scale texel, bilinear); that blur
 * and the horizontal one before it each read five quarter-scale texels along their axis and one
 * across (gaussian.wgsl), and the horizontal one averages two full-scale rows. Nine quarter-scale
 * texels (4 px each) and two pixels cover every read. */
const SELECTION_READ_REACH_PX = 9 * 4 + 2

/** What a resting tab selection reads of its composed scratch (the backdrop with the bar
 * material over it), in sample space (points): the pill and its blur inputs. Every other pixel of
 * the scratch is read only by the selection lens or a lift, which keep the whole scratch. */
export function selectionReadBounds(spec: Spec, resolution: number, within: SampleRect) {
  const pill = selectionPillBounds(spec, resolution)
  return pill && intersect(grow(pill, SELECTION_READ_REACH_PX / resolution), within)
}
