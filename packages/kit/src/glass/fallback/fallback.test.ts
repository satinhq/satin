// @vitest-environment happy-dom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { fallbackGlassRequested, requestedCssMaterial } from './selection.ts'
import { FallbackGlassRuntime } from './runtime.ts'
import { FallbackMaterial } from './material.ts'
import {
  TabMotion,
  TAB_COMPACT_PHONE_MOTION,
  TAB_INTERACTIVE_MOTION,
} from '../../../../glass/dist/lens/tabMotion.js'
import { NATIVE_HELD_PHONE_COMPACT } from '../../../../glass/dist/webgpu/interactionProfiles.js'
import { createRenderSpecs, type RuntimeGeometry, type RuntimeOptions } from '../renderSpecs.ts'
import { ProductionGlassRuntime } from '../webgpu/production.ts'
import { TabBarMinimization, type TabBarMinimizeBehavior } from '../../tabs/tabMinimization.ts'
import { observeNativeScroll } from '../../scroll/nativeScroll.ts'
import { FallbackRegions } from './regions.ts'
import { holdPresentationForGlass } from '../../presentation/glassReady.ts'
import { GlassRegionRegistry } from '../../../../glass/dist/regionRegistry.js'
import { FallbackCanvasOwnership } from './canvasOwnership.ts'
import { setGlassShapeTrack } from '../shapeTrackRegistry.ts'
import { tabTouch } from '../../../test/tabTouch.ts'
import { droppingKnots, largestDrift, sampleTimes, valuesAt } from '../../../test/sampledTracks.ts'

