// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Row } from '../list-form/ListForm.tsx'
import type { SwipeActions } from './types.ts'

/** jsdom has no ResizeObserver; this one records targets and is fired by the test. */
class RecordingObserver {
  static instances: RecordingObserver[] = []
  readonly targets = new Set<Element>()
  readonly callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    RecordingObserver.instances.push(this)
  }
  observe(target: Element) {
    this.targets.add(target)
  }
  unobserve(target: Element) {
    this.targets.delete(target)
  }
  disconnect() {
    this.targets.clear()
  }
  fire() {
    const entries = [...this.targets].map(target => ({ target }) as ResizeObserverEntry)
    act(() => this.callback(entries, this as unknown as ResizeObserver))
  }
}

let root: Root | undefined
let node: HTMLDivElement
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', RecordingObserver)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  node = document.createElement('div')
  document.body.append(node)
  root = createRoot(node)
})
afterEach(() => {
  act(() => root?.unmount())
  node.remove()
  vi.restoreAllMocks()
})

// Written the obvious way: a new array on every render.
const actions = (shape?: 'capsule'): SwipeActions => [
  { edge: 'leading', actions: [{ id: 'read', label: 'Read', onPress() {} }] },
  {
    edge: 'trailing',
    shape,
    actions: [
      { id: 'flag', label: 'Flag', onPress() {} },
      { id: 'archive', label: 'Archive', onPress() {} },
    ],
  },
]

function mountMeasuredRow() {
  act(() => root!.render(<Row label="Message" swipeActions={actions()} />))
  const observer = RecordingObserver.instances.at(-1)!
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 44))
  // The first observation of a row sizes its trays.
  observer.fire()
  const host = node.querySelector<HTMLElement>('[data-satin-row-actions]')!
  expect(host.dataset.satinSwipeLabelLayout).toBe('inline')
  const tray = host.querySelector<HTMLElement>('[data-satin-swipe-tray="trailing"]')!
  expect(tray.style.getPropertyValue('--satin-swipe-button-width')).toBe('60px')
  return { observer, host }
}

/** Layout reads, owned style writes, observations and attribute changes after `work`. */
async function layoutWork(observer: RecordingObserver, host: HTMLElement, work: () => void) {
  const reads = vi.mocked(Element.prototype.getBoundingClientRect)
  reads.mockClear()
  const setProperty = vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty')
  const observe = vi.spyOn(observer, 'observe')
  const records: MutationRecord[] = []
  const mutations = new MutationObserver(list => records.push(...list))
  mutations.observe(host, { attributes: true, subtree: true, attributeFilter: ['style'] })
  work()
  await act(async () => {})
  records.push(...mutations.takeRecords())
  mutations.disconnect()
  // Only writes to the row's own inline styles (jsdom's getComputedStyle writes to scratch ones).
  const inline = new Set(
    [host, ...host.querySelectorAll<HTMLElement>('*')].map(element => element.style),
  )
  const owned = setProperty.mock.calls.filter(
    ([name], index) =>
      inline.has(setProperty.mock.contexts[index] as CSSStyleDeclaration) &&
      /^--satin-(swipe|row)-/.test(name),
  )
  setProperty.mockRestore()
  return {
    reads: reads.mock.calls.length,
    writes: owned.length,
    observed: observe.mock.calls.length,
    styleMutations: records.length,
  }
}

it('does no layout work when a list re-renders a row with equal swipe actions', async () => {
  const { observer, host } = mountMeasuredRow()
  const observers = RecordingObserver.instances.length
  const work = await layoutWork(observer, host, () =>
    act(() => root!.render(<Row label="Message" swipeActions={actions()} />)),
  )
  expect(work).toEqual({ reads: 0, writes: 0, observed: 0, styleMutations: 0 })
  expect(RecordingObserver.instances).toHaveLength(observers)
})

it('writes nothing when a resize leaves the measured layout unchanged', async () => {
  const { observer, host } = mountMeasuredRow()
  const work = await layoutWork(observer, host, () => observer.fire())
  expect(work.writes).toBe(0)
  expect(work.styleMutations).toBe(0)
})

it('re-measures a row when its edge shape changes', async () => {
  const { observer, host } = mountMeasuredRow()
  const work = await layoutWork(observer, host, () =>
    act(() => root!.render(<Row label="Message" swipeActions={actions('capsule')} />)),
  )
  expect(work.reads).toBeGreaterThan(0)
  expect(work.writes).toBeGreaterThan(0)
})

it('measures every row before it writes to any', () => {
  act(() =>
    root!.render(
      <>
        {[1, 2, 3].map(index => (
          <Row key={index} label={`Message ${index}`} swipeActions={actions()} />
        ))}
      </>,
    ),
  )
  const order: string[] = []
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
    order.push('read')
    return new DOMRect(0, 0, 400, 44)
  })
  const setProperty = CSSStyleDeclaration.prototype.setProperty
  const trays = new Set(
    [...node.querySelectorAll<HTMLElement>('[data-satin-swipe-tray]')].map(tray => tray.style),
  )
  vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty').mockImplementation(function (
    this: CSSStyleDeclaration,
    ...args: Parameters<CSSStyleDeclaration['setProperty']>
  ) {
    if (trays.has(this)) order.push('write')
    return setProperty.apply(this, args)
  })
  RecordingObserver.instances.at(-1)!.fire()
  expect(order.filter(step => step === 'read')).toHaveLength(3)
  expect(order.lastIndexOf('read')).toBeLessThan(order.indexOf('write'))
})

it('narrows a tray when its widest action is removed', async () => {
  // Inline captions: each part is as wide as its text (10 px a character).
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    element =>
      ({
        width: `${(element.textContent ?? '').length * 10}px`,
        columnGap: '0px',
      }) as CSSStyleDeclaration,
  )
  const trailing = (labels: string[]): SwipeActions => ({
    edge: 'trailing',
    actions: labels.map(label => ({ id: label, label, onPress() {} })),
  })
  act(() => root!.render(<Row label="Message" swipeActions={trailing(['Flag', 'Move to Junk'])} />))
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 44))
  RecordingObserver.instances.at(-1)!.fire()
  const tray = () => node.querySelector<HTMLElement>('[data-satin-swipe-tray="trailing"]')!
  expect(tray().style.getPropertyValue('--satin-swipe-button-width')).toBe('150px')
  act(() => root!.render(<Row label="Message" swipeActions={trailing(['Flag'])} />))
  await act(async () => {})
  expect(tray().style.getPropertyValue('--satin-swipe-button-width')).toBe('70px')
})
