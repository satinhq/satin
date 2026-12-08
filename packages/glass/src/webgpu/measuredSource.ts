import type { MirrorLayout } from '../lens/mirrorTypes.ts'
/** `top`/`left`: viewport origin of the measured host. The capture is in viewport space,
 * so a split layout's content column (right of the sidebar) draws at its own origin. */
export type MeasuredSource = {
  layout: MirrorLayout
  top: number
  left: number
  searchAnchor?: { offset: number }
  keyboardAnchor?: { offsetY: number }
}
