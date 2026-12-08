/**
 * Sampled motion as few keyframes as the curve needs.
 *
 * Framework motion is often a measured curve sampled densely (a spring, a morph) and handed to
 * WAAPI as one keyframe per sample, interpolated linearly between them. WebKit measures a running
 * transform animation across all of its keyframes in every compositing update, to know how far
 * the layer may reach, and a touch scroll runs several compositing updates per frame. With 241
 * keyframes on each of the tab bar's minimize layers, real-touch flicks on a 120-row list missed
 * about 10 frames per second while the bar collapsed and restored, against under 1 with the bar
 * held still (iOS-family WebKit, November 2026).
 *
 * Most of a sampled curve is close to straight between neighbouring samples. This keeps only the
 * samples (knots) that the presented motion needs:
 * - Tracks that compose on screen (a clip and the counter-scaled plane inside it, a translate and
 *   a width, nested translates) are thinned together and keep the same knots, all properties of
 *   a track included.
 * - The caller says what the user sees: the on-screen positions its tracks place together (an
 *   edge, a glyph's corners), composed as the DOM composes them. Each stays within a quarter of a
 *   3x device pixel of the full track's, at every sample and halfway between samples.
 * - Every single value also stays within its own tolerance (opacity, a lone length).
 * - The first and last keyframes are always kept, so start and end poses are exact.
 */

/** Largest drift of an on-screen position or a length, in CSS pixels: a quarter 3x pixel. */
const POSITION_TOLERANCE_PX = 1 / 12
/** Largest drift of a unitless value (opacity; a scale is checked through its positions). */
const UNITLESS_TOLERANCE = 1 / 4096
/** Largest drift for a percentage or an angle. */
const PERCENT_TOLERANCE = 0.01
const ANGLE_TOLERANCE_DEG = 0.01

/** A number in a value, never the digit of a name (`translate3d`). */
const NUMBER = /(?<![\w.])-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(px|%|deg)?/gi
const TIMING_KEYS = new Set(['offset', 'computedOffset', 'easing', 'composite'])

/**
 * Reads, at the moment being checked, the `index`th number of a track's property as written in
 * its keyframe (`translateX(4px) scaleX(0.5)`: 0 is 4, 1 is 0.5). NaN when the keyframe has no
 * such number.
 */
export type TrackReader = (track: number, property: string, index?: number) => number
/** The on-screen positions, in CSS pixels, that a group of tracks places together. */
export type ComposedPositions = (read: TrackReader) => readonly number[]

/** One keyframe's numbers in order, their tolerances, its shape, and where each property starts. */
type Parsed = {
  shape: string
  numbers: number[]
  tolerances: number[]
  starts: ReadonlyMap<string, number>
}

function toleranceFor(unit: string | undefined) {
  if (unit === 'px') return POSITION_TOLERANCE_PX
  if (unit === '%') return PERCENT_TOLERANCE
  if (unit === 'deg') return ANGLE_TOLERANCE_DEG
  return UNITLESS_TOLERANCE
}

function parse(keyframe: Keyframe): Parsed {
  const numbers: number[] = []
  const tolerances: number[] = []
  const starts = new Map<string, number>()
  const shape: string[] = []
  for (const [property, value] of Object.entries(keyframe)) {
    if (TIMING_KEYS.has(property)) continue
    starts.set(property, numbers.length)
    const text = String(value).replace(NUMBER, (match, unit?: string) => {
      numbers.push(parseFloat(match))
      tolerances.push(toleranceFor(unit?.toLowerCase()))
      return '#' + (unit ?? '')
    })
    shape.push(`${property}:${text}`)
  }
  return { shape: shape.join(';'), numbers, tolerances, starts }
}

/** Explicit, non-decreasing offsets shared by every track: the only input this thins. */
function sharedOffsets(tracks: readonly (readonly Keyframe[])[]) {
  const first = tracks[0]
  if (!first || first.length <= 2) return undefined
  const offsets: number[] = []
  for (const [index, keyframe] of first.entries()) {
    const offset = keyframe.offset
    if (typeof offset !== 'number' || (index > 0 && offset < offsets[index - 1]!)) return undefined
    offsets.push(offset)
  }
  for (const track of tracks) {
    if (track.length !== offsets.length) return undefined
    for (const [index, keyframe] of track.entries()) {
      if (keyframe.offset !== offsets[index]) return undefined
      if (keyframe.easing !== undefined || keyframe.composite !== undefined) return undefined
    }
  }
  return offsets
}