afterEach(() => {
  delete document.documentElement.dataset.satinGlass
  window.history.replaceState(null, '', '/')
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('requires explicit selection even when WebGPU is unavailable, and allows a URL kill switch', () => {
  // Explicit fallback is a separate mode; internal strict builds forbid it.
  vi.stubEnv('SATIN_STRICT_GLASS', '')
  expect(fallbackGlassRequested()).toBe(false)
  document.documentElement.dataset.satinGlass = 'fallback'
  expect(fallbackGlassRequested()).toBe(true)
  window.history.replaceState(null, '', '/?glass=webgpu')
  expect(fallbackGlassRequested()).toBe(false)
  window.history.replaceState(null, '', '/?glass=fallback')
  expect(fallbackGlassRequested()).toBe(true)
})

it('selects each CSS material by name, and nothing when unset', () => {
  vi.stubEnv('SATIN_STRICT_GLASS', '')
  expect(requestedCssMaterial()).toBe(null)
  for (const value of ['fallback', 'flat'] as const) {
    document.documentElement.dataset.satinGlass = value
    expect(requestedCssMaterial()).toBe(value)
    expect(fallbackGlassRequested()).toBe(true)
  }
  window.history.replaceState(null, '', '/?glass=webgpu')
  expect(requestedCssMaterial()).toBe(null)
  delete document.documentElement.dataset.satinGlass
  window.history.replaceState(null, '', '/?glass=flat')
  expect(requestedCssMaterial()).toBe('flat')
  // Strict glass (a strict build) wins over the measuring setting too.
  vi.stubEnv('SATIN_STRICT_GLASS', '1')
  expect(requestedCssMaterial()).toBe(null)
})

it('draws the flat material with the same fill and nothing sampled behind it', () => {
  const spec = {
    frameX: 0,
    frameY: 0,
    shape: { first: { centerX: 150, centerY: 31, halfWidth: 150, halfHeight: 31, radius: 31 } },
  } as import('../../../../glass/dist/renderSpecs.js').SurfaceRenderSpec
  const part = (sampled?: boolean) => {
    const host = document.createElement('div')
    document.body.append(host)
    const material = new FallbackMaterial(host, sampled === undefined ? undefined : { sampled })
    material.paint(spec, 'light')
    return material.element.firstElementChild as HTMLElement
  }
  const blurred = part()
  const flat = part(false)
  expect(blurred.style.backdropFilter).toBe('blur(18px) saturate(1.4)')
  expect(flat.style.backdropFilter).toBe('none')
  expect(flat.style.background).toBe(blurred.style.background)
})

it('paints registered sheet corners without a GPU and removes material with its owner', () => {
  const host = document.createElement('div')
  document.body.append(host)
  Object.defineProperties(host, { offsetWidth: { value: 320 }, offsetHeight: { value: 400 } })
  const canvas = document.createElement('canvas')
  host.append(canvas)
  const registry = new GlassRegionRegistry()
  const unregister = registry.register({
    id: 'sheet',
    element: host,
    canvas,
    descriptor: {
      id: 'sheet',
      shape: { kind: 'roundedRectangle', cornerRadius: 30, bottomCornerRadius: 12 },
      material: { variant: 'regular', interactive: false, treatment: 'sheet' },
    },
  })
  const fallback = new FallbackRegions(registry, 'light')
  expect(canvas.style.visibility).toBe('hidden')
  const material = host.querySelector<HTMLElement>('[data-satin-fallback-material] > div')!
  expect(material.style.width).toBe('320px')
  expect(material.style.borderRadius).toBe('30px 30px 12px 12px')
  const light = material.style.background
  fallback.setAppearance('dark')
  expect(material.style.background).not.toBe(light)
  unregister()
  fallback.refresh()
  expect(canvas.style.visibility).toBe('')
  expect(host.querySelector('[data-satin-fallback-material]')).toBeNull()
  fallback.dispose()
})

it('paints a popover pointer in the same material aperture above or below its body', () => {
  const host = document.createElement('div')
  document.body.append(host)
  Object.defineProperties(host, { offsetWidth: { value: 240 }, offsetHeight: { value: 100 } })
  host.style.setProperty('--satin-popover-arrow', 'top 120')
  const canvas = document.createElement('canvas')
  host.append(canvas)
  const registry = new GlassRegionRegistry()
  registry.register({
    id: 'popover',
    element: host,
    canvas,
    descriptor: {
      id: 'popover',
      shape: { kind: 'roundedRectangle', cornerRadius: 30 },
      material: { variant: 'regular', interactive: false, treatment: 'confirmation' },
    },
  })
  const fallback = new FallbackRegions(registry, 'light')
  const material = host.querySelector<HTMLElement>('[data-satin-fallback-material] > div')!
  expect(material.style.height).toBe('114px')
  expect(material.style.transform).toBe('translate3d(0px,-14px,0)')
  expect(material.style.clipPath).toContain('L 120 0')
  expect(material.style.background).toMatch(/rgba?\(/)
  expect(material.querySelector('path')?.getAttribute('d')).toContain('L 120 0')
  host.style.setProperty('--satin-popover-arrow', 'bottom 80')
  fallback.refresh()
  expect(material.style.transform).toBe('translate3d(0px,0px,0)')
  expect(material.style.clipPath).toContain('L 80 114')
  expect(host.querySelectorAll('[data-satin-fallback-material] > div')).toHaveLength(1)
  host.style.removeProperty('--satin-popover-arrow')
  fallback.refresh()
  expect(material.style.height).toBe('100px')
  expect(material.style.clipPath).toBe('none')
  expect(material.querySelector('svg')).toBeNull()
  fallback.dispose()
})

it('releases a held presentation only after CSS material commits for that show', async () => {
  const panel = document.createElement('div')
  panel.dataset.satinGlassRegionId = 'menu'
  Object.defineProperties(panel, { offsetWidth: { value: 200 }, offsetHeight: { value: 100 } })
  const canvas = document.createElement('canvas')
  canvas.dataset.satinGlassRegionCanvas = 'true'
  panel.append(canvas)
  document.body.append(panel)
  const registry = new GlassRegionRegistry()
  const unregister = registry.register({
    id: 'menu',
    element: panel,
    canvas,
    descriptor: {
      id: 'menu',
      shape: 'capsule',
      material: { variant: 'regular', interactive: false },
    },
  })
  const fallback = new FallbackRegions(registry, 'light')
  const ready = vi.fn()
  const release = holdPresentationForGlass(panel, null, [], registry.invalidate, ready)
  expect(ready).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(panel.hasAttribute('data-satin-glass-hold')).toBe(false))
  expect(ready).toHaveBeenCalledOnce()
  release()
  unregister()
  fallback.dispose()
})

it('joins the original aperture timeline when GPU demotes during toolbar travel', () => {
  const host = document.createElement('div')
  document.body.append(host)
  Object.defineProperties(host, { offsetWidth: { value: 120 }, offsetHeight: { value: 44 } })
  const canvas = document.createElement('canvas')
  host.append(canvas)
  const registry = new GlassRegionRegistry()
  registry.register({
    id: 'toolbar',
    element: host,
    canvas,
    descriptor: {
      id: 'toolbar',
      shape: 'capsule',
      material: { variant: 'regular', interactive: false },
    },
  })
  const play = vi.spyOn(FallbackMaterial.prototype, 'play').mockResolvedValue(undefined)
  const epoch = performance.timeOrigin + performance.now() - 120
  setGlassShapeTrack(host, {
    epoch,
    duration: 240,
    frames: [
      { x: 80, y: 0, width: 40, height: 44 },
      { x: 0, y: 0, width: 120, height: 44 },
    ],
    radii: [7, 20],
  })
  const fallback = new FallbackRegions(registry, 'light')
  expect(play).toHaveBeenCalledOnce()
  const [specs, duration, start] = play.mock.calls[0]!
  expect(duration).toBe(240)
  expect(start).toBeCloseTo(epoch - performance.timeOrigin, 4)
  expect(specs[0]!.shape.first.halfWidth).toBe(20)
  expect(specs[0]!.shape.first.radius).toBe(7)
  expect(specs[1]!.shape.first.halfWidth).toBe(60)
  expect(specs[1]!.shape.first.radius).toBe(20)
  fallback.refresh()
  expect(play).toHaveBeenCalledOnce()
  fallback.dispose()
})

it('moves the held tab lens with the finger and returns a cancelled drag to the committed tab', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const geometry: RuntimeGeometry = {
    bottomInset: 0,
    circleSize: 48,
    circleY: 0,
    dockHeight: 62,
    dockRadius: 31,
    dockWidth: 300,
    dockX: 0,
    dockY: 0,
    height: 800,
    leftX: 0,
    physicalTopInset: 0,
    rightX: 0,
    surfaceMode: 'chrome',
    width: 400,
    tabBarCentres: [50, 150, 250],
    tabBarSelectedIndex: 0,
    tabBarPillWidth: 94,
    tabBarPillHeight: 54,
    tabBarPillCenterY: 31,
  }
  const tab = new TabMotion(TAB_INTERACTIVE_MOTION)
  tab.configure([50, 150, 250], 94, 54, 300)
  const thumb = new FallbackMaterial(host)
  const runtime = Object.create(FallbackGlassRuntime.prototype) as FallbackGlassRuntime
  Object.assign(runtime, {
    tab,
    thumb,
    options: { geometry, appearance: 'light' },
    minimizeDom: { inkTransformed: false },
    dockSpec: () => createRenderSpecs(geometry, 'light').find(spec => spec.id === 'dock')!,
  })
  let now = 100
  let next: FrameRequestCallback | undefined
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    next = callback
    return 1
  })
  const advance = (frames: number) => {
    for (let index = 0; index < frames; index++) {
      now += 1000 / 60
      const callback = next
      next = undefined
      callback?.(now)
    }
  }
  const center = () => {
    const part = host.querySelector<HTMLElement>('[data-satin-fallback-material] > div')!
    return (
      Number(/translate3d\(([^p]+)/.exec(part.style.transform)![1]) +
      parseFloat(part.style.width) / 2
    )
  }
  runtime.tabPointerDown(50, 0)
  advance(12)
  const held = center()
  runtime.tabPointerMove(210)
  advance(12)
  expect(center()).toBeGreaterThan(held + 100)
  runtime.tabPointerUp(true)
  advance(90)
  expect(center()).toBeCloseTo(50, 0)
  thumb.dispose()
})

