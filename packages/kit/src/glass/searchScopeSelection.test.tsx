// @vitest-environment happy-dom
import { act, startTransition, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { FallbackRegions } from './fallback/regions.ts'
import { frameworkStyleDeclarations } from '../../test/domStyles.ts'
import { SearchScopesBar } from '../search/SearchScopesBar.tsx'
import { MaterialEffectContext } from './liquidContext.ts'
import { GlassRegionRegistry } from '../../../glass/dist/regionRegistry.js'
import { SelectionThumb } from '../../../glass/dist/webgpu/selectionThumb.js'

const pending = new Promise<never>(() => {})
function Block(): never {
  throw pending
}
function fixture(direction: 'ltr' | 'rtl' = 'ltr') {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  host.dir = direction
  document.body.append(host)
  const root = createRoot(host)
  const regions = new GlassRegionRegistry()
  const change = vi.fn()
  const options = ['All Mail', 'Unread', 'Not Important', 'Important'].map(label => ({
    id: label,
    label,
  }))
  const tree = (selection = options[0].id, future = false, choices = options) => (
    <Suspense fallback={null}>
      <MaterialEffectContext value={{ backend: 'webgpu', regions, ready: true, registerTabs() {} }}>
        <SearchScopesBar
          presented
          scopes={{
            selection,
            onSelectionChange: change,
            options: future ? [options[0], options[2], options[1], options[3]] : choices,
          }}
        />
        {future && <Block />}
      </MaterialEffectContext>
    </Suspense>
  )
  const render = (selection?: string) => act(() => root.render(tree(selection)))
  const rename = () =>
    act(() =>
      root.render(
        tree(
          undefined,
          false,
          options.map(option => ({ ...option, label: option.label + '!' })),
        ),
      ),
    )
  const suspend = () =>
    act(async () => {
      startTransition(() => root.render(tree(undefined, true)))
    })
  onTestFinished(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })
  const registered: number[] = []
  const unsubscribe = regions.subscribe(() => {
    const selection = regions.values()[0]?.descriptor.selection
    if (selection) registered.push(selection.index)
  })
  render()
  unsubscribe()
  const bar = regions.values()[0].element
  const rect = new DOMRect(0, 0, 358, 34)
  const reads = vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue(rect)
  const thumb = new SelectionThumb(rect, regions.values()[0].descriptor.selection!)
  const samples = vi.fn((input: Parameters<typeof thumb.input>[0]) => thumb.input(input, false))
  regions.subscribeInput(samples)
  regions.subscribe(() => {
    const current = regions.values()[0]?.descriptor.selection
    if (current) thumb.select(current.index, performance.timeOrigin + performance.now(), false)
  })
  const button = host.querySelector<HTMLElement>('[aria-pressed=true]')!
  let target = button
  function finger(type: string, x: number) {
    if (type === 'down') {
      const buttons = host.querySelectorAll<HTMLElement>('[role=button]')
      target = buttons[Math.floor((x / rect.width) * buttons.length)]
    }
    act(() => {
      target.dispatchEvent(
        new PointerEvent('pointer' + type, {
          bubbles: true,
          pointerId: 3,
          pointerType: 'touch',
          isPrimary: true,
          button: 0,
          clientX: x,
          clientY: 18,
        }),
      )
    })
  }
  function settle() {
    const calls = samples.mock.calls.map(([i]) => i)
    expect(calls.length).toBeGreaterThan(0)

    for (let t = 0; t < 3000; t += 16) thumb.sample(calls.at(-1)!.epoch + t, false, 'light')
    return thumb.pose(
      { frameWidth: 358, frameHeight: 34 } as never,
      regions.values()[0].descriptor.selection!,
    ).tabSelection!.capsule.centerX
  }
  function held() {
    const at = samples.mock.lastCall![0].epoch + 600
    thumb.sample(at, false, 'dark')
    const spec = {
      frameWidth: 358,
      frameHeight: 34,
      shape: { first: { halfWidth: 179, halfHeight: 17 } },
    }
    const pose = thumb.pose(spec as never, regions.values()[0].descriptor.selection!)
    return { center: pose.tabSelection!.capsule.centerX, lift: thumb.lift().amount }
  }
  return {
    registered,
    rename,
    suspend,
    change,
    reads,
    bar,
    regions,
    render,
    finger,
    settle,
    button,
    held,
  }
}

it('registers the rightmost scope first inside a right-to-left search container', () => {
  const { registered, regions, bar } = fixture('rtl')
  expect(registered[0]).toBe(3)
  expect(regions.values()[0].descriptor.selection?.index).toBe(3)
  expect(bar.style.getPropertyValue('--satin-search-scope-index')).toBe('3')
})

