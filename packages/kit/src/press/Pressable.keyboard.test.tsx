// @vitest-environment happy-dom
// Keyboard activation belongs to the focused control: a key or keyboard click on a control inside
// a Pressable, or on content it renders through a portal, does not activate the Pressable.
import { act, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Pressable } from './Pressable.tsx'
import { resetPointerClickSuppression } from './activation.ts'

let container: HTMLDivElement
let portalHost: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  resetPointerClickSuppression()
  container = document.createElement('div')
  portalHost = document.createElement('div')
  document.body.append(container, portalHost)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  portalHost.remove()
  resetPointerClickSuppression()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function render(node: ReactNode) {
  act(() => root.render(node))
}

function key(target: Element, type: 'keydown' | 'keyup', name: string, repeat = false) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: name, repeat }))
  })
}

/** The click a browser synthesizes when a key activates a button (detail 0). */
function keyboardClick(target: Element) {
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }))
  })
}

/** Keyboard input goes to the focused element. */
function focus(target: Element) {
  act(() => (target as HTMLElement).focus())
}

/** Enter as a browser delivers it on a focused button: key-down, its click, key-up. */
function enter(target: Element) {
  focus(target)
  key(target, 'keydown', 'Enter')
  keyboardClick(target)
  key(target, 'keyup', 'Enter')
}

/** Space as a browser delivers it on a focused button: key-down, key-up, its click. */
function space(target: Element) {
  focus(target)
  key(target, 'keydown', ' ')
  key(target, 'keyup', ' ')
  keyboardClick(target)
}

it.each([
  ['Enter', enter],
  ['Space', space],
] as const)('%s on a nested Pressable activates only that one', (_name, press) => {
  const outer = vi.fn(),
    inner = vi.fn()
  render(
    <Pressable onPress={outer}>
      Row
      <Pressable onPress={inner} data-testid="inner">
        Info
      </Pressable>
    </Pressable>,
  )
  const innerButton = container.querySelector('[data-testid="inner"]')!
  press(innerButton)
  expect(inner).toHaveBeenCalledTimes(1)
  expect(outer).not.toHaveBeenCalled()
  // The outer control still answers its own keys.
  press(container.querySelector('button')!)
  expect(outer).toHaveBeenCalledTimes(1)
  expect(inner).toHaveBeenCalledTimes(1)
})

it.each([
  ['Enter', enter],
  ['Space', space],
] as const)('%s on a portal child does not activate the Pressable it belongs to', (_name, press) => {
  const outer = vi.fn(),
    child = vi.fn()
  render(
    <Pressable onPress={outer}>
      Open
      {createPortal(
        <button type="button" data-testid="portal" onClick={child}>
          Inside a popover
        </button>,
        portalHost,
      )}
    </Pressable>,
  )
  press(portalHost.querySelector('[data-testid="portal"]')!)
  expect(child).toHaveBeenCalledTimes(1)
  expect(outer).not.toHaveBeenCalled()
})

it('typing Enter or Space in a text field inside a portal does not activate the Pressable', () => {
  const outer = vi.fn()
  render(
    <Pressable onPress={outer}>
      Open
      {createPortal(<input data-testid="field" />, portalHost)}
    </Pressable>,
  )
  const field = portalHost.querySelector('[data-testid="field"]')!
  key(field, 'keydown', 'Enter')
  key(field, 'keyup', 'Enter')
  key(field, 'keydown', ' ')
  key(field, 'keyup', ' ')
  expect(outer).not.toHaveBeenCalled()
})

it('Enter fires on key-down and Space on key-up, once each', () => {
  const onPress = vi.fn()
  render(<Pressable onPress={onPress}>Save</Pressable>)
  const button = container.querySelector('button')!
  key(button, 'keydown', 'Enter')
  expect(onPress).toHaveBeenCalledTimes(1)
  keyboardClick(button)
  key(button, 'keyup', 'Enter')
  expect(onPress).toHaveBeenCalledTimes(1)
  key(button, 'keydown', ' ')
  expect(onPress).toHaveBeenCalledTimes(1)
  key(button, 'keyup', ' ')
  expect(onPress).toHaveBeenCalledTimes(2)
  keyboardClick(button)
  expect(onPress).toHaveBeenCalledTimes(2)
})