function disabledTabRig(phone: boolean) {
  const host = document.createElement('div')
  document.body.append(host)
  const pill = phone ? { width: 92, height: 53.5 } : { width: 94, height: 54 }
  const geometry: RuntimeGeometry = {
    bottomInset: 0,
    circleSize: 48,
    circleY: 0,
    dockHeight: 62,
    dockRadius: 31,
    dockWidth: 300,
    dockX: 0,
    dockY: 0,
    height: 800,
    leftX: 0,
    physicalTopInset: 0,
    rightX: 0,
    surfaceMode: 'chrome',
    width: 400,
    tabBarCentres: [50, 150, 250],
    tabBarSelectedIndex: 0,
    tabBarPillWidth: pill.width,
    tabBarPillHeight: pill.height,
    tabBarPillCenterY: 31,
  }
  const tab = phone
    ? new TabMotion(TAB_COMPACT_PHONE_MOTION, NATIVE_HELD_PHONE_COMPACT)
    : new TabMotion(TAB_INTERACTIVE_MOTION)
  tab.configure([50, 150, 250], pill.width, pill.height, 300, {
    selected: 0,
    ...(phone
      ? { parameters: TAB_COMPACT_PHONE_MOTION, heldGeometry: NATIVE_HELD_PHONE_COMPACT }
      : {}),
  })
  const thumb = new FallbackMaterial(host)
  const dock = document.createElement('div')
  const buttons = [0, 1, 2].map(index => {
    const button = document.createElement('button')
    button.dataset.tabIndex = String(index)
    dock.append(button)
    return button
  })
  const activated: number[] = []
  const runtime = Object.create(FallbackGlassRuntime.prototype) as FallbackGlassRuntime
  Object.assign(runtime, {
    tab,
    thumb,
    options: {
      geometry,
      appearance: 'light',
      elements: { chrome: { dock } },
      onTabActivated: (index: number) => activated.push(index),
    },
    minimizeDom: { inkTransformed: false },
    dockSpec: () => createRenderSpecs(geometry, 'light').find(spec => spec.id === 'dock')!,
  })
  let now = 100
  let next: FrameRequestCallback | undefined
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    next = callback
    return 1
  })
  const advance = (frames: number) => {
    for (let index = 0; index < frames; index++) {
      now += 1000 / 60
      const callback = next
      next = undefined
      callback?.(now)
    }
  }
  const center = () => {
    const part = host.querySelector<HTMLElement>('[data-satin-fallback-material] > div')!
    return (
      Number(/translate3d\(([^p]+)/.exec(part.style.transform)![1]) +
      parseFloat(part.style.width) / 2
    )
  }
  return { runtime, buttons, activated, advance, center, dispose: () => thumb.dispose() }
}

