// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { PageAdapter } from '../../../../glass/dist/page/adapter.js'

vi.mock('../../../../glass/dist/page/planes.js', () => ({
  pageWindowsCover: vi.fn(() => true),
  pageWindowsCurrent: () => true,
  pageLayers: () => [{ id: 'page', scroll: { x: 0, y: 50 } }],
}))

function installed() {
  const adapter = new PageAdapter(vi.fn(), vi.fn())
  const element = document.createElement('div')
  document.body.append(element)
  const read = vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 50, 32))
  adapter.register({ id: 'button', element, descriptor: {} as never })
  const transport = { request: vi.fn(async () => {}), canonical: vi.fn(async () => {}) }
  Object.assign(adapter, { active: true, transport, planes: [{}] })
  return { element, read, transport, page: adapter as unknown as { scroll(): void; deviceLost(): void } }
}

it('measures coverage once per scroll and reads fresh geometry on the next event', () => {
  const { element, read, transport, page } = installed()
  try {
    page.scroll()
    expect(transport.canonical).toHaveBeenCalledOnce()
    // One presenter bounds read and one region read. There is no canvas to reposition here.
    expect(read).toHaveBeenCalledTimes(2)
    read.mockReturnValue(new DOMRect(0, 20, 50, 32))
    page.scroll()
    expect(transport.canonical).toHaveBeenLastCalledWith(expect.objectContaining({
      snapshot: expect.objectContaining({ regions: [expect.objectContaining({
        frame: { x: 0, y: 20, width: 50, height: 32 },
      })] }),
    }))
  } finally {
    element.remove()
  }
})

it('sends no old source or scene while waiting for a replacement graphics device', () => {
  const { element, transport, page } = installed()
  try {
    page.deviceLost()
    page.scroll()
    expect(transport.request).not.toHaveBeenCalled()
    expect(transport.canonical).not.toHaveBeenCalled()
  } finally {
    element.remove()
  }
})
