import { frameworkStyleDeclarations } from '../../test/domStyles.ts'
// @vitest-environment happy-dom
import {
  act,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { List, Section } from '../list-form/ListForm.tsx'
import { NavigatorHost } from '../navigation/NavigatorHost.tsx'
import { createScreenRegistry, defineScreen } from '../navigation/registry.ts'
import { createNavigator, navigatorTransitionRuntime } from '../navigation/store.ts'
import {
  Screen,
  ScreenChromeContext,
  ToolbarItem,
  ToolbarItemGroup,
  ToolbarSpacer,
  createScreenChrome,
  screenNavigation,
} from '../public/chrome.tsx'
import { List as PublicList } from '../public/controls.tsx'
import { useIsSearching, useDismissSearch } from '../search/SearchEnvironment.tsx'
import { ScrollTarget } from './ScrollTarget.tsx'
import { SystemScrollRegistryContext } from '../navigation/navigationContext.tsx'
import { createScrollSurfaceRegistry } from './registry.ts'
import { ScrollSurface } from './ScrollSurface.tsx'
import { observeListLayoutMargins } from './screenGeometry.ts'
import type { TransitionController } from '../navigation/types.ts'
import { SafeAreaInset } from '../safe-area/SafeAreaInset.tsx'
import {
  ContentMargins,
  IgnoresSafeArea,
  SafeAreaBar,
  SafeAreaPadding,
} from '../safe-area/modifiers.tsx'

vi.mock('../glass/GlassEffect.tsx', () => ({
  GlassBackground: () => null,
  ToolbarGroup: ({ children }: { children: ReactNode }) => children,
  ToolbarSpacer: () => null,
  GlassEffect: ({ children, style }: { children: ReactNode; style?: CSSProperties }) => (
    <div style={style}>{children}</div>
  ),
  GlassLayer: ({ children }: HTMLAttributes<HTMLDivElement>) => <div>{children}</div>,
}))
vi.mock('../root/runtimeContext.ts', () => ({
  useLayoutClass: () => ({ horizontal: 'compact' }),
  useSatinLayoutRuntime: () => ({
    layoutClass: { horizontal: 'compact' },
    metrics: { layoutViewport: { width: 440 }, screen: { width: 440, height: 956 } },
  }),
}))
vi.mock('../reachability/react.tsx', () => ({
  ReachabilityRoute: ({ children }: { children: ReactNode }) => children,
}))

let root: Root, element: HTMLDivElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // happy-dom has no layout: text-bearing boxes occupy flow, as they do in WebKit.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.textContent ? 20 : 0
  })
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})
afterEach(() => {
  act(() => root.unmount())
  element.remove()
  vi.restoreAllMocks()
})

function mount(component: () => ReactNode, navigation: Record<string, unknown>) {
  const registry = createScreenRegistry(
    defineScreen('screen', { component, navigation: { title: 'Library', ...navigation } }),
  )
  const navigator = createNavigator({ registry, initial: { id: 'screen' } })
  act(() =>
    root.render(
      <MaterialEffectContext value={{ ready: true, regions: { invalidate: () => {} } } as never}>
        <ScreenChromeContext value={createScreenChrome()}>
          <NavigatorHost navigator={navigator} />
        </ScreenChromeContext>
      </MaterialEffectContext>,
    ),
  )
  return (id: string) => element.querySelector<HTMLElement>(`[data-satin-scroll="${id}"]`)!
}

it('does not bind the presenting large title to a presented primary scroller on mount or election', () => {
  mount(
    () => (
      <Screen title="Library" titleDisplay="large">
        <div data-satin-presentation-content="true">
          <div data-satin-primary="true" data-test-sheet-scroller="true" />
        </div>
      </Screen>
    ),
    { display: 'large' },
  )
  const layer = element.querySelector<HTMLElement>('[data-satin-navigation-title-layer]')!
  const sheet = element.querySelector<HTMLElement>('[data-test-sheet-scroller]')!
  const before = layer.style.getPropertyValue('--satin-large-title-collapsed')
  act(() => sheet.dispatchEvent(new CustomEvent('satin:primary-scroll', { bubbles: true })))
  sheet.scrollTop = 300
  sheet.dispatchEvent(new Event('scroll'))
  expect(layer.style.getPropertyValue('--satin-large-title-collapsed')).toBe(before)
})

