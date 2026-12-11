import { afterEach, expect, it, vi } from 'vitest'
import { lastGlassProgressAt, receiveGlassTiming } from '../../../glass/dist/webgpu/profile.js'
import {
  GLASS_LAUNCH_BUDGET_MS,
  GLASS_LAUNCH_MAX_BUDGET_MS,
  armVisibleLaunchBudget,
} from './launchReadiness.ts'

// A renderer whose shaders are ready but whose first frame takes a while: a heavy first screen
// (a mail list full of images) is captured, uploaded and its glass foregrounds drawn piece by
// piece. Each finished piece is progress; the launch cover stays up rather than timing out into
// the fallback material.

const visible = Object.defineProperty(new EventTarget(), 'visibilityState', {
  get: () => 'visible',
}) as unknown as Document

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function launch() {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
  const expire = vi.fn()
  const dispose = armVisibleLaunchBudget(
    expire,
    GLASS_LAUNCH_BUDGET_MS,
    visible,
    lastGlassProgressAt,
    GLASS_LAUNCH_MAX_BUDGET_MS,
  )
  const finish = (stage: string, error?: string) =>
    receiveGlassTiming({ stage, realm: 'main', at: Date.now(), ms: 40, error })
  return { expire, dispose, finish }
}

it('keeps the cover up while a slow first frame keeps finishing pieces of work', () => {
  const { expire, dispose, finish } = launch()
  const pieces = ['dom-source', 'source-readback', 'source-worker-upload', 'foreground-capture']
  // Eight seconds of preparation, a piece every 1.5 s: far past the 2.5 s idle budget.
  for (let second = 0; second < 8; second += 1.5) {
    vi.advanceTimersByTime(1500)
    finish(pieces[Math.floor(second / 1.5) % pieces.length]!)
  }
  expect(expire).not.toHaveBeenCalled()
  dispose()
})

it('still times out a renderer that stalls before its first frame', () => {
  const { expire, dispose, finish } = launch()
  finish('dom-source')
  vi.advanceTimersByTime(GLASS_LAUNCH_BUDGET_MS + 500)
  expect(expire).toHaveBeenCalledOnce()
  expect(expire).toHaveBeenCalledWith(expect.objectContaining({ capped: false }))
  dispose()
})

it('does not count failed work as progress', () => {
  const { expire, dispose, finish } = launch()
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(1000)
    finish('dom-source', 'capture failed')
  }
  expect(expire).toHaveBeenCalledOnce()
  dispose()
})

it('caps a renderer that keeps working without ever presenting', () => {
  const { expire, dispose, finish } = launch()
  for (let i = 0; i < 20; i++) {
    vi.advanceTimersByTime(1000)
    finish('source-worker-upload')
  }
  expect(expire).toHaveBeenCalledOnce()
  expect(expire).toHaveBeenCalledWith(expect.objectContaining({ capped: true }))
  dispose()
})

// Last: the first present is once per page.
it('stops counting captures as progress once the first frame is presented', () => {
  const { dispose, finish } = launch()
  finish('first-present-complete')
  vi.advanceTimersByTime(1000)
  const before = lastGlassProgressAt()
  vi.advanceTimersByTime(1000)
  finish('dom-source')
  finish('source-worker-upload')
  expect(lastGlassProgressAt()).toBe(before)
  dispose()
})

it('counts a launch shown in slices shorter than its sampling toward the cap', () => {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
  let visibility: DocumentVisibilityState = 'visible'
  const doc = Object.defineProperty(new EventTarget(), 'visibilityState', {
    get: () => visibility,
  }) as unknown as Document
  const expire = vi.fn()
  let progressAt = Date.now()
  const dispose = armVisibleLaunchBudget(
    expire,
    GLASS_LAUNCH_BUDGET_MS,
    doc,
    () => progressAt,
    GLASS_LAUNCH_MAX_BUDGET_MS,
  )
  // A renderer that keeps compiling, shown for 200 ms at a time between moments in the
  // background: each slice is under the 250 ms sample, yet together they reach the cap.
  for (let slice = 0; slice < 100 && !expire.mock.calls.length; slice++) {
    vi.advanceTimersByTime(200)
    progressAt = Date.now()
    visibility = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(500)
    visibility = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(1)
  }
  vi.advanceTimersByTime(300)
  expect(expire).toHaveBeenCalledOnce()
  expect(expire).toHaveBeenCalledWith(expect.objectContaining({ capped: true }))
  dispose()
})
