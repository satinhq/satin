// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { List } from '../list-form/ListForm.tsx'
import { ProgressView } from '../controls/ProgressView.tsx'
import { ScreenContext } from '../navigation/navigationContext.tsx'
import { TabActivityContext } from '../tabs/context.ts'
import { createScrollSurfaceRegistry } from './registry.ts'
import { installStatusBand } from '../app/statusBand.ts'
import { installScrollIndicator } from './scrollIndicator.ts'

it('keeps settled list, sheet and retained screens quiet and avoids invisible refresh paints', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const registry = createScrollSurfaceRegistry()
  const rows = Array.from({ length: 1000 }, (_, i) => <div key={i}>{i}</div>)
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const frame = vi.spyOn(globalThis, 'requestAnimationFrame')
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
  const style = vi.spyOn(globalThis, 'getComputedStyle')
  const release = installStatusBand(host)
  const render = (covered = false, active = true, spinner = false) =>
    act(() =>
      root.render(
        <TabActivityContext value={active}>
          <ScreenContext
            value={{
              key: 'a',
              params: undefined,
              scrollRegistry: registry,
              lifecycle: { isCovered: covered, phase: 'settled' },
            }}
          >
            <List id="songs" refreshable={async () => {}}>
              {rows}
            </List>
            {spinner && <ProgressView />}
          </ScreenContext>
        </TabActivityContext>,
      ),
    )
  const measure = async (name: string, animations: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    frame.mockClear()
    rect.mockClear()
    style.mockClear()
    const callbacks = vi.getTimerCount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    const counts = [
      callbacks,
      frame.mock.calls.length,
      rect.mock.calls.length,
      style.mock.calls.length,
      host.querySelectorAll('animate').length,
    ]
    expect.soft(counts, name).toEqual([0, 0, 0, 0, animations])
  }
  try {
    render()
    await measure('list', 0)
    render(false, true, true)
    await measure('progress', 8)
    render(true, true, true)
    await measure('covered', 0)
    render(false, false, true)
    await measure('other tab', 0)
    render(false, true, true)
    const svg = host.querySelector('[role=progressbar] svg')!
    const pause = vi.fn()
    const resume = vi.fn()
    Object.assign(svg, { pauseAnimations: pause, unpauseAnimations: resume })
    hidden = true
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await measure('hidden', 8)
    expect.soft(pause).toHaveBeenCalledOnce()
    hidden = false
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await measure('resume', 8)
    expect.soft(resume).toHaveBeenCalledOnce()
    expect(host.querySelector('[role=progressbar] svg')).toBe(svg)
    render()
    const list = host.querySelector<HTMLElement>('[data-satin-scroll]')!
    const indicator = list.querySelector<HTMLElement>('[data-satin-refresh-indicator]')!
    const start = new Event('touchstart')
    Object.defineProperty(start, 'touches', { value: [{}] })
    list.dispatchEvent(start)
    await vi.advanceTimersByTimeAsync(100)
    const writes = vi.fn()
    Object.defineProperty(indicator, 'style', {
      value: new Proxy(indicator.style, {
        set(target, key, value) {
          writes(key)
          return Reflect.set(target, key, value)
        },
      }),
    })
    frame.mockClear()
    rect.mockClear()
    style.mockClear()
    for (let i = 1; i <= 120; i++) {
      list.scrollTop = i * 4
      list.dispatchEvent(new Event('scroll'))
      await vi.advanceTimersByTimeAsync(
        Math.floor((i * 2000) / 120) - Math.floor(((i - 1) * 2000) / 120),
      )
    }
    expect
      .soft([
        writes.mock.calls.length,
        frame.mock.calls.length,
        rect.mock.calls.length,
        style.mock.calls.length,
      ])
      .toEqual([0, 0, 0, 0])
    list.scrollTop = -30
    list.dispatchEvent(new Event('scroll'))
    // Pulled past the top, the indicator holds its place on screen.
    expect(indicator.style.transform).toBe('translateY(-30px)')
    list.dispatchEvent(new Event('touchcancel'))
    const dialog = document.createElement('dialog')
    dialog.open = true
    dialog.dataset.satinPresentation = 'sheet'
    const surface = document.createElement('div')
    surface.className = 'satin-presentation-surface'
    const track = document.createElement('span')
    const thumb = document.createElement('span')
    const scroller = document.createElement('div')
    track.append(thumb)
    surface.append(scroller, track)
    dialog.append(surface)
    host.append(dialog)
    const stop = installScrollIndicator(scroller, { frame: surface, track, thumb, mode: 'sheet' })
    await measure('open sheet', 0)
    stop()
  } finally {
    release()
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
