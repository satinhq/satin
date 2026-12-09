// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlassInteraction } from '../../../glass/dist/rendererContract.js'

// Label animations are not under test here.
vi.mock('./pressHighlight.ts', () => ({ glassPressHighlight: () => {}, glassPressScale: () => 1 }))
const { GlassButton, GlassEffect } = await import('./GlassEffect.tsx')
const { trackThumbContact } = await import('./ControlLens.tsx')
const { OWN_CONTACT_ATTRIBUTE } = await import('../press/session/dispatcher.ts')
const { MaterialEffectContext } = await import('./liquidContext.ts')
const { GlassRegionRegistry } = await import('../../../glass/dist/regionRegistry.js')
const { Glass } = await import('../../../glass/dist/regions.js')

const mounted: Array<() => void> = []
afterEach(() => {
  for (const dispose of mounted.splice(0)) dispose()
  vi.unstubAllGlobals()
})

function mount(node: ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const host = document.createElement('div')
  const root = createRoot(host)
  const regions = new GlassRegionRegistry()
  const inputs: GlassInteraction[] = []
  vi.spyOn(regions, 'interact').mockImplementation(input => void inputs.push(input))
  document.body.append(host)
  mounted.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  act(() =>
    root.render(
      <MaterialEffectContext value={{ backend: 'webgpu', regions, ready: true, registerTabs() {} }}>
        {node}
      </MaterialEffectContext>,
    ),
  )
  return { host, inputs }
}

function pointer(type: string, target: Element) {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 4,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    )
  })
}
const pressed = (inputs: readonly GlassInteraction[]) =>
  inputs.filter(input => input.phase === 'pressed').length

it('presses interactive glass before any app handler sees the touch, even one that prevents it', () => {
  const seen: number[] = []
  let inputs: GlassInteraction[] = []
  ;({ inputs } = mount(
    <span
      onPointerDownCapture={event => {
        // A Menu prepares here, and prevents the default while an editor keeps the keyboard.
        seen.push(pressed(inputs))
        event.preventDefault()
      }}
    >
      <GlassButton aria-label="More" iconOnly onPress={() => {}}>
        …
      </GlassButton>
    </span>,
  ))
  pointer('pointerdown', document.querySelector('button')!)
  expect(seen).toEqual([1])
  expect(pressed(inputs)).toBe(1)
  pointer('pointerup', document.querySelector('button')!)
  expect(inputs.at(-1)?.phase).toBe('releasing')
})

it('lets the innermost interactive glass take the touch', () => {
  const { inputs } = mount(
    <GlassEffect glass={Glass.regular.interactive()} data-testid="outer">
      <GlassButton aria-label="Inner" iconOnly onPress={() => {}}>
        +
      </GlassButton>
    </GlassEffect>,
  )
  pointer('pointerdown', document.querySelector('button')!)
  expect(inputs.filter(input => input.phase === 'pressed')).toHaveLength(1)
  const outer = document.querySelector<HTMLElement>('[data-testid="outer"]')!
  expect(inputs[0]!.regionId).not.toBe(outer.dataset.satinGlassRegionId ?? 'missing')
  pointer('pointerup', document.querySelector('button')!)
})

it('leaves a thumb control its own touch; the glass around it presses only when it declines', () => {
  const thumbs: boolean[] = []
  const finger = { move() {}, up() {}, cancel() {}, yields: () => true }
  const { inputs } = mount(
    <GlassEffect glass={Glass.regular.interactive()}>
      <div
        data-testid="claims"
        {...{ [OWN_CONTACT_ATTRIBUTE]: 'true' }}
        onPointerDown={event =>
          thumbs.push(!!trackThumbContact(event.nativeEvent, event.currentTarget, finger))
        }
      />
      <div data-testid="declines" {...{ [OWN_CONTACT_ATTRIBUTE]: 'true' }} />
    </GlassEffect>,
  )
  pointer('pointerdown', document.querySelector('[data-testid="claims"]')!)
  expect(thumbs).toEqual([true])
  expect(pressed(inputs)).toBe(0)
  pointer('pointerup', document.querySelector('[data-testid="claims"]')!)
  pointer('pointerdown', document.querySelector('[data-testid="declines"]')!)
  expect(pressed(inputs)).toBe(1)
  pointer('pointerup', document.querySelector('[data-testid="declines"]')!)
})
