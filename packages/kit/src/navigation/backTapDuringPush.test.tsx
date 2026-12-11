// @vitest-environment happy-dom
import { PushHighlightContext } from '../press/pushHighlight.ts'
import { Pressable } from '../press/Pressable.tsx'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { frameworkStyleDeclarations } from '../../test/domStyles.ts'
import { NavigatorHost } from './NavigatorHost.tsx'
import { createNavigator } from './store.ts'
import { createScreenRegistry, defineScreen } from './registry.ts'
import type { TransitionController } from './types.ts'

// The real navigation chrome and its Pressable back control, in a split layout (an iPad or an
// unfolded iPhone Duo), tapped with a finger while the push that shows it is still moving.

const layout = vi.hoisted(() => ({ horizontal: 'regular' as 'regular' | 'compact' }))
vi.mock('../root/runtimeContext.ts', () => ({
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: layout.horizontal, vertical: 'regular' },
    metrics: { layoutViewport: { width: 951 }, screen: { width: 951, height: 669 } },
  }),
}))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: React.ReactNode }) => children,
}))

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.head.replaceChildren()
  vi.restoreAllMocks()
})

/** The stylesheet's selectors that turn a back button's input off (`pointer-events: none`). */
function inputOffSelectors() {
  const selectors: string[] = []
  for (const [, selector, body] of frameworkStyleDeclarations().matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (/pointer-events:\s*none/.test(body!) && selector!.includes('navigation-back-button'))
      for (const part of selector!.replace(/\/\*[\s\S]*?\*\//g, '').split(/,(?![^(]*\))/))
        selectors.push(part.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim())
  return selectors
}

function tap(target: HTMLElement) {
  const bounds = new DOMRect(10, 8, 44, 44)
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(bounds)
  for (const name of ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture'])
    Object.defineProperty(target, name, { configurable: true, value: () => false })
  for (const type of ['pointerdown', 'pointerup']) {
    const event = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 3,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: 32,
      clientY: 30,
    })
    act(() => void target.dispatchEvent(event))
  }
}

it.each(['regular', 'compact'] as const)(
  'a finger tap on the %s back button during a push pops exactly that screen',
  horizontal => {
    layout.horizontal = horizontal
    const controllers: { operation: string; controller: TransitionController }[] = []
    const registry = createScreenRegistry(
      defineScreen('mailboxes', { component: () => <span>Mailboxes</span> }),
      defineScreen('mailbox', {
        component: () => <span>Inbox</span>,
        navigation: { title: 'Inbox', display: 'inline' },
      }),
      defineScreen('message', {
        component: () => <span>Message</span>,
        navigation: { title: '', display: 'inline' },
      }),
    )
    const navigator = createNavigator({
      registry,
      initial: { id: 'mailboxes' },
      transitionControllerFactory: (completion, context) => {
        const controller = { progress: 0, finish: completion.finish, cancel: completion.cancel }
        controllers.push({ operation: context.operation, controller })
        return controller
      },
    })
    navigator.push('mailbox')
    controllers.at(-1)!.controller.finish()
    act(() => root.render(<NavigatorHost adaptive navigator={navigator} />))
    // The push that brings in the message's back button is still moving.
    act(() => void navigator.push('message'))
    const host = container.querySelector<HTMLElement>('[data-satin-navigator-host]')!
    expect(host.dataset.satinTransitionActive).toBe('true')
    const back = [
      ...container.querySelectorAll<HTMLElement>('[data-satin-navigation-back-button]'),
    ].find(button => button.dataset.satinNavigationBackVisible === 'true')
    expect(back).toBeDefined()
    // Nothing in the stylesheet turns its input off while it shows.
    expect(inputOffSelectors().some(selector => back!.matches(selector))).toBe(false)

    tap(back!)
    expect(controllers.filter(({ operation }) => operation === 'pop')).toHaveLength(1)
    const showing = navigator
      .getState()
      .entries.filter(entry => entry.transition.phase !== 'exiting')
      .map(entry => entry.screenId)
    expect(showing).toEqual(['mailboxes', 'mailbox'])
  },
)

it('releases the selected row when Back reverses its push before coverage commits', async () => {
  layout.horizontal = 'compact'
  const controllers: TransitionController[] = []
  const registry = createScreenRegistry(
    defineScreen('inbox', {
      component: () => (
        <PushHighlightContext value>
          <Pressable feedback="row" onPress={(): boolean => navigator.push('message')}>
            Open
          </Pressable>
        </PushHighlightContext>
      ),
      navigation: { title: 'Inbox', display: 'inline' },
    }),
    defineScreen('message', {
      component: () => <span>Message</span>,
      navigation: { title: 'Message', display: 'inline' },
    }),
  )
  const navigator = createNavigator({
    registry,
    initial: { id: 'inbox' },
    transitionControllerFactory: completion => {
      const controller = { progress: 0, finish: completion.finish, cancel: completion.cancel }
      controllers.push(controller)
      return controller
    },
  })
  act(() => root.render(<NavigatorHost navigator={navigator} />))
  const row = container.querySelector<HTMLElement>('[data-satin-row-feedback]')!
  const bounds = new DOMRect(10, 8, 320, 44)
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(bounds)
  const press = (type: string) =>
    act(() => {
      const event = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerdown' ? 1 : 0,
        clientX: 32,
        clientY: 30,
      })
      Object.defineProperty(event, 'timeStamp', { value: performance.now() })
      row.dispatchEvent(event)
    })
  vi.useFakeTimers({
    now: 1000,
    toFake: [
      'performance',
      'setTimeout',
      'clearTimeout',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ],
  })
  try {
    vi.advanceTimersByTime(1)
    press('pointerdown')
    act(() => void vi.advanceTimersByTime(300))
    expect(row.dataset.satinRowFeedback).toBe('pressed')
    press('pointerup')
    act(() => void vi.advanceTimersByTime(0))
    expect(row.dataset.satinRowFeedback).toBe('selected')
    const back = container.querySelector<HTMLElement>(
      '[data-satin-navigation-back-visible="true"][data-satin-navigation-back-button]',
    )!
    tap(back)
    await act(async () => {})
    expect(navigator.getState().entries.at(-1)?.transition.phase).toBe('exiting')
    act(() => controllers.at(-1)!.finish())
    await act(async () => {})
    expect(row.dataset.satinRowFeedback).toBe('deselecting')
  } finally {
    vi.useRealTimers()
  }
})
