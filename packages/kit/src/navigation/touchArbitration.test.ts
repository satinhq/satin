// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createScreenRegistry, defineScreen } from './registry.ts'
import { createNavigator, navigatorTransitionRuntime } from './store.ts'
import { bindTouchArbitration, type TouchArbitrationContext } from './touchArbitration.ts'
import type { InteractiveTransitionController } from './interactivePopTypes.ts'
import type { TransitionController, TransitionControllerFactory } from './types.ts'

const preparation = vi.hoisted(() => vi.fn())
vi.mock('../motionProbe.ts', () => ({
  recordMotionPreparation: (make: () => unknown) =>
    preparation(typeof make === 'function' ? make() : make),
}))

// Owner traces (Oct 4): 4 of 20 back swipes begun 383-500 ms after opening a note were refused
// while the top route's glass source prepared (source-pending / contact-before-source-ready),
// one was accepted during the push and then ignored at recognition, and one (g34) was recognized
// but its page never moved. Acceptance no longer depends on glass source preparation.

function EmptyScreen() {
  return null
}

const registry = createScreenRegistry(
  defineScreen('root', { component: EmptyScreen }),
  defineScreen('detail', { component: EmptyScreen }),
)

type Controlled = TransitionController & {
  interactive: boolean
  resolved?: unknown[]
  attached?: [number, number]
}

function setup({
  settlePush,
  source,
  native = true,
}: {
  settlePush: boolean
  source?: HTMLDivElement
  native?: boolean
}) {
  const controllers: Controlled[] = []
  const factory: TransitionControllerFactory = (completion, context) => {
    let completed = false
    let progress = 0
    const controller: Controlled = {
      interactive: context.interactive,
      get progress() {
        return progress
      },
      start() {},
      setProgress(next) {
        progress = next
      },
      resolveInteractive(...args) {
        controller.resolved = args
      },
      completeInteractive() {
        controller.finish()
      },
      cancelInteractive() {
        controller.cancel()
      },
      finishForPush() {
        controller.finish()
      },
      scrubFromScroll(_source, origin, adjustment) {
        controller.attached = [origin, adjustment]
      },
      // An automatic push in flight presents its page at 60% of the width.
      presentedPose: context.interactive ? undefined : () => 0.6,
      finish() {
        if (completed) return
        completed = true
        progress = 1
        completion.finish()
      },
      cancel() {
        if (completed) return
        completed = true
        progress = 0
        completion.cancel()
      },
    }
    controllers.push(controller)
    return controller
  }
  const navigator = createNavigator({
    registry,
    initial: { id: 'root' },
    transitionControllerFactory: factory,
  })
  navigator.push('detail')
  if (settlePush) controllers[0]!.finish()
  const host = document.createElement('div')
  document.body.append(host)
  const context: TouchArbitrationContext = {
    navigator,
    nativeNavigation: native,
    automaticPushActive: !settlePush,
    split: false,
    horizontal: 'compact',
    appliedHorizontal: 'compact',
    onInteractivePopDiagnostic: undefined,
    startScrubFrameLoop: vi.fn(() => {
      const loop = { dispose: vi.fn(), resolve: vi.fn(), update: vi.fn(), record: vi.fn() }
      context.scrubFrameLoopRef.current = loop as never
      return loop
    }) as unknown as TouchArbitrationContext['startScrubFrameLoop'],
    hostGeometryRef: { current: { left: 0, top: 0, width: 400 } },
    earlyTouchArbitrationRef: { current: undefined },
    earlyTouchControllerRef: { current: undefined },
    scrubFrameLoopRef: { current: undefined },
    scrubDiagnosticStateRef: { current: undefined },
    gestureRef: { current: undefined },
    interactiveControllerRef: { current: undefined },
    nativeSourceRef: { current: source ?? null },
  }
  const binding = bindTouchArbitration(host, context)
  const unbind = () => binding.dispose()
  return { navigator, controllers, host, context, unbind }
}

function touch(host: HTMLElement, type: string, x: number, timeStamp: number) {
  const point = { identifier: 1, clientX: x, clientY: 300 }
  const list = Object.assign([point], { item: (index: number) => [point][index] ?? null })
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    timeStamp: { value: timeStamp },
    touches: { value: type === 'touchend' ? Object.assign([], { item: () => null }) : list },
    changedTouches: { value: list },
  })
  host.dispatchEvent(event)
}

