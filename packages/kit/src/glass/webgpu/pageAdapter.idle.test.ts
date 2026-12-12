// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { PageAdapter } from '../../../../glass/dist/page/adapter.js'

it('does not follow an unrelated infinite animation in CSS mode', () => {
  const frames: FrameRequestCallback[] = []
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback))
  Object.defineProperty(document, 'getAnimations', {
    configurable: true, value: () => [{ playState: 'running' }],
  })
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  const publish = vi.fn()
  const adapter = new PageAdapter(publish, vi.fn())
  adapter.configure({ mode: 'css' })
  adapter.register({ id: 'button', element: document.body, descriptor: {} as never })
  const stop = adapter.start()
  try {
    for (const callback of frames.splice(0)) callback(0)
    expect(publish).toHaveBeenCalledWith({ material: 'css', reason: 'author' })
    expect(frames).toHaveLength(0)
  } finally {
    stop()
    frame.mockRestore()
    Reflect.deleteProperty(document, 'fonts')
    Reflect.deleteProperty(document, 'getAnimations')
  }
})
