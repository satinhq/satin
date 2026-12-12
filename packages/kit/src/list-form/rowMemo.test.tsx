// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  createContext,
  createRef,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Button, LabeledContent, List, Toggle } from '../public/controls.tsx'
import type { ToggleStyle } from '../public/controlStyle.tsx'
import { Alert } from '../presentation/Presentation.tsx'
import { ListRow, Section } from './ListForm.tsx'
import {
  ROW_ACTIONS,
  ROW_BUDGET,
  routedToLatest,
  rowPropsEqual,
  rowWalk,
  type RowCallbacks,
} from './rowMemo.ts'

const BUTTON: RowCallbacks = { props: ['onPress'], actions: ['swipeActions', 'contextMenu'] }
const equal = (a: object, b: object, callbacks = BUTTON) => rowPropsEqual(a, b, rowWalk(callbacks))
const value = (a: unknown, b: unknown) => equal({ value: a }, { value: b })

describe('row equality', () => {
  const noop = () => {}
  it('compares primitives by value and treats the row’s named event callbacks as equal', () => {
    expect(equal({ label: 'A', count: 1, on: true }, { label: 'A', count: 1, on: true })).toBe(true)
    expect(equal({ label: 'A' }, { label: 'B' })).toBe(false)
    expect(equal({ onPress: () => 1 }, { onPress: () => 2 })).toBe(true)
    expect(equal({ label: 'A' }, { label: 'A', extra: undefined })).toBe(false)
  })
  it('compares every other function by identity, render functions included', () => {
    expect(equal({ makeBody: () => 1 }, { makeBody: () => 2 })).toBe(false)
    expect(equal({ buttonStyle: { makeBody: () => 1 } }, { buttonStyle: { makeBody: () => 1 } })).toBe(false)
    const makeBody = () => 1
    expect(equal({ buttonStyle: { makeBody } }, { buttonStyle: { makeBody } })).toBe(true)
    // onPress is an event callback only at the top level or inside the row's actions.
    expect(equal({ params: { onPress: () => 1 } }, { params: { onPress: () => 1 } })).toBe(false)
  })
  it('compares swipe actions structurally, their onPress callbacks included', () => {
    const swipe = (label: string) => ({
      swipeActions: [{ edge: 'trailing', actions: [{ id: 'flag', label, onPress: () => {} }] }],
    })
    expect(equal(swipe('Flag'), swipe('Flag'))).toBe(true)
    expect(equal(swipe('Flag'), swipe('Unflag'))).toBe(false)
    expect(value({ id: 'a' }, { id: 'a', more: 1 })).toBe(false)
    expect(value([1, 2], [1, 2, 3])).toBe(false)
  })
  it('compares elements shallowly, and callbacks inside an element by identity', () => {
    const Mark = (_: { unread: boolean; onPress?: () => void }) => null
    expect(value(<Mark unread />, <Mark unread />)).toBe(true)
    expect(value(<Mark unread />, <Mark unread={false} />)).toBe(false)
    expect(value(<Mark key="a" unread />, <Mark key="b" unread />)).toBe(false)
    expect(value(<b>One</b>, <i>One</i>)).toBe(false)
    expect(value(<Mark unread onPress={noop} />, <Mark unread onPress={noop} />)).toBe(true)
    expect(value(<Mark unread onPress={() => {}} />, <Mark unread onPress={() => {}} />)).toBe(false)
  })
  it('compares only plain data structurally, and never runs a getter', () => {
    let reads = 0
    const accessor = () => ({
      get label() {
        reads++
        return 'A'
      },
    })
    class Point {
      x = 1
    }
    const iterable = () => ({ id: 'a', [Symbol.iterator]: function* () {} })
    for (const [make, name] of [
      [() => new Date(1), 'a date'],
      [() => new Map(), 'a map'],
      [() => new Point(), 'a class instance'],
      [accessor, 'an accessor'],
      [() => ({ id: 'a', [Symbol('tag')]: 1 }), 'a symbol key'],
      [iterable, 'an iterator'],
      // eslint-disable-next-line no-sparse-arrays
      [() => [1, , 3], 'a hole'],
      [() => ({ current: 1 }), 'a ref'],
      [() => ({ then() {} }), 'a thenable'],
      [() => Object.assign([1], { extra: true }), 'an array with extra keys'],
    ] as const) {
      expect(value(make(), make()), name).toBe(false)
      const shared = make()
      expect(value(shared, shared), name).toBe(true)
    }
    expect(reads).toBe(0)
    expect(equal({ ref: createRef() }, { ref: createRef() })).toBe(false)
    expect(value(Object.create(null, { id: { value: 'a', enumerable: true } }), { id: 'a' })).toBe(true)
  })
  it('treats a cycle, or more values than the row budget, as unequal and says why', () => {
    const cycle = (): Record<string, unknown> => {
      const item: Record<string, unknown> = { id: 'a' }
      item.self = item
      return item
    }
    const walk = rowWalk(BUTTON)
    expect(rowPropsEqual({ value: cycle() }, { value: cycle() }, walk)).toBe(false)
    expect(walk.reason).toBe('cycle')
    // Primitives count: a wide array of strings is still walked.
    const wide = () => Array.from({ length: ROW_BUDGET }, (_, index) => `item ${index}`)
    const bounds = rowWalk(BUTTON)
    expect(rowPropsEqual({ value: wide() }, { value: wide() }, bounds)).toBe(false)
    expect(bounds.reason).toBe('bounds')
    // Each side's length is charged, then each value once.
    const fits = () => Array.from({ length: 600 }, (_, index) => `item ${index}`)
    expect(equal({ value: fits() }, { value: fits() })).toBe(true)
  })
})