it('keeps per-layer large-title collapse independent across push, pop, and interactive back swipe', () => {
  const registry = createScreenRegistry(
    defineScreen('library', {
      navigation: { title: 'Library', display: 'large' },
      component: () => (
        <Screen title="Library" titleDisplay="large">
          <ScrollSurface id="library" axis="vertical">
            <p>Library</p>
          </ScrollSurface>
        </Screen>
      ),
    }),
    defineScreen('albums', {
      navigation: { title: 'Albums', display: 'large' },
      component: () => (
        <Screen title="Albums" titleDisplay="large">
          <ScrollSurface id="albums" axis="vertical">
            <p>Albums</p>
          </ScrollSurface>
        </Screen>
      ),
    }),
  )
  const controllers: {
    progress: number
    finish: () => void
    cancel: () => void
    setProgress: (value: number) => void
    completeInteractive: () => void
    cancelInteractive: () => void
  }[] = []
  const navigator = createNavigator({
    registry,
    initial: { id: 'library' },
    transitionControllerFactory: completion => {
      const controller = {
        progress: 0,
        finish: completion.finish,
        cancel: completion.cancel,
        setProgress: (value: number) => {
          controller.progress = value
        },
        completeInteractive: completion.finish,
        cancelInteractive: completion.cancel,
      }
      controllers.push(controller)
      return controller
    },
  })
  act(() =>
    root.render(
      <MaterialEffectContext value={{ ready: true, regions: { invalidate: () => {} } } as never}>
        <ScreenChromeContext value={createScreenChrome()}>
          <NavigatorHost navigator={navigator} />
        </ScreenChromeContext>
      </MaterialEffectContext>,
    ),
  )
  const titleLayer = (label: string) =>
    [...element.querySelectorAll<HTMLElement>('[data-satin-navigation-title-layer]')].find(
      node => node.querySelector('strong')?.textContent === label,
    )!
  const collapsed = (label: string) =>
    titleLayer(label).style.getPropertyValue('--satin-large-title-collapsed')

  const library = element.querySelector<HTMLElement>('[data-satin-scroll="library"]')!
  library.scrollTop = 200
  library.dispatchEvent(new Event('scroll'))
  expect(collapsed('Library')).toBe('1')

  // Push: Library's rear inline title stays visible (1) from frame 0 while Albums enters at rest (0).
  act(() => {
    navigator.push('albums')
  })
  const albums = element.querySelector<HTMLElement>('[data-satin-scroll="albums"]')!
  expect(collapsed('Library')).toBe('1')
  expect(collapsed('Albums')).toBe('0')

  // Settle the push: Albums owns 0 and responds to its own scroll.
  act(() => {
    controllers.at(-1)?.finish()
  })
  expect(collapsed('Albums')).toBe('0')
  albums.scrollTop = 200
  albums.dispatchEvent(new Event('scroll'))
  expect(collapsed('Albums')).toBe('1')
  albums.scrollTop = 0
  albums.dispatchEvent(new Event('scroll'))
  expect(collapsed('Albums')).toBe('0')

  // Interactive back swipe held halfway and cancelled: Library stays collapsed (1) under Albums (0).
  let interactive: ReturnType<
    (typeof navigator)[typeof navigatorTransitionRuntime]['beginInteractivePop']
  >
  act(() => {
    interactive = navigator[navigatorTransitionRuntime].beginInteractivePop()
    interactive?.setProgress(0.5)
  })
  expect(collapsed('Library')).toBe('1')
  expect(collapsed('Albums')).toBe('0')
  act(() => {
    interactive?.cancelInteractive(0)
  })
  expect(collapsed('Albums')).toBe('0')

  // Interactive back swipe held halfway and completed: Library stays 1 from frame 0 through settle.
  act(() => {
    interactive = navigator[navigatorTransitionRuntime].beginInteractivePop()
    interactive?.setProgress(0.5)
  })
  expect(collapsed('Library')).toBe('1')
  expect(collapsed('Albums')).toBe('0')
  act(() => {
    interactive?.completeInteractive(0)
  })
  expect(collapsed('Library')).toBe('1')

  // Programmatic pop from a fresh resting Albums back to scrolled Library:
  // Library's inline title is already 1 at frame 0 of pop (no pop-in at end), while Albums stays 0.
  act(() => {
    navigator.push('albums')
    controllers.at(-1)?.finish()
  })
  expect(collapsed('Albums')).toBe('0')
  act(() => {
    navigator.pop()
  })
  expect(collapsed('Library')).toBe('1')
  expect(collapsed('Albums')).toBe('0')
  act(() => {
    controllers.at(-1)?.finish()
  })
  expect(collapsed('Library')).toBe('1')
})

it('a ScrollView that starts the screen is primary and takes the large title and bar inset', () => {
  // reference: Postcards and Music fell back to a List because a ScrollView never got the title.
  const scroller = mount(
    () => (
      <Screen title="Library" titleDisplay="large">
        <ScrollSurface id="library" axis="vertical">
          <p>Chapter 1</p>
        </ScrollSurface>
      </Screen>
    ),
    { display: 'large' },
  )('library')
  expect(scroller.dataset.satinPrimary).toBe('true')
  expect(scroller.dataset.satinScrollNavigation).toBe('large')
  expect(scroller.querySelector('h1')?.textContent).toBe('Library')
})

it('marks an automatic primary ScrollView data-satin-primary="true" before parent layout effects run', () => {
  let primarySeenInParentLayoutEffect = false
  function TabPanelProbe({ children }: { children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
      primarySeenInParentLayoutEffect = !!ref.current?.querySelector(
        '[data-satin-scroll][data-satin-primary="true"]',
      )
    }, [])
    return <div ref={ref}>{children}</div>
  }
  mount(
    () => (
      <TabPanelProbe>
        <Screen title="Home" titleDisplay="large">
          <ScrollSurface id="home" axis="vertical">
            <p>Shelf</p>
          </ScrollSurface>
        </Screen>
      </TabPanelProbe>
    ),
    { display: 'large' },
  )
  expect(primarySeenInParentLayoutEffect).toBe(true)
})

it('a Form below a header keeps its own frame; the screen lays out under the bar', () => {
  // reference nested Form: native gives it no bar inset and puts the header in the safe area.
  const scroller = mount(
    () => (
      <Screen>
        <p>Header above the form</p>
        <List id="nested">First row</List>
      </Screen>
    ),
    { display: 'inline' },
  )('nested')
  expect(scroller.dataset.satinPrimary).toBe('false')
  expect(scroller.hasAttribute('data-satin-list-navigation')).toBe(false)
  const layer = element.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')
  expect(layer?.dataset.satinScreenScroll).toBe('none')
})

