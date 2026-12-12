// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ToolbarGlass } from './ToolbarGlass.tsx'

it('stops measuring the toolbar when a filling effect finishes', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const header = document.createElement('header')
  header.dataset.satinNavigationChrome = 'true'
  const slot = document.createElement('div')
  slot.dataset.satinNavigationToolbarSlot = 'leading'
  const container = document.createElement('div')
  header.append(slot, container)
  document.body.append(header)
  const root = createRoot(container)
  let state: AnimationPlayState = 'running'
  const samples = vi.fn(() => [{ playState: state } as Animation])
  slot.getAnimations = samples
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key))
  const tick = async () => {
    await Promise.resolve()
    const pending = [...frames.values()]
    frames.clear()
    for (const cb of pending) cb(0)
  }
  try {
    act(() => root.render(<ToolbarGlass />))
    await tick()
    expect(samples.mock.calls.length).toBeGreaterThan(1)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frames.size).toBe(0)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frames.size).toBe(1)
    state = 'finished'
    await tick()
    await tick()
    samples.mockClear()
    for (let i = 0; i < 600; i++) await tick()
    expect(samples.mock.calls.length).toBe(0)
    // A later motion announces itself and is followed again until it, too, finishes.
    state = 'running'
    header.dispatchEvent(new Event('satin-toolbar-material'))
    await tick()
    await tick()
    expect(samples.mock.calls.length).toBeGreaterThan(1)
    expect(frames.size).toBe(1)
    expect(slot.style.getPropertyValue('--satin-measured-frame')).not.toBe('')
  } finally {
    act(() => root.unmount())
    header.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
