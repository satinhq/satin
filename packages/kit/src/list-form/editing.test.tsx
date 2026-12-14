// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, Profiler, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ListItemActions, type RowActionsController } from '../actions/RowActions.tsx'
import { Button, EditButton, List } from '../public/controls.tsx'
import { EditModeScope, ForEach } from './editing.tsx'
import { moving, removing } from './offsets.ts'
import { Row, Section } from './ListForm.tsx'
import { NavigationPaneContext } from '../navigation/navigationContext.tsx'

let root: Root | undefined
let node: HTMLDivElement
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const notes = [
  { id: 'a', title: 'Groceries' },
  { id: 'b', title: 'Call Alex' },
  { id: 'c', title: 'Plan weekend' },
]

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
      disconnect() {}
    },
  )
  // jsdom has no Web Animations: every animation finishes at once.
  const finished = Promise.resolve()
  HTMLElement.prototype.animate = vi.fn(() => ({ finished, cancel() {} }) as unknown as Animation)
  HTMLElement.prototype.getAnimations = () => []
})
afterEach(() => {
  act(() => root?.unmount())
  node?.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function render(content: React.ReactNode) {
  node = document.createElement('div')
  document.body.append(node)
  root = createRoot(node)
  act(() => root!.render(content))
}
const rows = () => [...node.querySelectorAll<HTMLElement>('[data-satin-section-item]')]
// A finger tap with no click after it: WebKit's synthesized click can be claimed by the shared
// press receipt before it reaches the row, so the row must read the pointer itself.
function tap(target: Element) {
  const init = { bubbles: true, isPrimary: true, pointerId: 1, clientX: 40, clientY: 20 }
  target.dispatchEvent(new PointerEvent('pointerdown', init))
  target.dispatchEvent(new PointerEvent('pointerup', init))
}

it('gives ForEach rows swipe-to-delete that reports the row offset, using source-sequence offsets', async () => {
  const onDelete = vi.fn()
  render(
    <EditModeScope>
      <List id="notes">
        <Section>
          <ForEach data={notes} onDelete={onDelete}>
            {note => <span>{note.title}</span>}
          </ForEach>
        </Section>
      </List>
    </EditModeScope>,
  )
  const remove = rows()[1].querySelector<HTMLButtonElement>('[data-satin-action-access] button')
  expect(remove?.textContent).toBe('Delete')
  // Stock onDelete supplies its trash glyph, including multiline rows.
  expect(
    rows()[1].querySelector('[data-satin-swipe-action] [data-satin-symbol="trash"]'),
  ).not.toBeNull()
  await act(async () => remove!.click())
  expect(onDelete).toHaveBeenCalledWith([1])
})

it('keeps equal delegated row actions without re-rendering the item, calling the latest closure', () => {
  const pressed: number[] = []
  let commits = 0
  // Written the obvious way: fresh arrays and closures on every render.
  const list = (version: number) => (
    <Profiler id="notes" onRender={() => commits++}>
      <EditModeScope>
        <List id="notes">
          <Section>
            <ForEach data={notes} onDelete={() => {}}>
              {note => (
                <Row
                  label={note.title}
                  swipeActions={[
                    {
                      edge: 'leading',
                      actions: [{ id: 'pin', label: 'Pin', onPress: () => pressed.push(version) }],
                    },
                  ]}
                />
              )}
            </ForEach>
          </Section>
        </List>
      </EditModeScope>
    </Profiler>
  )
  render(list(1))
  commits = 0
  act(() => root!.render(list(2)))
  // One commit for the app's render; equal actions hand over nothing that renders again.
  expect(commits).toBe(1)
  const pin = [...rows()[0]!.querySelectorAll<HTMLButtonElement>('[data-satin-action-access] button')].find(
    button => button.textContent === 'Pin',
  )!
  act(() => pin.click())
  expect(pressed).toEqual([2])
})

it('hands over row actions whose element or cyclic values cannot be compared by content', () => {
  let commits = 0
  const cycle: Record<string, unknown> = { name: 'cycle' }
  cycle.self = cycle
  const pressed: number[] = []
  const list = (version: number) => (
    <Profiler id="notes" onRender={() => commits++}>
      <EditModeScope>
        <List id="notes">
          <Section>
            <ForEach data={notes.slice(0, 1)} onDelete={() => {}}>
              {note => (
                <Row
                  label={note.title}
                  swipeActions={[
                    {
                      edge: 'leading',
                      actions: [
                        // An element created inline is a new value on every render.
                        {
                          id: 'pin',
                          label: 'Pin',
                          icon: <b>{version}</b>,
                          onPress: () => pressed.push(version),
                        },
                        // A cyclic value cannot be keyed: the hand-over re-renders as before.
                        { id: 'tag', label: 'Tag', data: cycle } as never,
                      ],
                    },
                  ]}
                />
              )}
            </ForEach>
          </Section>
        </List>
      </EditModeScope>
    </Profiler>
  )
  render(list(1))
  commits = 0
  expect(() => act(() => root!.render(list(2)))).not.toThrow()
  // The app's render, then the item's re-render with the new hand-over.
  expect(commits).toBe(2)
  expect(rows()[0]!.querySelector('[data-satin-swipe-action] b')?.textContent).toBe('2')
  const pin = [...rows()[0]!.querySelectorAll<HTMLButtonElement>('[data-satin-action-access] button')].find(
    button => button.textContent === 'Pin',
  )!
  act(() => pin.click())
  expect(pressed).toEqual([2])
})

it('routes an action object used on both edges to the latest closure', () => {
  const pressed: string[] = []
  const list = (version: number) => {
    // One action object shared by both edges and the context menu.
    const flag = { id: 'flag', label: 'Flag', onPress: () => pressed.push(`flag ${version}`) }
    return (
      <EditModeScope>
        <List id="notes">
          <Section>
            <ForEach data={notes.slice(0, 1)} onDelete={() => {}}>
              {note => (
                <Row
                  label={note.title}
                  swipeActions={[
                    { edge: 'leading', actions: [flag] },
                    { edge: 'trailing', actions: [flag] },
                  ]}
                />
              )}
            </ForEach>
          </Section>
        </List>
      </EditModeScope>
    )
  }
  render(list(1))
  act(() => root!.render(list(2)))
  for (const button of rows()[0]!.querySelectorAll<HTMLButtonElement>(
    '[data-satin-action-access] button',
  )) {
    if (button.textContent === 'Flag') act(() => button.click())
  }
  expect(pressed).toEqual(['flag 2', 'flag 2'])
})

it('hands over deeply shared action data without walking every path', () => {
  // Each level holds the next one twice: about a million paths to a leaf at 20 levels.
  let submenu: unknown[] = [{ id: 'leaf', label: 'Leaf', onPress() {} }]
  for (let level = 0; level < 20; level++)
    submenu = [
      { id: `a${level}`, label: 'A', submenu },
      { id: `b${level}`, label: 'B', submenu },
    ]
  const pressed: number[] = []
  const list = (version: number) => (
    <EditModeScope>
      <List id="notes">
        <Section>
          <ForEach data={notes.slice(0, 1)} onDelete={() => {}}>
            {note => (
              <Row
                label={note.title}
                swipeActions={[
                  {
                    edge: 'leading',
                    actions: [{ id: 'pin', label: 'Pin', onPress: () => pressed.push(version) }],
                  },
                ]}
                contextMenu={submenu as never}
              />
            )}
          </ForEach>
        </Section>
      </List>
    </EditModeScope>
  )
  const started = performance.now()
  render(list(1))
  act(() => root!.render(list(2)))
  expect(performance.now() - started).toBeLessThan(2000)
  const pin = [...rows()[0]!.querySelectorAll<HTMLButtonElement>('[data-satin-action-access] button')].find(
    button => button.textContent === 'Pin',
  )!
  act(() => pin.click())
  expect(pressed).toEqual([2])
})

it('edits a Set selection with EditButton: circles appear and row taps toggle', () => {
  const changes: string[][] = []
  function Notes() {
    const [selection, setSelection] = useState<Set<string>>(new Set())
    return (
      <EditModeScope>
        <EditButton />
        <List
          id="notes"
          selection={selection}
          onSelectionChange={next => {
            changes.push([...next].sort())
            setSelection(next)
          }}
        >
          <ForEach data={notes}>{note => <span>{note.title}</span>}</ForEach>
        </List>
      </EditModeScope>
    )
  }
  render(<Notes />)
  expect(node.querySelectorAll('[data-satin-edit-control="select"]')).toHaveLength(0)
  act(() => node.querySelector<HTMLButtonElement>('button')!.click())
  expect(node.querySelectorAll('[data-satin-edit-control="select"]')).toHaveLength(3)
  act(() => tap(rows()[0].querySelector('span')!))
  act(() => tap(rows()[2].querySelector('span')!))
  act(() => tap(rows()[0].querySelector('span')!))
  expect(changes).toEqual([['a'], ['a', 'c'], ['c']])
  expect(rows().map(row => row.hasAttribute('data-satin-selected'))).toEqual([false, false, true])
})

it('applies onMove and onDelete offsets as Swift move(fromOffsets:toOffset:) and remove(atOffsets:) do', () => {
  const letters = ['a', 'b', 'c', 'd']
  // A drag of the first row below the second reports the destination in original positions.
  expect(moving(letters, { fromOffsets: [0], toOffset: 2 })).toEqual(['b', 'a', 'c', 'd'])
  expect(moving(letters, { fromOffsets: [3], toOffset: 1 })).toEqual(['a', 'd', 'b', 'c'])
  expect(moving(letters, { fromOffsets: [2, 0], toOffset: 4 })).toEqual(['b', 'd', 'a', 'c'])
  expect(removing(letters, [3, 1])).toEqual(['a', 'c'])
  expect(letters).toEqual(['a', 'b', 'c', 'd'])
})

it('announces the controlled sidebar destination for buttons and external selection changes', () => {
  function Mailboxes() {
    const [selection, setSelection] = useState<string | null>('a')
    return (
      <NavigationPaneContext value="sidebar">
        <button onClick={() => setSelection('c')}>Restore destination</button>
        <List id="mailboxes" selection={selection} onSelectionChange={setSelection}>
          <Section>
            <ForEach data={notes}>
              {note => <Button onPress={() => setSelection(note.id)}>{note.title}</Button>}
            </ForEach>
          </Section>
        </List>
      </NavigationPaneContext>
    )
  }
  render(<Mailboxes />)
  const selected = () => node.querySelector('[aria-current="page"]')?.textContent
  expect(selected()).toBe('Groceries')
  act(() => rows()[1].querySelector<HTMLButtonElement>('button')!.click())
  expect(selected()).toBe('Call Alex')
  act(() => node.querySelector<HTMLButtonElement>('button')!.click())
  expect(selected()).toBe('Plan weekend')
})

it('reads closed delete glyph weights together after pushed rows finish setting up their styles', () => {
  vi.stubGlobal('ScrollTimeline', class {})
  vi.stubGlobal('CSS', { supports: () => true })
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  const computed = window.getComputedStyle.bind(window)
  const readyAtRead: number[] = []
  const glyph = '[data-satin-swipe-tray] svg[data-satin-symbol="trash"]'
  const dormant = '[data-satin-row-source="dormant"]'
  const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    if (!element.matches(glyph)) return computed(element, pseudo)
    readyAtRead.push(node.querySelectorAll(dormant).length)
    return { fontWeight: '700' } as CSSStyleDeclaration
  })
  try {
    render(
      <div data-satin-row-compositor-disabled="true">
        <List id="notes" listStyle="plain">
          <ForEach data={notes} onDelete={() => {}} onMove={() => {}}>
            {note => (
              <Button onPress={() => {}} contextMenu={[{ id: 'pin', label: 'Pin', onPress() {} }]}>
                {note.title}
              </Button>
            )}
          </ForEach>
        </List>
      </div>,
    )
    expect(node.querySelectorAll(dormant)).toHaveLength(notes.length)
    expect(node.querySelectorAll(glyph)).toHaveLength(notes.length)
    act(() => frames.splice(0).forEach(callback => callback(0)))
    expect(readyAtRead).toEqual(notes.map(() => notes.length))
    expect(node.querySelectorAll(`${glyph}[data-satin-symbol-weight="bold"]`)).toHaveLength(
      notes.length,
    )
  } finally {
    styles.mockRestore()
  }
})

