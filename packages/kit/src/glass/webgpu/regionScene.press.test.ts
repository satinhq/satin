import { expect, it, vi } from 'vitest'
import { GLASS_RENDERER_PROTOCOL } from '../../../../glass/dist/rendererContract.js'
import { INTERACTIVE_GLASS_PRESS } from '../../../../glass/dist/lens/interactivePress.js'
import { Glass, type GlassRegion } from '../../../../glass/dist/regions.js'
import type { SurfaceRenderSpec } from '../../../../glass/dist/renderSpecs.js'
import type { LayerDevice } from '../../../../glass/dist/webgpu/layers.js'
import { RegionScene } from '../../../../glass/dist/webgpu/regionScene.js'

// The press light of interactive glass (fields, buttons, Glass.interactive() surfaces) is the
// menu's touch light at the finger, not a flat white over the whole shape (owner, Oct 12:
// "it lights up the entire text box, so I can't even see the placeholder text").

const layer = { id: 'fixed', depth: 0, attachment: { kind: 'fixed' as const } }
const presenterOf = (regionIds: string[]) => ({
  descriptor: {
    id: 'slot',
    role: 'material',
    regionIds,
    layerId: 'fixed',
    origin: { x: 0, y: 180 },
    width: 320,
    height: 90,
    resolution: 1,
  },
  raster: { spec: {}, updateSpec: vi.fn(), draw: vi.fn() },
})

async function pressedScene(
  regions: GlassRegion[],
  contact: { x: number; y: number },
  foreground?: { width: number; height: number },
) {
  const scene = new RegionScene({} as LayerDevice)
  await scene.request({
    type: 'initialize',
    protocol: GLASS_RENDERER_PROTOCOL,
    appearance: 'dark',
    reducedMotion: false,
  })
  await scene.request({
    type: 'scene',
    snapshot: { revision: 1, layers: [layer], regions, scrolls: [] },
  })
  const presenter = presenterOf(regions.map(region => region.id))
  ;(scene as unknown as { presenters: Map<string, unknown> }).presenters.set('slot', presenter)
  if (foreground)
    (scene as unknown as { sources: Map<string, unknown> }).sources.set(
      `foreground:${regions[0]!.id}`,
      { descriptor: foreground },
    )
  const epoch = performance.timeOrigin + performance.now()
  await scene.request({
    type: 'interaction',
    interaction: { regionId: regions[0]!.id, phase: 'pressed', epoch, contact },
  })
  // Present the held press 120 ms in, when the light has risen.
  const internal = scene as unknown as {
    motions: Map<string, object>
    presentMotion(id: string, state: object, at: number): void
  }
  presenter.raster.updateSpec.mockClear()
  internal.presentMotion(regions[0]!.id, internal.motions.get(regions[0]!.id)!, epoch + 120)
  return presenter.raster.updateSpec.mock.calls.at(-1)![0] as SurfaceRenderSpec
}

it('a pressed interactive surface lights at the finger, not across the whole shape', async () => {
  const field: GlassRegion = {
    id: 'field',
    layer,
    frame: { x: 20, y: 200, width: 280, height: 44 },
    shape: 'capsule',
    material: Glass.regular.interactive().material,
  }
  const held = await pressedScene([field], { x: 40, y: 22 })
  // Frame-local CSS px: the finger 40 pt from the field's leading edge.
  expect(held.touchLight).toMatchObject({ x: 40, y: 22 })
  expect(held.touchLight!.intensity).toBeGreaterThan(0)
  // Native's held floor across the shape is a ~0.033 white mix; the light is local.
  expect(held.tint![3]).toBeLessThan(0.04)
})

it("a pressed field member's light stays inside that member", async () => {
  const members: GlassRegion[] = [
    { id: 'field', frame: { x: 76, y: 200, width: 224, height: 44 } },
    { id: 'plus', frame: { x: 20, y: 200, width: 48, height: 44 } },
  ].map(member => ({
    ...member,
    layer,
    shape: 'capsule' as const,
    container: { id: 'composer', spacing: 8 },
    material: Glass.regular.interactive().material,
  }))
  const held = await pressedScene(members, { x: 12, y: 22 })
  // No light on the shared material (it would spill onto the plus button 8 pt away).
  expect(held.touchLight).toBeUndefined()
  expect(held.memberHighlight).toMatchObject({ member: 0 })
  const light = held.memberHighlight!.light!
  expect(light.intensity).toBeGreaterThan(0)
  // At the finger: 12 pt into the field member (presenter x 76), at its vertical centre.
  expect(light.x + held.frameX).toBeCloseTo(88)
  expect(light.y + held.frameY).toBeCloseTo(42)
})