it('returns the lens to the selected tab and commits nothing when a release lands on a disabled tab', () => {
  const rig = disabledTabRig(false)
  rig.buttons[2]!.disabled = true
  rig.runtime.tabPointerDown(50, 0)
  rig.advance(12)
  rig.runtime.tabPointerMove(250)
  rig.advance(12)
  // Released over the disabled third tab: no tab is activated and the lens goes home.
  rig.runtime.tabPointerUp(false)
  rig.advance(90)
  expect(rig.activated).toEqual([])
  expect(rig.center()).toBeCloseTo(50, 0)
  rig.dispose()
})

it('cancels a tap that resolves by position onto a disabled neighbour on a phone bar', () => {
  const rig = disabledTabRig(true)
  rig.buttons[1]!.disabled = true
  rig.runtime.tabPointerDown(150, 1)
  rig.advance(3)
  rig.runtime.tabPointerUp(false)
  rig.advance(90)
  expect(rig.activated).toEqual([])
  expect(rig.center()).toBeCloseTo(50, 0)
  rig.dispose()
})

it('cancels a release on a tab that became disabled while the lens travelled to it', () => {
  const rig = disabledTabRig(false)
  rig.runtime.tabPointerDown(250, 2)
  rig.advance(6)
  expect(rig.center()).toBeGreaterThan(60)
  rig.buttons[2]!.disabled = true
  rig.runtime.tabPointerUp(false)
  rig.advance(90)
  expect(rig.activated).toEqual([])
  expect(rig.center()).toBeCloseTo(50, 0)
  rig.dispose()
})

it.each([0, -30_000, 30_000])(
  'keeps material on the ink document timeline after a %s ms clock shift',
  drift => {
    vi.spyOn(performance, 'now').mockReturnValue(40_000)
    vi.spyOn(document, 'timeline', 'get').mockReturnValue({
      currentTime: 40_000 + drift,
    } as DocumentTimeline)
    const animations: Animation[] = []
    const tracks: Keyframe[][] = []
    vi.spyOn(Element.prototype, 'animate').mockImplementation((_frames, _options) => {
      tracks.push(_frames as Keyframe[])
      const animation = {
        startTime: null,
        finished: new Promise(() => {}),
        cancel: vi.fn(),
      } as unknown as Animation
      animations.push(animation)
      return animation
    })
    const host = document.createElement('div')
    document.body.append(host)
    const material = new FallbackMaterial(host)
    const spec = {
      frameX: 0,
      frameY: 0,
      shape: {
        first: { centerX: 150, centerY: 31, halfWidth: 150, halfHeight: 31, radius: 31 },
      },
    } as import('../../../../glass/dist/renderSpecs.js').SurfaceRenderSpec
    const compact = {
      ...spec,
      shape: {
        ...spec.shape,
        first: {
          centerX: 31,
          centerY: 31,
          halfWidth: 24,
          halfHeight: 24,
          radius: 24,
        },
      },
    }
    void material.play([spec, compact], 894, 39_900, 'dark')
    expect(animations[0]!.startTime).toBe(39_900 + drift)
    expect(tracks[0]!.map(frame => frame.width)).toEqual(['300px', '48px'])
    void material.play([compact, spec], 600, 40_000, 'dark')
    expect(animations[0]!.cancel).toHaveBeenCalledOnce()
    expect(animations[1]!.startTime).toBe(40_000 + drift)
    expect(tracks[1]!.map(frame => frame.width)).toEqual(['48px', '300px'])
    material.dispose()
  },
)