describe('routing callbacks to the latest closure', () => {
  it('copies only the objects on the path to a named callback, and passes the rest untouched', () => {
    let reads = 0
    const accessor = {
      get label() {
        reads++
        return 'A'
      },
    }
    // eslint-disable-next-line no-sparse-arrays
    const holes = [1, , 3]
    const style = { makeBody: () => null }
    const params = Object.assign(Object.create(null) as object, { id: 'a' })
    const latest = { onPress: () => 'latest' }
    const props = { onPress: () => 'first', accessor, holes, style, params, data: { id: 'a' } }
    const routed = routedToLatest(props, BUTTON, path =>
      path[0] === 'onPress' ? latest.onPress : undefined,
    )!
    expect(routed.onPress()).toBe('latest')
    for (const key of ['accessor', 'holes', 'style', 'params', 'data'] as const)
      expect(routed[key], key).toBe(props[key])
    expect(reads).toBe(0)
  })
  it('keeps a copied object’s prototype, and an own __proto__ key as data', () => {
    const item = JSON.parse('{"id":"a","label":"A","__proto__":{"evil":true}}') as Record<string, unknown>
    item.onPress = () => 'first'
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { id: 'b', label: 'B', onPress: () => 'b' })
    const untouched = { id: 'c', label: 'C' }
    const props = { swipeActions: { actions: [item, bare, untouched] } }
    const routed = routedToLatest(props, ROW_ACTIONS, () => () => 'latest')!
    const [first, second, third] = routed.swipeActions.actions as Record<string, unknown>[]
    expect(first).not.toBe(item)
    expect(Object.getPrototypeOf(first)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(first, '__proto__')?.value).toEqual({ evil: true })
    expect((first as { evil?: boolean }).evil).toBeUndefined()
    expect(Object.getPrototypeOf(second)).toBeNull()
    expect(third).toBe(untouched)
    expect((first!.onPress as () => string)()).toBe('latest')
  })
  it('routes a hand-over only within the row budget, callbacks and lengths charged', () => {
    const actions = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: `${index}`, label: `${index}`, onPress() {} }))
    expect(routedToLatest({ contextMenu: actions(200) }, ROW_ACTIONS, () => undefined)).toBeDefined()
    expect(routedToLatest({ contextMenu: actions(500) }, ROW_ACTIONS, () => undefined)).toBeUndefined()
  })
})

describe('bounded work', () => {
  it('charges an array’s length before enumerating it', () => {
    let enumerated = 0
    const huge = () =>
      new Proxy(new Array(1_000_000).fill(0), {
        ownKeys(target) {
          enumerated++
          return Reflect.ownKeys(target)
        },
        getOwnPropertyDescriptor(target, key) {
          // Telling an element apart reads one key; enumerating reads the indices.
          if (key !== '$$typeof') enumerated++
          return Reflect.getOwnPropertyDescriptor(target, key)
        },
      })
    const walk = rowWalk(BUTTON)
    expect(rowPropsEqual({ value: huge() }, { value: huge() }, walk)).toBe(false)
    expect(walk.reason).toBe('bounds')
    expect(enumerated).toBe(0)
  })
  it('bounds the depth of a walk', () => {
    const deep = () => {
      let value: unknown = { leaf: 1 }
      for (let level = 0; level < 100_000; level++) value = { value }
      return value
    }
    const walk = rowWalk(BUTTON)
    expect(rowPropsEqual({ value: deep() }, { value: deep() }, walk)).toBe(false)
    expect(walk.reason).toBe('bounds')
  })
})

