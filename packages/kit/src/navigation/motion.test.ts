import { DESTINATION_IMAGE_BUDGET_MS, registerImageCapture } from '../image/resource.ts'
import {
  NAVIGATION_RESTED_MIN_MS,
  NAVIGATION_TOUCH_SAMPLE_MS,
} from './releaseVelocity.ts'
import rapidRelease from './rapidRelease.fixture.json'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  NAVIGATION_DIM_OPACITY,
  NAVIGATION_DURATION_MS,
  NAVIGATION_EASING_CSS,
  NAVIGATION_EDGE_SHADOW_OPACITY,
  NAVIGATION_HORIZONTAL_INTENT_PX,
  NAVIGATION_PARALLAX_FRACTION,
  NAVIGATION_POSITION_THRESHOLD,
  NAVIGATION_VELOCITY_THRESHOLD_PX_PER_SECOND,
  NATIVE_SCRUB_REARM_COMMIT_MS,
  createAnimatedTransitionController,
  PUSHED_AWAY_TITLE_ATTRIBUTE,
  RELEASE_SETTLE_DELAY_MS,
  RELEASE_DELIVERY_S,
  RELEASE_CARRY_SPEED_PX_PER_SECOND,
  RELEASE_SETTLE_SPEED_PX_PER_SECOND,
  furtherAlong,
  nativeScrubSourceLiveAt,
  rearmNativeScrubSource,
  releaseNativeScrubClamp,
  retireNativeScrubSource,
  sampleNavigationCurve,
  shouldCompleteInteractivePop,
} from './motion.ts'

/** A native scrub source fake with attributes and its horizontal overflow policy. */
function scrubSourceFake() {
  const attributes = new Map<string, string>()
  return {
    style: { overflowX: 'scroll', touchAction: 'auto' } as unknown as CSSStyleDeclaration,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
    getAttribute: (name: string) => attributes.get(name) ?? null,
  }
}
/** Before reset or after restoration, the source keeps its original overflow policy. */
function expectRetired(source: HTMLElement, retired: boolean) {
  expect(source.getAttribute('data-satin-scrub-retired')).toBe(retired ? 'true' : null)
  expect(source.style.overflowX).toBe('scroll')
  expect(source.style.touchAction).toBe('auto')
  expect(source.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function), {
    passive: true,
  })
}

beforeEach(() => vi.stubGlobal('getComputedStyle', (element: HTMLElement) => element.style))

class FakeStyle {
  readonly values = new Map<string, string>()
  boxShadow = ''
  opacity = ''
  transform = ''
  clipPath = ''

  setProperty(property: string, value: string) {
    this.values.set(property, value)
  }

  removeProperty(property: string) {
    const value = this.values.get(property) ?? ''
    this.values.delete(property)
    if (property === 'box-shadow') this.boxShadow = ''
    if (property === 'opacity') this.opacity = ''
    if (property === 'transform') this.transform = ''
    if (property === 'clip-path') this.clipPath = ''
    return value
  }

  getPropertyValue(property: string) {
    return this.values.get(property) ?? ''
  }
}

function fakeElement() {
  return {
    style: new FakeStyle(),
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 402, bottom: 800 }),
  } as unknown as HTMLElement
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('preserves position-first completion for legacy controllers', () => {
  expect(shouldCompleteInteractivePop(0.8, -318)).toBe(true)
  expect(shouldCompleteInteractivePop(0.8, -316)).toBe(true)
})

