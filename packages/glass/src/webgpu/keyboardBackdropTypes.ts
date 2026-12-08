import type { KeyboardTranslation } from '../keyboard/translation.ts'
/** Logical content position when these pixels were captured. Native scroll is separate. */
export type KeyboardBackdropAnchor = { offsetY: number }
export type KeyboardBackdrop = {
  offsetY: number
  motion?: KeyboardTranslation
  clipBottom?: number
}