it('a bottomBar toolbar item insets the primary scroll view; a hidden bar reserves no row', () => {
  const scroller = mount(
    () => (
      <Screen
        toolbarVisibility="hidden"
        toolbar={
          <ToolbarItem placement="bottomBar">
            <button>Edit</button>
          </ToolbarItem>
        }
      >
        <ScrollSurface id="library" axis="vertical">
          <p>Chapter 1</p>
        </ScrollSurface>
      </Screen>
    ),
    { display: 'inline' },
  )('library')
  expect(scroller.dataset.satinBottomBar).toBe('true')
  expect(scroller.dataset.satinScrollNavigation).toBe('hidden')
  const header = element.querySelector<HTMLElement>('[data-satin-navigation-chrome]')
  expect(header?.dataset.satinNavigationBarHidden).toBe('true')
  // Content meets the status band: the band keeps its seam fade instead of a hard cut.
  const edgeHost = element.querySelector('[data-satin-navigation-edge-host]')
  expect(edgeHost?.hasAttribute('data-satin-edge-seam')).toBe(true)
})

it('restores the album top fade after pushing, popping and re-pushing from a scrolled root', () => {
  const stylesheet = document.createElement('style')
  stylesheet.textContent = frameworkStyleDeclarations()
  document.head.append(stylesheet)
  document.documentElement.dataset.satinViewportFit = 'auto'
  element.dataset.satinFullBleed = 'true'
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement,
  ) {
    return (this.closest('[hidden]')
      ? []
      : [this.getBoundingClientRect()]) as unknown as DOMRectList
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const scroll = this.closest<HTMLElement>('[data-satin-primary="true"]')
    const top = scroll?.dataset.satinScroll === 'home' ? 116 - scroll.scrollTop : 0
    return new DOMRect(0, top, 440, 100)
  })
  const controllers: TransitionController[] = []
  const registry = createScreenRegistry(
    defineScreen('home', {
      navigation: { title: 'Home', display: 'large' },
      component: () => (
        <ScrollSurface id="home" axis="vertical">
          <p>Albums</p>
        </ScrollSurface>
      ),
    }),
    defineScreen('album', {
      navigation: { title: 'Album', display: 'inline' },
      component: () => (
        <IgnoresSafeArea edges="top">
          <ScrollSurface id="album" axis="vertical">
            <p>Artwork</p>
          </ScrollSurface>
        </IgnoresSafeArea>
      ),
    }),
  )
  const navigator = createNavigator({
    registry,
    initial: { id: 'home' },
    transitionControllerFactory: completion => {
      const controller: TransitionController = {
        progress: 0,
        finish: () => completion.finish(),
        cancel: () => completion.cancel(),
      }
      controllers.push(controller)
      return controller
    },
  })
  try {
    act(() =>
      root.render(
        <MaterialEffectContext value={{ ready: true, regions: { invalidate: () => {} } } as never}>
          <ScreenChromeContext value={createScreenChrome()}>
            <NavigatorHost navigator={navigator} />
          </ScreenChromeContext>
        </MaterialEffectContext>,
      ),
    )
    const home = element.querySelector<HTMLElement>('[data-satin-scroll="home"]')!
    home.scrollTop = 500
    act(() => home.dispatchEvent(new Event('scroll')))
    for (let entry = 0; entry < 2; entry++) {
      act(() => navigator.push('album'))
      act(() => controllers.at(-1)!.finish())
      const seam = element.querySelector<HTMLElement>(
        '[data-satin-navigation-edge-host]:not([data-satin-transition-edge]) [data-satin-scroll-edge-seam]',
      )!
      expect(getComputedStyle(seam).display).toBe('block')
      act(() => navigator.pop())
      act(() => controllers.at(-1)!.finish())
    }
  } finally {
    stylesheet.remove()
    delete document.documentElement.dataset.satinViewportFit
  }
})

it("a List's layout margins follow its own width: 16 pt up to 402 pt, 20 pt beyond", () => {
  // iOS 27 native reference: Forms framed 300-402 pt inset cards 16 pt; 403-440 pt inset them 20 pt.
  const observers: ResizeObserverCallback[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(callback)
      }
      observe() {}
      disconnect() {}
    },
  )
  const list = document.createElement('div')
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ width: 402 } as DOMRect)
  observeListLayoutMargins(list)
  expect(list.dataset.satinListMargins).toBe('compact')
  const resize = (inlineSize: number) =>
    observers[0]!([{ borderBoxSize: [{ inlineSize }] } as never], {} as ResizeObserver)
  resize(403)
  expect(list.dataset.satinListMargins).toBe('wide')
  resize(320)
  expect(list.dataset.satinListMargins).toBe('compact')
  // reference padding-list: a 440 pt List inside 40 pt horizontal safe-area padding keeps 16 pt.
  const padded = document.createElement('div')
  vi.spyOn(padded, 'getBoundingClientRect').mockReturnValue({ width: 440 } as DOMRect)
  observeListLayoutMargins(padded, 80)
  expect(padded.dataset.satinListMargins).toBe('compact')
  vi.unstubAllGlobals()
})

