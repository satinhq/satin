import { expect, it, vi } from 'vitest'
import { lastGlassProgressAt, receiveGlassTiming } from '../../../glass/dist/webgpu/profile.js'
import {
  GLASS_LAUNCH_BUDGET_MS,
  GLASS_LAUNCH_MAX_BUDGET_MS,
  armPreparationBudget,
  armVisibleLaunchBudget,
} from './launchReadiness.ts'

it('keeps preparation available after suspension and still fails a visible stall', () => {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
  let visibility: DocumentVisibilityState = 'visible'
  const doc = Object.defineProperty(new EventTarget(), 'visibilityState', {
    get: () => visibility,
  }) as unknown as Document
  let launch = 'preparing'
  const progressAt = performance.now()
  const dispose = armPreparationBudget(
    () => {
      launch = 'failed'
    },
    () => progressAt,
    doc,
  )
  const advance = (duration: number) => vi.advanceTimersByTime(duration)
  try {
    advance(10_000)
    visibility = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    advance(35_000)
    expect(launch).toBe('preparing')
    visibility = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    advance(19_000)
    expect(launch).toBe('preparing')
    advance(1000)
    expect(launch).toBe('failed')
    visibility = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    advance(35_000)
    visibility = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(launch).toBe('failed')
  } finally {
    dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

it('resets the visible preparation budget when a download advances after a hidden launch', () => {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
  let visibility: DocumentVisibilityState = 'hidden'
  const doc = Object.defineProperty(new EventTarget(), 'visibilityState', {
    get: () => visibility,
  }) as unknown as Document
  let progressAt = performance.now()
  let launch = 'preparing'
  const dispose = armPreparationBudget(
    () => {
      launch = 'failed'
    },
    () => progressAt,
    doc,
  )
  try {
    vi.advanceTimersByTime(35_000)
    visibility = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(29_000)
    progressAt = performance.now()
    vi.advanceTimersByTime(29_000)
    expect(launch).toBe('preparing')
    vi.advanceTimersByTime(1000)
    expect(launch).toBe('failed')
  } finally {
    dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

it('counts only visible time toward the launch budget', () => {
  vi.useFakeTimers()
  let state: DocumentVisibilityState = 'hidden'
  const doc = Object.defineProperty(new EventTarget(), 'visibilityState', {
    get: () => state,
  }) as unknown as Document
  const expire = vi.fn()
  const dispose = armVisibleLaunchBudget(expire, GLASS_LAUNCH_BUDGET_MS, doc)
  vi.advanceTimersByTime(GLASS_LAUNCH_BUDGET_MS * 4)
  expect(expire).not.toHaveBeenCalled()
  state = 'visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(GLASS_LAUNCH_BUDGET_MS - 1)
  state = 'hidden'
  doc.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(GLASS_LAUNCH_BUDGET_MS)
  expect(expire).not.toHaveBeenCalled()
  state = 'visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(GLASS_LAUNCH_BUDGET_MS)
  expect(expire).toHaveBeenCalledTimes(1)
  dispose()
  vi.useRealTimers()
})

it('extends glass launch budget while cold shader compilation makes progress and enforces max cap', () => {
  vi.useFakeTimers()
  const doc = Object.defineProperty(new EventTarget(), 'visibilityState', {
    get: () => 'visible',
  }) as unknown as Document
  const expire = vi.fn()
  let progressAt = 0
  const dispose = armVisibleLaunchBudget(
    expire,
    GLASS_LAUNCH_BUDGET_MS,
    doc,
    () => progressAt,
    GLASS_LAUNCH_MAX_BUDGET_MS,
  )
  // Cold pipeline completions every 1000 ms keep the launch alive past 2500 ms.
  for (let i = 1; i <= 4; i++) {
    vi.advanceTimersByTime(1000)
    progressAt = i * 1000
    vi.advanceTimersByTime(250)
  }
  expect(expire).not.toHaveBeenCalled()
  // Continuing to tick progress still expires once totalVisibleMs hits GLASS_LAUNCH_MAX_BUDGET_MS.
  for (let i = 5; i <= 14; i++) {
    vi.advanceTimersByTime(1000)
    progressAt = i * 1000
    vi.advanceTimersByTime(250)
  }
  expect(expire).toHaveBeenCalledTimes(1)
  expect(expire).toHaveBeenCalledWith(
    expect.objectContaining({ capped: true, budgetMs: GLASS_LAUNCH_MAX_BUDGET_MS }),
  )
  dispose()

  // Without progress, it still expires after GLASS_LAUNCH_BUDGET_MS of idle time with capped=false.
  const idleExpire = vi.fn()
  const disposeIdle = armVisibleLaunchBudget(
    idleExpire,
    GLASS_LAUNCH_BUDGET_MS,
    doc,
    () => 0,
    GLASS_LAUNCH_MAX_BUDGET_MS,
  )
  vi.advanceTimersByTime(GLASS_LAUNCH_BUDGET_MS + 250)
  expect(idleExpire).toHaveBeenCalledTimes(1)
  expect(idleExpire).toHaveBeenCalledWith(
    expect.objectContaining({ capped: false, budgetMs: GLASS_LAUNCH_BUDGET_MS }),
  )
  disposeIdle()
  vi.useRealTimers()
})

it('counts only compile/realize/pending-heartbeat stages as launch-budget progress, never steady-state captures', () => {
  let now = Math.max(1000, lastGlassProgressAt() + 100)
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  try {
    const before = lastGlassProgressAt()
    now += 10
    receiveGlassTiming({ stage: 'capture-raster', realm: 'main', at: now, ms: 10 })
    now += 10
    receiveGlassTiming({ stage: 'source-upload', realm: 'main', at: now, ms: 5 })
    now += 10
    receiveGlassTiming({ stage: 'gpu-upload', realm: 'main', at: now, ms: 4 })
    expect(lastGlassProgressAt()).toBe(before)
    now += 10
    receiveGlassTiming({ stage: 'prewarm-pipeline-pending', realm: 'main', at: now, ms: 0 })
    const afterPending = lastGlassProgressAt()
    expect(afterPending).toBeGreaterThan(before)
    now += 10
    receiveGlassTiming({ stage: 'prewarm-pipeline', realm: 'main', at: now, ms: 50 })
    expect(lastGlassProgressAt()).toBeGreaterThan(afterPending)
  } finally {
    vi.restoreAllMocks()
  }
})

it('does not overcount idleVisibleMs when progress lands mid-poll interval (REVIEW-5 N6)', () => {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
  const doc = Object.defineProperty(new EventTarget(), 'visibilityState', {
    get: () => 'visible',
  }) as unknown as Document
  const expire = vi.fn()
  let progressAt = 0
  const dispose = armVisibleLaunchBudget(expire, 1000, doc, () => progressAt, 10_000)
  try {
    // Advance 200 ms, then emit progress right before the 250 ms poll fires.
    vi.advanceTimersByTime(200)
    progressAt = performance.now()
    vi.advanceTimersByTime(50) // poll at 250 ms: idleVisibleMs should be 50 ms, NOT 250 ms
    vi.advanceTimersByTime(750) // poll at 1000 ms: idleVisibleMs = 800 ms (< 1000 ms)
    expect(expire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(250) // poll at 1250 ms: idleVisibleMs = 1050 ms (>= 1000 ms)
    expect(expire).toHaveBeenCalledTimes(1)
  } finally {
    dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})
