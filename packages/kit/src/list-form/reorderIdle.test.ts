// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { startReorderDrag } from './reorder.ts'

it('stops requesting frames at the scroll limit and wakes on the next move', () => {
  const scroller = document.createElement('div')
  scroller.dataset.satinScroll = 'true'
  const item = document.createElement('div')
  item.dataset.satinReorderGroup = 'songs'
  scroller.append(item)
  document.body.append(scroller)
  const bounds = vi.fn(() => new DOMRect(0, 0, 300, 600))
  scroller.getBoundingClientRect = bounds
  let top = 0
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => top,
    set: value => {
      top = Math.min(100, Math.max(0, value))
    },
  })
  item.getAnimations = () => []
  item.animate = () => ({ finished: Promise.resolve() }) as unknown as Animation
  const pointer = (clientY: number) => new PointerEvent('pointermove', { pointerId: 1, clientY })
  const pending = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    pending.set(++id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => pending.delete(key))
  const tick = () => {
    const callbacks = [...pending.values()]
    pending.clear()
    for (const cb of callbacks) cb(0)
  }
  const drag = startReorderDrag({ item, pointer: pointer(300), onCommit: vi.fn(), onEnd: vi.fn() })
  try {
    window.dispatchEvent(pointer(1))
    for (let i = 0; i < 600; i++) tick()
    expect.soft(bounds.mock.calls.length).toBe(1)
    expect.soft(pending.size).toBe(0)
    window.dispatchEvent(pointer(599))
    tick()
    expect(top).toBeGreaterThan(0)
    for (let i = 0; i < 600; i++) tick()
    expect(top).toBe(100)
    expect(pending.size).toBe(0)
  } finally {
    drag.cancel()
    scroller.remove()
    vi.unstubAllGlobals()
  }
})