it('empty navigation titles resolve to inline while named and explicitly hidden titles keep their mode', () => {
  expect(screenNavigation({ title: '', display: 'large' }, undefined)?.display).toBe('inline')
  expect(screenNavigation(undefined, { titleDisplay: 'large' })?.display).toBe('inline')
  expect(screenNavigation({ title: 'Route', display: 'large' }, { title: '' })?.display).toBe(
    'inline',
  )
  expect(screenNavigation({ title: 'Route', display: 'large' }, {})?.display).toBe('large')
  expect(screenNavigation({ title: '', display: 'none' }, undefined)?.display).toBe('none')
  expect(screenNavigation({ title: ' ', display: 'large' }, undefined)?.display).toBe('large')
  const dynamic = {
    title: (params: unknown) => (params as { title: string }).title,
    display: 'large' as const,
  }
  expect(screenNavigation(dynamic, undefined, { title: '' })?.display).toBe('inline')
  expect(screenNavigation(dynamic, undefined, { title: 'Named' })?.display).toBe('large')
})

it('empty titles retain a control-demand bar and omit the bare root bar', () => {
  const scroller = mount(
    () => (
      <Screen
        title=""
        titleDisplay="large"
        toolbar={
          <ToolbarItem placement="topBarTrailing">
            <button>Menu</button>
          </ToolbarItem>
        }
      >
        <PublicList id="untitled">First row</PublicList>
      </Screen>
    ),
    { title: 'Route', display: 'large' },
  )('untitled')
  expect(
    element.querySelector<HTMLElement>('[data-satin-navigation-motion-layer]')?.dataset
      .satinScreenTitleDisplay,
  ).toBe('inline')
  expect(
    element.querySelector<HTMLElement>('[data-satin-navigation-title-layer]')?.dataset
      .satinNavigationTitleDisplay,
  ).toBe('inline')
  expect(scroller.dataset.satinListNavigation).toBe('inline')
  expect(element.querySelector('[data-satin-screen-title], [data-satin-list-title]')).toBeNull()
  expect(
    element.querySelector('[data-satin-navigation-toolbar-slot="trailing"]')?.textContent,
  ).toBe('Menu')
  act(() => root.unmount())
  root = createRoot(element)
  const scroll = mount(
    () => (
      <Screen title="" titleDisplay="large">
        <ScrollSurface id="untitled-scroll" axis="vertical">
          <p>First row</p>
        </ScrollSurface>
      </Screen>
    ),
    { title: '', display: 'large' },
  )('untitled-scroll')
  expect(scroll.dataset.satinScrollNavigation).toBe('hidden')
  expect(scroll.querySelector('h1')).toBeNull()
  act(() => root.unmount())
  root = createRoot(element)
  const absent = mount(
    () => (
      <Screen titleDisplay="large">
        <PublicList id="absent">First row</PublicList>
      </Screen>
    ),
    { title: '', display: 'large' },
  )('absent')
  expect(absent.dataset.satinScrollNavigation).toBe('hidden')
  expect(element.querySelector('[data-satin-screen-title], [data-satin-list-title]')).toBeNull()
})

it('a screen without a title keeps the inline bar geometry while it has bar items', () => {
  // iOS 27.0 native reference title-none: no title, a trailing Menu; content still insets 116 pt.
  const scroller = mount(
    () => (
      <Screen
        titleDisplay="none"
        toolbar={
          <ToolbarItem placement="topBarTrailing">
            <button>More</button>
          </ToolbarItem>
        }
      >
        <PublicList id="untitled">First row</PublicList>
      </Screen>
    ),
    { display: 'inline' },
  )('untitled')
  expect(scroller.dataset.satinListNavigation).toBe('inline')
  expect(element.querySelector('[data-satin-list-title]')).toBeNull()
})

it('draws navigationSubtitle under the inline title and under the large title', () => {
  mount(
    () => (
      <Screen title="Inbox" subtitle="12 unread" titleDisplay="large">
        <PublicList id="inbox">First row</PublicList>
      </Screen>
    ),
    { display: 'large' },
  )
  const bar = element.querySelector('[data-satin-navigation-title-content]')
  expect(bar?.querySelector('strong')?.textContent).toBe('Inbox')
  expect(bar?.querySelector('[data-satin-navigation-subtitle="true"]')?.textContent).toBe(
    '12 unread',
  )
  expect(
    element.querySelector('[data-satin-list-title] [data-satin-navigation-subtitle="large"]')
      ?.textContent,
  ).toBe('12 unread')
})

it('replaces expanded titles with intrinsic toolbar content and keeps the inline title', async () => {
  mount(
    () => (
      <Screen
        title="Messages"
        subtitle="Default subtitle"
        titleDisplay="large"
        toolbar={
          <>
            <ToolbarItem placement="largeTitle">
              <div>Avatar title</div>
            </ToolbarItem>
            <ToolbarItem placement="largeSubtitle">
              <div>Avatar subtitle</div>
            </ToolbarItem>
            <ToolbarItem placement="subtitle">
              <div>Inline subtitle</div>
            </ToolbarItem>
          </>
        }
      >
        <PublicList id="messages">First message</PublicList>
      </Screen>
    ),
    { display: 'large' },
  )
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  const expanded = element.querySelector('[data-satin-list-title]')!
  expect(expanded.textContent).toBe('Avatar titleAvatar subtitle')
  const inline = element.querySelector('[data-satin-navigation-title-content]')!
  expect(inline.textContent).toBe('MessagesInline subtitle')
})