describe('measured navigation motion', () => {
  it('retains the measured Settings constants and curve endpoints', () => {
    expect(NAVIGATION_DURATION_MS).toBe(352)
    expect(NAVIGATION_PARALLAX_FRACTION).toBe(0.3)
    expect(NAVIGATION_DIM_OPACITY).toBe(0.1)
    expect(NAVIGATION_EDGE_SHADOW_OPACITY).toBe(0.018)
    expect(NAVIGATION_HORIZONTAL_INTENT_PX).toBe(30)
    expect(NAVIGATION_POSITION_THRESHOLD).toBe(0.425)
    expect(NAVIGATION_VELOCITY_THRESHOLD_PX_PER_SECOND).toBe(317)
    expect(sampleNavigationCurve(0)).toBeCloseTo(0, 6)
    expect(sampleNavigationCurve(1)).toBeCloseTo(1, 6)
    expect(sampleNavigationCurve(0.5)).toBeGreaterThan(0.85)
  })

  it('resolves the measured position and velocity brackets', () => {
    expect(shouldCompleteInteractivePop(168 / 402, 0)).toBe(false)
    expect(shouldCompleteInteractivePop(173 / 402, 0)).toBe(true)
    expect(shouldCompleteInteractivePop(80 / 402, 313.7)).toBe(false)
    expect(shouldCompleteInteractivePop(80 / 402, 320)).toBe(true)
  })

  it('writes direct transforms only while an interactive gesture owns progress', () => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      cancelAnimationFrame: vi.fn(),
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: vi.fn(),
    })
    const primary = fakeElement()
    const secondary = fakeElement()
    const secondaryDim = fakeElement()
    const controller = createAnimatedTransitionController(
      { cancel: vi.fn(), finish: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    const release = controller.bind!({
      direction: 'pop',
      primary,
      secondary,
      secondaryDim,
      width: 402,
    })

    controller.start?.()
    controller.setProgress?.(0.5)

    expect(primary.style.transform).toBe('translate3d(50%, 0, 0)')
    expect(primary.style.boxShadow).toContain('rgba(0, 0, 0, 0.018)')
    expect(secondary.style.transform).toBe('translate3d(-15%, 0, 0)')
    expect(secondary.style.clipPath).toBe('')
    expect(secondaryDim.style.opacity).toBe('0.05')

    release()
    expect(primary.style.transform).toBe('')
    expect(secondary.style.transform).toBe('')
    expect(secondaryDim.style.opacity).toBe('')
  })

  it.each(['push', 'pop'] as const)(
    'clips a transparent sheet rear to the front edge throughout %s',
    direction => {
      vi.stubGlobal('document', {})
      vi.stubGlobal('window', {
        matchMedia: () => ({ matches: false }),
        cancelAnimationFrame: vi.fn(),
      })
      const primary = fakeElement(),
        secondary = fakeElement(),
        width = 440
      const controller = createAnimatedTransitionController(
        { cancel: vi.fn(), finish: vi.fn() },
        { interactive: true, operation: direction },
      )
      const release = controller.bind!({
        direction,
        primary,
        secondary,
        width,
        occludeSecondary: true,
      })
      controller.start?.()
      for (const progress of [0, 0.2, 0.5, 0.9, 1]) {
        controller.setProgress?.(progress)
        const frontX =
          (Number(primary.style.transform.match(/translate3d\(([-\d.]+)%/)![1]) / 100) * width
        const rearX =
          (Number(secondary.style.transform.match(/translate3d\(([-\d.]+)%/)![1]) / 100) * width
        const clipped = Number(secondary.style.clipPath.match(/inset\(0 ([-\d.]+)%/)![1]) / 100
        // No rear pixels extend beneath the transparent front, even with parallax.
        expect(rearX + width * (1 - clipped)).toBeCloseTo(frontX, 8)
      }
      release()
      expect(secondary.style.clipPath).toBe('')
    },
  )

  it.each([false, true])(
    'keeps sheet occlusion on the same animation clock (scroll driven: %s)',
    scrollDriven => {
      vi.stubGlobal('document', {})
      class Timeline {}
      vi.stubGlobal('window', {
        ScrollTimeline: Timeline,
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame: vi.fn(),
        cancelAnimationFrame: vi.fn(),
      })
      const calls: {
        element: HTMLElement
        frames: Keyframe[]
        options: KeyframeAnimationOptions
      }[] = []
      const element = () => {
        const target = fakeElement()
        target.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) => {
          calls.push({ element: target, frames, options })
          return {
            cancel: vi.fn(),
            pause: vi.fn(),
            play: vi.fn(),
            ready: Promise.resolve(),
            onfinish: null,
          } as unknown as Animation
        }) as typeof target.animate
        return target
      }
      const primary = element(),
        secondary = element()
      const controller = createAnimatedTransitionController(
        { finish: vi.fn(), cancel: vi.fn() },
        {
          interactive: scrollDriven,
          operation: scrollDriven ? 'pop' : 'push',
        },
      )
      controller.bind!({
        direction: scrollDriven ? 'pop' : 'push',
        primary,
        secondary,
        width: 440,
        occludeSecondary: true,
      })
      controller.start!()
      if (scrollDriven)
        controller.scrubFromScroll!(
          {
            ...scrubSourceFake(),
            scrollLeft: 440,
            clientWidth: 440,
            scrollWidth: 1320,
          } as unknown as HTMLElement,
          440,
          0,
        )
      const front = calls.find(call => call.element === primary)!
      const rear = calls.find(call => call.element === secondary && call.frames[0]?.transform)!
      const clip = calls.find(call => call.frames[0]?.clipPath)!
      expect(clip, 'sheet rear requires an occlusion track').toBeDefined()
      expect(clip.options).toEqual(front.options)
      expect(clip.frames).toHaveLength(front.frames.length)
      for (let i = 0; i < clip.frames.length; i++) {
        const x = (value: unknown) => Number(String(value).match(/translate3d\(([-\d.]+)%/)![1])
        const right = Number(String(clip.frames[i]!.clipPath).match(/inset\(0 ([-\d.]+)%/)![1])
        expect(x(rear.frames[i]!.transform) + 100 - right).toBeCloseTo(
          x(front.frames[i]!.transform),
          8,
        )
        expect(clip.frames[i]!.offset).toEqual(front.frames[i]!.offset)
      }
      if (scrollDriven) expect(clip.options.timeline).toBeInstanceOf(Timeline)
      controller.finish()
    },
  )

  it('scrubs framework title tracks with the screens while keeping the back control in place', () => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
    })
    const primary = fakeElement()
    const primaryTitle = fakeElement()
    const secondary = fakeElement()
    const secondaryTitle = fakeElement()
    const secondaryDim = fakeElement()
    const backButtonMask = fakeElement()
    const backButtonVisual = fakeElement()
    const controller = createAnimatedTransitionController(
      { cancel: vi.fn(), finish: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({
      backButtonMask,
      backButtonFromVisible: true,
      backButtonToVisible: false,
      backButtonVisual,
      direction: 'pop',
      primary,
      primaryTitle,
      secondary,
      secondaryDim,
      secondaryTitle,
      width: 402,
    })

    controller.setProgress?.(0.1)

    expect(primaryTitle.style.transform).toBe('translate3d(10%, 0, 0)')
    expect(secondaryTitle.style.transform).toBe('translate3d(-27%, 0, 0)')
    // iOS 27 keeps the back control in place and fully visible while held (backControl.test.ts);
    // the sliding mask that wiped it is gone.
    expect(backButtonMask.style.transform).toBe('')
    expect(backButtonVisual.style.opacity).toBe('1')
  })

  it('pauses new WAAPI animations until their compositor readiness promises resolve', async () => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: vi.fn(),
      cancelAnimationFrame: vi.fn(),
    })
    const animations: Array<{
      cancel: ReturnType<typeof vi.fn>
      onfinish: (() => void) | null
      pause: ReturnType<typeof vi.fn>
      play: ReturnType<typeof vi.fn>
      ready: Promise<void>
      currentTime: number | null
    }> = []
    const animatedElement = () => {
      const element = fakeElement()
      element.animate = vi.fn(() => {
        const animation = {
          cancel: vi.fn(),
          currentTime: null,
          onfinish: null,
          pause: vi.fn(),
          play: vi.fn(),
          ready: Promise.resolve(),
        }
        animations.push(animation)
        return animation as unknown as Animation
      })
      return element
    }
    const controller = createAnimatedTransitionController(
      { cancel: vi.fn(), finish: vi.fn() },
      { interactive: false, operation: 'push' },
    )

    controller.start?.()
    controller.bind!({
      direction: 'push',
      primary: animatedElement(),
      secondary: animatedElement(),
      secondaryDim: animatedElement(),
      width: 402,
    })

    expect(animations.every(animation => animation.pause.mock.calls.length === 1)).toBe(true)
    expect(animations.every(animation => animation.play.mock.calls.length === 0)).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(animations.every(animation => animation.play.mock.calls.length === 1)).toBe(true)
    expect(animations.every(animation => animation.currentTime === 0)).toBe(true)
    controller.finish()
    await Promise.resolve()
    await Promise.resolve()
  })

  it('starts an interactive linear release synchronously without the readiness stall', () => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
    })
    const animations: Array<{
      cancel: ReturnType<typeof vi.fn>
      onfinish: (() => void) | null
      pause: ReturnType<typeof vi.fn>
      play: ReturnType<typeof vi.fn>
      ready: Promise<void>
    }> = []
    const animatedElement = () => {
      const element = fakeElement()
      element.animate = vi.fn(() => {
        const animation = {
          cancel: vi.fn(),
          onfinish: null,
          pause: vi.fn(),
          play: vi.fn(),
          ready: Promise.resolve(),
        }
        animations.push(animation)
        return animation as unknown as Animation
      })
      return element
    }
    const primary = animatedElement()
    const controller = createAnimatedTransitionController(
      { cancel: vi.fn(), finish: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({
      direction: 'pop',
      primary,
      secondary: animatedElement(),
      secondaryDim: animatedElement(),
      width: 402,
    })
    controller.setProgress?.(0.25)
    controller.completeInteractive?.(600)

    expect(primary.animate).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ offset: 0, transform: 'translate3d(25%, 0, 0)' }),
        expect.objectContaining({ offset: 1, transform: 'translate3d(100%, 0, 0)' }),
      ]),
      expect.objectContaining({
        easing: 'linear',
        fill: 'both',
      }),
    )
    expect(animations.every(animation => animation.pause.mock.calls.length === 0)).toBe(true)
    expect(animations.every(animation => animation.play.mock.calls.length === 0)).toBe(true)
  })

  it('completes a zero-distance interactive release synchronously without a stalled animation', () => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
    })
    const primary = fakeElement()
    primary.animate = vi.fn()
    const cancel = vi.fn()
    const controller = createAnimatedTransitionController(
      { cancel, finish: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({
      direction: 'pop',
      primary,
      secondary: fakeElement(),
      secondaryDim: fakeElement(),
      width: 402,
    })
    controller.cancelInteractive?.(150)

    expect(primary.animate).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('uses WAAPI on transform and opacity without scheduling a motion rAF loop', () => {
    vi.stubGlobal('document', {})
    const requestAnimationFrame = vi.fn()
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame,
    })
    const animations: Array<{ cancel: ReturnType<typeof vi.fn>; onfinish: (() => void) | null }> =
      []
    const animatedElement = () => {
      const element = fakeElement()
      element.animate = vi.fn(() => {
        const animation = { cancel: vi.fn(), onfinish: null }
        animations.push(animation)
        return animation as unknown as Animation
      })
      return element
    }
    const primary = animatedElement()
    const secondary = animatedElement()
    const secondaryDim = animatedElement()
    const finish = vi.fn()
    const controller = createAnimatedTransitionController(
      { cancel: vi.fn(), finish },
      { interactive: false, operation: 'push' },
    )

    controller.start?.()
    controller.bind!({
      direction: 'push',
      primary,
      secondary,
      secondaryDim,
      width: 402,
    })

    expect(requestAnimationFrame).not.toHaveBeenCalled()
    expect(primary.animate).toHaveBeenCalledWith(
      [{ transform: 'translate3d(100%, 0, 0)' }, { transform: 'translate3d(0%, 0, 0)' }],
      { duration: 352, easing: NAVIGATION_EASING_CSS, fill: 'both' },
    )
    expect(secondary.animate).toHaveBeenCalledOnce()
    expect(secondaryDim.animate).toHaveBeenCalledOnce()

    animations[0]!.onfinish?.()
    expect(finish).toHaveBeenCalledOnce()
  })

  it('uses an instant non-translating fallback for Reduced Motion', () => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: true }),
    })
    const finish = vi.fn()
    const controller = createAnimatedTransitionController(
      { cancel: vi.fn(), finish },
      { interactive: false, operation: 'push' },
    )

    controller.start?.()

    expect(controller.progress).toBe(1)
    expect(finish).toHaveBeenCalledOnce()
  })
})

it('releases in the touchend task from the further-along of a stale raw touchend and the scroller', () => {
  const frames: FrameRequestCallback[] = []
  class Timeline {
    options: unknown
    constructor(options: unknown) {
      this.options = options
    }
  }
  vi.stubGlobal('document', {})
  vi.stubGlobal('window', {
    ScrollTimeline: Timeline,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    },
    cancelAnimationFrame: vi.fn(),
  })
  const calls: { frames: Keyframe[]; options: KeyframeAnimationOptions }[] = []
  const primary = fakeElement()
  primary.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) => {
    calls.push({ frames, options })
    return { cancel: vi.fn(), onfinish: null } as unknown as Animation
  }) as typeof primary.animate
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({ direction: 'pop', primary, width: 400 })
  controller.start!()
  const source = {
    ...scrubSourceFake(),
    scrollLeft: 380,
    clientWidth: 400,
    scrollWidth: 1200,
  } as unknown as HTMLElement
  controller.scrubFromScroll!(source, 400, 12)
  expect(calls[0]!.options.timeline).toBeInstanceOf(Timeline)
  const initialStyle = primary.style.transform
  source.scrollLeft = 300
  expect(controller.progress).toBeCloseTo(0.28)
  expect(primary.style.transform).toBe(initialStyle)
  expect(calls).toHaveLength(1)
  // The scroller (0.28) still moves after the touchend's coordinate (0.3 behind it here: 0.38).
  source.scrollLeft = 260
  controller.completeInteractive!(320, 0.3)
  expect(calls).toHaveLength(2)
  expect(frames).toHaveLength(1)
  expectRetired(source, true)
  expect(source.scrollLeft).toBe(400)
  expect(calls[1]!.options.timeline).toBeUndefined()
  expect(calls[1]!.frames[0]!.transform).toBe(`translate3d(${0.38 * 100}%, 0, 0)`)
  expect(calls[1]!.options.easing).toBe('linear')
  controller.finish()
  expectRetired(source, true)
  frames.shift()!(16)
  frames.shift()!(32)
  expectRetired(source, false)
})

