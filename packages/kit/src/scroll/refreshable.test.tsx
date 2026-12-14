// @vitest-environment happy-dom
import { act, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useRefreshAction } from './refreshable.ts'
import { RefreshControl } from './RefreshControl.tsx'
import { refreshArmLeadInMs, refreshSpokeOpacity, refreshStepLevel } from './refreshIndicator.ts'

/** The spokes' opacities for this much finger travel, as the control writes them. */
const drawn = (travel: number) =>
  Array.from({ length: 8 }, (_, spoke) =>
    String(Math.round(refreshSpokeOpacity(spoke, travel) * 1000) / 1000),
  )

function touch(type: string, clientY = 0, timeStamp?: number) {
  const event = new Event(type)
  Object.defineProperty(event, 'touches', { value: [{ clientY }] })
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  return event
}

it('holds refresh until the action settles and blocks a second pull and a dismissed result', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  let finish!: () => void
  let signal!: AbortSignal
  let active = true
  let request = 0
  function Screen() {
    const [value, setValue] = useState('Original')
    const refresh = useRefreshAction(async (currentSignal, commit) => {
      signal = currentSignal
      const version = ++request
      await new Promise<void>(resolve => {
        finish = resolve
      })
      commit(() => setValue(`Updated ${version}`))
    }, active)
    return (
      <>
        <button onClick={() => refresh.run()}>Refresh</button>
        <span>{value}</span>
        {refresh.running && <div role="progressbar" aria-label="Refreshing" />}
      </>
    )
  }
  try {
    act(() => root.render(<Screen />))
    act(() => element.querySelector('button')!.click())
    const firstFinish = finish
    act(() => element.querySelector('button')!.click())
    expect(finish).toBe(firstFinish)
    expect(element.querySelector('[role="progressbar"]')).not.toBeNull()
    await act(async () => finish())
    expect(element.textContent).toContain('Updated 1')
    expect(element.querySelector('[role="progressbar"]')).toBeNull()
    act(() => element.querySelector('button')!.click())
    active = false
    act(() => root.render(<Screen />))
    expect(signal.aborted).toBe(true)
    await act(async () => finish())
    expect(element.textContent).toContain('Updated 1')
    expect(element.querySelector('[role="progressbar"]')).toBeNull()
  } finally {
    act(() => root.unmount())
    element.remove()
  }
})

type Pull = {
  surface: HTMLDivElement
  spacer: () => HTMLDivElement
  /** The spokes' opacities, clockwise from 12 o'clock. */
  spokes: () => string[]
  started: () => number
  /** Lets one frame pass (the armed tracks start on the frame after the arm). */
  frame: () => Promise<void>
  finish: () => Promise<void>
  /** Touch down at the top, then each travel in turn; WebKit's rubber band on the 16e gives about
   * 0.44 pt of overscroll per point of travel. */
  down: (...travels: number[]) => void
  /** Touch down at the top, then one move per 60 Hz frame through these travels. */
  play: (travels: readonly number[]) => void
  lift: (type?: 'touchend' | 'touchcancel') => void
  unmount: () => void
}