// The owner's smudge recording (Oct 13): a finger on the mini player while the tab bar
// collapses. The bottom accessory's run (a held-still canvas) and the press both draw the
// accessory. The press drew the run's whole envelope at the committed row without its ink (an
// empty capsule running past the Search circle) until the run's next frame drew over it.
it('a press during the accessory run draws on the run’s pose: its width, ink and travel', async () => {
  const epoch = performance.timeOrigin + performance.now()
  const track = {
    epoch,
    duration: 1000,
    widths: [400, 260],
    offsets: [
      { x: -70, y: -63 },
      { x: 0, y: 0 },
    ],
    envelope: 400,
    held: true,
    slices: [{ x: 10, y: 4, width: 40, height: 40, anchor: 0, clip: 0 }],
  }
  const accessory: GlassRegion = {
    id: 'player',
    layer,
    // The run's envelope width at the committed (compact) row, as the page reports it.
    frame: { x: 90, y: 200, width: 400, height: 48 },
    shape: 'capsule',
    material: Glass.regular.interactive().material,
    accessoryViewportTrack: track,
    accessoryTrack: track,
  }
  const held = await pressedScene([accessory], { x: 40, y: 24 }, { width: 420, height: 60 })
  // About 12% into the run: about 383 pt wide (grown 4 pt by the press), not the 400 pt envelope.
  expect(held.shape.first.halfWidth * 2).toBeGreaterThan(370)
  expect(held.shape.first.halfWidth * 2).toBeLessThan(395)
  expect(held.ink?.layers).toHaveLength(1)
  // Still about 62 pt left of the committed row, where the run presents it.
  expect(held.frameX).toBeLessThan(60)
})

// A quick tap opens its menu while the trigger is still growing (its press runs on after the
// lift). The open's first frame starts from the trigger as that frame draws it, so the drop
// does not jump back to the size the page captured when the menu opened.
it('a menu opens from its trigger as the renderer draws it in that frame', async () => {
  const trigger: GlassRegion = {
    id: 'more',
    layer,
    frame: { x: 300, y: 200, width: 44, height: 44 },
    shape: 'capsule',
    material: { ...Glass.regular.interactive().material, press: 'menu' },
  }
  const scene = new RegionScene({} as LayerDevice)
  await scene.request({
    type: 'initialize',
    protocol: GLASS_RENDERER_PROTOCOL,
    appearance: 'dark',
    reducedMotion: false,
  })
  await scene.request({
    type: 'scene',
    snapshot: { revision: 1, layers: [layer], regions: [trigger], scrolls: [] },
  })
  const presenter = presenterOf(['more'])
  ;(scene as unknown as { presenters: Map<string, unknown> }).presenters.set('slot', presenter)
  const epoch = performance.timeOrigin + performance.now()
  const contact = { x: 22, y: 22 }
  await scene.request({
    type: 'interaction',
    interaction: { regionId: 'more', phase: 'pressed', epoch, contact },
  })
  await scene.request({
    type: 'interaction',
    interaction: { regionId: 'more', phase: 'releasing', epoch: epoch + 60, contact },
  })
  const internal = scene as unknown as {
    motions: Map<string, { press: { sample(at: number): number } }>
    presentMotion(id: string, state: object, at: number): void
    pressPresentationAt(at: number): number
    pressedEmergeSource(
      emerge: NonNullable<GlassRegion['emerge']>,
      press: unknown,
      at: number,
    ): NonNullable<GlassRegion['emerge']>['from']
  }
  const state = internal.motions.get('more')!
  // The page captured the trigger at rest when the menu opened; 40 ms later the renderer draws
  // it grown.
  const at = epoch + 100
  state.press.sample(internal.pressPresentationAt(at))
  presenter.raster.updateSpec.mockClear()
  internal.presentMotion('more', state, at)
  const drawn = (presenter.raster.updateSpec.mock.calls.at(-1)![0] as SurfaceRenderSpec).shape.first
  const captured = { x: 300, y: 200, width: 44, height: 44, radius: 22 }
  const source = internal.pressedEmergeSource(
    { from: captured, sourceRegionId: 'more' },
    state.press,
    at,
  )
  expect(drawn.halfWidth * 2).toBeGreaterThan(45)
  expect(source.width).toBeCloseTo(drawn.halfWidth * 2, 2)
  expect(source.height).toBeCloseTo(drawn.halfHeight * 2, 2)
  expect(source.radius).toBeCloseTo(source.width / 2, 2)
  // About the captured centre.
  expect(source.x + source.width / 2).toBeCloseTo(322, 2)
  expect(source.y + source.height / 2).toBeCloseTo(222, 2)
  // A source that is not the trigger glass stays as captured: a button inside a wider toolbar
  // group, a plain label, a menu with no press to read.
  const member = { x: 330, y: 200, width: 14, height: 14, radius: 7 }
  expect(
    internal.pressedEmergeSource({ from: member, sourceRegionId: 'more' }, state.press, at),
  ).toBe(member)
  expect(
    internal.pressedEmergeSource(
      { from: captured, sourceRegionId: 'more', sourceKind: 'label' },
      state.press,
      at,
    ),
  ).toBe(captured)
  expect(
    internal.pressedEmergeSource({ from: captured, sourceRegionId: 'more' }, undefined, at),
  ).toBe(captured)
})