function boldDeleteIcons() {
  vi.stubGlobal('requestAnimationFrame', () => 1)
  const computed = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
    element.matches('[data-satin-swipe-tray] svg[data-satin-symbol="trash"]')
      ? ({ fontWeight: '700' } as CSSStyleDeclaration)
      : computed(element, pseudo),
  )
}

it('resolves glyph weight before the first programmatic Delete reveal', () => {
  boldDeleteIcons()
  const controller: RowActionsController = {}
  render(
    <ListItemActions
      controller={controller}
      deferDeleteTray
      deleteAction={{
        id: 'delete',
        label: 'Delete',
        symbol: 'trash',
        role: 'destructive',
        onPress() {},
      }}
    >
      Message
    </ListItemActions>,
  )
  const trash = () => node.querySelector('[data-satin-swipe-tray] svg[data-satin-symbol="trash"]')
  expect(trash()).toBeNull()
  act(() => controller.current!.revealTrailing())
  expect(trash()?.getAttribute('data-satin-symbol-weight')).toBe('bold')
})

function longList(native = false, dir: 'ltr' | 'rtl' = 'ltr') {
  let now = performance.now()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  if (native) {
    // This source is already in the viewport when the finger lands.
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.stubGlobal('ScrollTimeline', class {})
    vi.stubGlobal('CSS', { supports: () => true })
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }))
  }
  boldDeleteIcons()
  const data = Array.from({ length: 300 }, (_, id) => ({ id }))
  const remove = vi.fn()
  render(
    <div dir={dir} data-satin-row-compositor-disabled={native ? 'false' : 'true'}>
      <List id="notes" listStyle="plain">
        <ForEach data={data} onDelete={remove} onMove={() => {}}>
          {note => (
            <Button onPress={() => {}} contextMenu={[{ id: 'pin', label: 'Pin', onPress() {} }]}>
              {note.id}
            </Button>
          )}
        </ForEach>
      </List>
    </div>,
  )
  const glyph = '[data-satin-swipe-action] [data-satin-symbol="trash"]'
  const items = rows()
  expect(items).toHaveLength(300)
  const last = items.at(-1)!
  const content = last.querySelector('[data-satin-row-action-content] button')!
  expect(content.textContent).toBe('299')
  expect(last.querySelector('[data-satin-action-access]')?.textContent).toContain('Delete')
  expect(node.querySelectorAll(glyph).length).toBeLessThan(50)
  expect(last.querySelector(glyph)).toBeNull()
  function finger(index: number) {
    const row = items[index]!.querySelector<HTMLElement>('[data-satin-row-actions]')!
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 80))
    return (type: string, x: number, y = 40) => {
      now += 1000 / 60
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        changedTouches: [{ identifier: 4, clientX: x, clientY: y }],
        touches: type === 'touchend' ? [] : [{}],
      })
      Object.defineProperty(event, 'timeStamp', { value: now })
      act(() => row.dispatchEvent(event))
    }
  }
  function swipe(index: number, to: number) {
    const send = finger(index)
    send('touchstart', 380)
    for (let x = 370; x >= to; x -= 10) send('touchmove', x)
    send('touchend', to)
  }
  return { last, content, glyph, items, remove, finger, swipe }
}

