// @vitest-environment happy-dom
// The thumbs' clock: the Toggle and Slider models take
// each finger input at its touch's session time, never earlier than a time they already used, and
// the lens inputs go through the region clock.
import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlassInteraction } from '../../../glass/dist/rendererContract.js'
import { ControlLens, type ControlLensHandle } from '../glass/ControlLens.tsx'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { Slider, Toggle } from './ListForm.tsx'
import { SliderContact } from './sliderContact.ts'
import { ToggleContact } from './toggleContact.ts'

const { GlassRegionRegistry } = await import('../../../glass/dist/regionRegistry.js')

const disposers: Array<() => void> = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  vi.restoreAllMocks()
})

function render(node: React.ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(node))
  disposers.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  return host
}

/** A touch event with its own time (`stampMs`), handled at `nowMs`. */
function touchAt(type: string, target: Element, clientX: number, stampMs: number, nowMs: number) {
  const event = new PointerEvent(type, {
    bubbles: true,
    pointerId: 4,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX,
    clientY: 10,
  })
  Object.defineProperty(event, 'timeStamp', { value: stampMs })
  const now = vi.spyOn(performance, 'now').mockReturnValue(nowMs)
  act(() => void target.dispatchEvent(event))
  now.mockRestore()
}
const epochAt = (ms: number) => performance.timeOrigin + ms
/** Times after anything the component's own frame clock has used. */
const later = () => Math.ceil(performance.now()) + 10_000

it('the Toggle model takes the touch’s times, clamped never to go back', () => {
  const down = vi.spyOn(ToggleContact.prototype, 'down')
  const move = vi.spyOn(ToggleContact.prototype, 'move')
  const up = vi.spyOn(ToggleContact.prototype, 'up')
  const host = render(<Toggle checked={false} onChange={() => {}} label="Switch" />)
  const toggle = host.querySelector('[role=switch]')!
  const t = later()
  touchAt('pointerdown', toggle, 0, t, t + 30)
  touchAt('pointermove', document.body, 6, t + 100, t + 130)
  touchAt('pointerup', document.body, 6, t + 90, t + 140)
  expect(down.mock.calls[0]![4]).toBe(epochAt(t))
  expect(move.mock.calls[0]![3]).toBe(epochAt(t + 100))
  // The move's paint sampled the model at its handling time (t + 130): the lift, whose own time
  // is earlier, is taken there rather than stepping the springs back.
  expect(up.mock.calls.at(-1)![1]).toBe(epochAt(t + 130))
})

it('the Slider model takes the touch-down no earlier than the hit test’s sample', () => {
  const down = vi.spyOn(SliderContact.prototype, 'down')
  const host = render(<Slider label="Level" value={0.5} onChange={() => {}} />)
  const slider = host.querySelector<HTMLElement>('[data-satin-slider]')!
  Object.defineProperty(slider, 'clientWidth', { value: 360 })
  // A 360 pt row: the thumb centre travels 323 pt from 18.5 pt.
  const x = 18.5 + 0.5 * 323
  const t = later()
  touchAt('pointerdown', slider, x, t, t + 25)
  touchAt('pointerup', document.body, x, t + 50, t + 60)
  expect(down).toHaveBeenCalled()
  // The hit test samples the model at the handler's time (t + 25) first; the clamp keeps the
  // down from going back to its own time.
  expect(down.mock.calls[0]![3]).toBe(epochAt(t + 25))
})

it('a thumb lens input is never stamped earlier than its region’s previous input', () => {
  const regions = new GlassRegionRegistry()
  const inputs: GlassInteraction[] = []
  vi.spyOn(regions, 'interact').mockImplementation(input => void inputs.push(input))
  let handle: { current: ControlLensHandle | null } = { current: null }
  function Lens() {
    handle = useRef<ControlLensHandle | null>(null)
    return <ControlLens kind="toggle" active handle={handle} />
  }
  render(
    <MaterialEffectContext value={{ backend: 'webgpu', regions, ready: true, registerTabs() {} }}>
      <Lens />
    </MaterialEffectContext>,
  )
  const lens = (handle.current ?? null) as ControlLensHandle | null
  expect(lens).not.toBeNull()
  lens!.interact('pressed', 10, 1000)
  lens!.interact('releasing', 10, 990)
  expect(inputs.map(input => input.epoch)).toEqual([1000, 1000])
})