it('one excursion returning just across the boundary agrees with the page selection', () => {
  const { finger, change, settle } = fixture()
  finger('down', 88)
  finger('move', 160)
  finger('up', 88)
  expect(change).not.toHaveBeenCalled()
  expect(settle()).toBe(44.75)
})
it('a plain accepted release and cancellation give the expected endpoints', () => {
  const { finger, change, settle, render } = fixture()
  finger('down', 53)
  finger('move', 151)
  finger('up', 151)
  expect(change.mock.calls).toEqual([['Unread']])
  render('Unread')
  expect(settle()).toBe(134.25)
  finger('down', 151)
  finger('move', 53)
  finger('cancel', 53)
  expect(change.mock.calls).toEqual([['Unread']])
})

it('a controlled parent retaining All Mail after a drag leaves the pill on All Mail', () => {
  const { finger, change, settle, button } = fixture()
  finger('down', 53)
  finger('move', 151)
  finger('up', 151)
  expect(change.mock.calls).toEqual([['Unread']])
  expect(button.getAttribute('aria-pressed')).toBe('true')
  expect(settle()).toBe(44.75)
})
it('a second drag in the same commit keeps its destination when the first is refused', () => {
  const { finger, change, settle, render } = fixture()
  act(() => {
    finger('down', 53)
    finger('move', 151)
    finger('up', 151)
    finger('down', 53)
    finger('move', 249)
    finger('up', 249)
    render('Not Important')
  })
  expect(change.mock.calls).toEqual([['Unread'], ['Not Important']])
  expect(settle()).toBe(223.75)
})

it('uses at most one fresh host measurement per contact sample', () => {
  const { finger, reads } = fixture()
  finger('down', 53)
  finger('move', 151)
  finger('up', 151)
  expect(reads.mock.calls.length).toBeLessThanOrEqual(3)
})
it('resolves the lift against the bar after it moves and resizes', () => {
  const { finger, reads, change } = fixture()
  finger('down', 53)
  reads.mockReturnValue(new DOMRect(20, 10, 400, 36))
  finger('move', 175)
  reads.mockReturnValue(new DOMRect(130, 10, 208, 36))
  finger('up', 210)
  expect(change.mock.calls).toEqual([['Unread']])
  expect(reads).toHaveBeenCalledTimes(3)
})

it('a drag followed by its original label click emits only the destination', () => {
  const { finger, change, button } = fixture()
  finger('down', 53)
  finger('move', 151)
  finger('up', 151)
  act(() => {
    button.dispatchEvent(
      new PointerEvent('click', {
        bubbles: true,
        cancelable: true,
        pointerId: 3,
        pointerType: 'touch',
        detail: 1,
      }),
    )
  })
  expect(change.mock.calls).toEqual([['Unread']])
})
it('leaves other pointers, assistive clicks, keyboard and the next tap alone', () => {
  const { finger, change, button } = fixture()
  finger('down', 53)
  finger('move', 151)
  finger('up', 151)
  const click = (pointerId: number, detail: number) => {
    act(() => {
      button.dispatchEvent(
        new PointerEvent('click', { bubbles: true, cancelable: true, pointerId, detail }),
      )
    })
  }
  click(9, 1)
  click(3, 0)
  expect(change).toHaveBeenCalledTimes(3)
  click(3, 1)
  expect(change).toHaveBeenCalledTimes(3)
  finger('down', 53)
  finger('up', 53)
  click(3, 1)
  expect(change).toHaveBeenCalledTimes(4)
  act(() => {
    button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
    button.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }))
  })
  expect(change).toHaveBeenCalledTimes(5)
})

it('CSS region presentation gives different visible selection marks to two values', () => {
  const { bar, regions, render } = fixture()
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  Object.defineProperties(bar, { offsetWidth: { value: 400 }, offsetHeight: { value: 36 } })
  const fallback = new FallbackRegions(regions, 'light')
  onTestFinished(() => {
    fallback.dispose()
    style.remove()
  })
  function paint() {
    fallback.refresh()
    return Array.from(bar.querySelectorAll<HTMLElement>('*'))
      .filter(e => getComputedStyle(e).display !== 'none')
      .map(e => {
        const s = getComputedStyle(e)
        return [
          s.backgroundImage,
          s.borderRadius,
          s.boxShadow,
          s.transform,
          s.backgroundColor,
          s.color,
          s.fontWeight,
          s.opacity,
          s.left,
          s.width,
        ]
      })
  }
  const pill = bar.querySelector<HTMLElement>('[role=presentation]')!
  expect(getComputedStyle(pill).transition).toBe('transform 460ms ease')
  const before = paint()
  render('Unread')
  expect(paint()).not.toEqual(before)
})