function mountPull(kind: 'pending' | 'immediate' | 'sync' = 'pending'): Pull {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let started = 0
  const pending: (() => void)[] = []
  function Screen() {
    const surface = useRef<HTMLDivElement>(null)
    const content = useRef<HTMLDivElement>(null)
    return (
      <div ref={surface}>
        <RefreshControl
          surface={surface}
          content={content}
          action={
            kind === 'sync'
              ? () => {
                  started += 1
                }
              : async () => {
                  started += 1
                  if (kind === 'pending') await new Promise<void>(resolve => pending.push(resolve))
                }
          }
        />
        <div ref={content}>Content</div>
      </div>
    )
  }
  act(() => root.render(<Screen />))
  const surface = host.firstElementChild as HTMLDivElement
  return {
    surface,
    spacer: () => surface.firstElementChild as HTMLDivElement,
    spokes: () =>
      [...surface.querySelectorAll<HTMLElement>('[data-satin-refresh-spoke]')].map(
        spoke => spoke.style.opacity || '0',
      ),
    frame: async () => {
      await act(async () => {
        await new Promise(resolve => requestAnimationFrame(resolve))
      })
    },
    started: () => started,
    finish: async () => {
      await act(async () => pending.shift()?.())
    },
    down: (...travels) =>
      act(() => {
        surface.scrollTop = 0
        surface.dispatchEvent(new Event('scroll'))
        surface.dispatchEvent(touch('touchstart', 200))
        for (const travel of travels) {
          surface.scrollTop = -Math.round(travel * 0.44)
          surface.dispatchEvent(touch('touchmove', 200 + travel))
          surface.dispatchEvent(new Event('scroll'))
        }
      }),
    play: travels =>
      act(() => {
        surface.scrollTop = 0
        surface.dispatchEvent(new Event('scroll'))
        surface.dispatchEvent(touch('touchstart', 200, 0))
        travels.forEach((travel, frame) => {
          surface.scrollTop = -Math.round(travel * 0.44)
          surface.dispatchEvent(touch('touchmove', 200 + travel, (frame * 1000) / 60))
          surface.dispatchEvent(new Event('scroll'))
        })
      }),
    lift: (type = 'touchend') => act(() => surface.dispatchEvent(new Event(type))),
    unmount: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

it('starts the refresh at the arm point with the finger still down, once per pull', async () => {
  const pull = mountPull()
  try {
    pull.down(100, 200, 289)
    expect(pull.started()).toBe(0)
    // The spokes follow the finger before the arm.
    expect(pull.spokes()).toEqual(drawn(289))
    pull.down(100, 200, 290)
    // Started during the pull: no touchend yet.
    expect(pull.started()).toBe(1)
    expect(pull.spokes()).toEqual(drawn(290))
    expect(pull.surface.querySelector('[role="progressbar"]')).not.toBeNull()
    // The list keeps following the finger until it lifts; only then does it rest on the gap.
    expect(pull.spacer().style.height).toBe('0px')
    act(() => {
      for (const travel of [320, 360, 300, 400]) {
        pull.surface.dispatchEvent(touch('touchmove', 200 + travel))
        pull.surface.dispatchEvent(new Event('scroll'))
      }
    })
    expect(pull.started()).toBe(1)
    pull.lift()
    expect(pull.started()).toBe(1)
    expect(pull.spacer().style.height).toBe('60px')
    // A pull while it runs neither restarts it nor changes the spinner.
    pull.down(350)
    pull.lift()
    expect(pull.started()).toBe(1)
    await pull.finish()
    expect(pull.surface.querySelector('[role="progressbar"]')).toBeNull()
    expect(pull.spokes()).toEqual(drawn(0))
    // The next pull refreshes again.
    pull.down(300)
    expect(pull.started()).toBe(2)
  } finally {
    pull.unmount()
  }
})

it('completes a refresh whose pull eased back below the arm point before lifting', async () => {
  const pull = mountPull()
  try {
    pull.down(150, 300, 50)
    expect(pull.started()).toBe(1)
    pull.lift()
    expect(pull.spacer().style.height).toBe('60px')
    await pull.finish()
    expect(pull.spacer().style.height).toBe('0px')
    expect(pull.surface.querySelector('[role="progressbar"]')).toBeNull()
  } finally {
    pull.unmount()
  }
})

it('never refreshes from a pull that did not reach the arm point', () => {
  const pull = mountPull()
  try {
    // Native did not arm at 280 pt of finger travel.
    pull.down(280)
    pull.lift()
    // An earlier pull's reach must not carry over to a short one.
    pull.down(150)
    pull.lift()
    pull.down(289, 100)
    pull.lift('touchcancel')
    // A tap after a cancelled pull.
    pull.down()
    pull.lift()
    expect(pull.started()).toBe(0)
    expect(pull.spacer().style.height).toBe('0px')
    // Travel only counts while the list is pulled past the top.
    act(() => {
      pull.surface.scrollTop = 0
      pull.surface.dispatchEvent(touch('touchstart', 200))
      pull.surface.dispatchEvent(touch('touchmove', 600))
    })
    pull.lift()
    expect(pull.started()).toBe(0)
  } finally {
    pull.unmount()
  }
})

it('fades an un-armed pull out with the content as it springs back', () => {
  const pull = mountPull()
  try {
    pull.down(200)
    expect(pull.spokes()).toEqual(drawn(200))
    pull.lift()
    act(() => {
      pull.surface.scrollTop = -44
      pull.surface.dispatchEvent(new Event('scroll'))
    })
    expect(pull.spokes()).toEqual(drawn(100))
    act(() => {
      pull.surface.scrollTop = 0
      pull.surface.dispatchEvent(new Event('scroll'))
    })
    expect(pull.spokes()).toEqual(drawn(0))
  } finally {
    pull.unmount()
  }
})

it('holds the indicator in place on screen while the content is pulled below rest', async () => {
  let now = 1000
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  // Rendering updates run by hand, at the clock's time, so a scroll event can share one.
  const frames: FrameRequestCallback[] = []
  const request = vi
    .spyOn(window, 'requestAnimationFrame')
    .mockImplementation(callback => frames.push(callback))
  const frame = async (after: number) => {
    now += after
    await act(async () => frames.splice(0).forEach(callback => callback(now)))
  }
  const pull = mountPull()
  const scrollTo = (top: number, after: number) =>
    act(() => {
      now += after
      pull.surface.scrollTop = top
      pull.surface.dispatchEvent(new Event('scroll'))
    })
  try {
    const indicator = pull.surface.querySelector<HTMLElement>('[data-satin-refresh-indicator]')!
    pull.down(100)
    expect(indicator.style.transform).toBe('translateY(-44px)')
    pull.down(300)
    expect(indicator.style.transform).toBe('translateY(-132px)')
    // Scroll events land about one event late: a frame apart, the counter-move leads by the last
    // movement, and drops the lead when the content stops.
    scrollTo(-136, 16.7)
    expect(indicator.style.transform).toBe('translateY(-140px)')
    scrollTo(-136, 16.7)
    expect(indicator.style.transform).toBe('translateY(-136px)')
    // After a busy main thread the events come after a long gap, then back to back: no lead, so
    // nothing is left over once the content stops.
    scrollTo(-150, 170)
    expect(indicator.style.transform).toBe('translateY(-150px)')
    scrollTo(-160, 1)
    expect(indicator.style.transform).toBe('translateY(-160px)')
    // A catch-up event a frame behind leads; the first rendering update with no scroll event in it
    // means the content stopped, and takes the lead back out.
    scrollTo(-163, 14)
    expect(indicator.style.transform).toBe('translateY(-166px)')
    await frame(0)
    expect(indicator.style.transform).toBe('translateY(-166px)')
    await frame(16.7)
    expect(indicator.style.transform).toBe('translateY(-163px)')
    // Lifting opens the 60 pt gap at rest: the indicator is in it, where it was on screen.
    pull.lift()
    expect(pull.surface.scrollTop).toBe(0)
    expect(indicator.style.transform).toBe('')
  } finally {
    pull.unmount()
    request.mockRestore()
    clock.mockRestore()
  }
})

it('carries the content from where the finger left it into the gap, as native decays', () => {
  const pull = mountPull()
  const animate = vi.spyOn(HTMLElement.prototype, 'animate')
  try {
    pull.down(300)
    pull.lift()
    expect(pull.surface.scrollTop).toBe(0)
    expect(pull.spacer().style.height).toBe('60px')
    expect(animate).toHaveBeenCalledOnce()
    const content = pull.spacer().nextElementSibling
    expect(animate.mock.instances[0]).toBe(content)
    const [frames, options] = animate.mock.calls[0]! as [Keyframe[], KeyframeAnimationOptions]
    // 132 pt of overscroll here, so 72 pt above the gap, decaying to it.
    expect(frames[0]!.transform).toBe('translateY(72px)')
    expect(frames.at(-1)!.transform).toBe('translateY(0px)')
    expect(options.duration).toBeGreaterThan(550)
    expect(options.duration).toBeLessThan(650)
  } finally {
    animate.mockRestore()
    pull.unmount()
  }
})

// Finger travel per 60 Hz frame on the eased 300 and 420 pt pulls used for the native captures.
const PULL_300 = [
  0, 0.4, 1.7, 3.8, 6.7, 10.4, 14.8, 20.1, 26.1, 32.7, 40, 48, 56.5, 65.5, 75, 84.9, 95.2, 105.8,
  116.6, 127.6, 138.8, 150, 161.2, 172.4, 183.4, 194.2, 204.8, 215.1, 225, 234.5, 243.5, 252, 260,
  267.3, 273.9, 279.9, 285.1, 289.6, 293.3, 296.2, 298.3, 299.6, 300,
]
const PULL_420 = [
  0, 0.6, 2.4, 5.3, 9.3, 14.5, 20.8, 28.1, 36.5, 45.8, 56.1, 67.2, 79.1, 91.7, 105, 118.9, 133.3,
  148.1, 163.3, 178.7, 194.3, 210, 225.7, 241.3, 256.7, 271.9, 286.7, 301.1, 315, 328.3, 340.9,
  352.8, 363.9, 374.2, 383.5, 391.9, 399.2, 405.5, 410.7, 414.7, 417.6, 419.4, 420,
]

type Call = {
  target: Element
  frames: Keyframe[]
  options: KeyframeAnimationOptions
  animation: Animation
}
function calls(animate: ReturnType<typeof vi.spyOn>): Call[] {
  return animate.mock.calls.map((call: unknown[], index: number) => ({
    target: animate.mock.instances[index] as unknown as Element,
    frames: call[0] as Keyframe[],
    options: call[1] as KeyframeAnimationOptions,
    animation: animate.mock.results[index]!.value as Animation,
  }))
}
const translate = (frame: Keyframe) => Number.parseFloat(String(frame.transform).slice(11))
const rotation = (frame: Keyframe) => Number.parseFloat(String(frame.transform).slice(7))

it('with Reduce Motion on, turns, hands over, settles into the gap and closes it, as native does', async () => {
  // iPhone 16e: with Reduce Motion on, a native list kept the half-turn (ω 3.3 and 6.4 /s), the
  // 518 ms decay into the gap and the 267 ms close, the same as with it off.
  const reduce = vi.spyOn(globalThis, 'matchMedia').mockImplementation(
    query =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  )
  const animate = vi.spyOn(Element.prototype, 'animate')
  const pull = mountPull()
  try {
    const content = pull.spacer().nextElementSibling as HTMLElement
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(
      () => ({ top: Number.parseFloat(pull.spacer().style.height) || 0 }) as DOMRect,
    )
    pull.down(300)
    // Nothing starts until the arm's own work has let the page draw.
    expect(calls(animate)).toHaveLength(0)
    await pull.frame()
    const group = pull.surface.querySelector('[data-satin-refresh-turn]')!
    const spokes = [...pull.surface.querySelectorAll('[data-satin-refresh-spoke]')]
    const arm = calls(animate)
    // The turn rotates the spokes' group from rest to a half-turn, faster each step at first.
    const turn = arm.find(call => call.target === group)!
    const angles = turn.frames.map(rotation)
    expect(angles[0]).toBe(0)
    expect(angles.at(-1)).toBe(180)
    for (let k = 1; k < angles.length; k += 1)
      expect(angles[k]!).toBeGreaterThanOrEqual(angles[k - 1]!)
    // After the flat lead-in (two keyframes at rest), each step turns more than the last.
    expect(angles[1]).toBe(0)
    const moving = angles.slice(1)
    for (let k = 2; k < 10; k += 1)
      expect(moving[k]! - moving[k - 1]!).toBeGreaterThan(moving[k - 1]! - moving[k - 2]!)
    // Each spoke: its endless cycle, started at its phase so spoke 0 leads, and its hand-over from
    // fully drawn. All 17 tracks wait the same hold, so they start together.
    spokes.forEach((spoke, index) => {
      const own = arm.filter(call => call.target === spoke)
      expect(own).toHaveLength(2)
      const cycle = own.find(call => call.options.iterations === Infinity)!
      expect(cycle.frames[0]!.opacity).toBe(refreshStepLevel(index, -refreshArmLeadInMs))
      expect(own.find(call => call !== cycle)!.frames[0]!.opacity).toBe(1)
    })
    expect(arm).toHaveLength(17)
    // The turn and the hand-over open with the same flat lead-in in their keyframes; nothing is
    // delayed (a delayed track came out on top of the hand-over on the iPhone 16e), and each spoke's
    // step cycle is created before its hand-over, so the hand-over covers it until it ends.
    expect(Number(turn.frames[1]!.offset) * Number(turn.options.duration)).toBeCloseTo(
      refreshArmLeadInMs,
      6,
    )
    for (const call of arm) expect(call.options.delay ?? 0).toBe(0)
    spokes.forEach(spoke => {
      const order = arm.filter(call => call.target === spoke)
      expect(order[0]!.options.iterations).toBe(Infinity)
      expect(order[1]!.options.iterations ?? 1).toBe(1)
    })
    // The lift carries the content into the gap: 72 pt above it, decaying to it.
    pull.lift()
    const settle = calls(animate).filter(call => call.target === content)
    expect(settle).toHaveLength(1)
    const settling = settle[0]!.frames.map(translate)
    expect(settling[0]).toBe(72)
    expect(settling.at(-1)).toBe(0)
    for (let k = 1; k < settling.length; k += 1) expect(settling[k]!).toBeLessThan(settling[k - 1]!)
    // The refresh ends: every arm track is cancelled, the indicator is gone, and the gap closes.
    const cancels = arm.map(call => vi.spyOn(call.animation, 'cancel'))
    await pull.finish()
    for (const cancel of cancels) expect(cancel).toHaveBeenCalled()
    expect(pull.spokes()).toEqual(drawn(0))
    const close = calls(animate).filter(call => call.target === content)
    expect(close).toHaveLength(2)
    const closing = close[1]!.frames.map(translate)
    expect(closing[0]).toBe(60)
    expect(closing.at(-1)).toBe(0)
  } finally {
    pull.unmount()
    animate.mockRestore()
    reduce.mockRestore()
  }
})

it('turns at native pace for the finger speed it reads from the touches at its arm', async () => {
  // Native: ω 3.3-3.4 /s on the 300 pt pull and 6.3-6.5 /s on the 420 pt pull; the turn's
  // duration is 9.6 / ω.
  const animate = vi.spyOn(Element.prototype, 'animate')
  try {
    for (const [travels, low, high] of [
      [PULL_300, 3.3, 3.5],
      [PULL_420, 6.3, 6.5],
    ] as const) {
      animate.mockClear()
      const pull = mountPull()
      try {
        pull.play(travels)
        await pull.frame()
        const group = pull.surface.querySelector('[data-satin-refresh-turn]')!
        const turn = calls(animate).find(call => call.target === group)!
        const omega = 9600 / (Number(turn.options.duration) - refreshArmLeadInMs)
        expect(omega).toBeGreaterThanOrEqual(low)
        expect(omega).toBeLessThanOrEqual(high)
      } finally {
        pull.unmount()
      }
    }
  } finally {
    animate.mockRestore()
  }
})

it('closes from where the content is when the refresh ends while it still settles into the gap', async () => {
  // Lifted 132 pt down, the refresh ends while the content is still 49 pt above the gap.
  let outstanding = 0
  const animate = vi.spyOn(HTMLElement.prototype, 'animate').mockImplementation(
    () =>
      ({
        cancel: () => {
          outstanding = 0
        },
        finished: new Promise(() => {}),
      }) as unknown as Animation,
  )
  const pull = mountPull()
  try {
    const content = pull.spacer().nextElementSibling as HTMLElement
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(
      () =>
        ({ top: (Number.parseFloat(pull.spacer().style.height) || 0) + outstanding }) as DOMRect,
    )
    pull.down(300)
    pull.lift()
    outstanding = 49
    await pull.finish()
    const close = calls(animate)
      .filter(call => call.target === content)
      .at(-1)!
    expect(translate(close.frames[0]!)).toBe(109)
    expect(translate(close.frames.at(-1)!)).toBe(0)
  } finally {
    pull.unmount()
    animate.mockRestore()
  }
})

it('stops the indicator when the refresh ends at once, even if React never sees it running', async () => {
  for (const kind of ['immediate', 'sync'] as const) {
    const pull = mountPull(kind)
    try {
      const holder = pull.surface.querySelector<HTMLElement>('[data-satin-refresh-indicator]')!
      // A real touch is not inside act(): React schedules its render, and the action's completion
      // can reach React in the same render as its start.
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false })
      pull.surface.scrollTop = 0
      pull.surface.dispatchEvent(touch('touchstart', 200))
      pull.surface.scrollTop = -132
      pull.surface.dispatchEvent(touch('touchmove', 500))
      pull.surface.dispatchEvent(new Event('scroll'))
      await new Promise(resolve => setTimeout(resolve, 50))
      pull.surface.dispatchEvent(new Event('touchend'))
      await new Promise(resolve => setTimeout(resolve, 50))
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
      expect(pull.started()).toBe(1)
      expect(pull.spokes()).toEqual(drawn(0))
      expect(holder.style.visibility).toBe('hidden')
      expect(pull.spacer().style.height).not.toBe('60px')
      // The next pull refreshes again.
      pull.down(300)
      await act(async () => {})
      expect(pull.started()).toBe(2)
    } finally {
      pull.unmount()
    }
  }
})