// A quick tap's release reaches the renderer after frames that already passed the lift (its
// handler waited behind other work on the main thread). Those frames drew the press as held. From
// the frame the release arrives in, growth and light close on the curves of a release at the
// lift: no frame changes faster than the release spring's own fastest frame, and once the
// hand-over ends the drawn growth is that curve exactly (the spring never integrated the time
// since the lift twice: a 60 ms tap once overgrew to 0.78–0.96 of full growth).
const steepestReleaseFrame = (() => {
  const { stiffness, damping } = INTERACTIVE_GLASS_PRESS.release
  let x = 1,
    v = 0,
    fastest = 0
  for (let t = 0; t < 400; t++) {
    const before = x
    for (let step = 0; step < 1; step++) {
      v += (stiffness * -x - damping * v) / 1000
      x += v / 1000
    }
    fastest = Math.max(fastest, Math.abs(x - before))
  }
  return fastest * (1000 / 60)
})()
// Per 60 Hz frame, the trigger's drawn growth (1 = fully grown) and light for a press held
// `holdMs` whose release reaches the renderer `arrivalMs` after the lift (negative: before the
// first frame presented past the lift), optionally pressed again `repressMs` after that. A frame
// that draws nothing (a still hold) keeps what the screen showed.
async function drawRelease(options: {
  holdMs: number
  arrivalMs: number
  repressMs?: number
  /** Re-send the release every frame after it arrives, as the page does after each refresh. */
  replay?: boolean
  frames?: number
}) {
  const trigger: GlassRegion = {
    id: 'more',
    layer,
    frame: { x: 300, y: 200, width: 44, height: 44 },
    shape: 'capsule',
    material: { ...Glass.regular.interactive().material, press: 'menu' },
  }
  const scene = new RegionScene({} as LayerDevice)
  await scene.request({
    type: 'initialize',
    protocol: GLASS_RENDERER_PROTOCOL,
    appearance: 'dark',
    reducedMotion: false,
  })
  await scene.request({
    type: 'scene',
    snapshot: { revision: 1, layers: [layer], regions: [trigger], scrolls: [] },
  })
  const presenter = presenterOf(['more'])
  ;(scene as unknown as { presenters: Map<string, unknown> }).presenters.set('slot', presenter)
  const epoch = performance.timeOrigin + performance.now()
  const contact = { x: 22, y: 22 }
  const send = (phase: 'pressed' | 'releasing', at: number) =>
    scene.request({
      type: 'interaction',
      interaction: { regionId: 'more', phase, epoch: at, contact },
    })
  await send('pressed', epoch)
  const growth: number[] = []
  const light: number[] = []
  const drew: boolean[] = []
  let arrival = -1
  let repressed = false
  let shown = { growth: 0, light: 0 }
  const upAt = epoch + options.holdMs
  const frames = options.frames ?? Math.ceil(((options.holdMs + 700) * 60) / 1000)
  for (let frame = 0; frame < frames; frame++) {
    const at = epoch + (frame * 1000) / 60
    if (arrival < 0 && at >= upAt + options.arrivalMs) {
      arrival = frame
      await send('releasing', upAt)
    } else if (options.replay && arrival >= 0 && !repressed) await send('releasing', upAt)
    if (
      options.repressMs !== undefined &&
      !repressed &&
      arrival >= 0 &&
      at >= upAt + options.arrivalMs + options.repressMs
    ) {
      repressed = true
      await send('pressed', at)
    }
    presenter.raster.updateSpec.mockClear()
    scene.sample(at)
    const spec = presenter.raster.updateSpec.mock.calls.at(-1)?.[0] as SurfaceRenderSpec | undefined
    if (spec)
      shown = {
        growth: (spec.shape.first.halfWidth * 2 - 44) / 4,
        light: spec.touchLight?.intensity ?? 0,
      }
    drew.push(!!spec)
    growth.push(shown.growth)
    light.push(shown.light)
  }
  return { growth, light, drew, arrival }
}
// The drawn growth may fall at the release spring's fastest rate (the hand-over's line), so a
// frame's step can equal that rate; 1e-5 absorbs the shape's float rounding.
const withinReleaseSpring = (steps: number[]) =>
  steps.every(step => Math.abs(step) <= steepestReleaseFrame + 1e-5)
