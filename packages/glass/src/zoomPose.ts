/** The same viewport-space window that the compositor draws, sampled on its animation clock. */
export type ZoomGlassPose = Readonly<{
  x: number
  y: number
  scale: number
  origin: readonly [number, number]
  clip: readonly [number, number, number, number]
  radius: number
}>