it('does not build a hidden Delete tray on tap or vertical scroll', () => {
  const { last, content, glyph, finger } = longList()
  act(() => tap(content))
  expect(last.querySelector(glyph)).toBeNull()
  const send = finger(299)
  send('touchstart', 200)
  expect(last.querySelector(glyph)).toBeNull()
  send('touchmove', 200, 10)
  send('touchend', 200, 10)
  expect(last.querySelector(glyph)).toBeNull()
})

it('reveals a correctly weighted Delete action on the first horizontal swipe before another frame', async () => {
  const { last, content, glyph, items, remove, finger } = longList()
  const send = finger(299)
  send('touchstart', 380)
  send('touchmove', 371)
  expect(last.querySelector(glyph)).toBeNull()
  send('touchmove', 370)
  const trash = last.querySelector(glyph)
  expect(trash).not.toBeNull()
  const tray = trash!.closest<HTMLElement>('[data-satin-swipe-tray]')!
  expect(last.querySelector('[data-satin-swipe-active="true"]')).toBeTruthy()
  expect(trash!.getAttribute('data-satin-symbol-weight')).toBe('bold')
  // A contact can reach the last row before an observer has delivered a size.
  expect(tray.style.getPropertyValue('--satin-swipe-button-width')).not.toBe('')
  for (let x = 360; x >= 210; x -= 10) send('touchmove', x)
  send('touchend', 210)
  expect(tray.inert).toBe(false)
  expect(last.querySelector('[data-satin-row-action-content] button')).toBe(content)
  expect(items[298]!.querySelector(glyph)).toBeNull()
  expect(remove).not.toHaveBeenCalled()
  const accessible = [
    ...last.querySelectorAll<HTMLButtonElement>('[data-satin-action-access] button'),
  ]
  await act(async () => accessible.find(button => button.textContent === 'Delete')!.click())
  expect(remove).toHaveBeenCalledExactlyOnceWith([299])
})

