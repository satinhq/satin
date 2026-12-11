// Bound presentation readiness. Expiration is a visible error, never a material substitution.
export const GLASS_LAUNCH_BUDGET_MS = 2_500
// Upper bound when cold Metal shader compilation + AGX PSO realization is actively making
// progress on first install or after a shader-changing update. A wedged renderer with no
// progress still expires in 2500 ms.
export const GLASS_LAUNCH_MAX_BUDGET_MS = 15_000

/** Bound idle preparation by visible time. Suspension pauses the remaining
 * budget; download progress resets it. A timeout is terminal until Retry. */
export function armPreparationBudget(
  expire: () => void,
  lastProgress: () => number,
  doc: Document = document,
) {
  let idleVisibleMs = 0
  let previousTime = performance.now()
  let previousProgress = lastProgress()
  let visible = doc.visibilityState === 'visible'
  let timer: ReturnType<typeof setInterval> | undefined
  let disposed = false
  const dispose = () => {
    disposed = true
    clearInterval(timer)
    doc.removeEventListener('visibilitychange', visibilityChanged)
  }
  const update = () => {
    if (disposed) return
    const now = performance.now()
    const progress = lastProgress()
    if (progress > previousProgress) {
      idleVisibleMs = 0
      previousTime = Math.max(previousTime, progress)
      previousProgress = progress
    }
    if (visible) idleVisibleMs += now - previousTime
    previousTime = now
    visible = doc.visibilityState === 'visible'
    if (visible && idleVisibleMs >= 30_000) {
      dispose()
      expire()
    }
  }
  const visibilityChanged = () => {
    update()
    clearInterval(timer)
    timer = undefined
    if (visible && !disposed) timer = setInterval(update, 1000)
  }
  doc.addEventListener('visibilitychange', visibilityChanged)
  if (visible) timer = setInterval(update, 1000)
  return dispose
}

export type LaunchBudgetExpiry = Readonly<{
  elapsedMs: number
  budgetMs: number
  capped: boolean
}>

/** Run `expire` once the page has been visible for `budgetMs` without interruption or progress.
 * A hidden page cannot present (WebKit defers its GPU work), so hidden time never counts; each
 * return to visible starts a fresh budget. When `lastProgress` is provided, active GPU compilation
 * progress resets the idle countdown up to `maxBudgetMs` of total visible time. Returns a disposer. */
export function armVisibleLaunchBudget(
  expire: (info: LaunchBudgetExpiry) => void,
  budgetMs = GLASS_LAUNCH_BUDGET_MS,
  doc: Document = document,
  lastProgress?: () => number,
  maxBudgetMs = GLASS_LAUNCH_MAX_BUDGET_MS,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let interval: ReturnType<typeof setInterval> | undefined
  let disposed = false
  let idleVisibleMs = 0
  let totalVisibleMs = 0
  let previousTime = performance.now()
  let previousProgress = lastProgress?.() ?? 0
  let visible = doc.visibilityState === 'visible'
  const clear = () => {
    clearTimeout(timer)
    clearInterval(interval)
    timer = undefined
    interval = undefined
  }
  const update = () => {
    if (disposed || !lastProgress) return
    const now = performance.now()
    const progress = lastProgress()
    const advanced = progress > previousProgress
    if (advanced) {
      idleVisibleMs = 0
      previousProgress = progress
    }
    if (visible) {
      const dt = Math.max(0, now - previousTime)
      totalVisibleMs += dt
      idleVisibleMs += advanced ? Math.max(0, now - Math.max(previousTime, progress)) : dt
    }
    previousTime = now
    visible = doc.visibilityState === 'visible'
    if (visible && (idleVisibleMs >= budgetMs || totalVisibleMs >= maxBudgetMs)) {
      const capped = totalVisibleMs >= maxBudgetMs && idleVisibleMs < budgetMs
      disposed = true
      clear()
      doc.removeEventListener('visibilitychange', arm)
      expire({
        elapsedMs: totalVisibleMs,
        budgetMs: capped ? maxBudgetMs : budgetMs,
        capped,
      })
    }
  }
  const arm = () => {
    clear()
    if (disposed) return
    // The visible time since the last sample still counts toward the cap: briefly showing a
    // stalled launch between samples must not reset its total.
    if (lastProgress && visible) totalVisibleMs += Math.max(0, performance.now() - previousTime)
    visible = doc.visibilityState === 'visible'
    if (!lastProgress) {
      if (visible)
        timer = setTimeout(() => {
          timer = undefined
          if (doc.visibilityState === 'visible')
            expire({ elapsedMs: budgetMs, budgetMs, capped: false })
        }, budgetMs)
      return
    }
    previousTime = performance.now()
    previousProgress = lastProgress()
    idleVisibleMs = 0
    if (visible) {
      interval = setInterval(update, 250)
    }
  }
  arm()
  doc.addEventListener('visibilitychange', arm)
  return () => {
    disposed = true
    clear()
    doc.removeEventListener('visibilitychange', arm)
  }
}
