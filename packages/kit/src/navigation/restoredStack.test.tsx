// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { createSceneRestoration } from '../restoration/scene.ts'
import { prepareSceneRoutes } from '../restoration/routes.ts'
import { encodePushRoute } from '../push/routes.ts'
import { createRouteCodec } from './routeCodec.ts'
import { ScrollTarget } from '../scroll/ScrollTarget.tsx'
import { List } from '../public/controls.tsx'
import { ForEach } from '../list-form/editing.tsx'
import { Sheet } from '../presentation/Presentation.tsx'
import { useSceneStorage } from '../public/environment.tsx'
import { ScrollSurface } from '../scroll/ScrollSurface.tsx'
import { NavigatorHost } from './NavigatorHost.tsx'
import { createScreenRegistry, defineScreen } from './registry.ts'
import { createNavigator } from './store.ts'
import type { TransitionController } from './types.ts'

const layout = vi.hoisted(() => ({ horizontal: 'compact' }))
const presented = vi.hoisted(() => vi.fn(() => <span>Compose</span>))
vi.mock('../presentation/PresentedSheet.tsx', () => ({
  PresentedSheet: presented,
}))
vi.mock('../root/runtimeContext.ts', () => ({
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: layout.horizontal, vertical: 'regular' },
    metrics: {
      layoutViewport: { width: 390 },
      screen: { width: 390, height: 844 },
    },
  }),
}))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: React.ReactNode }) => children,
}))