it.each([
  { raw: 0.46, reconciled: 0.48, cancelled: false, target: 100 },
  { raw: 0.48, reconciled: 0.46, cancelled: false, target: 0 },
  { raw: 0.46, reconciled: 0.48, cancelled: true, target: 0 },
])(
  'selects the endpoint from the scroller pose at touchend, preserving explicit cancellation: %j',
  ({ raw, reconciled, cancelled, target }) => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      ScrollTimeline: class {},
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        frames.push(cb)
        return frames.length
      },
      cancelAnimationFrame: vi.fn(),
    })
    const primary = fakeElement()
    const calls: Keyframe[][] = []
    primary.animate = ((keyframes: Keyframe[]) => {
      calls.push(keyframes)
      return { cancel: vi.fn(), onfinish: null } as unknown as Animation
    }) as typeof primary.animate
    const controller = createAnimatedTransitionController(
      { finish: vi.fn(), cancel: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({ direction: 'pop', primary, width: 400 })
    const source = {
      ...scrubSourceFake(),
      scrollLeft: 400,
      clientWidth: 400,
      scrollWidth: 1200,
    } as unknown as HTMLElement
    controller.scrubFromScroll!(source, 400, 0)
    // With no velocity the scroller's own pose (not the touchend coordinate) is the release pose.
    source.scrollLeft = 400 * (1 - reconciled)
    controller.resolveInteractive!(0, raw, cancelled, {
      averageVelocity: 0,
      averageAcceleration: 0,
      edgeFlick: false,
    })
    expect(frames).toHaveLength(1)
    expect(calls[1]!.at(-1)!.transform).toBe(`translate3d(${target}%, 0, 0)`)
    expect(controller.progress).toBeCloseTo(reconciled)
  },
)

it.each(['push', 'replace'] as const)(
  'opens route preparation only after %s playback and revokes it at completion',
  async operation => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        frames.push(callback)
        return frames.length
      },
      cancelAnimationFrame: vi.fn(),
    })
    vi.stubGlobal('document', {})
    vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible' }))
    const attributes = new Map<string, string>()
    const owner = {
      setAttribute: (key: string, value: string) => attributes.set(key, value),
      removeAttribute: (key: string) => attributes.delete(key),
    }
    const element = fakeElement()
    let decode!: (image: HTMLImageElement) => void
    const hero = {
      getAttribute: () => null,
      hasAttribute: () => false,
      dataset: {},
      style: { visibility: '' },
      parentElement: element,
      getBoundingClientRect: () => ({
        left: 402,
        right: 804,
        top: 50,
        bottom: 452,
        width: 402,
        height: 402,
      }),
    } as unknown as HTMLImageElement
    element.getBoundingClientRect = () =>
      ({ left: 402, right: 804, top: 0, bottom: 800 }) as DOMRect
    element.querySelectorAll = (() => [hero]) as unknown as HTMLElement['querySelectorAll']
    const unregister = registerImageCapture(hero, {
      source: 'album.jpg',
      ready: new Promise(resolve => {
        decode = resolve
      }),
    })
    element.closest = vi.fn(() => owner as unknown as Element)
    vi.spyOn(performance, 'now').mockReturnValue(1300)
    const animation = {
      cancel: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
      ready: Promise.resolve(),
      currentTime: null,
      startTime: null,
      onfinish: null,
    }
    element.animate = vi.fn(() => animation as unknown as Animation)
    const controller = createAnimatedTransitionController(
      { finish: vi.fn(), cancel: vi.fn() },
      { interactive: false, operation },
    )
    let admitGlass!: () => void
    const glassReady = new Promise<void>(resolve => {
      admitGlass = resolve
    })
    controller.bind!({ direction: 'push', primary: element, width: 402, glassReady })
    controller.start!()
    expect(attributes.size).toBe(0)
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(animation.play).not.toHaveBeenCalled()
    decode(hero)
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(animation.play).not.toHaveBeenCalled()
    admitGlass()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(animation.play).toHaveBeenCalledOnce()
    expect(animation.startTime).toBe(1300)
    expect(attributes.size).toBe(0)
    frames.shift()!(16)
    expect(attributes.size).toBe(0)
    frames.shift()!(32)
    expect(attributes.get('data-satin-push-playing')).toBe('true')
    controller.finish()
    unregister()
    expect(attributes.size).toBe(0)
    const cancelled = createAnimatedTransitionController(
      { finish: vi.fn(), cancel: vi.fn() },
      { interactive: false, operation },
    )
    const unregisterCancelled = registerImageCapture(hero, {
      source: 'next-album.jpg',
      ready: new Promise(resolve => {
        decode = resolve
      }),
    })
    let admitCancelled!: () => void
    const cancelledGlass = new Promise<void>(resolve => {
      admitCancelled = resolve
    })
    cancelled.bind!({ direction: 'push', primary: element, width: 402, glassReady: cancelledGlass })
    cancelled.start!()
    cancelled.cancel()
    admitCancelled()
    decode(hero)
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(animation.play).toHaveBeenCalledOnce()
    unregisterCancelled()
  },
)

it('takes the covered page\'s large title away as a push plays, and gives it back once the push ends', async () => {
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: vi.fn(),
  })
  vi.stubGlobal('document', {})
  const plays: Array<ReturnType<typeof vi.fn>> = []
  const animatedElement = () => {
    const element = fakeElement()
    element.animate = vi.fn(() => {
      const play = vi.fn()
      plays.push(play)
      return {
        cancel: vi.fn(),
        currentTime: null,
        startTime: null,
        onfinish: null,
        pause: vi.fn(),
        play,
        ready: Promise.resolve(),
        effect: { target: element },
      } as unknown as Animation
    })
    return element
  }
  const titled = (direction: 'push' | 'pop') => {
    plays.length = 0
    const attributes = new Set<string>()
    const title = {
      setAttribute: (name: string) => attributes.add(name),
      removeAttribute: (name: string) => attributes.delete(name),
    }
    const controller = createAnimatedTransitionController(
      { cancel: vi.fn(), finish: vi.fn() },
      { interactive: false, operation: direction },
    )
    const primary = animatedElement()
    const secondary = animatedElement()
    // A stationary large title (non-scrolling page), after a title of a stack nested in the
    // page's content, which belongs to that stack's own screen container.
    const nestedAttributes = new Set<string>()
    const nested = {
      closest: () => ({ nested: true }),
      setAttribute: (name: string) => nestedAttributes.add(name),
      removeAttribute: (name: string) => nestedAttributes.delete(name),
    }
    const own = { ...title, closest: () => secondary }
    secondary.querySelectorAll = ((selector: string) =>
      selector.includes('data-satin-screen-title') ? [nested, own] : []) as unknown as HTMLElement['querySelectorAll']
    controller.start?.()
    controller.bind!({ direction, primary, secondary, width: 402 })
    return { controller, attributes, nestedAttributes }
  }

  const push = titled('push')
  expect(push.attributes.size).toBe(0)
  for (let i = 0; i < 6; i++) await Promise.resolve()
  // In the same turn the tracks start: never a frame earlier, which would delay the push.
  expect(plays.length).toBeGreaterThan(0)
  expect(plays.every(play => play.mock.calls.length === 1)).toBe(true)
  expect(push.attributes.has(PUSHED_AWAY_TITLE_ATTRIBUTE)).toBe(true)
  expect(push.nestedAttributes.size).toBe(0)
  push.controller.finish()
  expect(push.attributes.size).toBe(0)

  // A cancelled push gives it back too.
  const cancelled = titled('push')
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(cancelled.attributes.has(PUSHED_AWAY_TITLE_ATTRIBUTE)).toBe(true)
  cancelled.controller.cancel()
  expect(cancelled.attributes.size).toBe(0)

  // A push finished early by the next push gives it back.
  const overtaken = titled('push')
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(overtaken.attributes.has(PUSHED_AWAY_TITLE_ATTRIBUTE)).toBe(true)
  overtaken.controller.finishForPush!()
  expect(overtaken.attributes.size).toBe(0)

  // A push replaced before its tracks start never takes it.
  const replaced = titled('push')
  replaced.controller.cancel()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(replaced.attributes.size).toBe(0)

  // A pop slides the rear page's title back in with its page.
  const pop = titled('pop')
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(plays.every(play => play.mock.calls.length === 1)).toBe(true)
  expect(pop.attributes.size).toBe(0)
  pop.controller.finish()
})

