// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { SearchDrawer } from './SearchDrawer.tsx'

vi.mock('../layout/deviceIdiom.ts', () => ({ readDeviceIdiom: () => 'phone' }))
vi.mock('../glass/GlassEffect.tsx', () => ({ GlassBackground: () => null }))

it('removes the search layout when a screen drops its presented drawer', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const surface = document.createElement('div')
  document.body.append(surface)
  const root = createRoot(surface)
  const scroller = { current: surface }
  const render = (presented: boolean) =>
    act(() => {
      root.render(
        <SearchDrawer
          scroller={scroller}
          configuration={{
            text: '',
            onTextChange: () => {},
            isPresented: presented,
            onPresentedChange: () => {},
          }}
        />,
      )
    })
  try {
    render(true)
    expect(surface.hasAttribute('data-satin-search-presented')).toBe(true)
    act(() => root.render(null))
    render(false)
    expect(surface.hasAttribute('data-satin-search-presented')).toBe(false)
  } finally {
    act(() => root.unmount())
    surface.remove()
    vi.unstubAllGlobals()
  }
})

it('stops refreshing geometry after cancellation, once surviving parts settle', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const surface = document.createElement('div')
  document.body.append(surface)
  const root = createRoot(surface)
  const scroller = { current: surface }
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key))
  const effects: { cancel(): void; finish(): void }[] = []
  const original = Element.prototype.animate
  Element.prototype.animate = () => {
    let resolve!: (animation: Animation) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<Animation>((done, fail) => {
      resolve = done
      reject = fail
    })
    const effect = {
      finished: promise,
      cancel: () => reject(new DOMException('Cancelled', 'AbortError')),
      finish: () => resolve({} as Animation),
    }
    effects.push(effect)
    return effect as unknown as Animation
  }
  const render = (presented: boolean) =>
    act(() =>
      root.render(
        <SearchDrawer
          scroller={scroller}
          configuration={{
            text: '',
            onTextChange: () => {},
            isPresented: presented,
            onPresentedChange: () => {},
          }}
        />,
      ),
    )
  const geometry = vi.fn()
  surface.addEventListener('satin:search-geometry', geometry)
  try {
    render(false)
    render(true)
    expect(effects.length).toBeGreaterThan(1)
    await act(async () => {
      effects[0]!.cancel()
    })
    const tick = () => {
      const pending = [...frames.values()]
      frames.clear()
      for (const cb of pending) cb(0)
    }
    tick()
    expect(geometry).toHaveBeenCalled()
    await act(async () => {
      for (const effect of effects.slice(1)) effect.finish()
    })
    geometry.mockClear()
    for (let i = 0; i < 600; i++) tick()
    expect(geometry.mock.calls.length).toBe(0)
  } finally {
    act(() => root.unmount())
    Element.prototype.animate = original
    surface.remove()
    vi.unstubAllGlobals()
  }
})