it('restores a deep list path without mounting lists behind the back-swipe pair', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const restoration = { version: 1, validate: (v: unknown): v is undefined => v === undefined }
  const rows = Array.from({ length: 300 }, (_, i) => <li key={i}>{i}</li>)
  const registry = createScreenRegistry(
    defineScreen('home', { component: () => <span>Home</span>, restoration }),
    defineScreen('list', { component: () => <ul>{rows}</ul>, restoration }),
  )
  let saved: string | null = null
  const storage = {
    getItem: () => saved,
    setItem: (_: string, value: string) => {
      saved = value
    },
    removeItem: () => {
      saved = null
    },
  }
  const controllers: TransitionController[] = []
  function launch() {
    const scene = createSceneRestoration({ id: 'lists', storage })
    const navigator = createNavigator({
      registry,
      initial: { id: 'home' },
      restoration: { scene, key: 'main' },
      transitionControllerFactory: completion => {
        const controller = { progress: 0, finish: completion.finish, cancel: completion.cancel }
        controllers.push(controller)
        return controller
      },
    })
    return { scene, navigator }
  }
  const previous = launch()
  for (let i = 0; i < 4; i++) {
    previous.navigator.push('list')
    controllers.at(-1)!.finish()
  }
  expect(previous.scene.flush()).toBe(true)
  const offset = { x: 0, y: 440, anchor: { id: 'item-10', top: 0 } }
  const snapshot = JSON.parse(storage.getItem()!)
  snapshot.values['navigation:main'][1].scroll = [['items', offset]]
  storage.setItem('lists', JSON.stringify(snapshot))
  const { scene, navigator } = launch()
  const keys = navigator.getState().entries.map(entry => entry.key)
  expect(keys).toHaveLength(5)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const list = (index: number) => host.querySelector(`[data-satin-screen-key="${keys[index]}"] ul`)
  try {
    act(() => root.render(<NavigatorHost navigator={navigator} />))
    expect(host.querySelectorAll('li')).toHaveLength(600)
    expect(list(3)).toBeTruthy()
    expect(list(4)).toBeTruthy()
    expect(scene.flush()).toBe(true)
    expect(scene.readPersisted('navigation:main')).toHaveLength(5)
    expect(JSON.parse(storage.getItem()!).values['navigation:main'][1].scroll).toEqual([
      ['items', offset],
    ])

    act(() => navigator.pop())
    expect(list(2)).toBeNull()
    act(() => controllers.at(-1)!.finish())
    const rear = list(2)
    expect(rear).toBeTruthy()
    expect(list(1)).toBeNull()
    // A previously mounted list must retain DOM identity when covered again.
    act(() => void navigator.push('list'))
    act(() => controllers.at(-1)!.finish())
    expect(list(2)).toBe(rear)
    act(() => navigator.popToRoot())
    expect(list(1)).toBeNull()
    expect(host.querySelector('[data-satin-screen="home"]')).toBeTruthy()
    act(() => controllers.at(-1)!.finish())
    expect(host.querySelectorAll('li')).toHaveLength(0)
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

function restoreInbox(
  saved: boolean,
  options: {
    editing?: string
    rearAtLaunch?: boolean
    rootDepth?: 3 | 4
    detail?: React.ComponentType
  } = {},
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  presented.mockClear()
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    // Content above item-10 grew by 52 points since the saved checkpoint.
    if (this.dataset.satinScrollTarget === 'item-10') {
      const surface = this.closest<HTMLElement>('[data-inbox]')!
      return new DOMRect(0, 492 - surface.scrollTop, 390, 44)
    }
    return new DOMRect(0, 0, 390, 844)
  })
  const changed = vi.fn()
  let requested = false
  const compose = 'entry:main:inbox:compose'
  const restoration = {
    version: 1,
    validate: (v: unknown): v is undefined => v === undefined,
  }
  function Inbox() {
    const [editing, setEditing] = useSceneStorage<string | null>('editing', null)
    const [stored, setStored] = useSceneStorage('compose', { open: false })
    return (
      <ScrollSurface data-inbox="" id="items" primary>
        <ScrollTarget id="item-10">Message</ScrollTarget>
        <button onClick={() => setStored({ open: true })}>Compose</button>
        <Sheet
          title="Compose"
          isPresented={requested || stored.open || editing !== null}
          onPresentedChange={open => {
            changed(open)
            if (editing !== null) setEditing(null)
            else setStored({ open })
          }}
        >
          Draft
        </Sheet>
      </ScrollSurface>
    )
  }
  const empty = { component: () => <span>Other</span>, restoration }
  const registry = createScreenRegistry(
    defineScreen('home', empty),
    defineScreen('inbox', { component: Inbox, restoration: { ...restoration, pushParams: [] } }),
    defineScreen('detail', { ...empty, component: options.detail ?? empty.component }),
  )
  const path = options.rootDepth
    ? ['inbox', 'a', 'b', 'c'].slice(0, options.rootDepth)
    : options.rearAtLaunch
      ? ['home', 'inbox', 'a']
      : ['home', 'inbox', 'a', 'b', 'c']
  const entries = path.map(key => ({
    key,
    screen: key === 'home' || key === 'inbox' ? key : 'detail',
    version: 1,
    scroll:
      key === 'inbox' ? [['items', { x: 0, y: 440, anchor: { id: 'item-10', top: 0 } }]] : [],
  }))
  const values = {
    'navigation:main': entries,
    'entry:main:inbox:editing': { version: 1, value: options.editing ?? null },
    'entry:main:inbox:draft': { version: 1, value: 'true' },
    'entry:main:a:compose': { version: 1, value: true },
    [compose]: { version: 1, value: { open: saved } },
  }
  const scene = createSceneRestoration({
    id: 'mail',
    storage: {
      getItem: () => JSON.stringify({ version: 1, savedAt: Date.now(), values }),
      setItem() {},
      removeItem() {},
    },
  })
  const bindings: HTMLElement[] = []
  const progress = vi.fn()
  const controllers: TransitionController[] = []
  const navigator = createNavigator({
    registry,
    initial: { id: options.rootDepth ? 'inbox' : 'home' },
    restoration: { scene, key: 'main' },
    transitionControllerFactory: (completion, context) => {
      const controller: TransitionController = {
        progress: 0,
        bind(binding) {
          if (binding.secondary) bindings.push(binding.secondary)
          return () => {}
        },
        ...(context.interactive && {
          interactionPhase: 'held' as const,
          setProgress: progress,
          completeInteractive: completion.finish,
          cancelInteractive: completion.cancel,
        }),
        finish: completion.finish,
        cancel: completion.cancel,
      }
      controllers.push(controller)
      return controller
    },
  })
  const scope = 'https://app.test/'
  const routes = prepareSceneRoutes({
    scene,
    scope,
    registry,
    navigators: { home: navigator },
    defaultTab: 'home',
    url: scope,
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = () => act(() => root.render(<NavigatorHost adaptive navigator={navigator} />))
  render()
  const inbox = () => host.querySelector<HTMLElement>('[data-inbox]')
  return {
    host,
    render,
    scene,
    compose,
    changed,
    inbox,
    navigator,
    bindings,
    progress,
    notify() {
      const url = encodePushRoute(
        scope,
        { screen: 'inbox', version: 1 },
        createRouteCodec(registry).pushRules(),
        'compose',
      )
      act(() => {
        expect(routes.openURL(url)).toBe(true)
        requested = true
      })
    },
    activate(open: boolean) {
      act(() => {
        expect(navigator.activatePath(entries.slice(0, 2))).toBe(true)
        requested = open
      })
    },
    finish: () => act(() => controllers.at(-1)!.finish()),
    pop() {
      act(() => navigator.pop())
      act(() => controllers.at(-1)!.finish())
    },
    dispose() {
      act(() => root.unmount())
      host.remove()
      layout.horizontal = 'compact'
      vi.restoreAllMocks()
    },
  }
}

it('honors a new presentation in the same update as activation and restores the actual scroll offset', () => {
  const app = restoreInbox(false)
  try {
    expect(app.inbox()).toBeNull()
    app.activate(true)
    expect(app.navigator.getState().entries.at(-1)?.key).toBe('inbox')
    expect(app.inbox()?.scrollTop).toBe(492)
    expect(presented).toHaveBeenCalled()
    expect(app.changed).not.toHaveBeenCalled()
  } finally {
    app.dispose()
  }
})

it('leaves a saved true alone until first mount, then resets it without rendering a sheet', () => {
  const app = restoreInbox(true)
  try {
    expect(app.inbox()).toBeNull()
    app.scene.flush()
    expect(app.scene.read(app.compose)).toMatchObject({
      value: { open: true },
    })
    app.activate(false)
    expect(app.changed).toHaveBeenCalledExactlyOnceWith(false)
    expect(app.scene.read(app.compose)).toMatchObject({
      value: { open: false },
    })
    expect(presented).not.toHaveBeenCalled()
  } finally {
    app.dispose()
  }
})

it('prefers reconciliation when a saved true and a new request coincide on first mount', () => {
  const app = restoreInbox(true)
  try {
    app.activate(true)
    expect(app.changed).toHaveBeenCalledExactlyOnceWith(false)
    expect(presented).not.toHaveBeenCalled()
  } finally {
    app.dispose()
  }
})

it('reconciles a saved editing ID before a newly built rear screen can present above the visible screen', () => {
  const app = restoreInbox(false, { editing: 'message-7' })
  try {
    app.pop()
    expect(app.inbox()).toBeNull()
    expect(app.scene.read('entry:main:inbox:editing')).toMatchObject({ value: 'message-7' })
    app.pop()
    expect(app.inbox()?.closest('[data-satin-covered="true"]')).toBeTruthy()
    expect(app.navigator.getState().entries.at(-1)?.key).toBe('a')
    expect(presented).not.toHaveBeenCalled()
    expect(app.changed).toHaveBeenCalledExactlyOnceWith(false)
    expect(app.scene.read('entry:main:inbox:editing')).toMatchObject({ value: null })
    app.pop()
    expect(presented).not.toHaveBeenCalled()
  } finally {
    app.dispose()
  }
})

it('presents a fresh request after a restored rear screen becomes active', () => {
  const app = restoreInbox(true)
  try {
    app.pop()
    app.pop()
    const inbox = app.inbox()!
    expect(inbox.closest('[data-satin-covered="true"]')).toBeTruthy()
    expect(app.changed).toHaveBeenCalledExactlyOnceWith(false)
    app.pop()
    expect(app.navigator.getState().entries.at(-1)?.key).toBe('inbox')
    expect(app.inbox()).toBe(inbox)
    expect(presented).not.toHaveBeenCalled()
    act(() => inbox.querySelector('button')!.click())
    expect(presented).toHaveBeenCalled()
    expect(app.scene.read(app.compose)).toMatchObject({ value: { open: true } })
  } finally {
    app.dispose()
  }
})

it('pops directly to the saved Inbox for a notification and presents the new request', () => {
  const app = restoreInbox(false)
  try {
    expect(app.inbox()).toBeNull()
    app.notify()
    expect(app.navigator.getState().entries.map(entry => entry.key)).toEqual(['home', 'inbox'])
    expect(app.inbox()?.scrollTop).toBe(492)
    expect(presented).toHaveBeenCalled()
    expect(app.changed).not.toHaveBeenCalled()
  } finally {
    app.dispose()
  }
})

it('keeps covered entries deferred when the window grows to split width', () => {
  const app = restoreInbox(false)
  try {
    layout.horizontal = 'regular'
    app.render()
    expect(app.host.querySelector('[data-satin-navigation-layout="split"]')).toBeTruthy()
    expect(app.inbox()).toBeNull()
    expect(app.host.querySelector('[data-satin-screen-key="a"]')).toBeNull()
    app.activate(false)
    expect(app.inbox()?.scrollTop).toBe(492)
  } finally {
    app.dispose()
  }
})

it.each([3, 4] as const)('prepares the saved root during popToRoot from depth %i', rootDepth => {
  const app = restoreInbox(false, { rootDepth })
  try {
    const inbox = app.inbox()!
    expect(inbox.scrollTop).toBe(0)
    act(() => app.navigator.popToRoot())
    expect(app.bindings.at(-1)?.contains(inbox)).toBe(true)
    expect(app.navigator.getState().entries.at(-1)?.transition.phase).toBe('exiting')
    expect.soft(inbox.scrollTop).toBe(440)
    app.finish()
    expect(app.navigator.getState().entries).toHaveLength(1)
    expect(app.inbox()).toBe(inbox)
    expect(inbox.scrollTop).toBe(492)
  } finally {
    app.dispose()
  }
})

it.each([
  { rearAtLaunch: false, rootDepth: undefined },
  { rearAtLaunch: true, rootDepth: undefined },
  { rearAtLaunch: false, rootDepth: 3 as const },
  { rearAtLaunch: false, rootDepth: 4 as const },
])(
  'keeps saved pixels through cancellation and resolves the anchor on pop (rear at launch $rearAtLaunch, root depth $rootDepth)',
  ({ rearAtLaunch, rootDepth }) => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback))
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const app = restoreInbox(false, { rearAtLaunch, rootDepth })
    try {
      if (rootDepth) {
        const root = app.inbox()!
        expect(root.scrollTop).toBe(0)
        for (let depth = rootDepth; depth > 2; depth--) app.pop()
        expect(app.inbox()).toBe(root)
      } else if (!rearAtLaunch) {
        app.pop()
        expect(app.inbox()).toBeNull()
        app.pop()
      }
      const inbox = app.inbox()!
      const writes = vi.spyOn(inbox, 'scrollTo')
      expect.soft(inbox.scrollTop).toBe(440)
      const host = app.host.querySelector('[data-satin-navigator-host]')!
      function touch(type: string, x: number) {
        now += 20
        const point = { identifier: 7, clientX: x, clientY: 300 }
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperties(event, {
          changedTouches: {
            value: Object.assign([point], { item: () => point }),
          },
          touches: { value: type === 'touchend' || type === 'touchcancel' ? [] : [point] },
          timeStamp: { value: now },
        })
        act(() => host.dispatchEvent(event))
      }
      touch('touchstart', 4)
      touch('touchmove', 44)
      act(() => frames.splice(0).forEach(callback => callback(now)))
      expect(app.bindings.at(-1)?.contains(inbox)).toBe(true)
      expect.soft(inbox.scrollTop).toBe(440)
      touch('touchcancel', 44)
      now += 20
      act(() => frames.splice(0).forEach(callback => callback(now)))
      expect(app.navigator.getState().entries.at(-1)?.key).toBe('a')
      expect(app.navigator.getState().entries.at(-1)?.transition.phase).toBe('settled')
      expect(app.inbox()).toBe(inbox)
      expect.soft(inbox.scrollTop).toBe(440)
      app.scene.flush()
      expect(app.scene.read('navigation:main')).toMatchObject([
        ...(rootDepth ? [] : [{ key: 'home' }]),
        { key: 'inbox', scroll: [['items', { y: 440, anchor: { id: 'item-10', top: 0 } }]] },
        { key: 'a' },
      ])
      touch('touchstart', 4)
      touch('touchmove', 44)
      act(() => frames.splice(0).forEach(callback => callback(now)))
      touch('touchmove', 280)
      act(() => frames.splice(0).forEach(callback => callback(now)))
      expect(app.progress).toHaveBeenCalled()
      expect(app.bindings.at(-1)?.contains(inbox)).toBe(true)
      expect.soft(inbox.scrollTop).toBe(440)
      expect(writes).not.toHaveBeenCalled()
      touch('touchend', 320)
      now += 20
      act(() => frames.splice(0).forEach(callback => callback(now)))
      expect(app.navigator.getState().entries.at(-1)?.key).toBe('inbox')
      expect(app.inbox()).toBe(inbox)
      expect(inbox.scrollTop).toBe(492)
    } finally {
      app.dispose()
    }
  },
)