it('from real touch moves, is fully drawn first on the arming move and turns 2-4 frames later', async () => {
  // Native: fully drawn at its arm, first frame rotated past 0.4° 2-4 frames later (six takes).
  const animate = vi.spyOn(Element.prototype, 'animate')
  try {
    for (const travels of [PULL_300, PULL_420]) {
      animate.mockClear()
      const pull = mountPull()
      try {
        // One move per frame; note the first frame that draws every spoke fully.
        let full = -1
        act(() => {
          pull.surface.scrollTop = 0
          pull.surface.dispatchEvent(new Event('scroll'))
          pull.surface.dispatchEvent(touch('touchstart', 200, 0))
        })
        for (const [frame, travel] of travels.entries()) {
          act(() => {
            pull.surface.scrollTop = -Math.round(travel * 0.44)
            pull.surface.dispatchEvent(touch('touchmove', 200 + travel, (frame * 1000) / 60))
            pull.surface.dispatchEvent(new Event('scroll'))
          })
          if (full < 0 && pull.spokes().every(opacity => opacity === '1')) full = frame
          if (pull.started()) break
        }
        // Fully drawn first by the move that arms.
        expect(pull.started()).toBe(1)
        expect(travels[full]!).toBeGreaterThanOrEqual(290)
        expect(travels[full - 1]!).toBeLessThan(290)
        // The tracks are created by a frame request made in the arming move, which runs in the
        // rendering update that first draws the full spokes (frame 0 here, however late the arm's own
        // work lets it come), and begin after the hold; the turn's angle on each later frame follows
        // its keyframes.
        await pull.frame()
        const group = pull.surface.querySelector('[data-satin-refresh-turn]')!
        const turn = calls(animate).find(call => call.target === group)!
        const angleAt = (age: number) => {
          const offset = Math.max(0, age) / Number(turn.options.duration)
          const frames = turn.frames as { offset: number; transform: string }[]
          const next = frames.findIndex(frame => frame.offset >= offset)
          if (next <= 0) return rotation(frames[Math.max(0, next)]!)
          const a = frames[next - 1]!
          const b = frames[next]!
          return (
            rotation(a) +
            ((offset - a.offset) / (b.offset - a.offset)) * (rotation(b) - rotation(a))
          )
        }
        const ages = Array.from({ length: 12 }, (_, k) => k * (1000 / 60))
        const rotated = ages.findIndex(age => angleAt(age) > 0.4)
        // Native: 2-4 frames.
        expect(rotated).toBeGreaterThanOrEqual(2)
        expect(rotated).toBeLessThanOrEqual(4)
      } finally {
        pull.unmount()
      }
    }
  } finally {
    animate.mockRestore()
  }
})