function tabFixture(finished = new Promise<void>(() => {})) {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  onTestFinished(() => {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts)
    else Reflect.deleteProperty(document, 'fonts')
  })
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: Promise.resolve() },
  })
  class Effect {
    frames: Keyframe[]
    constructor(frames: Keyframe[]) {
      this.frames = frames
    }
    setKeyframes(frames: Keyframe[]) {
      this.frames = frames
    }
  }
  vi.stubGlobal('KeyframeEffect', Effect)
  vi.spyOn(Element.prototype, 'animate').mockImplementation(
    frames =>
      ({
        effect: new Effect(frames as Keyframe[]),
        cancel() {},
        finished,
        startTime: 0,
      }) as unknown as Animation,
  )
  const shell = document.createElement('main')
  shell.dataset.satinLiquid = 'consumer'
  const dock = document.createElement('div')
  dock.innerHTML =
    '<div class="satin-lens-tab-ink-clip"></div><div class="satin-lens-tab-ink-plane"></div><button role="tab"><small>Home</small></button>'
  const canvas = document.createElement('canvas')
  const rimCanvas = document.createElement('canvas')
  const lift = document.createElement('canvas')
  lift.dataset.satinGlassLift = 'chrome'
  lift.style.visibility = 'visible'
  const appCanvas = document.createElement('canvas')
  const scroller = document.createElement('div')
  Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 800 } })
  shell.append(dock, canvas, rimCanvas, lift, appCanvas, scroller)
  document.body.append(shell)
  const geometry: RuntimeGeometry = {
    bottomInset: 0,
    circleSize: 48,
    circleY: 0,
    dockHeight: 62,
    dockRadius: 31,
    dockWidth: 300,
    dockX: 0,
    dockY: 700,
    height: 800,
    leftX: 0,
    physicalTopInset: 0,
    rightX: 0,
    surfaceMode: 'chrome',
    width: 400,
    tabBarCentres: [50, 150, 250],
    tabBarSelectedIndex: 0,
    tabBarPillWidth: 94,
    tabBarPillHeight: 54,
    tabBarPillCenterY: 31,
  }
  const play = vi.spyOn(FallbackMaterial.prototype, 'play').mockResolvedValue(undefined)
  const options = {
    geometry,
    appearance: 'dark',
    elements: { chrome: { dock }, band: { canvas, rimCanvas }, scroller, contentHost: scroller },
  } as unknown as RuntimeOptions
  return { options, dock, scroller, play, canvas, rimCanvas, lift, appCanvas }
}

/** These fixtures exercise the scroll rule, so they opt in the way an app's TabView does. */
async function mountFallbackTabs(behavior: TabBarMinimizeBehavior | 'unset' = 'onScrollDown') {
  const fixture = tabFixture()
  const runtime = await FallbackGlassRuntime.create(fixture.options)
  if (behavior !== 'unset') runtime.setTabBarMinimizeBehavior(behavior)
  return { ...fixture, runtime }
}

function scrollDown(scroller: HTMLElement) {
  tabTouch(scroller, 'touchstart', 1, 650)
  tabTouch(scroller, 'touchmove', 1, 550)
  scroller.scrollTop = 100
  scroller.dispatchEvent(new Event('scroll'))
  tabTouch(scroller, 'touchend', 1, 550)
}

it.each(['unset', 'automatic', 'never'] as const)(
  'keeps the bar expanded through a long scroll when the option is %s',
  async behavior => {
    const { runtime, scroller, play } = await mountFallbackTabs(behavior)
    scrollDown(scroller)
    expect(play).not.toHaveBeenCalled()
    expect(runtime['minimize'].compact).toBe(false)
    runtime.dispose()
  },
)

it.each(['automatic', 'never'] as const)(
  'restores a minimized bar when the option changes to %s',
  async behavior => {
    const { runtime, scroller, play } = await mountFallbackTabs()
    scrollDown(scroller)
    expect(runtime['minimize'].compact).toBe(true)
    const collapses = play.mock.calls.length
    runtime.setTabBarMinimizeBehavior(behavior)
    // The restore plays on the dock and its selection thumb.
    expect(play.mock.calls.length).toBe(collapses + 2)
    expect(runtime['minimize'].compact).toBe(false)
    // The bar stays expanded under the new option.
    scroller.scrollTop = 0
    scroller.dispatchEvent(new Event('scroll'))
    const restores = play.mock.calls.length
    scrollDown(scroller)
    expect(play.mock.calls.length).toBe(restores)
    expect(runtime['minimize'].compact).toBe(false)
    runtime.dispose()
  },
)