it('deletes exactly the original source offset on a first full swipe far down the list', async () => {
  const { finger, remove } = longList()
  // At x=60 the finger is inside the far-edge zone. After the 25pt pan slop
  // these strokes travel 175 and 176pt. Losing the first 10pt breaks the second.
  for (const [index, start] of [
    [297, 260],
    [298, 261],
  ] as const) {
    const send = finger(index)
    send('touchstart', start)
    for (let x = start - 10; x > 60; x -= 10) send('touchmove', x)
    send('touchmove', 60)
    send('touchend', 60)
    if (index === 297) expect(remove).not.toHaveBeenCalled()
  }
  await act(async () => {})
  expect(remove).toHaveBeenCalledExactlyOnceWith([298])
})

it('keeps the native source travel before a deferred tray wins horizontal ownership', () => {
  const { last, finger, glyph } = longList(true)
  const source = last.querySelector<HTMLElement>('[data-satin-row-scrub]')!
  Object.defineProperties(source, {
    scrollWidth: { value: 2000 },
    clientWidth: { value: 400 },
  })
  source.scrollLeft = 800
  const send = finger(299)
  send('touchstart', 380)
  expect(last.querySelector(glyph)).toBeNull()
  source.scrollLeft = 940
  send('touchmove', 240)
  expect(last.querySelector('[data-satin-row-scrubbing="true"]')).toBeTruthy()
  send('touchend', 240)
  expect(last.querySelector<HTMLElement>('[data-satin-swipe-tray="trailing"]')!.inert).toBe(false)
})

