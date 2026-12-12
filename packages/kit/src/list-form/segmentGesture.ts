/** One boundary sample on each control came to rest on the side the
 * finger approached from. Allow one point for the sampled touch position. */
const boundaryTolerance = 1
const slop = 3
export const scrollPressDelay = 175

export class SegmentGesture {
  private last: number
  private readonly startX: number
  private readonly startY: number
  readonly start: number
  horizontal = false
  vertical = false

  constructor(x: number, y: number, start: number) {
    this.startX = x
    this.startY = y
    this.start = this.last = start
  }

  update(x: number, y: number, width: number, count: number) {
    const dx = Math.abs(x - this.startX)
    const dy = Math.abs(y - this.startY)
    if (!this.horizontal && !this.vertical && Math.max(dx, dy) > slop) {
      this.horizontal = dx > dy
      this.vertical = !this.horizontal
    }
    const cell = width / count
    if (cell <= 0 || !this.horizontal) return this.last
    const boundary = Math.round(x / cell)
    if (Math.abs(x - boundary * cell) <= boundaryTolerance && boundary > 0 && boundary < count)
      return (this.last = this.last < boundary ? boundary - 1 : boundary)
    return (this.last = Math.min(count - 1, Math.max(0, Math.floor(x / cell))))
  }
}