it('keeps bundled artwork behind paused push tracks past the image budget', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: vi.fn(),
  })
  vi.stubGlobal('document', {})
  vi.stubGlobal('getComputedStyle', () => ({ display: 'block', visibility: 'visible' }))
  vi.spyOn(performance, 'now').mockReturnValue(1300)
  const element = fakeElement()
  const hero = {
    getAttribute: () => null,
    hasAttribute: () => false,
    dataset: {},
    style: { visibility: '' },
    parentElement: element,
    getBoundingClientRect: () => ({
      left: 402,
      right: 804,
      top: 50,
      bottom: 452,
      width: 402,
      height: 402,
    }),
  } as unknown as HTMLImageElement
  element.getBoundingClientRect = () => ({ left: 402, right: 804, top: 0, bottom: 800 }) as DOMRect
  element.querySelectorAll = (() => [hero]) as unknown as HTMLElement['querySelectorAll']
  element.closest = vi.fn(() => null)
  let decode!: (value: HTMLImageElement) => void
  const unregister = registerImageCapture(hero, {
    source: 'album.jpg',
    ready: new Promise(resolve => {
      decode = resolve
    }),
  })
  const animation = {
    cancel: vi.fn(),
    pause: vi.fn(),
    play: vi.fn(),
    ready: Promise.resolve(),
    currentTime: null,
    startTime: null,
    onfinish: null,
  }
  element.animate = vi.fn(() => animation as unknown as Animation)
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: false, operation: 'push' },
  )
  controller.bind!({ direction: 'push', primary: element, width: 402 })
  controller.start!()
  try {
    await vi.advanceTimersByTimeAsync(DESTINATION_IMAGE_BUDGET_MS - 1)
    expect(animation.play).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(animation.play).not.toHaveBeenCalled()
    decode(hero)
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(animation.play).toHaveBeenCalledOnce()
  } finally {
    controller.finish()
    unregister()
    vi.useRealTimers()
  }
})

it('retires the native source in the effect replacement update before the document clock advances', async () => {
  const frames: FrameRequestCallback[] = []
  class Effect {
    setKeyframes = vi.fn()
    updateTiming = vi.fn()
  }
  vi.stubGlobal('KeyframeEffect', Effect)
  vi.spyOn(performance, 'now').mockReturnValue(1300)
  const timeline = { currentTime: 1234 }
  vi.stubGlobal('document', { timeline })
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    ScrollTimeline: class {},
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    },
    cancelAnimationFrame: vi.fn(),
  })
  const animations: any[] = []
  const elements = Array.from({ length: 7 }, () => {
    const element = fakeElement()
    element.animate = vi.fn((_frames: Keyframe[], options: KeyframeAnimationOptions) => {
      const animation = {
        effect: new Effect(),
        cancel: vi.fn(),
        onfinish: null,
        timeline: options.timeline ?? timeline,
        startTime: null,
        ready: Promise.resolve(),
      }
      animations.push(animation)
      return animation as unknown as Animation
    })
    return element
  })
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({
    direction: 'pop',
    primary: elements[0]!,
    primaryTitle: elements[1],
    secondary: elements[2],
    secondaryTitle: elements[3],
    secondaryDim: elements[4],
    backButtonMask: elements[5],
    backButtonVisual: elements[6],
    backButtonFromVisible: true,
    backButtonToVisible: false,
    width: 402,
  })
  const source = {
    ...scrubSourceFake(),
    scrollWidth: 1206,
    clientWidth: 402,
    scrollLeft: 281.4,
  } as unknown as HTMLElement
  controller.scrubFromScroll!(source, 402, 0)
  // The back control (elements[5] mask, elements[6] visual) has no scroll-driven track: it is
  // never wiped, and held positions keep it shown (chromeCurves.test.ts).
  const animated = elements.slice(0, 5)
  const tracks = animated.map(element => vi.mocked(element.animate).mock.calls[0]!)
  expect(
    tracks.every(
      track =>
        (track[1] as KeyframeAnimationOptions).timeline ===
        (tracks[0]![1] as KeyframeAnimationOptions).timeline,
    ),
  ).toBe(true)
  const front = tracks[0]![0] as Keyframe[],
    rear = tracks[2]![0] as Keyframe[]
  expect(rear.map(frame => frame.offset)).toEqual(front.map(frame => frame.offset))
  for (let i = 0; i < front.length; i++) {
    const primary = parseFloat(String(front[i]!.transform).slice('translate3d('.length))
    const secondary = parseFloat(String(rear[i]!.transform).slice('translate3d('.length))
    expect(secondary).toBeCloseTo(0.3 * (primary - 100), 10)
  }
  // A fully carrying lift (above the blend band), so the clock starts at installation.
  controller.completeInteractive!(700, 0.2)
  // The release is installed in the touchend task (no reconciliation frame).
  // 5 scroll-driven tracks, then 5 release tracks and the back control's time-based fade.
  expect(animations).toHaveLength(11)
  expectRetired(source, true)
  expect(source.scrollLeft).toBe(402)
  expect(animations.slice(5).every(a => a.timeline === timeline && a.startTime === 1300)).toBe(true)
  expect(parseFloat(elements[0]!.style.transform.slice('translate3d('.length))).toBeCloseTo(30)
  expect(parseFloat(elements[2]!.style.transform.slice('translate3d('.length))).toBeCloseTo(-21)
  expect(Number(elements[4]!.style.opacity)).toBeCloseTo(NAVIGATION_DIM_OPACITY * 0.7)
  for (let i = 0; i < 4; i++) await Promise.resolve()
  // Reset native momentum across a rendering update while the document-timeline
  // release keeps running.
  expect(frames).toHaveLength(1)
  expectRetired(source, true)
  expect(source.scrollLeft).toBe(402)
  frames.shift()!(32)
  expect(source.style.overflowX).toBe('hidden')
  frames.shift()!(48)
  expectRetired(source, false)
  expect(source.scrollLeft).toBe(402)
  expect(animations.slice(5).every(a => a.cancel.mock.calls.length === 0)).toBe(true)
  controller.finish()
  expectRetired(source, false)
  expect(animations.every(a => a.cancel.mock.calls.length === 1)).toBe(true)
})

it.each([0, 1])(
  'disposes retained scrub tracks when the reconciled source reaches %s',
  endpoint => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      ScrollTimeline: class {},
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        frames.push(cb)
        return frames.length
      },
      cancelAnimationFrame: vi.fn(),
    })
    const primary = fakeElement(),
      cancel = vi.fn(),
      finish = vi.fn(),
      cancelTrack = vi.fn()
    primary.animate = vi.fn(() => ({ cancel: cancelTrack, onfinish: null }) as unknown as Animation)
    const controller = createAnimatedTransitionController(
      { finish, cancel },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({ direction: 'pop', primary, width: 402 })
    controller.scrubFromScroll!(
      {
        ...scrubSourceFake(),
        scrollWidth: 1206,
        clientWidth: 402,
        scrollLeft: (1 - endpoint) * 402,
      } as unknown as HTMLElement,
      402,
      0,
    )
    if (endpoint === 0) controller.cancelInteractive!(0, 0)
    else controller.completeInteractive!(0, 1)
    expect(primary.animate).toHaveBeenCalledOnce()
    expect(cancelTrack).toHaveBeenCalledOnce()
    expect(endpoint === 0 ? cancel : finish).toHaveBeenCalledOnce()
  },
)

it.each([false, true])(
  'releases from established progress when touchend beats native scrub attachment (binding deferred: %s)',
  deferred => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    const primary = fakeElement()
    primary.animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }) as unknown as Animation)
    const controller = createAnimatedTransitionController(
      { finish: vi.fn(), cancel: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    const binding = { direction: 'pop' as const, primary, width: 402 }
    if (!deferred) controller.bind!(binding)
    controller.setProgress!(0.1)
    controller.completeInteractive!(500, 0.3)
    if (deferred) controller.bind!(binding)
    expect(primary.animate).toHaveBeenCalledOnce()
    expect(vi.mocked(primary.animate).mock.calls[0]![0]).toEqual(
      expect.arrayContaining([expect.objectContaining({ transform: 'translate3d(10%, 0, 0)' })]),
    )
  },
)

it('hands off in the touchend task: no frame stands between the lift and the release', () => {
  const frames: FrameRequestCallback[] = []
  const cancel = vi.fn()
  vi.stubGlobal('document', {})
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    ScrollTimeline: class {},
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    },
    cancelAnimationFrame: vi.fn(),
  })
  const primary = fakeElement()
  primary.animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }) as unknown as Animation)
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({ direction: 'pop', primary, width: 402 })
  controller.scrubFromScroll!(
    {
      ...scrubSourceFake(),
      scrollWidth: 1206,
      clientWidth: 402,
      scrollLeft: 220,
    } as unknown as HTMLElement,
    402,
    0,
  )
  controller.completeInteractive!(1500, 0.45)
  // Scroll-driven track, then the release track: both before any rendering update.
  expect(primary.animate).toHaveBeenCalledTimes(2)
  expect(controller.interactionPhase).toBe('completing')
  // Only the retired source's re-arm frame remains.
  expect(frames).toHaveLength(1)
  controller.cancel()
  expect(cancel).toHaveBeenCalledOnce()
})

