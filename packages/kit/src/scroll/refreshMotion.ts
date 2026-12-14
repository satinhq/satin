// A native list's refreshing gap closing when the refresh ends (iPad, iOS 27.0).
// 19 native samples: cosine fit RMSE 0.142 pt, max 0.261 pt over 60 pt.
// Fitting capture: skips 0.4065%, max 1, unreadable 0; source 58.696 Hz.
// iPhone 16e, iOS 27.2 agrees within 1.2 pt, counted from the frame its indicator disappears.
// This is a measured ease, not a spring. Painted PWA acceptance is pending.
export const refreshHeight = 60
export const refreshReleaseDuration = 300.171
export const refreshRelease = Array.from({ length: 31 }, (_, frame) => ({
  time: (frame / 30) * refreshReleaseDuration,
  height: (refreshHeight / 2) * (1 + Math.cos((Math.PI * frame) / 30)),
}))

/** Preserve the old height curve when native bottom clamping consumes part of the spacer.
 * The content stays pinned until the shrinking spacer reaches that consumed distance. When the
 * content is still settling into the gap as the refresh ends, it can be farther from rest than the
 * gap is tall, or on the other side of rest (lifted after reversing past it), and the same ease
 * carries that signed distance. */
export function refreshReleaseOffset(height: number, displacement: number) {
  if (displacement > refreshHeight || displacement < 0)
    return (displacement * height) / refreshHeight
  return Math.max(0, height - (refreshHeight - displacement))
}

// A native list released while refreshing decays into its 60 pt gap exponentially, as its scroll
// view's bounce does: rate 9.5 /s (iPhone 16e, iOS 27.2: 9.54 and 9.46 /s from 168 and 213 pt, RMS
// under 0.6 pt; an un-armed pull returns to rest at 9.71 /s). WebKit cannot rest a rubber band on a
// new spacer, so the content is moved by a transform from where the finger left it.
export const refreshSettleRate = 9.5
/** Offsets (pt) from the gap, sampled every frame at 60 Hz, until under 0.25 pt. */
export function refreshSettle(displacement: number) {
  const duration = Math.max(
    1000 / 60,
    (Math.log(Math.abs(displacement) / 0.25) / refreshSettleRate) * 1000,
  )
  const frames = Math.ceil(duration / (1000 / 60))
  return {
    duration,
    samples: Array.from({ length: frames + 1 }, (_, frame) => ({
      offset: frame / frames,
      value:
        frame === frames
          ? 0
          : displacement * Math.exp((-refreshSettleRate * frame * duration) / frames / 1000),
    })),
  }
}
