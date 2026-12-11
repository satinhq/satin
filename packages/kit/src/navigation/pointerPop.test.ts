// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { createPointerPopHandlers, type PointerPopContext } from './pointerPop.ts'
import { createScreenRegistry, defineScreen } from './registry.ts'
import { createNavigator } from './store.ts'
import type { TransitionController, TransitionControllerFactory } from './types.ts'

function EmptyScreen() {
  return null
}

function setup() {
  const factory: TransitionControllerFactory = (completion, transition) => {
    let completed = false
    const controller: TransitionController = {
      progress: 0,
      // An automatic push settles at once, so the back swipe has a page to pop.
      start() {
        if (!transition.interactive) controller.finish()
      },
      setProgress() {},
      completeInteractive() {},
      cancelInteractive() {},
      finish() {
        if (completed) return
        completed = true
        completion.finish()
      },
      cancel() {
        if (completed) return
        completed = true
        completion.cancel()
      },
    }
    return controller
  }
  const navigator = createNavigator({
    registry: createScreenRegistry(
      defineScreen('root', { component: EmptyScreen }),
      defineScreen('detail', { component: EmptyScreen }),
    ),
    initial: { id: 'root' },
    transitionControllerFactory: factory,
  })
  navigator.push('detail')
  const loop = { dispose: vi.fn(), record: vi.fn(), resolve: vi.fn() }
  const context: PointerPopContext = {
    navigator: navigator as PointerPopContext['navigator'],
    tabActive: true,
    nativeNavigation: false,
    split: false,
    horizontal: 'compact',
    appliedHorizontal: 'compact',
    onInteractivePopDiagnostic: undefined,
    startScrubFrameLoop: vi.fn(() => {
      context.scrubFrameLoopRef.current = loop as never
      return loop as never
    }),
    hostGeometryRef: { current: { left: 0, top: 0, width: 400 } },
    earlyTouchArbitrationRef: { current: undefined },
    scrubFrameLoopRef: { current: undefined },
    scrubDiagnosticStateRef: { current: undefined },
    gestureRef: { current: undefined },
    interactiveControllerRef: { current: undefined },
  }
  return { handlers: createPointerPopHandlers(context), loop }
}

function pointer(x: number, timeStamp: number) {
  const target = document.createElement('div')
  return {
    pointerId: 7,
    pointerType: 'pen',
    isPrimary: true,
    clientX: x,
    clientY: 300,
    timeStamp,
    target,
    currentTarget: Object.assign(target, {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
      hasPointerCapture: () => false,
    }),
    preventDefault: vi.fn(),
  } as unknown as ReactPointerEvent<HTMLDivElement>
}

it('pushes a pen back swipe only with the speed a pen that rested before lifting still has', () => {
  const resolvedSpeed = (liftAt: number, liftX: number) => {
    const { handlers, loop } = setup()
    handlers.onPointerDown(pointer(5, 1000))
    for (let step = 1; step <= 6; step++) handlers.onPointerMove(pointer(5 + step * 20, 1000 + step * 8))
    handlers.onPointerUp(pointer(liftX, liftAt))
    expect(loop.resolve).toHaveBeenCalledOnce()
    return loop.resolve.mock.calls[0]![2] as number
  }
  // Still for 300 ms, then lifted where it rested: none of the earlier speed is left (the
  // recognizer's two-segment blend still reported 80% of it).
  expect(resolvedSpeed(1348, 125)).toBe(0)
  // Lifted while moving: the pen's speed.
  expect(resolvedSpeed(1056, 145)).toBeGreaterThan(1000)
})