it('matches eager swipe actions and source offsets on a deferred row in the same RTL list', async () => {
  const { items, swipe, remove } = longList(false, 'rtl')
  const sides: string[] = []
  for (const index of [1, 299]) {
    const item = items[index]!
    expect(item.closest('[dir]')?.getAttribute('dir')).toBe('rtl')
    swipe(index, 210)
    const tray = item.querySelector<HTMLElement>('[data-satin-swipe-tray]:not([inert])')!
    sides.push(tray.dataset.satinSwipeTray!)
    const action = tray.querySelector<HTMLButtonElement>('[data-satin-swipe-action]')!
    expect(action.textContent).toBe('Delete')
    await act(async () => action.click())
  }
  expect(sides).toEqual(['trailing', 'trailing'])
  expect(remove.mock.calls).toEqual([[[1]], [[299]]])
})

function enterEditMode(index: number) {
  const remove = vi.fn()
  const data = Array.from({ length: 40 }, (_, id) => ({ id }))
  render(
    <EditModeScope>
      <EditButton />
      <List id="messages">
        <ForEach data={data} onDelete={remove}>
          {message => <span>Message {message.id}</span>}
        </ForEach>
      </List>
    </EditModeScope>,
  )
  const edit = node.querySelector<HTMLButtonElement>('button')!
  expect(edit.textContent).toBe('Edit')
  act(() => edit.click())
  expect(edit.textContent).toBe('Done')
  const item = rows()[index]!
  expect(item.dataset.satinEditing).toBe('true')
  const minus = item.querySelector<HTMLButtonElement>('[data-satin-edit-control="delete"] button')!
  expect(minus.getAttribute('aria-label')).toBe('Delete')
  expect(item.querySelector('[data-satin-horizontal-drag]')).toBeNull()
  return { item, minus, remove }
}

