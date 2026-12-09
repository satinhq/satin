// @vitest-environment happy-dom
import { act, createRef, useContext, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { MaterialEffectRoot } from './MaterialEffectRoot.tsx'
import { MaterialEffectContext } from './liquidContext.ts'
import { installLaunchWatchdog } from '../app/launchWatchdog.ts'
import { prelaunchController } from '../app/launchScreenRuntime.ts'
import { setupPrelaunch, prelaunchDOM } from '../app/prelaunch.test-helper.ts'
const state = vi.hoisted(() => ({
  consumer: undefined as
    | undefined
    | {
        onReady: (ready: boolean) => void
        onError: (error: unknown, rebuilding?: boolean) => void
        onSourceReady: (source: HTMLDivElement) => void
      },
  unmounts: 0,
}))
beforeEach(() => {
  state.consumer = undefined
  state.unmounts = 0
})
it('mounts content before CSS applies but admits the glass measurer only after the sentinel', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  setupPrelaunch()
  document.head.querySelector('[data-test-framework-styles]')!.remove()
  const link = document.createElement('link')
  link.dataset.satinStyle = 'all'
  const mount = document.createElement('div')
  const chrome = document.createElement('div')
  const scene = createRef<HTMLDivElement>()
  const root = createRoot(mount)
  document.body.append(link, mount, chrome)
  try {
    await act(async () => {
      root.render(
        <div ref={scene}>
          <MaterialEffectRoot scene={scene} chrome={chrome} enabled capabilitySettled>
            <Registration />
            <p>App content</p>
            <div data-satin-scroll="first" data-satin-primary="true" />
          </MaterialEffectRoot>
        </div>,
      )
    })
    expect(mount.textContent).toContain('App content')
    expect(state.consumer).toBeUndefined()
    link.dispatchEvent(new Event('load'))
    await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(state.consumer).toBeUndefined()
    const style = document.createElement('style')
    style.textContent = ':root { --satin-styles-applied: 1; }'
    document.head.append(style)
    await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    expect(state.consumer).toBeDefined()
    style.remove()
  } finally {
    act(() => root.unmount())
    link.remove()
    mount.remove()
    chrome.remove()
  }
})
it('keeps navigation readiness stable across recaptures of the same source', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const mount = document.createElement('div')
  const chrome = document.createElement('div')
  const scene = createRef<HTMLDivElement>()
  const root = createRoot(mount)
  const received: unknown[] = []
  function Readiness() {
    const context = useContext(MaterialEffectContext)!
    received.push(context)
    return <Registration />
  }
  document.body.append(mount, chrome)
  try {
    act(() =>
      root.render(
        <div ref={scene}>
          <MaterialEffectRoot scene={scene} chrome={chrome} enabled capabilitySettled>
            <Readiness />
            <div data-satin-screen-key="first">
              <div data-satin-scroll="a" data-satin-primary="true" />
            </div>
          </MaterialEffectRoot>
        </div>,
      ),
    )
    const source = mount.querySelector<HTMLDivElement>('[data-satin-scroll]')!
    act(() => state.consumer!.onSourceReady(source))
    const count = received.length
    const ready = received.at(-1)
    act(() => state.consumer!.onSourceReady(source))
    act(() => state.consumer!.onSourceReady(source))
    expect(received).toHaveLength(count)
    expect(received.at(-1)).toBe(ready)
    source.parentElement!.dataset.satinScreenKey = 'second'
    act(() => state.consumer!.onSourceReady(source))
    expect(received.at(-1)).toMatchObject({ preparedScreenKey: 'second' })
    expect(received.at(-1)).not.toBe(ready)
    const second = received.at(-1)
    const replacement = document.createElement('div')
    source.parentElement!.append(replacement)
    act(() => state.consumer!.onSourceReady(replacement))
    expect(received.at(-1)).not.toBe(second)
  } finally {
    act(() => root.unmount())
    mount.remove()
    chrome.remove()
  }
})
vi.mock('./GlassPresentation.tsx', () => ({
  GlassPresentation: ({ consumer }: { consumer: NonNullable<typeof state.consumer> }) => {
    state.consumer = consumer
    useLayoutEffect(
      () => () => {
        state.unmounts++
      },
      [],
    )
    return <span data-presenter="webgpu" />
  },
}))
function Registration({ count = 2 }: { count?: number }) {
  const context = useContext(MaterialEffectContext)!
  useLayoutEffect(() => {
    context.registerTabs('tabs', {
      items: Array.from({ length: count }, (_, index) => ({
        id: String.fromCharCode(97 + index),
        label: String.fromCharCode(65 + index),
        icon: null,
      })),
      selected: 'a',
      onSelect() {},
    })
    return () => context.registerTabs('tabs', undefined)
  }, [context.registerTabs, count])
  return <output data-ready={context.ready} data-preparing={context.preparingSources} />
}
it('keeps the WebGPU owner mounted after an error and accepts readiness only after its rebuild', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const mount = document.createElement('div'),
    chrome = document.createElement('div'),
    scene = createRef<HTMLDivElement>(),
    root = createRoot(mount),
    launch = vi.fn()
  document.body.append(mount, chrome)
  try {
    act(() =>
      root.render(
        <div ref={scene}>
          <MaterialEffectRoot
            scene={scene}
            chrome={chrome}
            enabled
            capabilitySettled
            onLaunchReady={launch}
          >
            <Registration />
            <div data-satin-scroll="a" data-satin-primary="true" />
          </MaterialEffectRoot>
        </div>,
      ),
    )
    act(() => state.consumer!.onReady(true))
    expect(mount.querySelector('output')?.getAttribute('data-ready')).toBe('true')
    act(() => state.consumer!.onError(Error('source failure'), true))
    expect(mount.querySelector('output')?.getAttribute('data-preparing')).toBe('true')
    expect(state.unmounts).toBe(0)
    expect(chrome.querySelector('[data-presenter]')).not.toBeNull()
    expect(mount.querySelector('output')?.getAttribute('data-ready')).toBe('false')
    expect(launch).toHaveBeenLastCalledWith(false)
    act(() => state.consumer!.onReady(true))
    expect(state.unmounts).toBe(0)
    expect(mount.querySelector('output')?.getAttribute('data-ready')).toBe('true')
    expect(launch).toHaveBeenLastCalledWith(true)
  } finally {
    act(() => root.unmount())
    mount.remove()
    chrome.remove()
  }
})

