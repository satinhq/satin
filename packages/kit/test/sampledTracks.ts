/**
 * Test helpers for thinned motion tracks: read keyframes the way WAAPI presents them and compare
 * what a thinned track shows with what its full, densely sampled track shows.
 */

/** A number in a value, never the digit of a name (`translate3d`). */
const NUMBER = /(?<![\w.])-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi

/** The numbers written in a keyframe value, in order (`translateX(4px) scaleX(0.5)`: [4, 0.5]). */
export function numbersOf(value: unknown) {
  return [...String(value).matchAll(NUMBER)].map(match => parseFloat(match[0]))
}

/**
 * A property's numbers at offset `t`, interpolated linearly between the keyframes around it, as
 * WAAPI presents a linear track. Keyframes must carry explicit offsets.
 */
export function valuesAt(keyframes: readonly Keyframe[], property: string, t: number) {
  const named = keyframes.filter(keyframe => property in keyframe)
  const after = Math.max(
    1,
    named.findIndex(keyframe => Number(keyframe.offset) >= t),
  )
  const right = named[after] ?? named.at(-1)!
  const left = named[after - 1]!
  const from = numbersOf(left[property])
  const to = numbersOf(right[property])
  const span = Number(right.offset) - Number(left.offset)
  const fraction = span > 0 ? (t - Number(left.offset)) / span : 0
  return from.map((value, index) => value + (to[index]! - value) * fraction)
}

/** Every sample of an `count`-sample track, and every moment halfway between two samples. */
export function sampleTimes(count: number) {
  const times: number[] = []
  for (let index = 0; index < count; index++) {
    times.push(index / (count - 1))
    if (index < count - 1) times.push((index + 0.5) / (count - 1))
  }
  return times
}

/** The largest difference between two position lists, at every time. */
export function largestDrift(
  times: readonly number[],
  expected: (t: number) => readonly number[],
  actual: (t: number) => readonly number[],
) {
  let largest = 0
  for (const t of times) {
    const want = expected(t)
    const got = actual(t)
    for (const [index, value] of want.entries())
      largest = Math.max(largest, Math.abs(value - got[index]!))
  }
  return largest
}

/** The same tracks with every other interior knot dropped: a thinning that went too far. */
export function droppingKnots(tracks: readonly (readonly Keyframe[])[]) {
  return tracks.map(track =>
    track.filter((_, index) => index === 0 || index === track.length - 1 || index % 2 === 1),
  )
}
