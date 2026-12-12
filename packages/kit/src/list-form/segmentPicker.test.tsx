// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { List, Picker, Section } from '../index.ts'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { GlassRegionRegistry } from '../glass/regionRegistry.ts'
import { segmentRest, segmentTravel, SegmentFollow } from '@satinhq/glass/internal'

const options = [
  { id: 'review', label: 'Important' },
  { id: 'other', label: 'Other' },
  { id: 'inbox', label: 'All' },
]

function fixture(inList = true) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let time = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => time)
  const queue = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
    queue.set(++id, frame)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id))
  const advance = (ms: number) =>
    act(() => {
      time += ms
      vi.advanceTimersByTime(ms)
      const frames = [...queue.values()]
      queue.clear()
      for (const frame of frames) frame(time)
    })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const change = vi.fn()
  const regions = new GlassRegionRegistry()
  const inputs = vi.fn()
  regions.subscribeInput(inputs)
  const animations: {
    target: Element
    frames: Keyframe[]
    duration: number
    delay: number
    cancel: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
    play: ReturnType<typeof vi.fn>
    currentTime: number
    onfinish?: () => void
  }[] = []
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (
    this: Element,
    frames,
    timing,
  ) {
    const animation = {
      target: this,
      frames: frames as Keyframe[],
      delay: typeof timing === 'number' ? 0 : (timing?.delay ?? 0),
      duration: Number(typeof timing === 'number' ? timing : timing?.duration),
      cancel: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
      currentTime: 0,
    }
    animations.push(animation)
    return animation as unknown as Animation
  })
  function Mailbox() {
    const [shown, setShown] = useState('review')
    const picker = (
      <Picker
        label="Show"
        pickerStyle="segmented"
        selection={shown}
        onSelectionChange={value => {
          change(value)
          setShown(value)
        }}
        options={options}
      />
    )
    return inList ? (
      <List id={`mailbox-${shown}`} listStyle="plain" refreshable={async () => {}}>
        <Section>{picker}</Section>
        <Section>
          <div>{shown}</div>
        </Section>
      </List>
    ) : (
      picker
    )
  }
  onTestFinished(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  act(() =>
    root.render(
      <MaterialEffectContext value={{ backend: 'webgpu', ready: true, regions, registerTabs() {} }}>
        <Mailbox />
      </MaterialEffectContext>,
    ),
  )
  const group = container.querySelector<HTMLElement>('[role=group][aria-label=Show]')!
  group.getBoundingClientRect = () => new DOMRect(16, 168, 358, 32)
  const buttons = [...group.querySelectorAll<HTMLElement>('[role=button]')]
  let target: HTMLElement
  function finger(type: string, x: number, y = 184) {
    if (type === 'down') {
      const cell = Math.floor(((x - 16) * 3) / 358)
      target = buttons[group.style.direction === 'rtl' ? 2 - cell : cell]
    }
    act(() => {
      target.dispatchEvent(
        new PointerEvent('pointer' + type, {
          bubbles: true,
          isPrimary: true,
          pointerType: 'touch',
          pointerId: 7,
          button: 0,
          clientX: x,
          clientY: y,
        }),
      )
    })
  }
  const fill = group.querySelector<HTMLElement>('[role=presentation]')!
  const rim = group.querySelector<HTMLElement>('span[aria-hidden=true]')!
  return { group, buttons, animations, finger, advance, change, regions, inputs, fill, rim, queue }
}