function swipe(host: HTMLElement, from: number, to: number, startAt: number) {
  touch(host, 'touchstart', from, startAt)
  for (let step = 1; step <= 6; step++)
    touch(host, 'touchmove', from + ((to - from) * step) / 6, startAt + step * 8)
  touch(host, 'touchend', to, startAt + 56)
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('accepts a back swipe the moment the push settles, with no glass-source gate', () => {
  const { navigator, controllers, host, unbind } = setup({ settlePush: true })
  swipe(host, 5, 200, 1000)
  const pop = controllers.find(controller => controller.interactive)
  expect(pop).toBeDefined()
  expect(navigator.getState().entries.at(-1)?.transition.phase).toBe('exiting')
  // Released with the lift's own event time.
  expect(pop!.resolved?.[4]).toBe(1056)
  unbind()
})

it('never accepts a contact begun during a push and then ignores it at recognition', () => {
  const { navigator, controllers, host, context, unbind } = setup({ settlePush: false })
  touch(host, 'touchstart', 5, 1000)
  // The push settles before the finger crosses the intent distance (owner g41, g34).
  controllers[0]!.finish()
  for (let step = 1; step <= 6; step++) touch(host, 'touchmove', 5 + step * 30, 1000 + step * 8)
  const pop = controllers.find(controller => controller.interactive)
  expect(pop).toBeDefined()
  expect(context.earlyTouchControllerRef.current).toBe(pop as InteractiveTransitionController)
  // The page follows the finger from the recognition frame (no frozen page).
  expect(pop!.progress).toBeGreaterThan(0)
  touch(host, 'touchend', 185, 1056)
  expect(pop!.resolved?.[4]).toBe(1056)
  expect(navigator.getState().entries).toHaveLength(2)
  unbind()
})

it('a swipe during a playing push turns the page around at its presented pose (native)', () => {
  const { navigator, controllers, host, unbind } = setup({ settlePush: false })
  expect(navigator[navigatorTransitionRuntime].descriptors()).toHaveLength(1)
  touch(host, 'touchstart', 5, 1000)
  for (let step = 1; step <= 3; step++) touch(host, 'touchmove', 5 + step * 12, 1000 + step * 8)
  const pop = controllers.find(controller => controller.interactive)
  expect(pop).toBeDefined()
  // Neither the push's end (0) nor the finger's own progress (~0.02): the in-flight pose.
  expect(pop!.progress).toBeCloseTo(0.6, 6)
  expect(navigator.getState().entries.at(-1)?.transition.phase).toBe('exiting')
  touch(host, 'touchend', 41, 1032)
  unbind()
})

it('a second swipe during the last pop completion has no pop target (owner 101), not a busy transition', () => {
  const { controllers, host, unbind } = setup({ settlePush: true })
  // First swipe pops to the root; its release is still completing when the second contact lands.
  touch(host, 'touchstart', 5, 1000)
  for (let step = 1; step <= 6; step++) touch(host, 'touchmove', 5 + step * 30, 1000 + step * 8)
  touch(host, 'touchend', 185, 1056)
  const first = controllers.find(controller => controller.interactive)!
  Object.defineProperty(first, 'interactionPhase', { value: 'completing' })
  touch(host, 'touchstart', 21, 1100)
  for (let step = 1; step <= 6; step++) touch(host, 'touchmove', 21 + step * 30, 1100 + step * 8)
  expect(controllers.filter(controller => controller.interactive)).toHaveLength(1)
  expect(preparation).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: 'navigation-gesture-gate',
      accepted: false,
      reason: 'no-pop-target',
    }),
  )
  unbind()
})