const stepsFrom = (values: number[], from: number) =>
  values.slice(from).map((value, k) => value - values[from + k - 1]!)
// After the hand-over the drawn growth is the on-time curve exactly (to the 1 ms integration);
// the frame it rejoins from, or -1.
const rejoinedAt = (late: number[], onTime: number[], from: number) => {
  for (let frame = from; frame < late.length; frame++)
    if (late.slice(frame).every((value, k) => Math.abs(value - onTime[frame + k]!) < 1e-4))
      return frame
  return -1
}

it.each([10, 25, 40, 44, 48])(
  'a 60 ms tap whose release arrives %i ms late closes on the release curve, never faster than the release spring',
  async lateMs => {
    // On time: the release arrives before any frame presented past the lift.
    const onTime = await drawRelease({ holdMs: 60, arrivalMs: -1000 / 60, frames: 40 })
    const peak = Math.max(...onTime.growth)
    expect(peak).toBeGreaterThan(0.4)
    expect(peak).toBeLessThan(0.55)
    const late = await drawRelease({ holdMs: 60, arrivalMs: lateMs, frames: 40 })
    const { arrival } = late
    // The frame before the release arrived drew the press as held: it had grown past the curve.
    expect(late.growth[arrival - 1]! - onTime.growth[arrival - 1]!).toBeGreaterThan(0)
    expect(withinReleaseSpring(stepsFrom(late.growth, arrival))).toBe(true)
    // The light spreads its change too: beyond its own curve, no frame takes more than half of
    // what one step would.
    const snap = Math.abs(late.light[arrival - 1]! - onTime.light[arrival]!)
    for (let frame = arrival; frame < late.light.length; frame++)
      expect(Math.abs(late.light[frame]! - late.light[frame - 1]!)).toBeLessThanOrEqual(
        snap / 2 + Math.abs(onTime.light[frame]! - onTime.light[frame - 1]!) + 1e-9,
      )
    // Rejoined within six frames, then the on-time curves.
    const rejoined = rejoinedAt(late.growth, onTime.growth, arrival)
    expect(rejoined).toBeGreaterThanOrEqual(arrival)
    expect(rejoined).toBeLessThanOrEqual(arrival + 6)
    for (let frame = rejoined; frame < late.light.length; frame++)
      if (frame >= arrival + 6) expect(late.light[frame]).toBeCloseTo(onTime.light[frame]!, 9)
  },
)

it.each([
  [160, 18],
  [160, 47],
  [300, 26],
  [300, 47],
])(
  'a %i ms hold released %i ms late falls no faster than the release spring, however steep the curve',
  async (holdMs, lateMs) => {
    const onTime = await drawRelease({ holdMs, arrivalMs: -1000 / 60 })
    const late = await drawRelease({ holdMs, arrivalMs: lateMs })
    expect(withinReleaseSpring(stepsFrom(late.growth, late.arrival))).toBe(true)
    const rejoined = rejoinedAt(late.growth, onTime.growth, late.arrival)
    expect(rejoined).toBeGreaterThan(late.arrival)
    expect(rejoined).toBeLessThanOrEqual(late.arrival + 10)
  },
)

