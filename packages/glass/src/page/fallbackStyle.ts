import type { GlassMaterial } from '../regions.ts'

/** How the CSS material approximates the GPU glass, everything but refraction: the same blur,
 * the same tone response, tint, rim and shadow, so the swap between them is not a visible pop.
 * Fitted to WebKit stills of the GPU glass over black, grey, white and saturated swatches, and
 * to its edge profile at device resolution. Satin's own fallback (fallback/material.ts) is separate. */
const response = {
  dark: {
    /** backdrop-filter after the blur: brightness, then contrast, then saturation. */
    brightness: 1.04,
    contrast: 0.68,
    saturate: 1.5,
    /** A layer over the filtered backdrop, under any tint: part of the material. */
    lift: [64, 64, 64, 0.08] as const,
    /** The one-point highlight inside the top and bottom edges, and its soft glow inward. */
    rim: 0.21,
    glow: 0.06,
    /** The hairline outside the edge, and the shadow below. */
    outline: 0.2,
    shadow: 0,
  },
  light: {
    brightness: 1,
    contrast: 1,
    saturate: 1.4,
    lift: [250, 250, 252, 0.58] as const,
    rim: 0.9,
    glow: 0.5,
    outline: 0.15,
    shadow: 0.04,
  },
}

/** The GPU material's blur (lens/referenceProfiles.ts), in CSS pixels of standard deviation. */
const BLUR_SIGMA = { regular: 2.9, clear: 1.6 }

export type FallbackStyle = { background: string; backdropFilter: string; boxShadow: string }

/** The CSS material behind a pending or CSS glass effect. */
export function fallbackStyle(
  material: Pick<GlassMaterial, 'variant' | 'tint'>,
  appearance: 'light' | 'dark',
  opaque: boolean,
): FallbackStyle {
  const fit = response[appearance]
  const edges = [
    `inset 0 1px 0 rgba(255,255,255,${fit.rim})`,
    `inset 0 -1px 0 rgba(255,255,255,${fit.rim})`,
    `inset 0 4px 4px -3px rgba(255,255,255,${fit.glow})`,
    `inset 0 -4px 4px -3px rgba(255,255,255,${fit.glow})`,
    `0 0 0 0.5px rgba(0,0,0,${fit.outline})`,
    `0 4px 12px rgba(0,0,0,${fit.shadow})`,
  ].join(',')
  // Reduced transparency and increased contrast ask for a solid surface: no translucent edge.
  if (opaque) return { background: 'Canvas', backdropFilter: 'none', boxShadow: 'none' }
  const filter = [
    `blur(${BLUR_SIGMA[material.variant]}px)`,
    `brightness(${fit.brightness})`,
    `contrast(${fit.contrast})`,
    `saturate(${fit.saturate})`,
  ].join(' ')
  return { background: overlay(fit.lift, material.tint), backdropFilter: filter, boxShadow: edges }
}

/** One colour equal to the lift composited under the tint: the GPU glass mixes its tint over
 * its own material, and the lift is part of that material. */
function overlay(lift: readonly [number, number, number, number], tint?: readonly number[]) {
  const tintAlpha = tint?.[3] ?? 0
  const alpha = 1 - (1 - tintAlpha) * (1 - lift[3])
  if (alpha <= 0) return 'transparent'
  const channel = (index: number) => {
    const tinted = (tint?.[index] ?? 0) * 255 * tintAlpha
    return Math.round(((1 - tintAlpha) * lift[3] * lift[index] + tinted) / alpha)
  }
  return `rgba(${channel(0)},${channel(1)},${channel(2)},${Math.round(alpha * 1000) / 1000})`
}