it.each([1, 39])('reveals and performs stock Delete from the edit-mode minus at offset %i', async index => {
  const { item, minus, remove } = enterEditMode(index)
  act(() => minus.click())
  const action = item.querySelector<HTMLButtonElement>('[data-satin-swipe-action]')!
  expect(action?.textContent).toBe('Delete')
  expect(item.querySelector('[data-satin-horizontal-drag="right"]')).toBeTruthy()
  expect(action.closest<HTMLElement>('[data-satin-swipe-tray]')!.inert).toBe(false)
  expect(item.querySelector('[data-satin-swipe-action] [data-satin-symbol="trash"]')).toBeTruthy()
  expect(remove).not.toHaveBeenCalled()
  await act(async () => action.click())
  expect(remove).toHaveBeenCalledExactlyOnceWith([index])
})

it('allows a drag to close Delete after a minus press without enabling edit-mode swipe deletion', async () => {
  const { item, minus, remove } = enterEditMode(39)
  const row = item.querySelector<HTMLElement>('[data-satin-row-actions]')!
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 80))
  let now = performance.now()
  const send = (type: string, x: number) => {
    now += 1000 / 60
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      changedTouches: [{ identifier: 4, clientX: x, clientY: 40 }],
      touches: type === 'touchend' ? [] : [{}],
    })
    Object.defineProperty(event, 'timeStamp', { value: now })
    act(() => row.dispatchEvent(event))
    return event.defaultPrevented
  }
  const swipeLeft = () => {
    send('touchstart', 380)
    for (let x = 370; x >= 60; x -= 10) expect(send('touchmove', x)).toBe(false)
    send('touchend', 60)
    expect(row.querySelector('[data-satin-swipe-action]')).toBeNull()
    expect(remove).not.toHaveBeenCalled()
  }
  swipeLeft()
  act(() => minus.click())
  const body = row.querySelector<HTMLElement>('[data-satin-row-action-content]')!
  const open = body.style.transform
  send('touchstart', 150)
  for (let x = 160; x < 200; x += 10) send('touchmove', x)
  expect.soft(send('touchmove', 200)).toBe(true)
  expect.soft(body.style.transform).not.toBe(open)
  await act(async () => {
    send('touchend', 200)
  })
  expect(row.hasAttribute('data-satin-horizontal-drag')).toBe(false)
  swipeLeft()

  // A reversal after the close gesture wins must never commit a deletion.
  act(() => minus.click())
  send('touchstart', 280)
  send('touchmove', 300)
  for (let x = 290; x >= 60; x -= 10) send('touchmove', x)
  send('touchend', 60)
  await act(async () => {})
  expect(remove).not.toHaveBeenCalled()
})