it.each(['fallback', 'webgpu'] as const)(
  'keeps the settled compact restore control available to a physical tap in %s',
  async backend => {
    let complete!: () => void
    const { options, dock, scroller } = tabFixture(
      new Promise<void>(resolve => (complete = resolve)),
    )
    let dispose: () => void
    if (backend === 'fallback') {
      const runtime = await FallbackGlassRuntime.create(options)
      runtime.setTabBarMinimizeBehavior('onScrollDown')
      dispose = () => runtime.dispose()
    } else {
      const minimize = new TabBarMinimization('onScrollDown')
      const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
      Object.assign(runtime, {
        options,
        minimize,
        currentSpecs: () => createRenderSpecs(options.geometry, options.appearance),
        tabInput: vi.fn(),
        trackDock: vi.fn(),
        schedulePrepare: vi.fn(),
      })
      runtime['bindInput']()
      const unsubscribe = observeNativeScroll(scroller, snapshot => {
        const direction = minimize.observe(scroller, snapshot)
        if (direction) runtime['minimizeTrack'](direction)
      })
      dispose = () => {
        unsubscribe()
        minimize.unbind()
        runtime['minimizeDom']?.dispose()
      }
    }
    try {
      const button = dock.parentElement!.querySelector<HTMLButtonElement>(
        '[aria-label="Show tab bar"]',
      )!
      expect(button.hidden).toBe(true)
      tabTouch(scroller, 'touchstart', 1, 650)
      tabTouch(scroller, 'touchmove', 1, 550)
      scroller.scrollTop = 100
      scroller.dispatchEvent(new Event('scroll'))
      complete()
      await Promise.resolve()
      expect(dock.inert).toBe(true)
      expect(button.hidden).toBe(false)
      expect(button.disabled).toBe(false)
      expect(button.closest('[inert]')).toBeNull()
      expect(button.style.width).toBe('48px')
      expect(button.style.height).toBe('48px')
      const centre = parseFloat(button.style.left) + 24
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000)
      const pointer = {
        pointerId: 4,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        clientX: centre,
      }
      button.setPointerCapture = vi.fn()
      button.hasPointerCapture = () => true
      button.releasePointerCapture = vi.fn()
      button.dispatchEvent(new PointerEvent('pointerdown', pointer))
      button.dispatchEvent(new PointerEvent('pointerup', pointer))
      expect(button.hidden).toBe(true)
    } finally {
      dispose()
    }
  },
)

it('takes chrome canvas ownership and reprojects a running collapse when geometry changes', async () => {
  const { runtime, scroller, play, canvas, rimCanvas, lift, appCanvas } = await mountFallbackTabs()
  expect([canvas, rimCanvas, lift].map(el => el.style.visibility)).toEqual([
    'hidden',
    'hidden',
    'hidden',
  ])
  expect(appCanvas.style.visibility).toBe('')
  tabTouch(scroller, 'touchstart', 1, 650)
  tabTouch(scroller, 'touchmove', 1, 550)
  scroller.scrollTop = 100
  scroller.dispatchEvent(new Event('scroll'))
  expect(play).toHaveBeenCalledTimes(2)
  const start = play.mock.calls[0]![2]
  runtime.updateGeometry({ dockWidth: 360, tabBarCentres: [60, 180, 300] })
  expect(play).toHaveBeenCalledTimes(4)
  const [frames, , retargetStart] = play.mock.calls[2]!
  expect(retargetStart).toBe(start)
  expect(frames.at(-1)!.shape.first.halfWidth * 2).toBeCloseTo(48)
  expect(frames[1]!.shape.first.halfWidth * 2).toBeCloseTo(360)
  runtime.dispose()
  expect([canvas, rimCanvas, lift].map(el => el.style.visibility)).toEqual(['', '', 'visible'])
})

it.each([true, false])(
  'uses net travel even when the offset sample at a reversal is delivered: %s',
  async deliverReversal => {
    const { runtime, scroller, play } = await mountFallbackTabs()
    const move = (offset: number, y: number, deliverScroll = true) => {
      scroller.scrollTop = offset
      tabTouch(scroller, 'touchmove', 1, y)
      if (deliverScroll) scroller.dispatchEvent(new Event('scroll'))
    }
    try {
      tabTouch(scroller, 'touchstart', 1, 650)
      move(60, 590)
      move(50, 600, deliverReversal)
      move(63, 587)
      expect(play).not.toHaveBeenCalled()
      move(64, 586)
      expect(play).toHaveBeenCalledTimes(2)
    } finally {
      runtime.dispose()
    }
  },
)

