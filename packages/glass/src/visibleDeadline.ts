/** Shared terminal budget for a visible glass presentation, including source preparation. */
export const GLASS_READINESS_BUDGET_MS = 10_000

/** A fixed budget of foreground time; backgrounding cannot turn a stalled
 * renderer into a false readiness failure.
 *
 * The region bridge starts and cancels a deadline around every frame it presents, so cancel only
 * marks the deadline idle: its timer (and visibility listener) stay until the timer fires, which
 * re-arms it for a deadline started since or releases both. One timer per deadline then serves
 * every frame, instead of a timer and a listener set and cleared per frame. */
export class VisibleDeadline {
  private timer: ReturnType<typeof setTimeout> | undefined
  private since = 0
  private spent = 0
  private active = false
  private listening = false
  private visible = true
  private budgetMs: number
  private expired: () => void
  constructor(budgetMs: number, expired: () => void) {
    this.budgetMs = budgetMs
    this.expired = expired
  }
  get pending() {
    return this.active
  }
  /** Region visibility shares the document's budget; neither kind of hiding resets it. */
  setVisible(visible: boolean) {
    this.visible = visible
    this.visibility()
  }
  start() {
    if (this.active) return
    this.active = true
    this.spent = 0
    this.since = performance.now()
    if (!this.listening) document.addEventListener('visibilitychange', this.visibility)
    this.listening = true
    this.resume()
  }
  cancel() {
    this.active = false
    if (this.timer === undefined) this.release()
  }
  private release() {
    document.removeEventListener('visibilitychange', this.visibility)
    this.listening = false
  }
  private counting() {
    return this.visible && document.visibilityState === 'visible'
  }
  private resume() {
    if (!this.active || !this.counting() || this.timer !== undefined) return
    this.timer = setTimeout(this.fired, Math.max(0, this.budgetMs - this.spent))
  }
  private fired = () => {
    this.timer = undefined
    if (!this.active) return this.release()
    if (!this.counting()) return
    const spent = this.spent + performance.now() - this.since
    if (spent < this.budgetMs) {
      // Started again since this timer was armed: wait out the rest of the current budget.
      this.timer = setTimeout(this.fired, this.budgetMs - spent)
      return
    }
    this.cancel()
    this.expired()
  }
  private visibility = () => {
    if (this.counting()) {
      if (this.active && this.timer === undefined) this.since = performance.now()
      this.resume()
    } else if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
      if (this.active) this.spent += performance.now() - this.since
      else this.release()
    }
  }
}
