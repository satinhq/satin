// @vitest-environment happy-dom
// The press session's activation contract for each input kind: keyboard, click and pointer
// activation that must hold with or without the press session.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pressable } from '../Pressable.tsx'
import { resetPointerClickSuppression } from '../activation.ts'
import { livePressPointerIds } from './registry.ts'

// Label animations are not under test here (happy-dom rejects cancelled animations).
vi.mock('../../glass/pressHighlight.ts', () => ({
  glassPressHighlight: () => {},
  glassPressScale: () => 1,
}))
const { GlassButton } = await import('../../glass/GlassEffect.tsx')
const { MaterialEffectContext } = await import('../../glass/liquidContext.ts')
const { GlassRegionRegistry } = await import('../../../../glass/dist/regionRegistry.js')

let container: HTMLDivElement
let root: Root
let button: HTMLButtonElement
let onPress: ReturnType<typeof vi.fn<() => void>>

function pointer(type: string, pointerType: 'touch' | 'pen' | 'mouse') {
  act(() => {
    button.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 3,
        pointerType,
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: 60,
        clientY: 100,
      }),
    )
  })
}

/** `detail` 1 is the click a pointer release synthesizes; 0 is `element.click()` or assistive tech. */
function click(detail: number) {
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }))
  })
}

function key(type: 'keydown' | 'keyup', name: string) {
  act(() => {
    button.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: name }))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(performance, 'now').mockReturnValue(1_000)
  resetPointerClickSuppression()
  onPress = vi.fn<() => void>()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(<Pressable onPress={onPress}>Save</Pressable>))
  button = container.querySelector('button')!
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 80, 120, 40))
  Object.defineProperty(button, 'hasPointerCapture', { configurable: true, value: () => false })
  Object.defineProperty(button, 'setPointerCapture', { configurable: true, value: () => {} })
  Object.defineProperty(button, 'releasePointerCapture', { configurable: true, value: () => {} })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  resetPointerClickSuppression()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('activation by input kind', () => {
  it.each(['touch', 'pen', 'mouse'] as const)(
    'a %s press fires once, and the click its release synthesizes does not fire again',
    pointerType => {
      pointer('pointerdown', pointerType)
      pointer('pointerup', pointerType)
      expect(onPress).toHaveBeenCalledTimes(1)
      click(1)
      expect(onPress).toHaveBeenCalledTimes(1)
    },
  )

  it.each([0, 1])('a click with no pointer stream before it (detail %i) fires once', detail => {
    click(detail)
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('Enter fires once on key-down; its synthesized click does not fire again', () => {
    key('keydown', 'Enter')
    expect(onPress).toHaveBeenCalledTimes(1)
    click(0)
    key('keyup', 'Enter')
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('Space fires once on key-up; its synthesized click does not fire again', () => {
    key('keydown', ' ')
    expect(onPress).not.toHaveBeenCalled()
    key('keyup', ' ')
    click(0)
    expect(onPress).toHaveBeenCalledTimes(1)
  })
})

describe('activation by input kind, through a glass Button (its touch has a press session)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    const regions = new GlassRegionRegistry()
    vi.spyOn(regions, 'interact').mockImplementation(() => {})
    act(() =>
      root.render(
        <MaterialEffectContext
          value={{ backend: 'webgpu', regions, ready: true, registerTabs() {} }}
        >
          <GlassButton onPress={onPress}>Save</GlassButton>
        </MaterialEffectContext>,
      ),
    )
    button = container.querySelector('button')!
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 80, 120, 40))
    Object.defineProperty(button, 'hasPointerCapture', { configurable: true, value: () => false })
    Object.defineProperty(button, 'setPointerCapture', { configurable: true, value: () => {} })
    Object.defineProperty(button, 'releasePointerCapture', { configurable: true, value: () => {} })
  })

  it.each(['touch', 'pen', 'mouse'] as const)(
    'a %s press fires once with a session live from down to up; its click does not fire again',
    pointerType => {
      pointer('pointerdown', pointerType)
      expect(livePressPointerIds()).toEqual([3])
      pointer('pointerup', pointerType)
      expect(livePressPointerIds()).toEqual([])
      expect(onPress).toHaveBeenCalledTimes(1)
      click(1)
      expect(onPress).toHaveBeenCalledTimes(1)
    },
  )

  it('Enter and a bare click each fire once, with no session', () => {
    key('keydown', 'Enter')
    key('keyup', 'Enter')
    click(0)
    expect(onPress).toHaveBeenCalledTimes(1)
    click(0)
    expect(onPress).toHaveBeenCalledTimes(2)
    expect(livePressPointerIds()).toEqual([])
  })
})