/**
 * Thins tracks that play together, on one set of knots. Every track must have the same number of
 * keyframes at the same explicit offsets (the samples of one curve); anything else, or keyframes
 * with their own easing or composite, is returned unchanged. A run of keyframes whose values
 * change shape (a different transform function list) is never skipped across.
 */
export function simplifySampledTracks(
  tracks: readonly (readonly Keyframe[])[],
  positions?: ComposedPositions,
): Keyframe[][] {
  const offsets = sharedOffsets(tracks)
  if (!offsets) return tracks.map(track => [...track])
  const parsed = tracks.map(track => track.map(parse))
  const last = offsets.length - 1
  // The full and the thinned values at the moment being checked, per track, reused across
  // checks; `read` reads whichever is current for `positions`.
  const buffer = (track: readonly Parsed[]) =>
    new Float64Array(Math.max(...track.map(keyframe => keyframe.numbers.length)))
  const full = parsed.map(buffer)
  const thinned = parsed.map(buffer)
  let current = full
  let starts = parsed.map(track => track[0]!.starts)
  const read: TrackReader = (track, property, index = 0) => {
    const start = starts[track]?.get(property)
    const value = start === undefined ? undefined : current[track]![start + index]
    return value ?? NaN
  }
  // Fills `into` with each track's values at `t`, interpolated between keyframes `a` and `b`.
  const fill = (into: Float64Array[], a: number, b: number, t: number) => {
    const span = offsets[b]! - offsets[a]!
    const fraction = span > 0 ? (t - offsets[a]!) / span : 0
    for (const [track, keyframes] of parsed.entries()) {
      const from = keyframes[a]!.numbers
      const to = keyframes[b]!.numbers
      const values = into[track]!
      for (let index = 0; index < from.length; index++)
        values[index] = from[index]! + (to[index]! - from[index]!) * fraction
    }
  }
  const withinTolerance = (a: number) =>
    parsed.every((keyframes, track) => {
      const tolerances = keyframes[a]!.tolerances
      const expected = full[track]!
      const actual = thinned[track]!
      for (let index = 0; index < tolerances.length; index++)
        if (Math.abs(actual[index]! - expected[index]!) > tolerances[index]!) return false
      return true
    })
  const samePositions = () => {
    if (!positions) return true
    current = full
    const expected = positions(read)
    current = thinned
    const actual = positions(read)
    return expected.every((value, index) => {
      const other = actual[index]!
      if (Number.isNaN(value) || Number.isNaN(other))
        return Number.isNaN(value) && Number.isNaN(other)
      return Math.abs(value - other) <= POSITION_TOLERANCE_PX
    })
  }
  // Whether the segment from knot `a` to knot `b` presents the full track within tolerance:
  // at each skipped sample, and halfway between every two samples it spans.
  const fits = (a: number, b: number) => {
    for (const track of parsed)
      for (let index = a + 1; index <= b; index++)
        if (track[index]!.shape !== track[a]!.shape) return false
    starts = parsed.map(track => track[a]!.starts)
    for (let index = a; index < b; index++) {
      const middle = (offsets[index]! + offsets[index + 1]!) / 2
      fill(full, index, index + 1, middle)
      fill(thinned, a, b, middle)
      if (!withinTolerance(a) || !samePositions()) return false
      if (index === a) continue
      fill(full, index, index, offsets[index]!)
      fill(thinned, a, b, offsets[index]!)
      if (!withinTolerance(a) || !samePositions()) return false
    }
    return true
  }
  // From each knot, reach as far as a segment fits: double the reach until it fails, then
  // narrow down between the last fitting and the first failing end.
  const knots = [0]
  let start = 0
  while (start < last) {
    let good = start + 1
    let bad = last + 1
    for (let reach = 2; good < last; reach *= 2) {
      const end = Math.min(last, start + reach)
      if (!fits(start, end)) {
        bad = end
        break
      }
      good = end
    }
    while (bad - good > 1) {
      const middle = (good + bad) >> 1
      if (fits(start, middle)) good = middle
      else bad = middle
    }
    knots.push(good)
    start = good
  }
  return tracks.map(track => knots.map(index => ({ ...track[index]! })))
}

/** One track on its own (`simplifySampledTracks`). */
export function simplifySampledKeyframes(
  keyframes: readonly Keyframe[],
  positions?: ComposedPositions,
): Keyframe[] {
  return simplifySampledTracks([keyframes], positions)[0]!
}
