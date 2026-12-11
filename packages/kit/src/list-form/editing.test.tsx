// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, Profiler, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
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