function offset(transform: string) {
  return Number(/translate3d\(([-+.e0-9]+)px/.exec(transform)![1])
}

// Actual 16e centre readings every 1/60 s, from the first changed
// frame through +150 ms. The row 6.7 pt below the top avoids the text.
const oneCell = [79.7, 88.7, 100.3, 112.3, 124.2, 135, 144.7, 152.7, 159.5, 165.7]
const twoCells = [80.7, 96.8, 119.2, 143.2, 167.2, 189.8, 210.3, 228, 243.2, 256.8]
const held = [81.8, 98.8, 120.3, 144.3, 168.3, 190.8, 211, 228.7, 243.7, 256]

function expectTakeoff(
  {
    advance,
    fill,
    rim,
    inputs,
    regions,
    buttons,
    change,
    animations,
    queue,
  }: ReturnType<typeof fixture>,
  native: number[],
) {
  const origin = 16 + 358 / 6
  expect(offset(fill.style.transform)).toBeCloseTo(0)
  expect(animations.some(a => a.target === fill)).toBe(false)
  // A late first rendering opportunity must still submit the whole
  // trajectory. The list update can then run without another page tick.
  advance(120)
  const flight = animations.find(a => a.target === fill)!
  const edge = animations.find(a => a.target === rim)!
  expect(flight.duration).toBe(838)
  expect(Number(flight.frames[1].offset) * flight.duration).toBeCloseTo(58)
  expect(offset(String(flight.frames[1].transform))).toBeCloseTo(0)
  expect(edge.duration).toBe(flight.duration)
  const distance = native === oneCell ? 358 / 3 : 716 / 3
  expect(offset(String(flight.frames[0].transform))).toBeCloseTo(0)
  expect(offset(String(flight.frames.at(-1)!.transform))).toBeCloseTo(distance)
  for (const [i, frame] of flight.frames.entries()) {
    const x = offset(String(frame.transform))
    const border = edge.frames[i]
    expect(Number(frame.opacity) + Number(border.opacity)).toBeCloseTo(1)
    expect(x).toBeCloseTo(offset(String(border.transform)))
    expect(frame.offset).toBe(border.offset)
    if (i >= 2 && i < native.length + 2) {
      expect(Math.abs(origin + x - native[i - 2])).toBeLessThan(4)
      const time = Number(frame.offset) * flight.duration - 58
      expect(Math.abs(time - ((i - 1) * 1000) / 60)).toBeLessThan(1)
    }
  }
  expect(flight.frames[10].opacity).toBe(0)
  const text = buttons[native === oneCell ? 1 : 2].querySelector('span')!
  const ink = animations.find(a => a.target === text)!
  expect(ink.frames.some(f => Number(String(f.transform).slice(6, -1)) > 1.01)).toBe(true)
  expect(ink.frames.every(f => f.opacity === undefined)).toBe(true)
  expect(inputs).not.toHaveBeenCalled()
  expect(regions.values()).toHaveLength(0)
  fill.getAnimations = () => [flight as unknown as Animation]
  Object.assign(flight, { pending: true, playState: 'running' })
  advance(17)
  expect(change).not.toHaveBeenCalled()
  Object.assign(flight, { pending: false, currentTime: 50 })
  advance(17)
  expect(change).not.toHaveBeenCalled()
  flight.currentTime = 83
  advance(17)
  expect(queue.size).toBe(0)
  for (const track of [edge, flight, ink]) {
    expect(track.delay).toBe(0)
    expect(track.frames.map(f => f.offset)).toEqual(flight.frames.map(f => f.offset))
    expect(track.pause).not.toHaveBeenCalled()
    expect(track.play).not.toHaveBeenCalled()
  }
  act(() => flight.onfinish!())
  expect(animations.every(a => a.cancel.mock.calls.length === 1)).toBe(true)
  expect(rim.style.opacity).toBe('')
  expect(fill.style.transform).toBe('')
}

it.each([
  { inList: false, sample: 5 },
  { inList: false, sample: 9 },
  { inList: true, sample: 9 },
])(
  'catches the travelling rim at frame $sample on a destination press (list=$inList)',
  ({ inList, sample }) => {
    const { finger, advance, animations, rim, fill } = fixture(inList)
    finger('down', 314)
    advance(75)
    finger('up', 314)
    advance(17)
    const edge = animations.find(a => a.target === rim)!
    const pose = edge.frames[sample]
    const elapsed = Number(pose.offset) * edge.duration
    const delay = inList ? 175 : 0
    advance(elapsed - delay)
    for (const layer of animations) layer.currentTime = elapsed - delay
    finger('down', 314)
    if (inList) {
      expect(edge.cancel).not.toHaveBeenCalled()
      for (const layer of animations) layer.currentTime = elapsed
      advance(delay)
    }
    expect(edge.cancel).toHaveBeenCalledOnce()
    const x = offset(rim.style.transform)
    expect(x).toBeCloseTo(offset(String(pose.transform)), 1)
    expect(x).toBeLessThan(716 / 3 - 20)
    expect(Number(rim.style.opacity)).toBeCloseTo(Number(pose.opacity), 3)
    expect(offset(fill.style.transform)).toBeCloseTo(x)
    advance(800)
    expect(offset(rim.style.transform)).toBeCloseTo(716 / 3)
    expect(rim.style.transform).toContain('scale(1, 1)')
    finger('up', 314)
  },
)

it('delays feedback inside a scrolling list, lifts only the selected cell and retires the lens', () => {
  const { finger, advance, regions, change, inputs, animations, rim, fill, queue } = fixture()
  expect(regions.values()).toHaveLength(0)
  finger('down', 75)
  advance(160)
  expect(rim.style.opacity).toBe('')
  advance(20)
  advance(215)
  expect(rim.style.opacity).toBe('1')
  expect(fill.style.opacity).toBe('0')
  expect(rim.style.transform).toContain('scale(1, 1)')
  expect(inputs).not.toHaveBeenCalled()
  advance(1000)
  expect(queue.size).toBe(0)
  finger('cancel', 75)
  expect(change).not.toHaveBeenCalled()
  expect(animations.find(a => a.target === fill)!.delay).toBe(0)
  act(() => animations.find(a => a.target === fill)!.onfinish!())
  expect(rim.style.opacity).toBe('')
  expect(fill.style.transform).toBe('')
  expect(animations.every(a => a.cancel.mock.calls.length === 1)).toBe(true)
  expect(regions.values()).toHaveLength(0)
})

it('dims only the unselected label, parks the selection, and commits after lift', () => {
  const view = fixture()
  const { finger, advance, change, animations, buttons, regions } = view
  finger('down', 314)
  advance(150)
  expect(animations).toHaveLength(0)
  advance(40)
  expect(animations).toHaveLength(1)
  expect(animations[0].target).toBe(buttons[2])
  expect(animations[0].duration).toBe(280)
  expect(Number(animations[0].frames.at(-1)!.opacity)).toBeLessThan(1)
  expect(regions.values()).toHaveLength(0)
  expect(change).not.toHaveBeenCalled()
  finger('up', 314)
  expect(animations[0].cancel).toHaveBeenCalledOnce()
  expectTakeoff(view, held)
  expect(change.mock.calls).toEqual([['inbox']])
  expect(buttons[2].getAttribute('aria-pressed')).toBe('true')
})

it('a short tap skips the delayed hold, starts a clear flight before app work and consumes its click', () => {
  const view = fixture()
  const { finger, advance, change, animations, buttons } = view
  finger('down', 194)
  advance(90)
  finger('up', 194)
  expect(change).not.toHaveBeenCalled()
  act(() => {
    buttons[1].dispatchEvent(new PointerEvent('click', { bubbles: true, pointerId: 7, detail: 1 }))
  })
  expectTakeoff(view, oneCell)
  expect(change.mock.calls).toEqual([['other']])
  expect(animations.filter(a => a.target === view.fill)).toHaveLength(1)
})

it('takes all the opening steps on the longer Mail tap, then retires both layers', () => {
  const view = fixture()
  view.finger('down', 314)
  view.advance(90)
  view.finger('up', 314)
  expectTakeoff(view, twoCells)
  expect(view.change.mock.calls).toEqual([['inbox']])
  expect(view.queue.size).toBe(0)
  expect(view.rim.style.opacity).toBe('')
  expect(view.fill.style.transform).toBe('')
})

it('follows a drag, resolves the recorded boundary from the returning side and leaves vertical scroll alone', () => {
  const { finger, advance, change, rim } = fixture()
  finger('down', 75)
  finger('move', 76, 160)
  advance(300)
  finger('cancel', 76)
  expect(rim.style.opacity).toBe('')
  finger('down', 75)
  advance(180)
  advance(520)
  finger('move', 314)
  advance(600)
  expect(offset(rim.style.transform)).toBeGreaterThan(230)
  finger('move', 195)
  finger('move', 135)
  finger('up', 135)
  advance(17)
  advance(17)
  expect(change.mock.calls).toEqual([['other']])
})

it('a standalone picker lifts without a scroll delay and a cancelled drag does not commit', () => {
  const { finger, advance, change, rim } = fixture(false)
  finger('down', 75)
  advance(40)
  expect(Number(rim.style.opacity)).toBeGreaterThan(0)
  finger('move', 314)
  finger('cancel', 314)
  advance(500)
  expect(change).not.toHaveBeenCalled()
})

it('tracks both edge fits over the two Mail distances, in either direction', () => {
  for (const [start, end] of [
    [0, 1],
    [0, 2],
    [2, 0],
  ]) {
    const from = segmentRest('picker', 358, 32, 3, start)
    const to = segmentRest('picker', 358, 32, 3, end)
    const pose = (ms: number) => segmentTravel({ start: 0, kind: 'picker', from, to }, ms)
    expect(pose(150).lift).toBe(1)
    expect(pose(150).width).toBeCloseTo(127.33, 1)
    expect(pose(300).lift).toBeCloseTo(0.5, 1)
    const distance = Math.abs(to.x - from.x)
    const edge = (ms: number, leading: boolean) => {
      const p = pose(ms)
      return (Math.abs(p.x - from.x) + ((leading ? 1 : -1) * (p.width - from.width)) / 2) / distance
    }
    // Unit-mass step response evaluated independently at and after landing.
    for (const ms of [340, 460, 550, 700]) {
      for (const [omega, ratio] of [
        [15, 0.79],
        [9, 0.67],
      ]) {
        const w = omega * Math.sqrt(1 - ratio ** 2)
        const t = ms / 1000
        expect(edge(ms, omega === 15)).toBeCloseTo(
          1 -
            Math.exp(-ratio * omega * t) *
              (Math.cos(w * t) + ((ratio * omega) / w) * Math.sin(w * t)),
          5,
        )
      }
    }
    expect(pose(460).width).toBeLessThan(from.width - 5)
    expect(pose(780)).toEqual(to)
  }
})

it('replays the Mail cosine sweep with lag, speed stretch, limited overhang and a settled hold', () => {
  const follow = new SegmentFollow('picker', 358, segmentRest('picker', 358, 32, 3, 0), 0)
  let peak = 0
  for (let i = 1; i <= 90; i++) {
    const ms = 700 + (i * 1000) / 60
    const x = 59 + 119.5 * (1 - Math.cos((Math.PI * Math.min(i, 60)) / 60))
    if (i <= 60) follow.move(x, ms)
    const pose = follow.sample(ms)
    if (i === 30) {
      expect(x - pose.x).toBeGreaterThan(5)
      expect(pose.width).toBeGreaterThan(126)
    }
    peak = Math.max(peak, pose.x)
    expect(pose.x + pose.width / 2).toBeLessThanOrEqual(361.001)
  }
  expect(peak - 298).toBeGreaterThan(3.4)
  expect(peak - 298).toBeLessThanOrEqual(5)
  follow.sample(3000)
  expect(follow.moving).toBe(false)
})

it('keeps horizontal choice in reduced motion without a glass lift or a flight', () => {
  const { finger, advance, change, animations, regions } = fixture()
  const query = window.matchMedia.bind(window)
  vi.spyOn(window, 'matchMedia').mockImplementation(value => {
    const result = query(value)
    if (value.includes('reduced-motion')) Object.defineProperty(result, 'matches', { value: true })
    return result
  })
  finger('down', 75)
  advance(400)
  finger('move', 314)
  finger('up', 314)
  advance(17)
  advance(17)
  expect(change.mock.calls).toEqual([['inbox']])
  expect(animations).toHaveLength(0)
  expect(regions.values()).toHaveLength(0)
})

it('maps a physical right-to-left sweep to the logical Mail choices', () => {
  const { group, finger, advance, change, rim } = fixture()
  group.style.direction = 'rtl'
  finger('down', 314)
  advance(200)
  advance(215)
  expect(offset(rim.style.transform)).toBeGreaterThan(230)
  finger('move', 75)
  finger('up', 75)
  advance(17)
  advance(17)
  expect(change.mock.calls).toEqual([['inbox']])
})