it('renders the five-tab shape accepted by the public model and waits for paint readiness', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const mount = document.createElement('div'),
    chrome = document.createElement('div'),
    scene = createRef<HTMLDivElement>(),
    root = createRoot(mount),
    launch = vi.fn()
  document.body.append(mount, chrome)
  try {
    act(() =>
      root.render(
        <div ref={scene}>
          <MaterialEffectRoot
            scene={scene}
            chrome={chrome}
            enabled
            capabilitySettled
            onLaunchReady={launch}
          >
            <Registration count={5} />
            <div data-satin-scroll="a" data-satin-primary="true" />
          </MaterialEffectRoot>
        </div>,
      ),
    )
    expect(chrome.querySelector('[data-presenter]')).not.toBeNull()
    expect(launch).toHaveBeenLastCalledWith(false)
    act(() => state.consumer!.onReady(true))
    expect(launch).toHaveBeenLastCalledWith(true)
    expect(mount.querySelector('output')?.getAttribute('data-ready')).toBe('true')
  } finally {
    act(() => root.unmount())
    mount.remove()
    chrome.remove()
  }
})

it.each([false, true])('keeps the stylesheet recovery panel, watchdog=%s', async watchdog => {
  vi.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  setupPrelaunch(true, false)
  document.head.querySelector('[data-test-framework-styles]')!.remove()
  if (watchdog) installLaunchWatchdog(10000)
  const controller = prelaunchController()
  const error = vi.spyOn(controller, 'error')
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.dataset.satinStyle = 'all'
  link.href = 'https://example.test/app.css'
  const mount = document.createElement('div')
  const scene = createRef<HTMLDivElement>()
  document.body.append(link, mount)
  const root = createRoot(mount)
  try {
    await act(async () =>
      root.render(
        <div ref={scene}>
          <MaterialEffectRoot scene={scene} chrome={null} enabled capabilitySettled />
        </div>,
      ),
    )
    link.dispatchEvent(new Event('error'))
    await act(() => vi.advanceTimersByTimeAsync(40))
    expect(prelaunchDOM.textContent).toContain('App stylesheet failed to load. Retry.')
    expect(error).toHaveBeenCalledOnce()
    expect(prelaunchDOM.textContent).not.toContain('https://example.test')
  } finally {
    act(() => root.unmount())
    window.dispatchEvent(new Event('satin-launch-revealed'))
    link.remove()
    mount.remove()
    error.mockRestore()
    vi.useRealTimers()
  }
})