it.each([26, 47])(
  'a still 1 s hold released %i ms late hands over too, though nothing was drawn since the hold went still',
  async lateMs => {
    const onTime = await drawRelease({ holdMs: 1000, arrivalMs: -1000 / 60 })
    const late = await drawRelease({ holdMs: 1000, arrivalMs: lateMs })
    const { arrival } = late
    // The renderer had stopped drawing the still press: the screen showed it held.
    expect(late.drew.slice(arrival - 10, arrival).some(Boolean)).toBe(false)
    expect(late.growth[arrival - 1]).toBeCloseTo(1, 3)
    // Before: the first frame after arrival stepped −0.41 (26 ms late) to −0.65 (47 ms).
    expect(withinReleaseSpring(stepsFrom(late.growth, arrival))).toBe(true)
    const rejoined = rejoinedAt(late.growth, onTime.growth, arrival)
    expect(rejoined).toBeGreaterThan(arrival)
    expect(rejoined).toBeLessThanOrEqual(arrival + 10)
    // The light fades without a step either: no frame changes more than the on-time fade does.
    const onTimeFade = Math.max(...stepsFrom(onTime.light, 1).map(Math.abs))
    for (const step of stepsFrom(late.light, arrival))
      expect(Math.abs(step)).toBeLessThanOrEqual(onTimeFade + 1e-9)
  },
)

it.each([26, 47])(
  'a release re-sent after each refresh (%i ms late) leaves the hand-over running',
  async lateMs => {
    const onTime = await drawRelease({ holdMs: 60, arrivalMs: -1000 / 60, frames: 40 })
    const late = await drawRelease({ holdMs: 60, arrivalMs: lateMs, frames: 40 })
    const replayed = await drawRelease({ holdMs: 60, arrivalMs: lateMs, replay: true, frames: 40 })
    expect(replayed.growth).toEqual(late.growth)
    expect(replayed.light).toEqual(late.light)
    expect(rejoinedAt(replayed.growth, onTime.growth, late.arrival)).toBeGreaterThan(late.arrival)
  },
)

it.each([
  [26, 0],
  [26, 17],
  [47, 0],
  [47, 17],
])(
  'released %i ms late and pressed again %i ms after, a press starts from what is on screen',
  async (lateMs, repressMs) => {
    const late = await drawRelease({ holdMs: 60, arrivalMs: lateMs, repressMs, frames: 60 })
    // Before: the remaining hand-over dropped in one frame (−0.24 to −0.50).
    const down = stepsFrom(late.growth, late.arrival).filter(step => step < 0)
    expect(down.every(step => -step <= steepestReleaseFrame + 1e-5)).toBe(true)
  },
)

it('applies a live press’s release or move at once, and nothing else', async () => {
  const trigger: GlassRegion = {
    id: 'more',
    layer,
    frame: { x: 300, y: 200, width: 44, height: 44 },
    shape: 'capsule',
    material: { ...Glass.regular.interactive().material, press: 'menu' },
  }
  const scene = new RegionScene({} as LayerDevice)
  await scene.request({
    type: 'initialize',
    protocol: GLASS_RENDERER_PROTOCOL,
    appearance: 'dark',
    reducedMotion: false,
  })
  await scene.request({
    type: 'scene',
    snapshot: { revision: 1, layers: [layer], regions: [trigger], scrolls: [] },
  })
  const epoch = performance.timeOrigin + performance.now()
  const input = (phase: 'pressed' | 'dragging' | 'releasing', at: number) => ({
    regionId: 'more',
    phase,
    epoch: at,
    contact: { x: 22, y: 22 },
  })
  // No press yet, and a press itself, wait their turn in the queue.
  expect(scene.interactNow(input('releasing', epoch))).toBe(false)
  expect(scene.interactNow(input('pressed', epoch))).toBe(false)
  await scene.request({ type: 'interaction', interaction: input('pressed', epoch) })
  // An input older than one the press has seen also waits (the queue drops it in order).
  expect(scene.interactNow(input('dragging', epoch - 1))).toBe(false)
  expect(scene.interactNow(input('dragging', epoch + 10))).toBe(true)
  expect(scene.interactNow(input('releasing', epoch + 60))).toBe(true)
  const state = (scene as unknown as { motions: Map<string, { upAt?: number }> }).motions.get(
    'more',
  )!
  expect(state.upAt).toBe(epoch + 60)
})