it.each([
  {
    label: 'scroller ahead of a stale touchend',
    scrollLeft: 220,
    raw: 0.4,
    velocity: 2000,
    from: 45.27,
  },
  {
    // Ahead by at most the travel during delivery (25 ms at 2000 pt/s: 50 pt of 402).
    label: 'touchend ahead of a lagging scroller, by at most the delivery travel',
    scrollLeft: 300,
    raw: 0.4,
    velocity: 2000,
    from: 37.81,
  },
  {
    label: 'cancelling: further toward the start, by at most the delivery travel',
    scrollLeft: 300,
    raw: 0.2,
    velocity: -800,
    from: 20.4,
  },
  {
    // A fast drag back: the finger (0.25) trails the drawn page (0.30) by 20 pt. At 400 pt/s
    // the release is 5/9 of the way from settling to carrying, so it leads by 5/9 of the 10 pt
    // the lift could travel during delivery.
    label: 'fast drag back with the finger behind the page',
    scrollLeft: 402 - 0.3 * 402,
    raw: 0.25,
    velocity: -400,
    from: 30 - ((400 * 0.025 * (250 / 450)) / 402) * 100,
  },
  {
    // A fast forward lift with the page trailing the finger by design (27 pt): the release
    // starts at most 25 pt (1000 pt/s for 25 ms) ahead of the drawn page.
    label: 'fast forward lift with the page trailing the finger',
    scrollLeft: 402 - 0.3 * 402,
    raw: 0.3 + 27 / 402,
    velocity: 1000,
    from: 36.22,
  },
  {
    label: 'no velocity keeps the scroller pose',
    scrollLeft: 300,
    raw: 0.4,
    velocity: 0,
    from: 25.37,
  },
])(
  'starts a carrying release from the further-along pose ($label)',
  ({ scrollLeft, raw, velocity, from }) => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      ScrollTimeline: class {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: vi.fn(),
    })
    const primary = fakeElement()
    primary.animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }) as unknown as Animation)
    const controller = createAnimatedTransitionController(
      { finish: vi.fn(), cancel: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({ direction: 'pop', primary, width: 402 })
    const source = {
      ...scrubSourceFake(),
      scrollWidth: 1206,
      clientWidth: 402,
      scrollLeft: 402,
    } as unknown as HTMLElement
    controller.scrubFromScroll!(source, 402, 0)
    source.scrollLeft = scrollLeft
    controller.resolveInteractive!(velocity, raw, false, {
      averageVelocity: velocity / 402000,
      averageAcceleration: 0,
      edgeFlick: false,
    })
    const release = vi.mocked(primary.animate).mock.calls[1]![0] as Keyframe[]
    expect(parseFloat(String(release[0]!.transform).slice('translate3d('.length))).toBeCloseTo(
      from,
      1,
    )
  },
)

it.each([
  // A short fast flick with the page trailing the finger by 27 pt: the finger (0.15 at
  // 400 pt/s) projects past the threshold; the capped start pose alone would not.
  { label: 'short fast flick completes on the finger', raw: 0.15, page: 0.15 - 27 / 402, velocity: 400, phase: 'completing' },
  // Dragging back with the finger behind the page under halfway: it cancels.
  { label: 'drag back under halfway cancels on the finger', raw: 0.48, page: 0.55, velocity: -400, phase: 'cancelling' },
])('decides completion from the finger, not the capped start pose ($label)', ({ raw, page, velocity, phase }) => {
  vi.stubGlobal('document', {})
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    ScrollTimeline: class {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: vi.fn(),
  })
  const primary = fakeElement()
  primary.animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }) as unknown as Animation)
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({ direction: 'pop', primary, width: 402 })
  const source = {
    ...scrubSourceFake(),
    scrollWidth: 1206,
    clientWidth: 402,
    scrollLeft: 402,
  } as unknown as HTMLElement
  controller.scrubFromScroll!(source, 402, 0)
  source.scrollLeft = 402 - page * 402
  controller.resolveInteractive!(velocity, raw, false, {
    averageVelocity: velocity / 402,
    latestVelocity: (velocity * 0.6) / 402,
    averageAcceleration: 0,
    edgeFlick: false,
  })
  expect(controller.interactionPhase).toBe(phase)
})

it('starts an unattached release of a rested finger without its stale speed', () => {
  vi.stubGlobal('document', { timeline: {} })
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: vi.fn(),
  })
  const release = (velocity: number, stillMs: number) => {
    const primary = fakeElement()
    const calls: Keyframe[][] = []
    primary.animate = vi.fn((frames: Keyframe[]) => {
      calls.push(frames)
      return { cancel: vi.fn(), onfinish: null, startTime: null, effect: {} } as unknown as Animation
    })
    const controller = createAnimatedTransitionController(
      { finish: vi.fn(), cancel: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({ direction: 'pop', primary, width: 400 })
    controller.setProgress!(0.45)
    // Driven from touch input: no native scrub attached.
    controller.resolveInteractive!(velocity, 0.45, false, {
      averageVelocity: 5,
      averageAcceleration: 0,
      edgeFlick: false,
      stillMs,
    })
    return calls.at(-1)!.map(frame => String(frame.transform))
  }
  expect(release(900, 60)).toEqual(release(0, 0))
  expect(release(900, 0)).not.toEqual(release(0, 0))
})

it('furtherAlong follows the velocity sign and keeps the pose without velocity', () => {
  expect(furtherAlong(0.5, 0.6, 1)).toBe(0.6)
  expect(furtherAlong(0.5, 0.6, -1)).toBe(0.5)
  expect(furtherAlong(0.5, 0.6, 0)).toBe(0.5)
})