it('a contact held through a settling push stays on touch input, never on the trailing scroller', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const source = document.createElement('div')
  Object.defineProperty(source, 'clientWidth', { value: 400 })
  source.scrollLeft = 800
  const { controllers, host, context, unbind } = setup({ settlePush: false, source })
  touch(host, 'touchstart', 5, 1000)
  controllers[0]!.finish()
  for (let step = 1; step <= 4; step++) touch(host, 'touchmove', 5 + step * 30, 1000 + step * 8)
  const pop = controllers.find(controller => controller.interactive)!
  // Seeded at the finger's progress before React commits the pop's binding.
  expect(pop.progress).toBeGreaterThan(0)
  expect(context.startScrubFrameLoop).toHaveBeenCalledOnce()
  // The scroller catches up and then trails the finger; the page never attaches to it.
  for (const scrollLeft of [790, 720, 690, 690]) {
    source.scrollLeft = scrollLeft
    touch(host, 'touchmove', 125 + (800 - scrollLeft) / 4, 1040 + (800 - scrollLeft) / 4)
    while (frames.length) frames.shift()!(0)
  }
  expect(pop.attached).toBeUndefined()
  const loop = context.scrubFrameLoopRef.current as unknown as { dispose: ReturnType<typeof vi.fn> }
  touch(host, 'touchend', 150, 1100)
  // Released from touch input: the loop stops painting and the scroller is recentred.
  expect(loop.dispose).toHaveBeenCalledOnce()
  expect(context.scrubFrameLoopRef.current).toBeUndefined()
  expect(pop.resolved).toBeDefined()
  expect(source.scrollLeft).toBe(800)
  unbind()
})

