/** Host-owned artwork used by the measured fixture nodes. Ordinary images use the shared decode cache. */
export type CaptureArtwork = {
  icon: (name: string) => string
  background: (
    mode: string,
    sourceOffsetY: number,
    width: number,
    height: number,
    dpr: number,
  ) => HTMLCanvasElement
}
let artwork: CaptureArtwork | undefined
export function configureCaptureArtwork(value: CaptureArtwork) {
  artwork = value
}
export function captureArtwork(): CaptureArtwork {
  if (!artwork) throw new Error('The capture host has not supplied its artwork')
  return artwork
}