it('a pending reorder cannot redirect a release away from the displayed option', async () => {
  const { finger, suspend, button, change } = fixture()
  finger('down', 53)
  await suspend()
  expect(button.nextElementSibling?.textContent).toBe('Unread')
  finger('move', 151)
  finger('up', 151)
  expect(change.mock.calls).toEqual([['Unread']])
})
it('a selection-only change keeps the unchanged scope label capture reusable', () => {
  const { regions, render, finger } = fixture()
  const dirty = vi.fn()
  regions.subscribeContent(dirty)
  // Contact drains pending content mutations synchronously, before dispatch.
  render('Unread')
  finger('down', 151)
  finger('cancel', 151)
  expect(dirty.mock.calls.length).toBe(0)
})
it('a same-value render and contact leave the existing label capture clean', () => {
  const { regions, render, finger } = fixture()
  const dirty = vi.fn()
  regions.subscribeContent(dirty)
  render()
  finger('down', 53)
  finger('cancel', 53)
  expect(dirty.mock.calls.length).toBe(0)
})

it('still refreshes the label bitmap when the text or font changes', () => {
  const { regions, rename, button, finger } = fixture()
  const dirty = vi.fn()
  regions.subscribeContent(dirty)
  rename()
  finger('down', 53)
  finger('cancel', 53)
  expect(dirty).toHaveBeenCalledTimes(1)
  button.style.fontSize = '18px'
  finger('down', 53)
  finger('cancel', 53)
  expect(dirty).toHaveBeenCalledTimes(2)
})

it('releases back onto Not Important at the exact midpoint approached from Important', () => {
  const { finger, change } = fixture()
  finger('down', 44.75)
  finger('move', 313)
  finger('move', 224)
  finger('up', 179)
  expect(change.mock.calls).toEqual([['Not Important']])
})

it('keeps full accessible names but fits the retained glass ink to each one-line Mail cell', async () => {
  const { bar } = fixture()
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations()
  document.head.append(style)
  onTestFinished(() => style.remove())
  bar.parentElement!.setAttribute('data-satin-search-presented', '')
  // happy-dom leaves initial opacity empty. WebKit resolves it to 1.
  for (const child of bar.querySelectorAll<HTMLElement>('*'))
    if (!getComputedStyle(child).opacity) child.style.opacity = '1'
  const buttons = [...bar.querySelectorAll<HTMLElement>('[role=button]')]
  expect(buttons.map(button => button.textContent)).toEqual([
    'All Mail',
    'Unread',
    'Not Important',
    'Important',
  ])
  expect(getComputedStyle(buttons[0].parentElement!).gridAutoColumns).toBe('minmax(0, 1fr)')
  const label = buttons[2].querySelector('span')!
  expect(getComputedStyle(label).whiteSpace).toBe('nowrap')
  expect(getComputedStyle(label).overflow).toBe('hidden')
  expect(getComputedStyle(label).textOverflow).toBe('ellipsis')
  expect(label.closest('[aria-hidden=true]')).toBeNull()
  expect(label.textContent).toBe('Not Important')
  buttons.forEach((button, i) => {
    button.querySelector('span')!.getBoundingClientRect = () =>
      new DOMRect(4 + i * 89.5, 8, 81.5, 18)
  })
  const fillText = vi.fn()
  const context = {
    scale() {},
    beginPath() {},
    roundRect() {},
    fill() {},
    fillText,
    // Deterministic font metrics for the native 78 pt prefix and the next
    // grapheme. The actual system font still needs the phone comparison.
    measureText(text: string) {
      return {
        width: text.length * 7 + (text.endsWith('…') ? 8 : 0),
        fontBoundingBoxAscent: 14,
        fontBoundingBoxDescent: 4,
      }
    },
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  const { captureRegionForeground } = await import('../../../glass/dist/webgpu/foreground.js')
  await captureRegionForeground(bar, 3, 0)
  expect(fillText.mock.calls.map(([text, x]) => [text, x])).toEqual([
    ['All Mail', 44.75],
    ['Unread', 134.25],
    ['Not Impor…', 223.75],
    ['Important', 313.25],
  ])
})

it('keeps an off-centre hold on the selected scope centred through finger jitter', () => {
  const { finger, held, change } = fixture()
  finger('down', 78)
  finger('move', 79)
  expect(held().lift).toBe(1)
  expect(held().center).toBeCloseTo(38.75, 1)
  finger('cancel', 79)
  expect(change).not.toHaveBeenCalled()
})

it('parks the scope until an unselected release, including its compatibility click', () => {
  const { finger, held, bar, change, render, settle } = fixture()
  const important = bar.querySelectorAll<HTMLElement>('[role=button]')[3]
  finger('down', 314)
  expect(held().lift).toBe(0)
  expect(held().center).toBeCloseTo(38.75, 1)
  expect(change).not.toHaveBeenCalled()
  finger('up', 314)
  expect(change.mock.calls).toEqual([['Important']])
  render('Important')
  act(() => {
    important.dispatchEvent(
      new PointerEvent('click', { bubbles: true, pointerId: 3, pointerType: 'touch', detail: 1 }),
    )
  })
  expect(change.mock.calls).toEqual([['Important']])
  expect(settle()).toBeCloseTo(313.25, 1)
})
