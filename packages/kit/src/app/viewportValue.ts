/** How the app fits the screen around the notch and home indicator. `adaptive` picks a fit per
 * device before the app renders. */
export type ViewportFitPolicy = 'adaptive' | 'auto' | 'cover' | 'contain'
export const SATIN_VIEWPORT =
  'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'

/** The OS token may stay frozen at 18.7. An absent Safari version is inconclusive. */
export function supportsStatusColumn(userAgent: string) {
  const release = /Version\/(\d+)\.(\d+)/.exec(userAgent)
  return (
    !!release && (Number(release[1]) > 27 || (Number(release[1]) === 27 && Number(release[2]) >= 3))
  )
}

/** Self-contained so the generated head and runtime use exactly the same rule. */
export function resolveViewportFit(
  policy: ViewportFitPolicy,
  userAgent: string,
  platform: string,
  maxTouchPoints: number,
  width: number,
  height: number,
  regularWidth: number,
  regularHeight: number,
  statusColumnSupported: boolean,
) {
  if (policy !== 'adaptive') return policy
  const ipad =
    /iPad/i.test(userAgent) ||
    (!/iPhone|iPod/i.test(userAgent) && platform === 'MacIntel' && maxTouchPoints > 1)
  // Fitted iPad windows avoid SafariViewService's soft top edge in every size
  // class. Explicit app policy above remains the opt-in to edge-to-edge cover.
  if (ipad) return 'auto'
  const phone = /iPhone|iPod/i.test(userAgent)
  // The 27.3 cover display gives back the rightmost 84 points in cover mode.
  // Recognize both layouts so applying the meta change cannot oscillate.
  if (phone && statusColumnSupported && height === 678 && (width === 382 || width === 466))
    return 'cover'
  return phone && (width < regularWidth || height < regularHeight) ? 'auto' : 'cover'
}