describe('release pose and clock', () => {
  const setup = (computedX?: number) => {
    let now = 5000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.stubGlobal('document', { timeline: {} })
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      ScrollTimeline: class {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: vi.fn(),
    })
    if (computedX !== undefined) {
      vi.stubGlobal(
        'DOMMatrixReadOnly',
        class {
          m41 = computedX
        },
      )
      vi.stubGlobal('getComputedStyle', () => ({ transform: 'matrix(1,0,0,1,0,0)' }))
    }
    const animations: { frames: Keyframe[]; animation: { startTime: number | null } }[] = []
    const primary = fakeElement()
    primary.animate = vi.fn((frames: Keyframe[]) => {
      const animation = { cancel: vi.fn(), onfinish: null, startTime: null, effect: {} }
      animations.push({ frames, animation })
      return animation as unknown as Animation
    })
    const controller = createAnimatedTransitionController(
      { finish: vi.fn(), cancel: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({ direction: 'pop', primary, width: 400 })
    const source = {
      ...scrubSourceFake(),
      scrollWidth: 2000,
      clientWidth: 400,
      scrollLeft: 800,
    } as unknown as HTMLElement
    controller.scrubFromScroll!(source, 800, 0)
    source.scrollLeft = 680 // the scroller reached 0.3
    const startX = (index: number) =>
      parseFloat(String(animations[index]!.frames[0]!.transform).slice('translate3d('.length))
    return { controller, animations, startX, advance: (ms: number) => (now += ms) }
  }

  it('starts the clock when the release is installed, not at the earlier lift', () => {
    const { controller, animations, advance } = setup()
    advance(21)
    controller.resolveInteractive!(
      2000,
      0.32,
      false,
      { averageVelocity: 5, averageAcceleration: 0, edgeFlick: false },
      4979,
    )
    // The pose is the page now; a lift-time clock would add the delivery delay's travel again.
    expect(animations[1]!.animation.startTime).toBe(5021)
  })

  it('a stale computed transform (0) never pulls a forward release behind the lift', () => {
    const { controller, startX } = setup(0)
    controller.resolveInteractive!(2000, 0.32, false, {
      averageVelocity: 5,
      averageAcceleration: 0,
      edgeFlick: false,
    })
    expect(startX(1)).toBeCloseTo(32, 5)
  })

  it('touchcancel starts the return from the presented pose, not the further lift position', () => {
    const { controller, startX } = setup(120)
    controller.resolveInteractive!(2000, 0.45, true, {
      averageVelocity: 5,
      averageAcceleration: 0,
      edgeFlick: false,
    })
    expect(startX(1)).toBeCloseTo(30, 5)
  })

  it('a lift that drags back starts the return where the page is drawn, on a clock that waits for it to show', () => {
    // iPhone 16e: the finger (0.25) trailed the drawn page (0.3) while dragging back; starting
    // from the finger stepped the page 8 pt left, and the install clock another 20 pt.
    const { controller, animations, startX } = setup(120)
    controller.resolveInteractive!(-114, 0.25, false, {
      averageVelocity: -0.4,
      averageAcceleration: 0,
      edgeFlick: false,
    })
    expect(startX(1)).toBeCloseTo(30, 5)
    expect(animations[1]!.animation.startTime).toBe(5000 + RELEASE_SETTLE_DELAY_MS)
  })

  it('a slow lift toward completion settles too; a fast one keeps the install clock', () => {
    const slow = setup(120)
    slow.controller.resolveInteractive!(150, 0.31, false, {
      averageVelocity: 5,
      averageAcceleration: 0,
      edgeFlick: false,
    })
    expect(slow.startX(1)).toBeCloseTo(30, 5)
    expect(slow.animations[1]!.animation.startTime).toBe(5000 + RELEASE_SETTLE_DELAY_MS)
    vi.restoreAllMocks()
    const fast = setup(120)
    fast.controller.resolveInteractive!(1100, 0.45, false, {
      averageVelocity: 5,
      averageAcceleration: 0,
      edgeFlick: false,
    })
    // From the finger (0.45), but no further than 25 ms of travel ahead of the drawn 0.3.
    expect(fast.startX(1)).toBeCloseTo(30 + (1100 * 0.025 * 100) / 400, 5)
    expect(fast.animations[1]!.animation.startTime).toBe(5000)
    // A finger that rested before lifting still has the native scroller coasting at the
    // retained 330 pt/s: the start follows that (part carrying, a 25 ms wait); the drawn page is
    // ahead of this finger, so the lead toward it is none.
    vi.restoreAllMocks()
    const still = setup(120)
    still.controller.resolveInteractive!(330, 0.25, false, {
      averageVelocity: -0.4,
      averageAcceleration: 0,
      edgeFlick: false,
      stillMs: 300,
    })
    expect(still.startX(1)).toBeCloseTo(30, 5)
    expect(still.animations[1]!.animation.startTime! - 5000).toBeCloseTo(
      RELEASE_SETTLE_DELAY_MS * (1 - (330 - 150) / 450),
      9,
    )
  })

  const percent = (transform: string) => parseFloat(transform.slice('translate3d('.length))
  const restedRelease = (
    velocity: number,
    stillMs: number | undefined,
    raw = 0.45,
    averageVelocity = velocity < 0 ? -5 : 5,
    cancelled = false,
    touchSampleMs?: number,
  ) => {
    vi.restoreAllMocks()
    const run = setup(120)
    run.controller.resolveInteractive!(velocity, raw, cancelled, {
      averageVelocity,
      averageAcceleration: 0,
      edgeFlick: false,
      ...(stillMs === undefined ? {} : { stillMs }),
      ...(touchSampleMs === undefined ? {} : { touchSampleMs }),
    })
    const frames = run.animations[1]!.frames.map(frame => String(frame.transform))
    return {
      from: run.startX(1),
      delay: run.animations[1]!.animation.startTime! - 5000,
      frames,
      // The trajectory's first sample is 1 ms in: its distance from the start is the spring's
      // starting speed.
      tangent: percent(frames[1]!) - percent(frames[0]!),
      phase: run.controller.interactionPhase,
    }
  }

  // The spring's first 1 ms step over the distance left to its endpoint (100% completes, 0%
  // cancels): the same for every release that starts with no speed, wherever it starts.
  const startingSpeed = (release: ReturnType<typeof restedRelease>, endpoint: number) =>
    release.tangent / (endpoint - release.from)

  it('lets a rest lower only the spring speed, continuously; the start follows the coasting scroller', () => {
    const ramp = NAVIGATION_RESTED_MIN_MS - NAVIGATION_TOUCH_SAMPLE_MS
    const step = 0.5
    for (const [velocity, cancelled] of [
      [900, false],
      [-900, false],
      [480, false],
      [900, true],
      [-400, true],
    ] as const) {
      const unrested = restedRelease(velocity, 0, 0.45, undefined, cancelled)
      // 0.5 ms of rest takes this much speed: the 1 ms tangent sample moves by at most that x 1 ms
      // (the spring is linear in its starting speed), in percent of 400 pt.
      const tangentBound = ((((Math.abs(velocity) * step) / ramp) * 0.001) / 400) * 100
      let previous = unrested
      for (let stillMs = step; stillMs <= 80; stillMs += step) {
        const next = restedRelease(velocity, stillMs, 0.45, undefined, cancelled)
        // Where and when the release starts do not depend on the rest at all.
        expect(next.from).toBe(unrested.from)
        expect(next.delay).toBe(unrested.delay)
        expect(Math.abs(next.tangent - previous.tangent)).toBeLessThanOrEqual(tangentBound + 1e-9)
        previous = next
      }
    }
    expect(restedRelease(900, NAVIGATION_TOUCH_SAMPLE_MS).tangent).toBe(
      restedRelease(900, 0).tangent,
    )
    expect(restedRelease(900, NAVIGATION_RESTED_MIN_MS).tangent).toBe(
      restedRelease(900, NAVIGATION_RESTED_MIN_MS + 30).tangent,
    )
  })

  it('starts a rested lift where the scroller coasts, from the recorded stop-30 and stop-50 lifts', () => {
    // iPhone 16e release records: a swipe at about 480 pt/s that stopped for 25 or 45 ms, then
    // lifted. With the finger on the drawn page (stop-50) and 18 pt ahead of it (stop-30), the
    // page then coasted 122 -> 130 -> 138 pt; a release that settled from the drawn pose on a
    // 42 ms clock dipped back 14-18 pt. The start now follows the 480 pt/s the scroller coasts at.
    const carry =
      (480 - RELEASE_SETTLE_SPEED_PX_PER_SECOND) /
      (RELEASE_CARRY_SPEED_PX_PER_SECOND - RELEASE_SETTLE_SPEED_PX_PER_SECOND)
    const stop50 = restedRelease(480, 45, 0.3)
    expect(stop50.delay).toBeCloseTo(RELEASE_SETTLE_DELAY_MS * (1 - carry), 9)
    expect(stop50.from).toBeCloseTo(30, 9)
    const stop30 = restedRelease(480, 25, 0.3 + 18 / 390)
    expect(stop30.delay).toBeCloseTo(RELEASE_SETTLE_DELAY_MS * (1 - carry), 9)
    expect(stop30.from).toBeCloseTo(30 + (480 * RELEASE_DELIVERY_S * carry * 100) / 400, 9)
    // The spring still starts with the speed the finger really had: little after 45 ms.
    expect(startingSpeed(stop50, 100)).toBeLessThan(startingSpeed(restedRelease(480, 0, 0.3), 100))
    expect(stop50.phase).toBe('completing')
  })

  it('measures the rest in the touch-sample interval the gesture measured, within limits', () => {
    const none = restedRelease(500, 200).tangent
    // 120 Hz (8.3 ms): the speed starts to go after 8.3 ms, where 60 Hz keeps it for 16.7 ms.
    expect(restedRelease(500, 12, 0.45, undefined, false, 8.3).tangent).toBeLessThan(
      restedRelease(500, 12).tangent,
    )
    // But none is gone sooner than 50 ms: at 30 ms some is left (three 8.3 ms samples would
    // have taken it all at 25 ms).
    expect(restedRelease(500, 30, 0.45, undefined, false, 8.3).tangent).toBeGreaterThan(none)
    // A slow 30 ms rate keeps some at 60 ms (zero at three samples, 90 ms); 60 Hz has none left.
    expect(restedRelease(500, 60, 0.45, undefined, false, 30).tangent).toBeGreaterThan(none)
    expect(restedRelease(500, 60).tangent).toBe(none)
    // Implausible intervals (under 4 ms, over 34 ms) fall back to the 60 Hz calibration.
    for (const odd of [2, 40, Number.NaN])
      expect(restedRelease(500, 30, 0.45, undefined, false, odd).tangent).toBe(
        restedRelease(500, 30).tangent,
      )
  })

  it('never starts the spring faster than the finger last moved', () => {
    const release = (movingSpeed?: number) => {
      vi.restoreAllMocks()
      const run = setup(120)
      run.controller.resolveInteractive!(2500, 0.45, false, {
        averageVelocity: 5,
        averageAcceleration: 0,
        edgeFlick: false,
        stillMs: 0,
        ...(movingSpeed === undefined ? {} : { movingSpeed }),
      })
      const frames = run.animations[1]!.frames.map(frame => String(frame.transform))
      return {
        delay: run.animations[1]!.animation.startTime! - 5000,
        tangent: percent(frames[1]!) - percent(frames[0]!),
      }
    }
    // A lift a point away after a rest moved at 129 pt/s: the spring starts at that speed, while
    // the start still follows the scroller coasting at the retained 2500 pt/s.
    expect(release(129).tangent).toBeLessThan(release().tangent)
    expect(release(129).delay).toBe(0)
    expect(release(2500).tangent).toBe(release().tangent)
  })

  it('takes an endless rest as no speed', () => {
    expect(restedRelease(900, Number.POSITIVE_INFINITY).tangent).toBe(
      restedRelease(900, 200).tangent,
    )
  })

  it('starts the spring of a rested lift at rest, whichever way it was moving, and still completes', () => {
    const still = startingSpeed(restedRelease(0, 0), 100)
    expect(startingSpeed(restedRelease(900, 60), 100)).toBeCloseTo(still, 9)
    expect(startingSpeed(restedRelease(-900, 60, 0.25), 0)).toBeCloseTo(
      startingSpeed(restedRelease(0, 0, 0.25, -5), 0),
      9,
    )
    expect(startingSpeed(restedRelease(900, 0), 100)).not.toBeCloseTo(still, 3)
    // The completion decision is the finger's, as before: a rested forward lift completes.
    expect(restedRelease(900, 60).phase).toBe('completing')
  })

  it('keeps the full speed when the lift reports no rest, and never animates a non-finite speed', () => {
    vi.restoreAllMocks()
    const run = setup(120)
    run.controller.completeInteractive!(900, 0.45)
    // No decision, no stillMs: a fully carrying release on the install clock.
    expect(run.animations[1]!.animation.startTime).toBe(5000)
    for (const velocity of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const odd = restedRelease(velocity, 0)
      expect(Number.isFinite(odd.from)).toBe(true)
      expect(Number.isFinite(odd.delay)).toBe(true)
      expect(odd.frames.every(frame => !frame.includes('NaN'))).toBe(true)
    }
  })

  it('blends between settling and carrying, with no cliff at a single speed', () => {
    const at = (velocity: number) => {
      vi.restoreAllMocks()
      const run = setup(120)
      run.controller.resolveInteractive!(velocity, 0.45, false, {
        averageVelocity: 5,
        averageAcceleration: 0,
        edgeFlick: false,
      })
      return { from: run.startX(1), delay: run.animations[1]!.animation.startTime! - 5000 }
    }
    // Halfway through the band (375 pt/s): half the delay, half the lead.
    const middle = at(375)
    expect(middle.delay).toBeCloseTo(RELEASE_SETTLE_DELAY_MS / 2, 5)
    expect(middle.from).toBeCloseTo(30 + (375 * 0.025 * 0.5 * 100) / 400, 5)
    // Neighbouring speeds start alike (the old rule moved 12.6 pt between 299 and 301 pt/s).
    expect(Math.abs(at(301).from - at(299).from)).toBeLessThan(0.1)
    expect(Math.abs(at(301).delay - at(299).delay)).toBeLessThan(0.5)
  })
})

it('ends all compositor tracks together at the edge without overshoot', () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
  vi.stubGlobal('document', { timeline: {} })
  const calls: Array<{ frames: Keyframe[]; options: KeyframeAnimationOptions }> = []
  const elements = Array.from({ length: 5 }, () => {
    const element = fakeElement()
    element.animate = vi.fn((frames: Keyframe[], options: KeyframeAnimationOptions) => {
      calls.push({ frames, options })
      return { cancel: vi.fn(), onfinish: null } as unknown as Animation
    }) as typeof element.animate
    return element
  })
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({
    direction: 'pop',
    width: 400,
    primary: elements[0]!,
    primaryTitle: elements[1],
    secondary: elements[2],
    secondaryTitle: elements[3],
    secondaryDim: elements[4],
  })
  controller.setProgress!(0.5)
  controller.completeInteractive!(4000, 0.5)
  const front = calls[0]!.frames.map(f =>
    parseFloat(String(f.transform).slice('translate3d('.length)),
  )
  const rear = calls[2]!.frames.map(f =>
    parseFloat(String(f.transform).slice('translate3d('.length)),
  )
  expect(Math.max(...front)).toBe(100)
  expect(Math.max(...rear)).toBe(0)
  for (const call of calls) {
    expect(call.options.easing).toBe('linear')
    expect(call.frames.map(f => f.offset)).toEqual(calls[0]!.frames.map(f => f.offset))
  }
  for (let i = 0; i < front.length; i++) expect(rear[i]).toBeCloseTo(0.3 * (front[i]! - 100), 10)
})

