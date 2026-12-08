import type { ScreenId } from './geometry.ts'
export type MirrorNode = Readonly<{
  clips?: readonly {
    x: number
    y: number
    width: number
    height: number
    radii: readonly number[]
  }[]
  glassRegionId?: string
  regionId?: string
  imageReady?: Promise<HTMLImageElement | undefined>
  imageSource?: string
  imageFit?: string
  /** DOM identity for capture failures; never used as a paint instruction. */
  sourceElement?: string
  /** Painted for the measured host's own box (its background, background image, pseudo-elements).
   * A scrolling host's box is fixed to its scrollport, not to its content (captureTiles.ts). */
  hostBox?: boolean
  color: string
  fontFamily?: string
  fontSize?: number
  fontWeight?: string
  height: number
  icon?: string
  id: string
  kind: 'image' | 'chevron' | 'icon' | 'reference-background' | 'rect' | 'text' | 'background'
  /** kind 'background': the element's computed background-image layers and their size, position and repeat lists. */
  background?: Readonly<{ image: string; size: string; position: string; repeat: string }>
  letterSpacing?: number
  lineHeight?: number
  radius?: number
  referenceBackground?: string
  sourceOffsetY?: number
  text?: string
  width: number
  x: number
  y: number
}>

export type MirrorLayout = Readonly<{
  contentHeight: number
  measuredAt: number
  nodes: readonly MirrorNode[]
  screen: ScreenId
  width: number
}>

export type MirrorCaptureRange = {
  top: number
  bottom: number
  /** Disjoint rows inside top..bottom: only these are measured. */
  bands?: readonly { top: number; bottom: number }[]
}