it('reserves the measured inline subtitle stack and releases it when custom content is removed', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const height = this.textContent === 'Avatar' ? 82 : this.tagName === 'STRONG' ? 18.333333 : 0
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 440,
      bottom: height,
      width: 440,
      height,
      toJSON: () => ({}),
    }
  })
  let showSubtitle = true
  const component = () => (
    <Screen
      title="Messages"
      titleDisplay="inline"
      toolbar={
        showSubtitle ? (
          <ToolbarItem placement="subtitle">
            <div>Avatar</div>
          </ToolbarItem>
        ) : undefined
      }
    >
      <PublicList id="conversation">First message</PublicList>
    </Screen>
  )
  mount(component, { display: 'inline' })
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  const screen = element.querySelector<HTMLElement>('[data-satin-screen-container]')!
  // The scroller inherits this measured size so its first message clears all title content.
  expect(screen.style.getPropertyValue('--satin-inline-title-content-height')).toBe('100.333333px')
  showSubtitle = false
  mount(component, { display: 'inline' })
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(
    element
      .querySelector<HTMLElement>('[data-satin-screen-container]')!
      .style.getPropertyValue('--satin-inline-title-content-height'),
  ).toBe('0px')
})

it('keeps inlineLarge topBarLeading actions in the trailing group after scrolling', () => {
  const scroller = mount(
    () => (
      <Screen
        title="Messages"
        titleDisplay="inlineLarge"
        toolbar={
          <>
            <ToolbarItem placement="topBarLeading">
              <button>Compose</button>
            </ToolbarItem>
            <ToolbarItem placement="topBarTrailing">
              <button>More</button>
            </ToolbarItem>
            <ToolbarItem placement="cancellationAction">
              <button>Cancel</button>
            </ToolbarItem>
          </>
        }
      >
        <PublicList id="messages">First message</PublicList>
      </Screen>
    ),
    { display: 'inlineLarge' },
  )('messages')
  const trailing = element.querySelector('[data-satin-navigation-toolbar-slot="trailing"]')!
  expect(trailing.textContent).toBe('ComposeMore')
  expect(element.querySelector('[data-satin-navigation-toolbar-slot="leading"]')?.textContent).toBe(
    'Cancel',
  )
  act(() => {
    scroller.scrollTop = 620
    scroller.dispatchEvent(new Event('scroll'))
  })
  expect(trailing.textContent).toBe('ComposeMore')
})

it('renders each ToolbarItemGroup item and a direct ToolbarSpacer in the placement slot', () => {
  mount(
    () => (
      <Screen
        title="Toolbar"
        toolbar={
          <>
            <ToolbarItemGroup placement="topBarTrailing">
              <button>Share</button>
              <button>Add</button>
            </ToolbarItemGroup>
            <ToolbarSpacer sizing="fixed" placement="topBarTrailing" />
            <ToolbarItem placement="topBarTrailing">
              <button>More</button>
            </ToolbarItem>
          </>
        }
      >
        <PublicList id="items">First row</PublicList>
      </Screen>
    ),
    { display: 'inline' },
  )
  const slot = element.querySelector('[data-satin-navigation-toolbar-slot="trailing"]')!
  expect(
    [...slot.children].map(child =>
      child.matches('[data-satin-toolbar-item="item"]')
        ? child.textContent
        : child.getAttribute('data-satin-toolbar-spacer'),
    ),
  ).toEqual(['Share', 'Add', 'fixed', 'More'])
})

it('a top safeAreaInset keeps its List primary and puts the accessory after it on the top edge', () => {
  // iOS 27 native reference inset-top: the List still spans the screen under the bar and the banner
  // (adjusted inset 168.33 = 116 + 44.33 + 8); the banner sits on the safe area's top edge.
  const list = mount(
    () => (
      <Screen title="Inset" titleDisplay="inline">
        <SafeAreaInset edge="top" content={<div>Banner</div>}>
          <PublicList id="rows">Row 1</PublicList>
        </SafeAreaInset>
      </Screen>
    ),
    { display: 'inline' },
  )('rows')
  expect(list.dataset.satinPrimary).toBe('true')
  expect(list.dataset.satinListNavigation).toBe('inline')
  const inset = list.closest<HTMLElement>('[data-satin-safe-area-inset]')!
  expect(inset.dataset.satinSafeAreaInset).toBe('top')
  expect(inset.style.getPropertyValue('--satin-inset-spacing')).toBe('8px')
  expect(inset.lastElementChild?.getAttribute('data-satin-inset-accessory')).toBe('top')
})

it('safeAreaPadding and contentMargins reach the next scroll view and stop at it', () => {
  // iOS 27 native reference padding / margins-list: `.safeAreaPadding(.horizontal, 40)` + `(.top, 20)` insets
  // the content 40 pt each side and 20 pt below the bar; a nested scroll view is inside the
  // padded content, so it gets none of it.
  const find = mount(
    () => (
      <Screen title="Padding" titleDisplay="inline">
        <SafeAreaPadding edges="top" length={20}>
          <SafeAreaPadding edges="horizontal" length={40}>
            <ContentMargins edges="leading" length={10}>
              <ScrollSurface id="cards" axis="vertical">
                <p>Card 1</p>
                <ScrollSurface id="carousel" axis="horizontal">
                  <p>Item</p>
                </ScrollSurface>
              </ScrollSurface>
            </ContentMargins>
          </SafeAreaPadding>
        </SafeAreaPadding>
      </Screen>
    ),
    { display: 'inline' },
  )
  const cards = find('cards')
  expect(cards.dataset.satinSafeAreaExtra).toBe('true')
  expect(cards.style.getPropertyValue('--satin-extra-top')).toBe('20px')
  expect(cards.style.getPropertyValue('--satin-extra-leading')).toBe('40px')
  expect(cards.style.getPropertyValue('--satin-extra-trailing')).toBe('40px')
  expect(cards.style.getPropertyValue('--satin-content-margin-leading')).toBe('10px')
  // contentMargins is an environment value: the nested scroll view keeps it, but no padding.
  const carousel = find('carousel')
  expect(carousel.style.getPropertyValue('--satin-extra-leading')).toBe('0px')
  expect(carousel.style.getPropertyValue('--satin-content-margin-leading')).toBe('10px')
})