describe('reading without running code', () => {
  it('never runs a getter, $$typeof included', () => {
    const trap = () => ({
      get $$typeof(): never {
        throw new Error('ran a getter')
      },
    })
    expect(value(trap(), trap())).toBe(false)
  })
  it('compares an object with a non-enumerable key by identity', () => {
    const hidden = () => Object.defineProperty({ id: 'a' }, 'secret', { value: 1, enumerable: false })
    expect(value(hidden(), hidden())).toBe(false)
    const shared = hidden()
    expect(value(shared, shared)).toBe(true)
  })
})

let root: Root | undefined
let node: HTMLDivElement
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  node = document.createElement('div')
  document.body.append(node)
  root = createRoot(node)
})
afterEach(() => {
  act(() => root?.unmount())
  node.remove()
  vi.unstubAllGlobals()
})

const renders: string[] = []
const Tone = createContext('light')
/** An app element inside a row: it counts its renders, and one of them shows a context. */
function Probe({ id, reads }: { id: string; reads?: boolean }) {
  renders.push(id)
  return <span data-probe={id}>{reads ? <ToneReader /> : id}</span>
}
function ToneReader() {
  return useContext(Tone)
}

/** A screen written the obvious way: every row's props are rebuilt on every render. */
function screen(version: number, options: { tone?: string; label?: string; listMemo?: boolean; sectionMemo?: boolean } = {}) {
  const pressed = (globalThis as { pressed?: string[] }).pressed!
  return (
    <Tone value={options.tone ?? 'light'}>
      <List id="rows" rowMemo={options.listMemo}>
        <Section rowMemo={options.sectionMemo}>
          {['a', 'b', 'c'].map(id => (
            <LabeledContent
              key={id}
              label={<Probe id={`label-${id}`} reads={id === 'a'} />}
              value={options.label ?? 'value'}
              leading={<Probe id={`leading-${id}`} />}
              swipeActions={[{ edge: 'trailing', actions: [{ id: 'flag', label: 'Flag', onPress: () => pressed.push(`flag ${id} ${version}`) }] }]}
            />
          ))}
          <Button onPress={() => pressed.push(`button ${version}`)}>Go</Button>
        </Section>
      </List>
    </Tone>
  )
}

describe('rows in a list', () => {
  beforeEach(() => {
    renders.length = 0
    ;(globalThis as { pressed?: string[] }).pressed = []
  })
  it('does not render any of 1,000 unchanged labels again beside a wrapped alert', () => {
    function Notice() {
      return (
        <Alert
          title="Notice"
          isPresented={false}
          onPresentedChange={() => {}}
          actions={[{ id: 'ok', label: 'OK' }]}
        />
      )
    }
    const rows = () => (
      <List id="many">
        <Section>
          {Array.from({ length: 1000 }, (_, id) => (
            <ListRow key={id}>
              <Probe id={String(id)} />
            </ListRow>
          ))}
          <Notice />
        </Section>
      </List>
    )
    act(() => root!.render(rows()))
    expect(renders).toHaveLength(1000)
    renders.length = 0
    const styles = vi.spyOn(globalThis, 'getComputedStyle')
    try {
      act(() => root!.render(rows()))
      expect(renders).toEqual([])
      expect(
        styles.mock.calls.filter(([element]) => element.closest('[role=listitem]')),
      ).toHaveLength(0)
    } finally {
      styles.mockRestore()
    }
  }, 60000)
  it('keeps rows whose props are equal by content when the screen re-renders', () => {
    act(() => root!.render(screen(1)))
    renders.length = 0
    act(() => root!.render(screen(2)))
    expect(renders).toEqual([])
  })
  it('still re-renders a row when a context it reads changes', () => {
    act(() => root!.render(screen(1)))
    renders.length = 0
    act(() => root!.render(screen(2, { tone: 'dark' })))
    // No row re-rendered; the context reader inside row a did.
    expect(renders).toEqual([])
    expect(node.querySelector('[data-probe="label-a"]')?.textContent).toBe('dark')
  })
  it('re-renders a row whose content changed', () => {
    act(() => root!.render(screen(1)))
    renders.length = 0
    act(() => root!.render(screen(2, { label: 'changed' })))
    expect([...new Set(renders)].sort()).toEqual(
      ['label-a', 'label-b', 'label-c', 'leading-a', 'leading-b', 'leading-c'].sort(),
    )
  })
  it('calls the latest closure of a kept row', () => {
    act(() => root!.render(screen(1)))
    act(() => root!.render(screen(2)))
    const pressed = (globalThis as { pressed?: string[] }).pressed!
    const buttons = [...node.querySelectorAll<HTMLButtonElement>('button')]
    act(() => buttons.find(button => button.textContent === 'Go')!.click())
    act(() =>
      node
        .querySelector<HTMLButtonElement>('[data-satin-action-access] button')!
        .click(),
    )
    expect(pressed).toEqual(['button 2', 'flag a 2'])
  })
  it('re-renders every row with rowMemo={false} on the List or on the Section', () => {
    for (const options of [{ listMemo: false }, { sectionMemo: false }]) {
      act(() => root!.render(screen(1, options)))
      renders.length = 0
      act(() => root!.render(screen(2, options)))
      expect(new Set(renders).size).toBe(6)
    }
  })
})

