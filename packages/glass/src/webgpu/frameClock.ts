/** Epoch milliseconds from the document's animation frame, shared with WAAPI. */
export interface FrameClock {
  readonly kind?: 'page-raf' | 'worker-raf'
  request(callback: (at: number) => void): number
  cancel(token: number): void
}

export const documentFrameClock: FrameClock = {
  kind: 'page-raf',
  request: callback =>
    requestAnimationFrame(timestamp => callback(performance.timeOrigin + timestamp)),
  cancel: token => cancelAnimationFrame(token),
}

/** A retained worker timeline can sample without a page callback or message round trip.
 * Both realms use epoch milliseconds, so the same WAAPI track remains the time authority. */
export const workerAnimationFrameClock: FrameClock = {
  ...documentFrameClock,
  kind: 'worker-raf',
}