it('retargets a destination push from the presented release pose for body, title and dim', () => {
  vi.stubGlobal('document', {})
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), cancelAnimationFrame: vi.fn() })
  vi.stubGlobal('getComputedStyle', () => ({
    transform: 'matrix(1, 0, 0, 1, 7.072, 0)',
    opacity: '0.023',
  }))
  const element = () => {
    const el = fakeElement()
    el.animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }) as unknown as Animation)
    return el
  }
  const secondary = element(),
    secondaryTitle = element(),
    secondaryDim = element()
  const pop = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  const unbind = pop.bind!({
    direction: 'pop',
    primary: element(),
    secondary,
    secondaryTitle,
    secondaryDim,
    width: 402,
  })
  pop.completeInteractive!(1200, 0.9)
  pop.finishForPush!()
  unbind()
  const push = createAnimatedTransitionController({ finish: vi.fn(), cancel: vi.fn() })
  push.bind!({
    direction: 'push',
    primary: element(),
    secondary,
    secondaryTitle,
    secondaryDim,
    width: 402,
  })
  expect(secondary.style.transform).toBe('matrix(1, 0, 0, 1, 7.072, 0)')
  push.start!()
  for (const el of [secondary, secondaryTitle]) {
    expect(vi.mocked(el.animate).mock.lastCall?.[0]).toEqual([
      { transform: 'matrix(1, 0, 0, 1, 7.072, 0)' },
      { transform: 'translate3d(-30%, 0, 0)' },
    ])
  }
  expect(vi.mocked(secondaryDim.animate).mock.lastCall?.[0]).toEqual([
    { opacity: '0.023' },
    { opacity: 0.1 },
  ])
})

it('constructs automatic effects paused without queuing provisional playback', () => {
  vi.stubGlobal('document', { timeline: {} })
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
  const created: Array<{ currentTime: number | null; pauses: number }> = []
  vi.stubGlobal(
    'KeyframeEffect',
    class {
      constructor(..._args: unknown[]) {}
    },
  )
  vi.stubGlobal(
    'Animation',
    class {
      currentTime: number | null = null
      pauses = 0
      constructor(..._args: unknown[]) {
        created.push(this)
      }
      pause() {
        this.pauses++
      }
      cancel() {}
    },
  )
  const primary = fakeElement()
  primary.animate = vi.fn()
  const controller = createAnimatedTransitionController({ finish: vi.fn(), cancel: vi.fn() })
  controller.bind!({ direction: 'push', primary, width: 402 })
  controller.start!()
  expect(primary.animate).not.toHaveBeenCalled()
  expect(created).toHaveLength(1)
  expect(created[0]).toMatchObject({ currentTime: 0, pauses: 1 })
})

it.each(rapidRelease.cases)(
  'replays the unpainted rapid release at $at without skipping the page',
  sample => {
    vi.stubGlobal('document', {})
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    const primary = fakeElement(),
      finish = vi.fn()
    const animation = { cancel: vi.fn(), onfinish: null as (() => void) | null }
    primary.animate = vi.fn(() => animation as unknown as Animation)
    const controller = createAnimatedTransitionController(
      { finish, cancel: vi.fn() },
      { interactive: true, operation: 'pop' },
    )
    controller.bind!({ direction: 'pop', primary, width: sample.width })
    controller.start!()
    controller.resolveInteractive!(sample.velocity, sample.raw, false)
    const [frames, options] = vi.mocked(primary.animate).mock.calls[0] as [
      Keyframe[],
      KeyframeAnimationOptions,
    ]
    expect(frames[0]!.transform).toBe('translate3d(0%, 0, 0)')
    expect(frames.at(-1)!.transform).toBe('translate3d(100%, 0, 0)')
    // The duration must belong to the full visible distance, not the last few
    // percent of an input coordinate that never acquired a native effect.
    expect(Number(options.duration)).toBeGreaterThan((2 * 1000) / 60)
    expect(finish).not.toHaveBeenCalled()
    animation.onfinish!()
    expect(finish).toHaveBeenCalledOnce()
  },
)

