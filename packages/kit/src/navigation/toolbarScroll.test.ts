// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { observeToolbarMinimization } from './toolbarMinimization.ts'

it('samples the scroll offset once per steady event and restores immediately on reversal', () => {
  const surface = document.createElement('div')
  const row = document.createElement('div')
  surface.append(row)
  let offset = 0
  const read = vi.fn(() => offset)
  Object.defineProperty(surface, 'scrollTop', {
    get: read,
    set: value => {
      offset = value
    },
  })
  const stop = observeToolbarMinimization(surface, 'onScrollDown', undefined, undefined)
  try {
    offset = 10
    surface.dispatchEvent(new Event('scroll'))
    expect(surface.dataset.satinToolbarMinimized).toBe('true')
    read.mockClear()
    for (let i = 0; i < 120; i++) {
      offset++
      surface.dispatchEvent(new Event('scroll'))
    }
    expect.soft(read.mock.calls.length).toBe(120)
    offset--
    surface.dispatchEvent(new Event('scroll'))
    expect(surface.dataset.satinToolbarMinimized).toBe('false')
  } finally {
    stop()
  }
})