it.each(['Enter', ' '])('a held %j that repeats fires once', name => {
  const onPress = vi.fn()
  render(<Pressable onPress={onPress}>Save</Pressable>)
  const button = container.querySelector('button')!
  key(button, 'keydown', name)
  for (let i = 0; i < 5; i++) {
    key(button, 'keydown', name, true)
    // Browsers repeat a held Enter's click on a button.
    if (name === 'Enter') keyboardClick(button)
  }
  key(button, 'keyup', name)
  if (name === ' ') keyboardClick(button)
  expect(onPress).toHaveBeenCalledTimes(1)
})

it("a nested Pressable's held Enter and its repeated clicks do not reach the outer one", () => {
  const outer = vi.fn(),
    inner = vi.fn()
  render(
    <Pressable onPress={outer}>
      Row
      <Pressable onPress={inner} data-testid="inner">
        Info
      </Pressable>
    </Pressable>,
  )
  const innerButton = container.querySelector('[data-testid="inner"]')!
  focus(innerButton)
  key(innerButton, 'keydown', 'Enter')
  for (let i = 0; i < 3; i++) {
    key(innerButton, 'keydown', 'Enter', true)
    keyboardClick(innerButton)
  }
  key(innerButton, 'keyup', 'Enter')
  expect(inner).toHaveBeenCalledTimes(1)
  expect(outer).not.toHaveBeenCalled()
})

it.each(['menuitemradio', 'menuitemcheckbox', 'option', 'slider'])(
  'a keyboard click on a nested %s is that control’s',
  role => {
    const outer = vi.fn()
    render(
      <Pressable onPress={outer}>
        Row
        <span role={role} tabIndex={0} data-testid="inner">
          Inner
        </span>
      </Pressable>,
    )
    const inner = container.querySelector('[data-testid="inner"]')!
    focus(inner)
    keyboardClick(inner)
    expect(outer).not.toHaveBeenCalled()
  },
)

it('a keyboard click inside nested editable content is not the Pressable’s', () => {
  const outer = vi.fn()
  render(
    <Pressable onPress={outer}>
      <span contentEditable suppressContentEditableWarning tabIndex={0} data-testid="inner">
        Note
      </span>
    </Pressable>,
  )
  const inner = container.querySelector('[data-testid="inner"]')!
  focus(inner)
  keyboardClick(inner)
  expect(outer).not.toHaveBeenCalled()
})

it('a pointer click with no touch before it still activates through nested content', () => {
  // Only a focused nested control keeps its click; a pointer click (a mouse click that
  // reached the page without a press, detail 1) keeps its activation.
  const outer = vi.fn()
  render(
    <Pressable onPress={outer}>
      <span role="option" data-testid="inner">
        Inner
      </span>
    </Pressable>,
  )
  act(() => {
    container
      .querySelector('[data-testid="inner"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
  })
  expect(outer).toHaveBeenCalledTimes(1)
})

it('an assistive activation on a decorative link inside a focused Pressable is the Pressable’s', () => {
  // VoiceOver and Switch Control press the element at its activation point: WebKit sends a click
  // with no pointer detail to the deepest element there, here a link-styled label the user never
  // focused.
  const outer = vi.fn()
  render(
    <Pressable onPress={outer}>
      <span role="link" data-testid="decoration">
        Learn more
      </span>
    </Pressable>,
  )
  focus(container.querySelector('button')!)
  keyboardClick(container.querySelector('[data-testid="decoration"]')!)
  expect(outer).toHaveBeenCalledTimes(1)
})
