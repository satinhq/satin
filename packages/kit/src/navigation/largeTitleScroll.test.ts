// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  animateLargeTitleTransition,
  createScrollSettle,
  createUpwardScrollLead,
  nextLargeTitleCollapsed,
} from './largeTitleScroll.ts'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('large-title scroll collapse', () => {
  it('holds expanded until content crosses the bar bottom and avoids flicker around the threshold', () => {
    const threshold = 52
    // At rest, in overscroll, and well before content reaches the bar bottom, the title stays expanded.
    expect(nextLargeTitleCollapsed(0, threshold, false)).toBe(false)
    expect(nextLargeTitleCollapsed(-40, threshold, false)).toBe(false)
    expect(nextLargeTitleCollapsed(threshold - 12, threshold, false)).toBe(false)
    expect(nextLargeTitleCollapsed(threshold, threshold, false)).toBe(false)

    // Scrolling well past the bar bottom collapses the title.
    expect(nextLargeTitleCollapsed(threshold + 12, threshold, false)).toBe(true)

    // Find the first integer scroll offset that triggers collapse from expanded, and where
    // scrolling back up expands again; hysteresis ensures expand triggers no higher than collapse.
    let collapseAt = -1
    for (let y = threshold; y <= threshold + 20; y += 1) {
      if (nextLargeTitleCollapsed(y, threshold, false)) {
        collapseAt = y
        break
      }
    }
    expect(collapseAt).toBeGreaterThan(threshold)
    // Just below the collapse point, a collapsed title stays collapsed instead of flickering.
    expect(nextLargeTitleCollapsed(collapseAt - 1, threshold, true)).toBe(true)

    // Scrolling back to or above the bar bottom expands the large title again.
    expect(nextLargeTitleCollapsed(threshold, threshold, true)).toBe(false)
    expect(nextLargeTitleCollapsed(0, threshold, true)).toBe(false)
  })

  it('expands early while scrolling up, by the distance the content covers before the change shows', () => {
    const threshold = 52
    const lead = createUpwardScrollLead()
    // First sample has no history; a long pause carries no speed either.
    expect(lead(120, 0)).toBe(0)
    expect(lead(62.4, 500)).toBe(0)
    // 130 pt/s upward at 60 Hz: the lead is about one frame of motion, so 54 already expands.
    lead(58.4, 516.7)
    lead(56.2, 533.3)
    const fast = lead(54.0, 550)
    // About one frame of motion: the frame before (56.2) is still too early.
    expect(nextLargeTitleCollapsed(56.2, threshold, true, fast)).toBe(true)
    expect(nextLargeTitleCollapsed(54.0, threshold, true, fast)).toBe(false)
    expect(nextLargeTitleCollapsed(54.0, threshold, true)).toBe(true)
    // A second event inside the same frame takes its offset without reading a timing spike.
    expect(lead(54.0, 551)).toBeCloseTo(fast, 6)
    // Speed spans two frame intervals of the events' own times, so it does not depend on when a
    // handler happened to run.
    const steady = createUpwardScrollLead()
    steady(70, 0)
    steady(67.8, 16.7)
    expect(steady(65.6, 33.3)).toBeCloseTo(fast, 0)
    // A slow drag borrows proportionally less.
    const slow = createUpwardScrollLead()
    slow(60, 0)
    expect(slow(59.3, 16.7)).toBeLessThan(fast / 2)
    // Turning downward drops the lead at once.
    expect(lead(57, 552)).toBe(0)
    const turn = createUpwardScrollLead()
    turn(80, 0)
    expect(turn(70, 16.7)).toBeGreaterThan(0)
    expect(turn(75, 33.3)).toBe(0)
    // Flings are bounded: 2500 pt/s would cover 80 pt in two frames; the lead stays well short.
    const fling = createUpwardScrollLead()
    fling(900, 0)
    expect(fling(860, 16)).toBeLessThan(40)
    // The lead never moves the collapse (downward) trigger, and blocks it while moving up.
    expect(nextLargeTitleCollapsed(threshold + 1, threshold, false, 20)).toBe(false)
    expect(nextLargeTitleCollapsed(threshold + 10, threshold, false, 3)).toBe(false)
    expect(nextLargeTitleCollapsed(threshold + 10, threshold, false, 0)).toBe(true)
  })

  it('sets the lead in time, so 120 Hz events give the same distance as 60 Hz ones at the same speed', () => {
    const at60 = createUpwardScrollLead()
    const at120 = createUpwardScrollLead()
    let lead60 = 0
    let lead120 = 0
    for (let frame = 0; frame <= 3; frame += 1) lead60 = at60(100 - frame * 2.2, frame * 16.67)
    for (let frame = 0; frame <= 6; frame += 1) lead120 = at120(100 - frame * 1.1, frame * 8.33)
    expect(lead60).toBeGreaterThan(0)
    expect(lead120).toBeCloseTo(lead60, 1)
  })

  it('does not let a fraction-of-a-point wobble undo an early expand while scrolling', () => {
    const threshold = 52
    // Expanded early (lead) at 58 while scrolling up; the finger wobbles back 0.5 pt (no lead).
    expect(nextLargeTitleCollapsed(58.5, threshold, false, 0, 58)).toBe(false)
    expect(nextLargeTitleCollapsed(59.9, threshold, false, 0, 58)).toBe(false)
    // Real travel back down past the band from there collapses it.
    expect(nextLargeTitleCollapsed(60, threshold, false, 0, 58)).toBe(true)
    // Once scrolling has stopped the plain band applies again.
    expect(nextLargeTitleCollapsed(58.5, threshold, false, 0)).toBe(true)
    // An ordinary expand (at or above the bar line) keeps the plain band.
    expect(nextLargeTitleCollapsed(54, threshold, false, 0, 50)).toBe(true)
  })

  it('settles only once the scroller has stopped at the last event offset', () => {
    vi.useFakeTimers()
    try {
      const scroller = { scrollTop: 70 }
      const settle = vi.fn()
      const timer = createScrollSettle(scroller, settle)
      timer.arm(70)
      // A long task holds the next scroll events back while the content keeps moving.
      scroller.scrollTop = 60
      vi.advanceTimersByTime(150)
      expect(settle).not.toHaveBeenCalled()
      // Now it has stopped.
      vi.advanceTimersByTime(150)
      expect(settle).toHaveBeenCalledOnce()
      // Cancelled (or torn down) while pending: nothing runs.
      timer.arm(60)
      timer.cancel()
      vi.advanceTimersByTime(300)
      expect(settle).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('changes state exactly once on a 300 pt/s upward pass', () => {
    const threshold = 52
    const lead = createUpwardScrollLead()
    let collapsed = true
    const changes: number[] = []
    for (let frame = 0, top = 90; top >= 20; frame += 1, top -= 5) {
      const next = nextLargeTitleCollapsed(top, threshold, collapsed, lead(top, frame * 16.67))
      if (next !== collapsed) changes.push(top)
      collapsed = next
    }
    expect(changes).toHaveLength(1)
    expect(collapsed).toBe(false)
  })

  it('animates large title opacity and inline title lift/blur on collapse, and cancels on reversal', () => {
    const large = document.createElement('h1')
    const inline = document.createElement('strong')
    document.body.append(large, inline)

    const cancelSpies: ReturnType<typeof vi.fn>[] = []
    const calls: Array<{ el: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions }> = []
    const stubAnimate = (el: HTMLElement) => {
      el.animate = vi.fn((frames: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => {
        const cancel = vi.fn()
        cancelSpies.push(cancel)
        calls.push({
          el,
          frames: Array.isArray(frames) ? frames : [],
          options: typeof options === 'object' && options ? options : {},
        })
        return { cancel } as unknown as Animation
      })
    }
    stubAnimate(large)
    stubAnimate(inline)

    const first = animateLargeTitleTransition(large, [inline], true)
    expect(calls).toHaveLength(2)
    expect(calls[0]!.el).toBe(large)
    expect(calls[0]!.frames[0]?.opacity).toBe(1)
    expect(calls[0]!.frames.at(-1)?.opacity).toBe(0)
    expect(calls[1]!.el).toBe(inline)
    expect(calls[1]!.frames[0]?.opacity).toBe(0)
    expect(calls[1]!.frames[0]?.transform).toContain('translate3d')
    expect(calls[1]!.frames[0]?.filter).toContain('blur(')
    expect(calls[1]!.frames.at(-1)?.opacity).toBe(1)

    // Reversing mid-flight cancels prior animations before starting the return animations.
    animateLargeTitleTransition(large, [inline], false, first)
    expect(cancelSpies[0]).toHaveBeenCalledTimes(1)
    expect(cancelSpies[1]).toHaveBeenCalledTimes(1)
  })

  it('omits vertical shift and blur when reduced motion is enabled', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList)
    const inline = document.createElement('strong')
    document.body.append(inline)
    const recorded: Keyframe[][] = []
    inline.animate = vi.fn((frames: Keyframe[] | PropertyIndexedKeyframes | null) => {
      if (Array.isArray(frames)) recorded.push(frames)
      return { cancel: vi.fn() } as unknown as Animation
    })

    animateLargeTitleTransition(null, [inline], true)
    expect(recorded).toHaveLength(1)
    for (const frame of recorded[0]!) {
      expect(frame.transform).toBeUndefined()
      expect(frame.filter).toBeUndefined()
    }
  })

  it('starts from prior steady opacity even after CSS target attributes are toggled, and samples live opacity only when interrupting', async () => {
    const large = document.createElement('h1')
    const inline = document.createElement('strong')
    document.body.append(large, inline)

    // Simulate CSS already switching to the collapsed steady state before WAAPI starts.
    large.style.opacity = '0'
    inline.style.opacity = '1'

    const calls: Array<{ el: HTMLElement; frames: Keyframe[] }> = []
    let finishLarge!: () => void
    let finishInline!: () => void
    large.animate = vi.fn((frames: Keyframe[] | PropertyIndexedKeyframes | null) => {
      calls.push({ el: large, frames: Array.isArray(frames) ? frames : [] })
      return {
        cancel: vi.fn(),
        finished: new Promise<void>(resolve => {
          finishLarge = resolve
        }),
      } as unknown as Animation
    })
    inline.animate = vi.fn((frames: Keyframe[] | PropertyIndexedKeyframes | null) => {
      calls.push({ el: inline, frames: Array.isArray(frames) ? frames : [] })
      return {
        cancel: vi.fn(),
        finished: new Promise<void>(resolve => {
          finishInline = resolve
        }),
      } as unknown as Animation
    })

    const first = animateLargeTitleTransition(large, [inline], true)
    expect(first.active).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[0]!.frames[0]?.opacity).toBe(1)
    expect(calls[0]!.frames.at(-1)?.opacity).toBe(0)
    expect(calls[1]!.frames[0]?.opacity).toBe(0)
    expect(calls[1]!.frames.at(-1)?.opacity).toBe(1)

    // Mid-flight interruption reads the live opacity from the running animation.
    large.style.opacity = '0.4'
    inline.style.opacity = '0.6'
    const second = animateLargeTitleTransition(large, [inline], false, first)
    expect(calls).toHaveLength(4)
    expect(calls[2]!.frames[0]?.opacity).toBe(0.4)
    expect(calls[2]!.frames.at(-1)?.opacity).toBe(1)
    expect(calls[3]!.frames[0]?.opacity).toBe(0.6)
    expect(calls[3]!.frames.at(-1)?.opacity).toBe(0)

    finishLarge()
    finishInline()
    await Promise.resolve()
    expect(second.active).toBe(false)
  })

  it('starts from settled steady opacity when reversing right after playState becomes finished before .finished resolves', () => {
    const large = document.createElement('h1')
    const inline = document.createElement('strong')
    document.body.append(large, inline)

    const anims: Array<{ playState: AnimationPlayState; cancel: ReturnType<typeof vi.fn> }> = []
    const recorded: Array<{ el: HTMLElement; frames: Keyframe[] }> = []
    const stub = (el: HTMLElement) => {
      el.animate = vi.fn((frames: Keyframe[] | PropertyIndexedKeyframes | null) => {
        const anim = {
          playState: 'running' as AnimationPlayState,
          cancel: vi.fn(),
          finished: new Promise<void>(() => {}), // never resolves before reversal
        }
        anims.push(anim)
        recorded.push({ el, frames: Array.isArray(frames) ? frames : [] })
        return anim as unknown as Animation
      })
    }
    stub(large)
    stub(inline)

    const handle = animateLargeTitleTransition(large, [inline], true)
    expect(handle.active).toBe(true)

    // Animation finishes synchronously on the timeline before .finished microtask runs,
    // and CSS has already flipped back to expanded steady opacities (large=1, inline=0).
    for (const anim of anims) anim.playState = 'finished'
    expect(handle.active).toBe(false)
    large.style.opacity = '1'
    inline.style.opacity = '0'

    // Reversing must animate from collapsed steady state (large 0 -> 1, inline 1 -> 0), not snap.
    animateLargeTitleTransition(large, [inline], false, handle)
    expect(recorded).toHaveLength(4)
    expect(recorded[2]!.frames[0]?.opacity).toBe(0)
    expect(recorded[2]!.frames.at(-1)?.opacity).toBe(1)
    expect(recorded[3]!.frames[0]?.opacity).toBe(1)
    expect(recorded[3]!.frames.at(-1)?.opacity).toBe(0)
  })
})
