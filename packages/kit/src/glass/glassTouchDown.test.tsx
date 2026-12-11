// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlassInteraction } from '../../../glass/dist/rendererContract.js'

// Label animations are not under test here.
vi.mock('./pressHighlight.ts', () => ({ glassPressHighlight: () => {} }))
const { GlassButton, GlassEffect } = await import('./GlassEffect.tsx')
const { trackThumbContact } = await import('./ControlLens.tsx')
const { onPressTouchDown } = await import('../press/session/dispatcher.ts')
const { Toggle } = await import('../list-form/Toggle.tsx')
const { Slider } = await import('../list-form/Slider.tsx')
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
  const Thumb = ({ claims }: { claims: boolean }) => (
    <div
      data-testid={claims ? 'claims' : 'declines'}
      ref={element => {
        if (!element) return
        // A thumb registers with the touch-down dispatcher and decides there.
        return onPressTouchDown(element, event => {
          if (claims) thumbs.push(!!trackThumbContact(event, element, finger))
        })
      }}
    />
  )
  const { inputs } = mount(
    <GlassEffect glass={Glass.regular.interactive()}>
      <Thumb claims />
      {/* An app handler that stops the touch between a declining thumb and its glass. */}
      <div onPointerDown={event => event.stopPropagation()}>
        <Thumb claims={false} />
      </div>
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

it("a Toggle's touch never presses the glass around it, whatever the page does with the event", () => {
  const { inputs } = mount(
    <GlassEffect glass={Glass.regular.interactive()}>
      <div onPointerDown={event => event.stopPropagation()}>
        <Toggle checked={false} onChange={() => {}} label="Wi-Fi" />
      </div>
    </GlassEffect>,
  )
  const toggle = document.querySelector('[role=switch]')!
  pointer('pointerdown', toggle)
  expect(pressed(inputs)).toBe(0)
  pointer('pointerup', toggle)
})

it('a touch a Slider declines (off its thumb) presses the glass around it through a stopped event', () => {
  const { inputs } = mount(
    <GlassEffect glass={Glass.regular.interactive()}>
      <div onPointerDown={event => event.stopPropagation()}>
        <Slider value={0} onChange={() => {}} label="Volume" />
      </div>
    </GlassEffect>,
  )
  const slider = document.querySelector('[data-satin-slider]')!
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 44))
  // The thumb sits at the start of the track; a touch at x 250 is the track, not the thumb.
  const touch = (type: string, clientX: number) =>
    act(() => {
      slider.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 6,
          pointerType: 'touch',
          isPrimary: true,
          button: 0,
          clientX,
          clientY: 20,
        }),
      )
    })
  touch('pointerdown', 250)
  expect(pressed(inputs)).toBe(1)
  touch('pointerup', 250)
  // On the thumb, the slider takes it and the glass stays still.
  touch('pointerdown', 10)
  expect(pressed(inputs)).toBe(1)
  touch('pointerup', 10)
})
