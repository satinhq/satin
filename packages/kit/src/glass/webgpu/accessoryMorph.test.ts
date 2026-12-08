// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { AccessoryMorph, accessoryGlassMotion, accessoryInkReady } from './accessoryMorph.ts'
import { accessoryOffset } from '../../../../glass/dist/webgpu/accessoryTrack.js'
import {
  ACCESSORY_PROFILES,
  sampleAccessory,
  RESTING_ACCESSORY_VELOCITY,
} from '../lens/tabAccessoryMotion.ts'
import { droppingKnots, largestDrift, sampleTimes, valuesAt } from '../../../test/sampledTracks.ts'

afterEach(() => {
  document.body.replaceChildren()
  document.documentElement.removeAttribute('data-satin-experimental-accessory-morph')
  vi.unstubAllGlobals()
})

it('shares the measured edge trajectory with a fixed glass envelope without scaling live ink', async () => {
  document.documentElement.setAttribute('data-satin-experimental-accessory-morph', '')
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const root = document.createElement('div')
  root.dataset.satinRoot = ''
  const chrome = document.createElement('div')
  chrome.dataset.satinTabBottomChrome = 'phone'
  const accessory = document.createElement('div')
  accessory.dataset.satinTabBottomAccessory = ''
  const clip = document.createElement('div')
  clip.dataset.satinAccessoryClip = ''
  const content = document.createElement('div')
  content.dataset.satinAccessoryContent = ''
  const material = document.createElement('div')
  material.dataset.satinGlassRegionId = 'player'
  material.style.borderRadius = '24px'
  content.append(material)
  clip.append(content)
  accessory.append(clip)
  chrome.append(accessory)
  root.append(chrome)
  document.body.append(root)
  let compact = false
  chrome.getBoundingClientRect = () => new DOMRect(0, 700, 400, 200)
  accessory.getBoundingClientRect = material.getBoundingClientRect = () =>
    compact ? new DOMRect(68, 845, 325, 48) : new DOMRect(0, 796, 400, 48)
  let frames: Keyframe[] = []
  let clipFrames: Keyframe[] = []
  let contentFrames: Keyframe[] = []
  let done!: () => void
  const animation = {
    cancel() {},
    playState: 'running',
    startTime: 0,
    finished: new Promise<void>(resolve => {
      done = resolve
    }),
  }
  accessory.animate = ((value: Keyframe[]) => {
    frames = value
    return animation
  }) as unknown as typeof accessory.animate
  clip.animate = ((value: Keyframe[]) => {
    clipFrames = value
    return animation
  }) as unknown as typeof clip.animate
  content.animate = ((value: Keyframe[]) => {
    contentFrames = value
    return animation
  }) as unknown as typeof content.animate
  const owner = new AccessoryMorph(accessory)
  const start = performance.now()
  owner.move('collapse', start, () => {
    compact = true
  })
  const motion = accessoryGlassMotion(material)!
  expect(motion.rect.width).toBeGreaterThanOrEqual(400)
  // The accessory's own WAAPI track keeps only the samples its curve needs (sampledKeyframes.ts):
  // each kept keyframe is one of the glass track's samples, and both ends are kept.
  expect(frames.length).toBeLessThanOrEqual(motion.widths.length)
  expect([frames[0]!.offset, frames.at(-1)!.offset]).toEqual([0, 1])
  const sampleOf = (frame: Keyframe) => {
    const sample = Number(frame.offset) * (motion.widths.length - 1)
    expect(Math.abs(sample - Math.round(sample))).toBeLessThan(1e-9)
    return Math.round(sample)
  }
  const translationX = (frame: Keyframe) =>
    Number(String(frame.transform).match(/translate3d\(([-\d.e]+)px/)![1])
  for (const frame of frames) sampleOf(frame)
  const spec = {
    from: { left: 0, right: 0, bottom: 56 },
    to: { left: 68, right: 7, bottom: 7 },
    velocity: RESTING_ACCESSORY_VELOCITY,
    profile: ACCESSORY_PROFILES.collapse,
  }
  for (const [index, frame] of frames.entries()) {
    const value =
      index === frames.length - 1
        ? spec.to
        : sampleAccessory(spec, Number(frame.offset) * motion.duration).value
    const translation = String(frame.transform).match(
      /translate3d\(([-\d.e]+)px, ([-\d.e]+)px, 0\)/,
    )!
    expect(Number(translation[1])).toBeCloseTo(value.left - 68, 8)
    expect(Number(translation[2])).toBeCloseTo(7 - value.bottom, 8)
    // Normalized epoch arithmetic has sub-millisecond floating-point precision.
    const sampling = accessoryOffset(
      motion.viewportTrack,
      motion.viewportTrack.epoch + Number(frame.offset) * motion.duration,
    )
    expect(sampling.x).toBeCloseTo(Number(translation[1]), 3)
    expect(sampling.y).toBeCloseTo(Number(translation[2]), 3)
    // Every raster sample must be covered before the compositor starts moving,
    // including the expanded row above the compact endpoint and spring overshoot.
    expect(motion.sampleRect.x).toBeLessThanOrEqual(motion.rect.x + sampling.x + 0.001)
    expect(motion.sampleRect.y).toBeLessThanOrEqual(motion.rect.y + sampling.y + 0.001)
    expect(motion.sampleRect.x + motion.sampleRect.width).toBeGreaterThanOrEqual(
      motion.rect.x + sampling.x + motion.rect.width - 0.001,
    )
    expect(motion.sampleRect.y + motion.sampleRect.height).toBeGreaterThanOrEqual(
      motion.rect.y + sampling.y + motion.rect.height - 0.001,
    )
    expect(frame).not.toHaveProperty('clipPath')
    expect(frame).not.toHaveProperty('width')
    expect(motion.widths[sampleOf(frame)]).toBeCloseTo(400 - value.left - value.right, 8)
  }
  // At each knot the clip slides in by the envelope's inset for that sample's width, and the
  // content moves back by as much.
  for (const frame of clipFrames)
    expect(motion.rect.width + translationX(frame)).toBeCloseTo(motion.widths[sampleOf(frame)]!, 8)
  for (const frame of contentFrames)
    expect(motion.rect.width - translationX(frame)).toBeCloseTo(motion.widths[sampleOf(frame)]!, 8)
  // Between knots too: the box, the clip inside it and the content inside that, composed, stay
  // within a quarter device pixel of the full sampled track.
  const count = motion.widths.length
  const full = (values: (index: number) => number) =>
    Array.from({ length: count }, (_, index) => ({
      offset: index / (count - 1),
      transform: `translate3d(${values(index)}px, 0px, 0)`,
    }))
  const fullTracks = [
    full(index => motion.viewportTrack.offsets![index]!.x),
    full(index => motion.widths[index]! - motion.rect.width),
    full(index => motion.rect.width - motion.widths[index]!),
  ]
  const composed = (tracks: readonly Keyframe[][]) => (t: number) => {
    const [box, clipX, contentX] = tracks.map(track => valuesAt(track, 'transform', t)[0]!)
    return [box!, box! + clipX!, box! + clipX! + contentX!]
  }
  const times = sampleTimes(count)
  const played = [frames, clipFrames, contentFrames]
  expect(largestDrift(times, composed(fullTracks), composed(played))).toBeLessThanOrEqual(1 / 12)
  expect(
    largestDrift(times, composed(fullTracks), composed(droppingKnots(played))),
  ).toBeGreaterThan(1 / 12)
  done()
  await animation.finished
  await Promise.resolve()
  expect(accessoryGlassMotion(material)).toBeUndefined()
  expect(accessory.dataset.satinAccessoryMotion).toBeUndefined()
  // The tap restore must bring the same player back above the bar on the measured
  // expand spring, rather than leave it in the compact tab picker's row.
  owner.move('restore', performance.now(), () => {
    compact = false
  })
  const restoreMotion = accessoryGlassMotion(material)!
  const restoreSpec = {
    from: spec.to,
    to: spec.from,
    velocity: RESTING_ACCESSORY_VELOCITY,
    profile: ACCESSORY_PROFILES.restore,
  }
  for (const [index, frame] of frames.entries()) {
    const value =
      index === frames.length - 1
        ? restoreSpec.to
        : sampleAccessory(restoreSpec, Number(frame.offset) * restoreMotion.duration).value
    const translation = String(frame.transform).match(
      /translate3d\(([-\d.e]+)px, ([-\d.e]+)px, 0\)/,
    )!
    expect(Number(translation[1])).toBeCloseTo(value.left, 8)
    expect(Number(translation[2])).toBeCloseTo(56 - value.bottom, 8)
    expect(frame).not.toHaveProperty('width')
  }
  owner.dispose()
})

it('reports where the moving capsule is at any instant of its run, for the bar to leave uncovered; held, nothing above its canvas moves', () => {
  document.documentElement.setAttribute('data-satin-experimental-accessory-morph', '')
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const root = document.createElement('div')
  root.dataset.satinRoot = ''
  const chrome = document.createElement('div')
  chrome.dataset.satinTabBottomChrome = 'phone'
  const accessory = document.createElement('div')
  accessory.dataset.satinTabBottomAccessory = ''
  const clip = document.createElement('div')
  clip.dataset.satinAccessoryClip = ''
  const content = document.createElement('div')
  content.dataset.satinAccessoryContent = ''
  // One material with its canvas and one control, whose ink the worker holds at both widths.
  const material = document.createElement('div')
  material.dataset.satinGlassRegionId = 'player'
  const canvas = document.createElement('canvas')
  const control = document.createElement('button')
  material.append(canvas, control)
  content.append(material)
  clip.append(content)
  accessory.append(clip)
  chrome.append(accessory)
  root.append(chrome)
  document.body.append(root)
  let expanded = false
  chrome.getBoundingClientRect = () => new DOMRect(0, 700, 400, 200)
  accessory.getBoundingClientRect = material.getBoundingClientRect = () =>
    expanded ? new DOMRect(0, 796, 400, 48) : new DOMRect(68, 845, 325, 48)
  canvas.getBoundingClientRect = () => new DOMRect(-20, 776, 440, 88)
  control.getBoundingClientRect = () => new DOMRect(300, 800, 40, 40)
  accessoryInkReady(material, 400)
  const animation = { cancel() {}, startTime: 0, finished: new Promise<void>(() => {}) }
  const animated = new Map<Element, Keyframe[]>()
  for (const element of [accessory, clip, content, material, canvas, control])
    element.animate = ((frames: Keyframe[]) => {
      animated.set(element, frames)
      return animation
    }) as unknown as typeof element.animate
  const owner = new AccessoryMorph(accessory)
  expect(owner.capsuleAt(performance.now())).toBeUndefined()
  const start = performance.now()
  owner.move('restore', start, () => {
    expanded = true
  })
  const spec = {
    from: { left: 68, right: 7, bottom: 7 },
    to: { left: 0, right: 0, bottom: 56 },
    velocity: RESTING_ACCESSORY_VELOCITY,
    profile: ACCESSORY_PROFILES.restore,
  }
  for (const elapsed of [0, 30, 90, 400]) {
    const box = sampleAccessory(spec, elapsed).value
    const capsule = owner.capsuleAt(start + elapsed)!
    expect(capsule.x).toBeCloseTo(box.left, 6)
    expect(capsule.width).toBeCloseTo(400 - box.left - box.right, 6)
    expect(capsule.y + capsule.height).toBeCloseTo(900 - box.bottom, 6)
    expect(capsule.height).toBe(48)
  }
  // Held: the accessory keeps its committed row, the masks and the canvas never move (a carrier
  // cancelled on the canvas left the canvas off its place on the compositor during a scroll),
  // and the control carries the travel.
  expect(accessoryGlassMotion(material)?.track?.held).toBe(true)
  expect(animated.get(accessory)!.every(frame => frame.transform === 'none')).toBe(true)
  for (const still of [clip, content, canvas]) expect(animated.has(still)).toBe(false)
  const first = sampleAccessory(spec, 0).value
  expect(animated.get(control)![0]!.transform).toMatch(
    new RegExp(`^translate3d\\(${first.left - spec.to.left}px, ${spec.to.bottom - first.bottom}px`),
  )
  owner.dispose()
  expect(owner.capsuleAt(start + 30)).toBeUndefined()
})