it('IgnoresSafeArea runs a primary scroll view under the bar; safeAreaBar has no spacing', () => {
  const find = mount(
    () => (
      <Screen title="Bar" titleDisplay="inline">
        <SafeAreaBar edge="top" content={<div>Filter</div>}>
          <IgnoresSafeArea edges="top">
            <ScrollSurface id="photos" axis="vertical">
              <p>Photo 1</p>
            </ScrollSurface>
          </IgnoresSafeArea>
        </SafeAreaBar>
      </Screen>
    ),
    { display: 'inline' },
  )
  const photos = find('photos')
  expect(photos.dataset.satinScrollNavigation).toBe('ignored')
  const bar = photos.closest<HTMLElement>('[data-satin-safe-area-inset]')!
  expect(bar.dataset.satinSafeAreaBar).toBe('top')
  expect(bar.style.getPropertyValue('--satin-inset-spacing')).toBe('0px')
})

it('a standalone ScrollView defaults to vertical and can scroll back to its top', () => {
  const handle = { current: null } as {
    current: import('./ScrollSurface.tsx').ScrollSurfaceHandle | null
  }
  act(() =>
    root.render(
      <ScrollSurface id="onboarding" ref={handle}>
        <p>Welcome</p>
      </ScrollSurface>,
    ),
  )
  const scroller = element.querySelector<HTMLElement>('[data-satin-scroll="onboarding"]')!
  expect(scroller.textContent).toBe('Welcome')
  scroller.scrollTop = 120
  handle.current!.scrollToTop()
  expect(scroller.scrollTop).toBe(0)
})

it('a screen ScrollView defaults to vertical and displays its large navigation title', () => {
  const scroller = mount(
    () => (
      <Screen title="Library" titleDisplay="large">
        <ScrollSurface id="default-axis">
          <p>Content</p>
        </ScrollSurface>
      </Screen>
    ),
    {},
  )('default-axis')
  expect(scroller.querySelector('h1')?.textContent).toBe('Library')
})

it('List can reveal its parent background without removing row backgrounds', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  try {
    const scroller = mount(
      () => (
        <PublicList id="transparent" scrollContentBackground="hidden">
          <Section>
            <p>Row</p>
          </Section>
        </PublicList>
      ),
      {},
    )('transparent')
    expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(
      getComputedStyle(scroller).backgroundColor,
    )
    const rows = scroller.querySelector<HTMLElement>('[data-satin-section-rows]')!
    expect(['#fff', '#ffffff', 'rgb(255, 255, 255)']).toContain(
      getComputedStyle(rows).backgroundColor,
    )
  } finally {
    style.remove()
  }
})

it('custom List section spacing changes adjacent gaps and retains the terminal inset', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  try {
    const scroller = mount(
      () => (
        <Screen title="Library" titleDisplay="large">
          <PublicList id="spacing" listSectionSpacing={12}>
            <Section>
              <p>First</p>
            </Section>
            <Section>
              <p>Last</p>
            </Section>
          </PublicList>
        </Screen>
      ),
      {},
    )('spacing')
    const sections = scroller.querySelectorAll('section')
    expect(getComputedStyle(sections[0]!).marginBottom).toBe('12px')
    expect(getComputedStyle(sections[1]!).marginBottom).toBe('20px')
  } finally {
    style.remove()
  }
})

it('a run of direct List rows takes the List section spacing to the next group', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  try {
    for (const spacing of [12, 24]) {
      const id = `direct-${spacing}`
      const scroller = mount(
        () => (
          <PublicList id={id} listSectionSpacing={spacing}>
            <p>Lone before plain</p>
            <Section>
              <p>Plain</p>
            </Section>
            <p>Lone before titled</p>
            <Section header="Titled">
              <p>Last</p>
            </Section>
          </PublicList>
        ),
        {},
      )(id)
      const groupEnds = scroller.querySelectorAll(
        '[data-satin-list-direct-row][data-satin-row-group-end]',
      )
      const sections = scroller.querySelectorAll('section')
      expect(groupEnds).toHaveLength(2)
      for (const end of groupEnds) {
        expect(getComputedStyle(end).marginBlockEnd).toBe(`${spacing}px`)
        expect(getComputedStyle(end).marginBlockEnd).toBe(
          getComputedStyle(sections[0]!).marginBottom,
        )
      }
    }
  } finally {
    style.remove()
  }
})