it.each(['touchcancel', 'touchend'])(
  'leaves the live row source to navigation on an edge back swipe ending in %s',
  end => {
    vi.stubGlobal('ScrollTimeline', class {})
    vi.stubGlobal('CSS', { supports: () => true })
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.stubGlobal('requestAnimationFrame', () => 1)
    const remove = vi.fn()
    const data = Array.from({ length: 40 }, (_, id) => ({ id }))
    function Messages() {
      // Opt this list into the live source path. Ordinary pushed lists are dormant.
      return (
        <div data-satin-row-compositor-disabled="false">
          <List id="messages">
            <ForEach data={data} onDelete={remove}>
              {message => <span>Message {message.id}</span>}
            </ForEach>
          </List>
        </div>
      )
    }
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const app = restoreInbox(false, { rearAtLaunch: true, detail: Messages })
    try {
      const row = app.host.querySelector<HTMLElement>(
        '[data-satin-foreach-offset="39"] [data-satin-row-actions]',
      )!
      const source = row.querySelector<HTMLElement>('[data-satin-row-scrub]')!
      expect(row.dataset.satinRowCompositor).toBe('true')
      expect(row.dataset.satinRowSource).not.toBe('dormant')
      Object.defineProperties(source, { scrollWidth: { value: 1950 } })
      source.scrollLeft = 780
      const send = (type: string, x: number) => {
        now += 20
        const point = { identifier: 7, clientX: x, clientY: 40 }
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperties(event, {
          changedTouches: { value: Object.assign([point], { item: () => point }) },
          touches: { value: type === end ? [] : [point] },
          timeStamp: { value: now },
        })
        act(() => row.dispatchEvent(event))
      }
      send('touchstart', 4)
      send('touchmove', 44)
      send('touchmove', 280)
      expect(app.bindings.at(-1)?.contains(app.inbox())).toBe(true)
      expect(app.navigator.getState().entries.at(-1)?.transition.phase).toBe('exiting')
      // Neither close() nor retirement may recenter a source handed to Back.
      source.scrollLeft = 755
      send(end, 320)
      expect(source.hasAttribute('data-satin-scrub-retired')).toBe(false)
      expect(source.scrollLeft).toBe(755)
      expect(row.querySelector('[data-satin-swipe-tray]')).toBeNull()
      expect(remove).not.toHaveBeenCalled()
      expect(app.navigator.getState().entries.at(-1)?.key).toBe(end === 'touchend' ? 'inbox' : 'a')
    } finally {
      app.dispose()
      vi.unstubAllGlobals()
    }
  },
)