it('is not fully drawn on a pull paused just short of the arm, so no hold begins', () => {
  const pull = mountPull()
  try {
    pull.down(100, 200, 286)
    expect(pull.started()).toBe(0)
    expect(pull.spokes()).not.toEqual(drawn(290))
    expect(Number(pull.spokes()[7])).toBeLessThan(1)
  } finally {
    pull.unmount()
  }
})

it('closes from the other side of rest when the refresh ends while settling after a reversal', async () => {
  // Armed, reversed until the list is scrolled 40 pt into its content, lifted, finished at once:
  // the content is still 40 pt above where it rests, and must move down to rest, not jump.
  let outstanding = 0
  const animate = vi.spyOn(HTMLElement.prototype, 'animate').mockImplementation(
    () =>
      ({
        cancel: () => {
          outstanding = 0
        },
        finished: new Promise(() => {}),
      }) as unknown as Animation,
  )
  const pull = mountPull()
  try {
    const content = pull.spacer().nextElementSibling as HTMLElement
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(
      () =>
        ({ top: (Number.parseFloat(pull.spacer().style.height) || 0) + outstanding }) as DOMRect,
    )
    pull.down(300)
    act(() => {
      pull.surface.scrollTop = 40
      pull.surface.dispatchEvent(new Event('scroll'))
    })
    pull.lift()
    outstanding = -100
    await pull.finish()
    const close = calls(animate)
      .filter(call => call.target === content)
      .at(-1)!
    expect(translate(close.frames[0]!)).toBe(-40)
    expect(translate(close.frames.at(-1)!)).toBe(0)
  } finally {
    pull.unmount()
    animate.mockRestore()
  }
})