it('keeps a new contact when the former scroll run ends during that contact', async () => {
  const { runtime, scroller, play } = await mountFallbackTabs()
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 620)
    scroller.scrollTop = 30
    scroller.dispatchEvent(new Event('scroll'))
    tabTouch(scroller, 'touchend', 1, 620)
    tabTouch(scroller, 'touchstart', 2, 650)
    scroller.dispatchEvent(new Event('scrollend'))
    tabTouch(scroller, 'touchmove', 2, 570)
    scroller.scrollTop = 110
    scroller.dispatchEvent(new Event('scroll'))
    expect(play).toHaveBeenCalledTimes(2)
  } finally {
    runtime.dispose()
  }
})

it('does not let a former scroller authorize collapse on the incoming tab', async () => {
  const { runtime, scroller, play } = await mountFallbackTabs()
  const incoming = document.createElement('div')
  document.body.append(incoming)
  Object.defineProperties(incoming, { scrollHeight: { value: 2000 }, clientHeight: { value: 800 } })
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 620)
    scroller.scrollTop = 30
    scroller.dispatchEvent(new Event('scroll'))
    runtime.retargetContent(incoming, incoming)
    tabTouch(scroller, 'touchstart', 2, 650)
    tabTouch(scroller, 'touchmove', 2, 400)
    incoming.scrollTop = 250
    incoming.dispatchEvent(new Event('scroll'))
    expect(play).not.toHaveBeenCalled()
    tabTouch(incoming, 'touchstart', 3, 650)
    tabTouch(incoming, 'touchmove', 3, 570)
    incoming.scrollTop = 314
    incoming.dispatchEvent(new Event('scroll'))
    expect(play).toHaveBeenCalledTimes(2)
  } finally {
    runtime.dispose()
    incoming.remove()
  }
})

it('keeps a matched fallback material on its group while its owner moves and reverses', () => {
  const registry = new GlassRegionRegistry()
  const group = document.createElement('div')
  const element = document.createElement('div')
  const canvas = document.createElement('canvas')
  group.append(element)
  element.append(canvas)
  document.body.append(group)
  let left = 10
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  Object.defineProperties(element, {
    offsetParent: { value: group },
    offsetWidth: { value: 84 },
    offsetHeight: { value: 84 },
    offsetLeft: { get: () => left },
  })
  const removeGroup = registry.registerContainer('pair', group, document.createElement('canvas'))
  const remove = registry.register({
    id: 'left',
    element,
    canvas,
    descriptor: {
      id: 'left',
      shape: 'capsule',
      material: { variant: 'regular', interactive: true },
      container: { id: 'pair', spacing: 28 },
      union: 'pair',
      namespace: 'demo',
      morph: { id: 'left', namespace: 'demo' },
    },
  })
  const regions = new FallbackRegions(registry, 'light')
  const material = group.querySelector<HTMLElement>(':scope > [data-satin-fallback-material]')
  expect(material).toBeTruthy()
  expect((material!.firstElementChild as HTMLElement).style.background).toContain('0.58')
  const play = vi.spyOn(FallbackMaterial.prototype, 'play').mockResolvedValue(undefined)
  left = 62
  regions.refresh()
  const join = play.mock.calls[0]![0]
  expect(join[0]!.shape.first.centerX).toBe(52)
  expect(join.at(-1)!.shape.first.centerX).toBe(104)
  now += 100
  left = 10
  regions.refresh()
  const split = play.mock.calls[1]![0]
  expect(split[0]!.shape.first.centerX).toBeCloseTo(join[6]!.shape.first.centerX)
  expect(split.at(-1)!.shape.first.centerX).toBe(52)
  expect(group.querySelector('[data-satin-fallback-material]')).toBe(material)
  regions.dispose()
  expect(material!.isConnected).toBe(false)
  remove()
  removeGroup()
})

it('hides retained region overlays and container canvases until CSS ownership ends', () => {
  const registry = new GlassRegionRegistry()
  const host = document.createElement('div')
  Object.defineProperties(host, { offsetWidth: { value: 100 }, offsetHeight: { value: 44 } })
  const canvas = document.createElement('canvas')
  const overlay = document.createElement('canvas')
  const container = document.createElement('canvas')
  const unregisterContainer = registry.registerContainer('group', host, container)
  const unregister = registry.register({
    id: 'control',
    element: host,
    canvas,
    overlay,
    descriptor: {
      id: 'control',
      shape: 'capsule',
      material: { variant: 'regular', interactive: false },
    },
  })
  const fallback = new FallbackRegions(registry, 'dark')
  expect([canvas, overlay, container].map(el => el.style.visibility)).toEqual([
    'hidden',
    'hidden',
    'hidden',
  ])
  unregister()
  unregisterContainer()
  fallback.refresh()
  expect([canvas, overlay, container].map(el => el.style.visibility)).toEqual(['', '', ''])
  fallback.dispose()
})