describe('what a kept row may not hide', () => {
  /** A custom style whose body counts its renders and shows `label`. */
  const counting = (label: string, bodies: string[]): ToggleStyle => ({
    semantics: 'switch',
    makeBody: () => {
      bodies.push(label)
      return <span data-body>{label}</span>
    },
  })
  it('calls the current render function, never a kept one', () => {
    const bodies: string[] = []
    const row = (label: string) => (
      <List id="rows">
        <Toggle label="Wi-Fi" isOn onChange={() => {}} toggleStyle={counting(label, bodies)} />
      </List>
    )
    act(() => root!.render(row('first')))
    act(() => root!.render(row('second')))
    expect(node.querySelector('[data-body]')?.textContent).toBe('second')
  })
  it('keeps a row only inside a list: a standalone control renders with its parent', () => {
    const bodies: string[] = []
    // The same props every time: only memoisation could skip the body.
    const style = counting('body', bodies)
    const onChange = () => {}
    const inList = () => (
      <List id="rows">
        <Toggle label="Wi-Fi" isOn onChange={onChange} toggleStyle={style} />
      </List>
    )
    act(() => root!.render(inList()))
    act(() => root!.render(inList()))
    expect(bodies.length).toBe(1)
    bodies.length = 0
    const standalone = () => <Toggle label="Wi-Fi" isOn onChange={onChange} toggleStyle={style} />
    act(() => root!.render(standalone()))
    act(() => root!.render(standalone()))
    expect(bodies.length).toBe(2)
  })
  it('renders every row on every parent render with rowMemo={false}, even with identical props', () => {
    const bodies: string[] = []
    const style = counting('body', bodies)
    const onChange = () => {}
    const off = () => (
      <List id="rows" rowMemo={false}>
        <Toggle label="Wi-Fi" isOn onChange={onChange} toggleStyle={style} />
      </List>
    )
    act(() => root!.render(off()))
    act(() => root!.render(off()))
    act(() => root!.render(off()))
    expect(bodies.length).toBe(3)
  })
  it('keeps a row’s state and node when rowMemo is turned off and on', () => {
    function Draft() {
      const [text, setText] = useState('')
      return <input data-draft value={text} onChange={event => setText(event.target.value)} />
    }
    const draft = <Draft />
    const screen = (rowMemo?: boolean, sectionMemo?: boolean): ReactNode => (
      <List id="rows" rowMemo={rowMemo}>
        <Section rowMemo={sectionMemo}>
          <LabeledContent label="Note" value={draft} />
        </Section>
      </List>
    )
    act(() => root!.render(screen()))
    const input = node.querySelector<HTMLInputElement>('[data-draft]')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'typed')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe('typed')
    for (const [list, section] of [[false, undefined], [true, false], [undefined, true], [undefined, undefined]] as const) {
      act(() => root!.render(screen(list, section)))
      expect(node.querySelector('[data-draft]')).toBe(input)
      expect(input.value).toBe('typed')
    }
  })
  it('attaches a new ref to a kept row', () => {
    const first = createRef<HTMLButtonElement>()
    const second = createRef<HTMLButtonElement>()
    const onPress = () => {}
    const row = (ref: typeof first) => (
      <List id="rows">
        <Button ref={ref} onPress={onPress}>
          Go
        </Button>
      </List>
    )
    act(() => root!.render(row(first)))
    expect(first.current).toBeInstanceOf(HTMLButtonElement)
    act(() => root!.render(row(second)))
    expect(second.current).toBeInstanceOf(HTMLButtonElement)
    expect(first.current).toBeNull()
  })
  it('warns once in development when a row’s actions are too large to compare', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const actions = () =>
      Array.from({ length: 600 }, (_, index) => ({ id: `${index}`, label: `${index}`, onPress() {} }))
    const row = () => (
      <List id="rows">
        <LabeledContent label="Many" value="actions" contextMenu={actions()} />
      </List>
    )
    act(() => root!.render(row()))
    act(() => root!.render(row()))
    const messages = warn.mock.calls.map(call => String(call[0]))
    expect(messages.some(message => /could not be compared \(they are too large\)/.test(message))).toBe(true)
    warn.mockRestore()
  })
})