it('opens the close with the lead-in, holding the content where it is until it moves', async () => {
  // Native: the indicator is gone about 2 frames before the content starts to close, and the close
  // starts from rest. The close's starting offset is the content's own style while it runs.
  let finish!: () => void
  const animate = vi.spyOn(HTMLElement.prototype, 'animate').mockImplementation(
    () =>
      ({
        cancel() {},
        finished: new Promise<void>(resolve => {
          finish = resolve
        }),
      }) as unknown as Animation,
  )
  const pull = mountPull()
  try {
    const content = pull.spacer().nextElementSibling as HTMLElement
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(
      () => ({ top: Number.parseFloat(pull.spacer().style.height) || 0 }) as DOMRect,
    )
    pull.down(100, 300, 136)
    pull.lift()
    await pull.finish()
    const close = calls(animate)
      .filter(call => call.target === content)
      .at(-1)!
    expect(content.style.transform).toBe('translateY(60px)')
    expect(translate(close.frames[0]!)).toBe(60)
    expect(translate(close.frames[1]!)).toBe(60)
    expect(Number(close.frames[1]!.offset) * Number(close.options.duration)).toBeCloseTo(
      refreshArmLeadInMs,
      6,
    )
    expect(close.options.delay ?? 0).toBe(0)
    expect(translate(close.frames.at(-1)!)).toBe(0)
    await act(async () => finish())
    expect(content.style.transform).toBe('')
  } finally {
    pull.unmount()
    animate.mockRestore()
  }
})