// Native iOS 27: a run of direct rows ends with the section gap, 35 pt before an untitled group
// and 18 pt plus the header's own allocation before a titled one; compact gives 12 and 6.33 pt.
it.each([
  ['default', '35px', '18px'],
  ['compact', '12px', '6.333333px'],
] as const)(
  'a run of direct List rows takes the %s section gaps, shorter before a titled section',
  (spacing, untitled, titled) => {
    const style = document.createElement('style')
    style.textContent = frameworkStyleDeclarations()
    document.head.append(style)
    try {
      const id = `direct-${spacing}`
      const scroller = mount(
        () => (
          <PublicList id={id} listSectionSpacing={spacing}>
            <p>Lone before plain</p>
            <Section>
              <p>Plain</p>
            </Section>
            <p>Lone before titled</p>
            <Section header="Titled">
              <p>Last</p>
            </Section>
          </PublicList>
        ),
        {},
      )(id)
      // The List declares no custom spacing with `initial`, which browsers treat as unset. The
      // DOM emulator keeps it as a literal value, so remove it to read the browser's cascade.
      scroller.style.removeProperty('--satin-list-section-spacing')
      const [beforeUntitled, beforeTitled] = scroller.querySelectorAll(
        '[data-satin-list-direct-row][data-satin-row-group-end]',
      )
      expect(getComputedStyle(beforeUntitled!).marginBlockEnd).toBe(untitled)
      expect(getComputedStyle(beforeTitled!).marginBlockEnd).toBe(titled)
    } finally {
      style.remove()
    }
  },
)

// Native iOS 27: plain lists have no gap between groups; grouped gaps are wider than inset
// grouped. Sections and runs of direct rows share each style's gaps.
it.each(['insetGrouped', 'grouped', 'plain'] as const)(
  'a %s List spaces sections and runs of direct rows alike',
  listStyle => {
    const style = document.createElement('style')
    style.textContent = frameworkStyleDeclarations()
    document.head.append(style)
    try {
      const id = `groups-${listStyle}`
      const scroller = mount(
        () => (
          <PublicList id={id} listStyle={listStyle}>
            <p>Lone before untitled</p>
            <Section>
              <p>Untitled before untitled</p>
            </Section>
            <Section>
              <p>Untitled before titled</p>
            </Section>
            <Section header="Titled">
              <p>Titled</p>
            </Section>
            <p>Lone before titled</p>
            <Section header="Titled again">
              <p>Last</p>
            </Section>
          </PublicList>
        ),
        {},
      )(id)
      // `initial` means unset to browsers; the DOM emulator keeps it literally.
      scroller.style.removeProperty('--satin-list-section-spacing')
      const [loneUntitled, loneTitled] = scroller.querySelectorAll(
        '[data-satin-list-direct-row][data-satin-row-group-end]',
      )
      const sections = scroller.querySelectorAll('section')
      const gap = (element: Element, logical = false) =>
        logical ? getComputedStyle(element).marginBlockEnd : getComputedStyle(element).marginBottom
      expect(gap(loneUntitled!, true)).toBe(gap(sections[0]!))
      // A titled group's header takes part of the space, so its gap differs from the plain one.
      expect(gap(loneTitled!, true)).not.toBe(gap(loneUntitled!, true))
      if (listStyle === 'plain') expect(gap(sections[0]!)).toBe('0px')
      if (listStyle === 'grouped') expect(parseFloat(gap(sections[0]!))).toBeGreaterThan(35)
    } finally {
      style.remove()
    }
  },
)

it('bare searchable keeps empty-query browsing mounted and interactive', () => {
  function Browse() {
    const [count, setCount] = useState(0)
    const searching = useIsSearching()
    return (
      <button data-browse onClick={() => setCount(count + 1)}>
        {searching ? 'Searching' : 'Browsing'} {count}
      </button>
    )
  }
  mount(
    () => (
      <Screen title="Inbox" titleDisplay="inline">
        <PublicList
          id="search-default"
          searchable={{ text: '', onTextChange() {}, placement: 'navigationBarDrawer' }}
        >
          <Browse />
        </PublicList>
      </Screen>
    ),
    { display: 'inline' },
  )
  const button = element.querySelector<HTMLButtonElement>('[data-browse]')!
  act(() => button.click())
  act(() => element.querySelector<HTMLInputElement>('input')!.focus())
  expect(element.querySelector('[data-browse]')).toBe(button)
  expect(button.closest('[style*="display: none"]')).toBeNull()
  expect(button.textContent).toBe('Searching 1')
  act(() => button.click())
  expect(button.textContent).toBe('Searching 2')
})

it('a searchable child chooses its own content and dismisses through the environment', () => {
  function Content() {
    const searching = useIsSearching()
    const dismiss = useDismissSearch()
    return searching ? (
      <button data-exit onClick={dismiss}>
        Recent searches
      </button>
    ) : (
      <p data-inbox>Inbox</p>
    )
  }
  mount(
    () => (
      <Screen title="Inbox" titleDisplay="inline">
        <PublicList
          id="search-composed"
          searchable={{ text: '', onTextChange() {}, placement: 'navigationBarDrawer' }}
        >
          <Content />
        </PublicList>
      </Screen>
    ),
    { display: 'inline' },
  )
  expect(element.querySelector('[data-inbox]')).not.toBeNull()
  act(() => element.querySelector<HTMLInputElement>('input')!.focus())
  expect(element.querySelector('[data-inbox]')).toBeNull()
  act(() => element.querySelector<HTMLButtonElement>('[data-exit]')!.click())
  expect(element.querySelector('[data-inbox]')).not.toBeNull()
  expect(element.querySelector('[data-exit]')).toBeNull()
  expect(document.activeElement?.tagName).not.toBe('INPUT')
})