describe('what a kept row passes on', () => {
  it('passes a style with a non-enumerable makeBody on untouched', () => {
    const style = Object.defineProperty({ semantics: 'switch' }, 'makeBody', {
      value: () => <span data-body>hidden</span>,
      enumerable: false,
    }) as ToggleStyle
    act(() =>
      root!.render(
        <List id="rows">
          <Toggle label="Wi-Fi" isOn onChange={() => {}} toggleStyle={style} />
        </List>,
      ),
    )
    expect(node.querySelector('[data-body]')?.textContent).toBe('hidden')
  })
  it('calls a style’s method on the style itself', () => {
    const labels = new WeakMap<object, string>()
    const style: ToggleStyle = {
      semantics: 'switch',
      makeBody() {
        return <span data-body>{labels.get(this)}</span>
      },
    }
    labels.set(style, 'own')
    act(() =>
      root!.render(
        <List id="rows">
          <Toggle label="Wi-Fi" isOn onChange={() => {}} toggleStyle={style} />
        </List>,
      ),
    )
    expect(node.querySelector('[data-body]')?.textContent).toBe('own')
  })
  it('runs the new handler when a descendant activates the row from its layout effect', () => {
    const pressed: string[] = []
    function Activate({ record }: { record: string }) {
      const span = useRef<HTMLSpanElement>(null)
      useLayoutEffect(() => {
        if (record === 'B') span.current?.closest('button')?.click()
      }, [record])
      return <span ref={span}>{record}</span>
    }
    const row = (record: string) => (
      <List id="rows">
        <Button onPress={() => pressed.push(record)}>
          <Activate record={record} />
        </Button>
      </List>
    )
    act(() => root!.render(row('A')))
    act(() => root!.render(row('B')))
    expect(pressed).toEqual(['B'])
  })
})

it('updates a list label that displays fields in their supplied order', () => {
  function Name({ fields }: { fields: Record<string, string> }) {
    return <span data-name>{Object.values(fields).join(' ')}</span>
  }
  const view = (fields: Record<string, string>) => (
    <List id="names">
      <LabeledContent label={<Name fields={fields} />} value="Contact" />
    </List>
  )
  act(() => root!.render(view({ first: 'Alex', last: 'Lee' })))
  expect(node.querySelector('[data-name]')?.textContent).toBe('Alex Lee')
  act(() => root!.render(view({ last: 'Lee', first: 'Alex' })))
  expect(node.querySelector('[data-name]')?.textContent).toBe('Lee Alex')
})

it('bounds style, layout and render work for a single update inside a long section', async () => {
  const list = (selected: number) => (
    <List id="updates">
      <Section>
        {Array.from({ length: 64 }, (_, id) => (
          <Button key={id} onPress={() => {}}>
            <Probe id={id === selected ? 'selected' : String(id)} />
          </Button>
        ))}
      </Section>
    </List>
  )
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  await act(async () => root!.render(list(-1)))
  await settle()
  const style = vi.spyOn(window, 'getComputedStyle')
  const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
  async function check(change: () => void, expected: string[]) {
    renders.length = 0
    style.mockClear()
    rect.mockClear()
    await act(async () => change())
    await settle()
    expect(renders).toEqual(expected)
    expect(style.mock.calls.length).toBeLessThan(12)
    expect(rect.mock.calls.length).toBeLessThan(12)
  }
  try {
    const label = node.querySelector<HTMLElement>('[data-probe="4"]')!
    await check(() => {
      label.firstChild!.nodeValue = 'Four'
    }, [])
    await check(() => {
      label.className = 'updated'
    }, [])
    await check(() => label.append(document.createElement('b')), [])
    await check(() => root!.render(list(-1)), [])
    await check(() => root!.render(list(8)), ['selected'])
    expect(node.querySelector('[data-probe="selected"]')).not.toBeNull()
  } finally {
    style.mockRestore()
    rect.mockRestore()
  }
})
