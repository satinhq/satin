// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { frameworkStyleDeclarations } from '../../test/domStyles.ts'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { FallbackBarContact } from '../glass/fallback/barContact.ts'
import { NavigatorHost } from './NavigatorHost.tsx'
import { createNavigator } from './store.ts'
import { createScreenRegistry, defineScreen } from './registry.ts'
import type { TransitionController } from './types.ts'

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

afterEach(() => {
  document.head.replaceChildren()
  document.body.replaceChildren()
})

function setup() {
  const controllers: TransitionController[] = []
  const registry = createScreenRegistry(
    defineScreen('mailboxes', {
      component: () => <span>Mailboxes</span>,
      navigation: { title: 'Mail', display: 'inline' },
    }),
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
    transitionControllerFactory: completion => {
      const controller = { progress: 0, finish: completion.finish, cancel: completion.cancel }
      controllers.push(controller)
      return controller
    },
  })
  navigator.push('mailbox')
  controllers.at(-1)!.finish()
  return { navigator, controllers }
}

/** The stylesheet's selectors that turn a back button's input off (`pointer-events: none`). */
function inputOffSelectors() {
  const selectors: string[] = []
  for (const [, selector, body] of frameworkStyleDeclarations().matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (/pointer-events:\s*none/.test(body!) && selector!.includes('navigation-back-button'))
      for (const part of selector!.replace(/\/\*[\s\S]*?\*\//g, '').split(/,(?![^(]*\))/))
        selectors.push(part.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim())
  return selectors
}

/** Whether a visible back button inside the host markup takes touches under the stylesheet. */
function backTakesInput(html: string) {
  const wrapper = document.createElement('div')
  wrapper.innerHTML = html
  const back = wrapper.querySelector<HTMLElement>(
    '[data-satin-navigation-chrome]:not([data-satin-pane="sidebar"]) [data-satin-navigation-back-button]',
  )!
  document.body.append(wrapper)
  const selectors = inputOffSelectors()
  expect(selectors.length).toBeGreaterThan(0)
  return !selectors.some(selector => back.matches(selector))
}

const titles = (navigator: ReturnType<typeof setup>['navigator']) =>
  navigator
    .getState()
    .entries.filter(entry => entry.transition.phase !== 'exiting')
    .map(entry => entry.screenId)

describe.each(['regular', 'compact'] as const)('back tap in a %s layout', horizontal => {
  it('is taken while the push that shows the back button is still moving', () => {
    layout.horizontal = horizontal
    const { navigator } = setup()
    navigator.push('message')
    const html = renderToStaticMarkup(<NavigatorHost adaptive navigator={navigator} />)
    expect(html).toContain(
      `data-satin-navigation-layout="${horizontal === 'regular' ? 'split' : 'stack'}"`,
    )
    expect(html).toContain('data-satin-transition-active="true"')
    expect(backTakesInput(html)).toBe(true)
  })

  it('pops exactly one screen when tapped during the push and right after it', () => {
    layout.horizontal = horizontal
    const during = setup()
    during.navigator.push('message')
    during.navigator.pop()
    expect(titles(during.navigator)).toEqual(['mailboxes', 'mailbox'])

    const after = setup()
    after.navigator.push('message')
    after.controllers.at(-1)!.finish()
    const settled = renderToStaticMarkup(<NavigatorHost adaptive navigator={after.navigator} />)
    expect(backTakesInput(settled)).toBe(true)
    after.navigator.pop()
    expect(titles(after.navigator)).toEqual(['mailboxes', 'mailbox'])
  })

  // A busy main thread (a heavy detail page loading) delays the push's end well past the moment
  // its back button shows. A tap in that window is taken and pops once; the push's late end then
  // changes nothing.
  it('pops exactly once when the push ends late on a busy main thread', () => {
    layout.horizontal = horizontal
    const { navigator, controllers } = setup()
    navigator.push('message')
    const push = controllers.at(-1)!
    // Still moving: nothing has ended the push.
    for (let frame = 0; frame < 3; frame++) {
      const html = renderToStaticMarkup(<NavigatorHost adaptive navigator={navigator} />)
      expect(html).toContain('data-satin-transition-active="true"')
      expect(backTakesInput(html)).toBe(true)
      document.head.replaceChildren()
      document.body.replaceChildren()
    }
    navigator.pop()
    push.finish()
    controllers.at(-1)!.finish()
    expect(titles(navigator)).toEqual(['mailboxes', 'mailbox'])
    expect(navigator.getState().entries.map(entry => entry.screenId)).toEqual([
      'mailboxes',
      'mailbox',
    ])
  })

  it('cannot pop a second screen while its own pop is moving', () => {
    layout.horizontal = horizontal
    const { navigator, controllers } = setup()
    navigator.push('message')
    controllers.at(-1)!.finish()
    navigator.pop()
    const html = renderToStaticMarkup(<NavigatorHost adaptive navigator={navigator} />)
    expect(html).toContain('data-satin-transition-active="true"')
    expect(backTakesInput(html)).toBe(false)
  })
})

it('keeps the fallback press on a separate layer from the transitioning back chevron', () => {
  layout.horizontal = 'compact'
  const { navigator } = setup()
  navigator.push('message')
  document.body.innerHTML = renderToStaticMarkup(
    <MaterialEffectContext value={{ backend: 'fallback', ready: true, registerTabs() {} }}>
      <NavigatorHost adaptive navigator={navigator} />
    </MaterialEffectContext>,
  )
  const visual = document.querySelector<HTMLElement>('[data-satin-navigation-back-visual]')!
  const ink = visual.querySelector<HTMLElement>('[data-satin-navigation-back-ink]')!
  ink.style.scale = '0.7'
  const material = document.createElement('div')
  material.dataset.satinFallbackMaterial = 'true'
  visual.prepend(material)
  visual.getBoundingClientRect = () => new DOMRect(0, 0, 44, 44)
  const bar = new FallbackBarContact(material)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
  try {
    bar.input({
      phase: 'pressed',
      regionId: 'back',
      epoch: performance.timeOrigin + performance.now() - 500,
      contact: { x: 22, y: 22 },
    })
    frames.shift()!(performance.now())
    expect(ink.style.scale).toBe('0.7')
    expect(parseFloat(material.style.scale)).toBeGreaterThan(1)
    expect(ink.parentElement!.style.scale).toBe(material.style.scale)
    expect(visual.style.scale).toBe('')
    ink.style.scale = '0.9'
  } finally {
    bar.dispose()
    vi.unstubAllGlobals()
  }
  expect(ink.style.scale).toBe('0.9')
  expect(ink.parentElement!.style.scale).toBe('')
})