it('installs the native release tracks before publishing the interaction phase to subscribers', () => {
  const callbacks: FrameRequestCallback[] = []
  vi.spyOn(performance, 'now').mockReturnValue(1000)
  vi.stubGlobal('document', { timeline: { currentTime: 1000 } })
  vi.stubGlobal('window', {
    ScrollTimeline: class {},
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      callbacks.push(callback)
      return callbacks.length
    },
    cancelAnimationFrame: vi.fn(),
  })
  const primary = fakeElement()
  const tracks: { options: KeyframeAnimationOptions; animation: Animation }[] = []
  primary.animate = vi.fn((_frames: Keyframe[], options: KeyframeAnimationOptions) => {
    const animation = { cancel: vi.fn(), onfinish: null, effect: {} } as unknown as Animation
    tracks.push({ options, animation })
    return animation
  }) as typeof primary.animate
  const published: { documentTracks: number; retired: boolean; seeded: boolean }[] = []
  const source = {
    ...scrubSourceFake(),
    scrollLeft: 240,
    clientWidth: 400,
    scrollWidth: 1200,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as HTMLElement
  const controller = createAnimatedTransitionController(
    {
      finish: vi.fn(),
      cancel: vi.fn(),
      changed() {
        const documentTracks = tracks.filter(track => !track.options.timeline)
        published.push({
          documentTracks: documentTracks.length,
          retired: source.getAttribute('data-satin-scrub-retired') === 'true',
          seeded: documentTracks.every(track => track.animation.startTime === 1000),
        })
      },
    },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({ direction: 'pop', primary, width: 400 })
  controller.scrubFromScroll!(source, 400, 0)
  controller.completeInteractive!(2000, 0.4)
  expect(controller.interactionPhase).toBe('completing')
  callbacks.shift()!(1000)
  expect(published).toEqual([{ documentTracks: 1, retired: true, seeded: true }])
  controller.finish()
})

it('releases a busy scrub whose source never moved instead of waiting for native deceleration', () => {
  // Owner phone 2026-09-24 (preview-Wm3D3JmI): contacts bound to another
  // scroll view left the source at its origin with adjustment 40 of 440.
  // No momentum can end and no endpoint plateau can be reached from there.
  const frames: FrameRequestCallback[] = []
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('document', {})
  vi.stubGlobal('window', {
    ScrollTimeline: class {},
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    },
    cancelAnimationFrame: vi.fn(),
  })
  const primary = fakeElement()
  const calls: Keyframe[][] = []
  primary.animate = vi.fn((keyframes: Keyframe[]) => {
    calls.push(keyframes)
    return { cancel: vi.fn(), onfinish: null } as unknown as Animation
  }) as typeof primary.animate
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({ direction: 'pop', primary, width: 440 })
  const listeners = new Map<string, () => void>()
  const source = {
    ...scrubSourceFake(),
    scrollLeft: 880,
    clientWidth: 440,
    scrollWidth: 2200,
    addEventListener: (event: string, listener: () => void) => {
      listeners.set(event, listener)
    },
    removeEventListener: (event: string) => {
      listeners.delete(event)
    },
  } as unknown as HTMLElement
  controller.scrubFromScroll!(source, 880, 40)
  controller.resolveInteractive!(4358.8, 0.539, false, {
    averageVelocity: 8.3,
    averageAcceleration: 15,
    edgeFlick: true,
  })
  now = 120 // A busy main thread: well past the prompt-transfer window.
  frames.shift()!(now)
  expect(calls).toHaveLength(2)
  expect(calls[1]![0]!.transform).toBe(`translate3d(${(40 / 440) * 100}%, 0, 0)`)
  expect(calls[1]!.at(-1)!.transform).toBe('translate3d(100%, 0, 0)')
  // Release observers are gone; idle offset ownership remains until the next native scrub.
  expect(listeners.size).toBe(1)
  releaseNativeScrubClamp(source)
  expect(listeners.size).toBe(0)
})

it('keeps a retired source unavailable until its momentum reset commits, including superseded releases', () => {
  const frames: FrameRequestCallback[] = []
  let now = 500
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('window', {
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frames.push(cb)
      return frames.length
    },
    cancelAnimationFrame: (id: number) => {
      frames[id - 1] = () => {}
    },
  })
  const source = {
    ...scrubSourceFake(),
    scrollLeft: 700,
    clientWidth: 400,
  } as unknown as HTMLElement
  expect(nativeScrubSourceLiveAt(source, now)).toBe(true)
  const first = retireNativeScrubSource(source, 800)
  expectRetired(source, true)
  expect(source.scrollLeft).toBe(800)
  // A contact before re-arm commits is conservatively driven from touch input.
  expect(nativeScrubSourceLiveAt(source, now)).toBe(false)
  const second = retireNativeScrubSource(source, 800)
  expect(rearmNativeScrubSource(source, first)).toBe(false)
  expectRetired(source, true)
  now = 508
  frames.splice(0).forEach(frame => frame(now))
  expect(source.style.overflowX).toBe('hidden')
  expect(nativeScrubSourceLiveAt(source, now)).toBe(false)
  expect(rearmNativeScrubSource(source, second)).toBe(false)
  now = 524
  frames.splice(0).forEach(frame => frame(now))
  expectRetired(source, false)
  expect(rearmNativeScrubSource(source, second)).toBe(false)
  // The re-arm reaches the scrolling tree with the next rendering update.
  expect(nativeScrubSourceLiveAt(source, now + 1)).toBe(false)
  expect(nativeScrubSourceLiveAt(source, now + NATIVE_SCRUB_REARM_COMMIT_MS)).toBe(true)
})

it('clamps a retired source without changing content touch-action, then removes the clamp', () => {
  const source = { ...scrubSourceFake(), scrollLeft: 800 } as unknown as HTMLElement
  const token = retireNativeScrubSource(source, 800)
  const clamp = vi.mocked(source.addEventListener).mock.calls.at(-1)![1] as () => void
  source.scrollLeft = 720
  clamp()
  expect(source.scrollLeft).toBe(800)
  expect(source.style.touchAction).toBe('auto')
  rearmNativeScrubSource(source, token)
  source.scrollLeft = 720
  clamp()
  expect(source.scrollLeft).toBe(800)
  releaseNativeScrubClamp(source)
  expect(source.removeEventListener).toHaveBeenCalledWith('scroll', clamp)
})

it('keeps an idle clamp centred after source geometry changes', () => {
  const source = {
    ...scrubSourceFake(),
    scrollLeft: 800,
    clientWidth: 400,
  } as unknown as HTMLElement
  const token = retireNativeScrubSource(source, 800)
  rearmNativeScrubSource(source, token)
  const clamp = vi.mocked(source.addEventListener).mock.calls.at(-1)![1] as () => void
  Object.defineProperty(source, 'clientWidth', { value: 600 })
  source.scrollLeft = 790
  clamp()
  expect(source.scrollLeft).toBe(1200)
  releaseNativeScrubClamp(source)
})

it('hands the painted rear pose to a second pop without keeping a moving ancestor', () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
  vi.stubGlobal('getComputedStyle', () => ({ transform: 'matrix(1,0,0,1,-32,0)' }))
  vi.stubGlobal(
    'DOMMatrixReadOnly',
    class {
      m41 = -32
    },
  )
  const rear = fakeElement()
  const front = fakeElement()
  const first = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  const release = first.bind!({ direction: 'pop', primary: front, secondary: rear, width: 400 })
  first.setProgress!(0.6)
  const inherited = first.yieldForPop!()!
  const child = fakeElement()
  const second = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  second.setProgress!(inherited)
  second.bind!({ direction: 'pop', primary: child, width: 400 })
  expect(child.style.transform).toBe('translate3d(-8%, 0, 0)')
  expect(rear.style.transform).toBe('')
  first.finish()
  release()
  expect(child.style.transform).toBe('translate3d(-8%, 0, 0)')
  expect(rear.style.transform).toBe('')
  second.setProgress!(inherited + 0.1)
  expect(parseFloat(child.style.transform.slice('translate3d('.length))).toBeCloseTo(2)
})

it('writes the instant endpoint underneath the scroll effect before retiring it', () => {
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    ScrollTimeline: class {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: vi.fn(),
  })
  const front = fakeElement()
  let revealedPose: string | undefined
  front.animate = (() => ({
    cancel() {
      revealedPose = front.style.transform
    },
    effect: {},
    onfinish: null,
  })) as unknown as typeof front.animate
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({ direction: 'pop', primary: front, width: 400 })
  const source = {
    ...scrubSourceFake(),
    scrollWidth: 2000,
    clientWidth: 400,
    scrollLeft: 800,
  } as unknown as HTMLElement
  controller.scrubFromScroll!(source, 800, 0)
  controller.completeInteractive!(0, 1)
  expect(revealedPose).toBe('translate3d(100%, 0, 0)')
  expect(front.style.transform).toBe('translate3d(100%, 0, 0)')
})

it('regrabs a cancelling page at its current visible position', () => {
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: vi.fn(),
  })
  vi.stubGlobal('document', { timeline: { currentTime: 0 } })
  const front = fakeElement()
  front.animate = (() => ({
    cancel() {},
    effect: {},
    onfinish: null,
  })) as unknown as typeof front.animate
  const controller = createAnimatedTransitionController(
    { finish: vi.fn(), cancel: vi.fn() },
    { interactive: true, operation: 'pop' },
  )
  controller.bind!({ direction: 'pop', primary: front, width: 400 })
  controller.setProgress!(0.4)
  controller.cancelInteractive!(0, 0.4)
  vi.stubGlobal('getComputedStyle', () => ({ transform: 'matrix(1,0,0,1,48,0)' }))
  vi.stubGlobal(
    'DOMMatrixReadOnly',
    class {
      m41 = 48
    },
  )
  controller.resumeInteractive!()
  expect(front.style.transform).toBe('translate3d(12%, 0, 0)')
  controller.setProgress!(0.22)
  expect(front.style.transform).toBe('translate3d(22%, 0, 0)')
})