it('commits the refresh spacer once and gives only the content transform to WAAPI', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let finishTask!: () => void
  const cancel = vi.fn()
  const animate = vi.spyOn(HTMLElement.prototype, 'animate').mockReturnValue({
    cancel,
    finished: new Promise(() => {}),
  } as unknown as Animation)
  function Probe() {
    const surface = useRef<HTMLDivElement>(null)
    const content = useRef<HTMLDivElement>(null)
    return (
      <div ref={surface}>
        <RefreshControl
          surface={surface}
          content={content}
          action={async () => {
            await new Promise<void>(resolve => {
              finishTask = resolve
            })
          }}
        />
        <div ref={content} data-content="true">
          Content
        </div>
      </div>
    )
  }
  try {
    act(() => root.render(<Probe />))
    const surface = host.firstElementChild as HTMLDivElement
    const spacer = surface.firstElementChild as HTMLDivElement
    const content = surface.querySelector<HTMLElement>('[data-content]')!
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          top: Number.parseFloat(spacer.style.height),
        }) as DOMRect,
    )
    act(() => {
      surface.dispatchEvent(touch('touchstart'))
      surface.scrollTop = -350
      surface.dispatchEvent(touch('touchmove', 350))
      surface.dispatchEvent(new Event('scroll'))
      // Eased back to the gap's depth before lifting: nothing to carry into the gap.
      surface.scrollTop = -60
      surface.dispatchEvent(new Event('scroll'))
      surface.dispatchEvent(new Event('touchend'))
    })
    expect(spacer.style.height).toBe('60px')
    expect(animate).not.toHaveBeenCalled()
    await act(async () => finishTask())
    expect(spacer.style.height).toBe('0px')
    expect(animate).toHaveBeenCalledOnce()
    expect(animate.mock.instances[0]).toBe(content)
    // A second pull takes over while the first release is still translating the content.
    surface.scrollTop = 0
    surface.dispatchEvent(touch('touchstart'))
    surface.scrollTop = -40
    surface.dispatchEvent(new Event('scroll'))
    expect(cancel).toHaveBeenCalledOnce()
    expect(
      surface.querySelector<HTMLElement>('[data-satin-refresh-indicator]')!.style.visibility,
    ).toBe('hidden')
    const keyframes = animate.mock.calls[0]![0] as Keyframe[]
    expect(keyframes[0]!.transform).toBe('translateY(60px)')
    expect(keyframes.at(-1)!.transform).toBe('translateY(0px)')
    expect(keyframes.every(frame => Object.keys(frame).sort().join() === 'offset,transform')).toBe(
      true,
    )
  } finally {
    act(() => root.unmount())
    expect(cancel).toHaveBeenCalledOnce()
    vi.restoreAllMocks()
    host.remove()
  }
})
