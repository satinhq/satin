export type ScrollEdge = {
  zoomClip?: { rect: readonly [number, number, number, number]; radius: number }
  zoomOcclusions?: readonly { rect: readonly [number, number, number, number]; radius: number }[]
  /** Viewport rectangle of the edge element [x,y,w,h]. */
  rect: readonly [number, number, number, number]
  /** Page-local horizontal geometry, posed in the worker by the same navigation track as content. */
  navigation?: {
    route: number
    clip: readonly [number, number]
    covers: readonly number[]
    origins: readonly number[]
  }
  /** Viewport y where the mask starts fading (fully applied above it). */
  solid: number
  /** Optional measured vertical mask stops, in viewport points and normalized alpha. */
  mask?: readonly (readonly [number, number])[]
  /** Gaussian standard deviation, points (CSS blur()). */
  sigma: number
  /** A second, wider Gaussian mixed into the blur with this weight (the scroll edge material). */
  wide?: { sigma: number; weight: number }
  /** Saturation boost applied after the tint (CSS saturate()); 1 when absent. */
  saturation?: number
  /** Straight tint colour and alpha painted over the blurred backdrop. Channels may exceed 1 to
   * express a brightening material; the result is clamped. */
  tint: readonly [number, number, number, number]
  /** Element opacity: 0 at rest, ramping to 1 as content scrolls under the bar. */
  strength: number
  /** The search header's edge (readSearchEdges), which the search field does not diffuse through. */
  search?: true
  /** Opaque top fill, separately composited above the scroll-driven material. */
  cap?: {
    color: readonly [number, number, number, number]
    solid: number
    end: number
  }
}