it('admits targets in a plain ScrollView without a positioning option or ref', () => {
  const scroller = mount(
    () => (
      <ScrollSurface id="reader">
        <ScrollTarget id="chapter">Chapter</ScrollTarget>
      </ScrollSurface>
    ),
    { display: 'large' },
  )('reader')
  expect(scroller.querySelector('[data-satin-scroll-target="chapter"]')?.textContent).toBe(
    'Chapter',
  )
})

it('G8 lets a horizontal carousel inherit its vertical target context', () => {
  const scroller = mount(
    () => (
      <ScrollSurface id="outer">
        <ScrollSurface id="carousel" axis="horizontal">
          <ScrollTarget id="card">Card</ScrollTarget>
        </ScrollSurface>
      </ScrollSurface>
    ),
    { display: 'inline' },
  )('outer')
  expect(scroller.querySelector('[data-satin-scroll-target="card"]')?.textContent).toBe('Card')
})
it('G9 keeps draft DOM state when the first target appears and the last target disappears', () => {
  let show!: (value: boolean) => void
  const scroller = mount(
    () => {
      const [visible, setVisible] = useState(false)
      show = setVisible
      return (
        <ScrollSurface id="stable">
          <input defaultValue="Original" />
          {visible && <ScrollTarget id="new">New</ScrollTarget>}
        </ScrollSurface>
      )
    },
    { display: 'inline' },
  )('stable')
  const input = scroller.querySelector('input')!
  input.value = 'Unsubmitted draft'
  act(() => show(true))
  expect(scroller.querySelector('input')).toBe(input)
  expect(scroller.querySelector('input')!.value).toBe('Unsubmitted draft')
  act(() => show(false))
  expect(scroller.querySelector('input')).toBe(input)
  expect(scroller.querySelector('input')!.value).toBe('Unsubmitted draft')
})

it.each(['aria-label', 'aria-labelledby'] as const)(
  'reference keeps %s on the semantic list',
  attribute => {
    const scroller = mount(
      () => (
        <List id="named" {...{ [attribute]: 'reading-label' }}>
          <Section header="Group">
            <p>Row</p>
          </Section>
        </List>
      ),
      { display: 'inline' },
    )('named')
    const list = scroller.querySelector('[role="list"]')!
    expect(list.getAttribute(attribute)).toBe('reading-label')
    expect(scroller.getAttribute(attribute)).toBeNull()
  },
)
it('reference keeps a plain List in block flow when its first target mounts', () => {
  let show!: (value: boolean) => void
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  try {
    const scroller = mount(
      () => {
        const [visible, setVisible] = useState(false)
        show = setVisible
        return (
          <List id="flow">
            <Section header="One">
              <p>First</p>
            </Section>
            <Section header="Two">
              <p>Second</p>
            </Section>
            {visible && (
              <ScrollTarget id="marker" style={{ position: 'absolute', width: 0, height: 0 }} />
            )}
          </List>
        )
      },
      { display: 'inline' },
    )('flow')
    const content = scroller.querySelector<HTMLElement>('[data-satin-scroll-content]')!
    expect(getComputedStyle(content).display).toBe('flow-root')
    act(() => show(true))
    expect(getComputedStyle(content).display).toBe('flow-root')
    expect(Number.parseFloat(getComputedStyle(content).minHeight)).toBe(0)
  } finally {
    style.remove()
  }
})
it('reference leaves native anchoring on ancestor and plain target scrollers', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  try {
    const outer = mount(
      () => (
        <ScrollSurface id="outer">
          <ScrollSurface id="plain">
            <ScrollTarget id="row">Row</ScrollTarget>
          </ScrollSurface>
          <ScrollSurface id="owned" maintainVisibleContentPosition>
            <ScrollTarget id="owned-row">Owned</ScrollTarget>
          </ScrollSurface>
        </ScrollSurface>
      ),
      { display: 'inline' },
    )('outer')
    expect(getComputedStyle(outer).overflowAnchor).not.toBe('none')
    expect(
      getComputedStyle(outer.querySelector('[data-satin-scroll="plain"]')!).overflowAnchor,
    ).not.toBe('none')
    expect(
      getComputedStyle(outer.querySelector('[data-satin-scroll="owned"]')!).overflowAnchor,
    ).toBe('none')
  } finally {
    style.remove()
  }
})

it('reference falls back to pixels when a plain cold surface still has no controller or target', () => {
  vi.useFakeTimers()
  const registry = createScrollSurfaceRegistry({ development: false })
  registry.setUncovered(true)
  registry.restore(new Map([['cold', { x: 0, y: 800, anchor: { id: 'late', top: 0 } }]]))
  try {
    act(() =>
      root.render(
        <SystemScrollRegistryContext value={registry}>
          <ScrollSurface id="cold">
            <p>Loading</p>
          </ScrollSurface>
        </SystemScrollRegistryContext>,
      ),
    )
    const surface = element.querySelector<HTMLElement>('[data-satin-scroll="cold"]')!
    Object.defineProperties(surface, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 2000 },
    })
    surface.scrollTo = options => {
      surface.scrollTop = (options as ScrollToOptions).top ?? 0
    }
    act(() => vi.advanceTimersByTime(301))
    expect(surface.scrollTop).toBe(800)
    expect(registry.capture({ preservePending: true }).get('cold')?.anchor).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})