it('tells the release how long the finger was still before it lifted', () => {
  const { controllers, host, unbind } = setup({ settlePush: true })
  touch(host, 'touchstart', 5, 1000)
  for (let step = 1; step <= 6; step++) touch(host, 'touchmove', 5 + step * 20, 1000 + step * 8)
  // Still for 300 ms, then lifted where it rested.
  touch(host, 'touchend', 125, 1348)
  const held = controllers.find(controller => controller.interactive)!
  expect((held.resolved?.[3] as { stillMs?: number }).stillMs).toBe(300)
  unbind()

  // A lift that carries on at the finger's speed ends any rest: the finger was not still.
  const moving = setup({ settlePush: true })
  touch(moving.host, 'touchstart', 5, 2000)
  for (let step = 1; step <= 6; step++)
    touch(moving.host, 'touchmove', 5 + step * 20, 2000 + step * 8)
  touch(moving.host, 'touchend', 145, 2056)
  const lifted = moving.controllers.find(controller => controller.interactive)!
  expect((lifted.resolved?.[3] as { stillMs?: number }).stillMs).toBe(0)
  moving.unbind()

  // A lift landing 15 pt away moved within its last sample (WebKit sent nothing during the rest):
  // it is movement, at that speed.
  const slow = setup({ settlePush: true })
  touch(slow.host, 'touchstart', 5, 2500)
  for (let step = 1; step <= 6; step++)
    touch(slow.host, 'touchmove', 5 + step * 20, 2500 + step * 8)
  touch(slow.host, 'touchend', 140, 2848)
  const crept = slow.controllers.find(controller => controller.interactive)!
  expect((crept.resolved?.[3] as { stillMs?: number }).stillMs).toBe(0)
  expect((crept.resolved?.[3] as { movingSpeed?: number }).movingSpeed).toBeCloseTo(15 / 0.008, 0)
  slow.unbind()

  // A lift a point away after a rest: 0.99 and 1 pt read alike, and the speed the release may
  // use is what that point carried, under the settle speed, not the 2500 pt/s before the rest.
  const liftAfterRest = (shift: number) => {
    const shifted = setup({ settlePush: true })
    touch(shifted.host, 'touchstart', 5, 3000)
    for (let step = 1; step <= 6; step++)
      touch(shifted.host, 'touchmove', 5 + step * 20, 3000 + step * 8)
    touch(shifted.host, 'touchend', 125 + shift, 3348)
    const rested = shifted.controllers.find(controller => controller.interactive)!
    shifted.unbind()
    return rested.resolved?.[3] as { stillMs: number; movingSpeed: number }
  }
  expect(liftAfterRest(0).stillMs).toBe(300)
  expect(Math.abs(liftAfterRest(1).stillMs - liftAfterRest(0.99).stillMs)).toBeLessThan(5)
  expect(Math.abs(liftAfterRest(1).movingSpeed - liftAfterRest(0.99).movingSpeed)).toBeLessThan(2)
  expect(liftAfterRest(1).movingSpeed).toBeLessThan(150)

  // Sub-point jitter during a rest barely shortens it either.
  const jittered = setup({ settlePush: true })
  touch(jittered.host, 'touchstart', 5, 4000)
  for (let step = 1; step <= 6; step++)
    touch(jittered.host, 'touchmove', 5 + step * 20, 4000 + step * 8)
  for (let step = 1; step <= 5; step++)
    touch(jittered.host, 'touchmove', 125 + (step % 2) * 0.3, 4048 + step * 50)
  touch(jittered.host, 'touchend', 125, 4348)
  const jitter = jittered.controllers.find(controller => controller.interactive)!
  // The jitter shortens the rest a little (each 0.3 pt is measured against the settle speed the
  // relaxed reference keeps), never below the 50 ms after which no speed is left.
  expect((jitter.resolved?.[3] as { stillMs?: number }).stillMs).toBeGreaterThan(50)
  // Its touchmoves measured the sample interval (8 ms here).
  expect((jitter.resolved?.[3] as { touchSampleMs?: number }).touchSampleMs).toBe(8)
  jittered.unbind()

  // A finger that pauses and resumes slower than before is moving again at once: WebKit sent
  // nothing during the pause, so the first move is measured over one sample, against a reference
  // that relaxed with the pause.
  const resumed = setup({ settlePush: true })
  touch(resumed.host, 'touchstart', 5, 5000)
  for (let step = 1; step <= 6; step++)
    touch(resumed.host, 'touchmove', 5 + step * 20, 5000 + step * 8)
  for (let step = 1; step <= 3; step++)
    touch(resumed.host, 'touchmove', 125 + step * 10, 5248 + (step - 1) * 8)
  touch(resumed.host, 'touchend', 155, 5268)
  const resume = resumed.controllers.find(controller => controller.interactive)!
  expect((resume.resolved?.[3] as { stillMs?: number }).stillMs).toBeLessThan(8)
  resumed.unbind()

  // A single fast move after a pause, then the lift: no rest left either.
  const flicked = setup({ settlePush: true })
  touch(flicked.host, 'touchstart', 5, 6000)
  for (let step = 1; step <= 6; step++)
    touch(flicked.host, 'touchmove', 5 + step * 20, 6000 + step * 8)
  touch(flicked.host, 'touchmove', 145, 6248)
  touch(flicked.host, 'touchend', 145, 6250)
  const flick = flicked.controllers.find(controller => controller.interactive)!
  expect((flick.resolved?.[3] as { stillMs?: number }).stillMs).toBeLessThanOrEqual(2)
  flicked.unbind()

  // An out-of-order event time never moves the sample clock backwards.
  const late = setup({ settlePush: true })
  touch(late.host, 'touchstart', 5, 7000)
  for (let step = 1; step <= 6; step++)
    touch(late.host, 'touchmove', 5 + step * 20, 7000 + step * 8)
  touch(late.host, 'touchmove', 126, 7040)
  touch(late.host, 'touchend', 126, 7348)
  const lateLift = late.controllers.find(controller => controller.interactive)!
  expect((lateLift.resolved?.[3] as { stillMs?: number }).stillMs).toBeGreaterThan(250)
  late.unbind()
})

it('pushes a touch-driven release only with the speed a rested finger still had', () => {
  // Without native navigation the frame loop resolves the release; the completion is decided from
  // the finger's own speed, and the loop is handed the speed the page is pushed with.
  const resolvedSpeed = (liftAt: number, liftX: number) => {
    const { host, context, unbind } = setup({ settlePush: true, native: false })
    touch(host, 'touchstart', 5, 1000)
    for (let step = 1; step <= 6; step++) touch(host, 'touchmove', 5 + step * 20, 1000 + step * 8)
    touch(host, 'touchend', liftX, liftAt)
    const loop = vi.mocked(context.startScrubFrameLoop).mock.results[0]!.value as {
      resolve: ReturnType<typeof vi.fn>
    }
    unbind()
    return loop.resolve.mock.calls[0]![2] as number
  }
  // Still for 300 ms, then lifted where it rested: no speed left.
  expect(resolvedSpeed(1348, 125)).toBe(0)
  // Lifted while moving: the finger's speed.
  expect(resolvedSpeed(1056, 145)).toBeGreaterThan(1000)
})

