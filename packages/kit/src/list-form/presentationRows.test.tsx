// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { frameworkStyleDeclarations } from '../../test/domStyles.ts'
import {
  Alert,
  ConfirmationDialog,
  ForEach,
  FullScreenCover,
  List,
  ListRow,
  Section,
  Sheet,
  Text,
} from '../index.ts'
import { Row } from './ListForm.tsx'

let root: Root
let host: HTMLElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  )
  vi.stubGlobal('matchMedia', () => new EventTarget())
  host = document.createElement('main')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  document.head.replaceChildren()
  vi.unstubAllGlobals()
})
const binding = { title: 'Notice', isPresented: false, onPresentedChange() {} }
const actions = [{ id: 'ok', label: 'OK' }]
function Notice() {
  return <Alert {...binding} actions={actions} />
}
it('keeps the only visible row rounded at both ends and leaves no presentation boxes', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations().replaceAll('\n', ' ')
  document.head.append(style)
  act(() =>
    root.render(
      <Section>
        <Row label="Only" />
      </Section>,
    ),
  )
  const radius = () =>
    getComputedStyle(host.querySelector('[role=listitem]')!.firstElementChild!).borderRadius
  const baseline = radius()
  expect(baseline).toBeTruthy()
  act(() =>
    root.render(
      <Section>
        <Sheet {...binding}>Sheet</Sheet>
        <Row label="Only" />
        <>
          <Notice />
          <FullScreenCover {...binding}>Cover</FullScreenCover>
        </>
        <ConfirmationDialog {...binding} actions={actions} />
        <ListRow>
          <dialog open>Top layer</dialog>
        </ListRow>
      </Section>,
    ),
  )
  expect(host.querySelectorAll('[role=listitem]')).toHaveLength(1)
  expect.soft(radius()).toBe(baseline)
  for (const item of host.querySelectorAll('[role=presentation]')) {
    expect(['none', 'contents']).toContain(getComputedStyle(item).display)
  }
  expect(getComputedStyle(host.querySelector('dialog')!.parentElement!).display).toBe('contents')
}, 20000)

it('draws no row for a presentation inside an editable row, and no box for its action host', () => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations().replaceAll('\n', ' ')
  document.head.append(style)
  act(() =>
    root.render(
      <List id="editable">
        <Notice />
        <Section>
          <Text>Only</Text>
          <ForEach data={[{ id: 'notice' }]} onDelete={() => {}}>
            {() => <Notice />}
          </ForEach>
        </Section>
      </List>,
    ),
  )
  const items = [...host.querySelectorAll('[data-satin-section-item]')]
  const shown = items.filter(item => getComputedStyle(item).display !== 'none')
  expect(shown.map(item => item.textContent)).toEqual(['Only'])
  expect(host.querySelectorAll('[role=listitem]')).toHaveLength(1)
}, 20000)

it('gives the list’s leading and terminal gaps to the visible ends as rows come and go', async () => {
  let reveal: (shown: boolean) => void = () => {}
  function MaybeRow() {
    const [shown, setShown] = useState(false)
    reveal = setShown
    return shown ? <Text>Late</Text> : <Notice />
  }
  const app = (head: boolean, tail: boolean) => (
    <List id="ends">
      {head && <Notice />}
      <MaybeRow />
      <Section header="A">
        <Text>A1</Text>
      </Section>
      <Section header="B">
        <Text>B1</Text>
      </Section>
      {tail && <Notice />}
    </List>
  )
  const ends = () =>
    ['start', 'end'].map(
      edge =>
        host.querySelector(`[data-satin-list-${edge}]`)?.textContent?.replace(/\s+/g, ' ').trim() ??
        null,
    )
  act(() => root.render(app(true, true)))
  expect(ends()).toEqual(['AA1', 'BB1'])
  await act(async () => reveal(true))
  expect(ends()).toEqual(['Late', 'BB1'])
  expect(host.querySelectorAll('[data-satin-list-start], [data-satin-list-end]')).toHaveLength(2)
  act(() => root.render(app(false, false)))
  expect(ends()).toEqual(['Late', 'BB1'])
  await act(async () => reveal(false))
  expect(ends()).toEqual(['AA1', 'BB1'])
})