it('restores original canvas visibility after repeated ownership updates', () => {
  const owner = new FallbackCanvasOwnership()
  const canvas = document.createElement('canvas')
  canvas.style.visibility = 'visible'
  owner.update([canvas, canvas])
  owner.update([canvas])
  expect(canvas.style.visibility).toBe('hidden')
  owner.dispose()
  expect(canvas.style.visibility).toBe('visible')
})

it('retains over-capacity app owners for fallback and releases their material on unmount', () => {
  const registry = new GlassRegionRegistry()
  const remove = Array.from({ length: 17 }, (_, index) => {
    const host = document.createElement('div')
    Object.defineProperties(host, { offsetWidth: { value: 44 }, offsetHeight: { value: 44 } })
    const canvas = document.createElement('canvas')
    host.append(canvas)
    document.body.append(host)
    return registry.register({
      id: `button-${index}`,
      element: host,
      canvas,
      descriptor: {
        id: `button-${index}`,
        shape: 'capsule',
        material: { variant: 'regular', interactive: false },
      },
    })
  })
  const fallback = new FallbackRegions(registry, 'light')
  expect(document.querySelectorAll('[data-satin-fallback-material]')).toHaveLength(17)
  remove.forEach(unregister => unregister())
  fallback.refresh()
  expect(registry.size).toBe(0)
  expect(document.querySelectorAll('[data-satin-fallback-material]')).toHaveLength(0)
  fallback.dispose()
})

it('plays a densely sampled track whose edges stay within a quarter device pixel', () => {
  // WebKit measures a running transform across every keyframe in each compositing update of a
  // touch scroll; 241 keyframes per layer stalled real-touch flicks while the tab bar collapsed.
  const tracks: Keyframe[][] = []
  vi.spyOn(Element.prototype, 'animate').mockImplementation(frames => {
    tracks.push(frames as Keyframe[])
    return {
      startTime: null,
      finished: new Promise(() => {}),
      cancel: vi.fn(),
    } as unknown as Animation
  })
  const host = document.createElement('div')
  document.body.append(host)
  const material = new FallbackMaterial(host)
  // A collapsing capsule on an underdamped spring, sampled 241 times as the minimize track is.
  const specs = Array.from({ length: 241 }, (_, index) => {
    const t = (index / 240) * 0.7
    const progress = 1 - Math.exp(-9 * t) * Math.cos(11 * t)
    const halfWidth = 150 - 126 * progress
    return {
      frameX: 0,
      frameY: 0,
      shape: {
        first: {
          centerX: 150 - 119 * progress,
          centerY: 31,
          halfWidth,
          halfHeight: 31,
          radius: 31,
        },
      },
    } as import('../../../../glass/dist/renderSpecs.js').SurfaceRenderSpec
  })
  void material.play(specs, 709, 0, 'light')
  const kept = tracks[0]!
  expect(kept.length).toBeLessThan(80)
  // The part's edges on screen: its translate plus its width and height, as the DOM places them.
  const edges = (frames: readonly Keyframe[]) => (t: number) => {
    const [left, top] = valuesAt(frames, 'transform', t)
    const [width] = valuesAt(frames, 'width', t)
    const [height] = valuesAt(frames, 'height', t)
    return [left!, left! + width!, top!, top! + height!]
  }
  // The full track: the samples the material was given, one keyframe each.
  const full = specs.map((spec, index) => {
    const { centerX, centerY, halfWidth, halfHeight } = spec.shape.first
    return {
      offset: index / 240,
      transform: `translate3d(${centerX - halfWidth}px,${centerY - halfHeight}px,0)`,
      width: `${halfWidth * 2}px`,
      height: `${halfHeight * 2}px`,
    }
  })
  const times = sampleTimes(241)
  expect(kept[0]!.width).toBe(full[0]!.width)
  expect(kept.at(-1)!.width).toBe(full[240]!.width)
  expect(largestDrift(times, edges(full), edges(kept))).toBeLessThanOrEqual(1 / 12)
  // The check sees a chord that cuts a corner: thinning further breaks the bound.
  expect(largestDrift(times, edges(full), edges(droppingKnots([kept])[0]!))).toBeGreaterThan(1 / 12)
  material.dispose()
})
