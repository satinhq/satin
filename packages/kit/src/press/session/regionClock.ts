/**
 * One clock per glass region, across touches.
 *
 * The renderer drops an input older than the newest one it has seen for a region. Several
 * controls can feed one region (the members of a toolbar group share its capsule), and each
 * touch has its own session clock, so a touch on handler time can stamp its release later than
 * the next touch's press on its own time. Each region's inputs therefore go out no earlier than
 * the region's previous input, whichever touch sent it.
 */
export type RegionClock = Readonly<{
  /** The time to send for `regionId`: `at`, or the region's previous input time if later. */
  stamp: (regionId: string, at: number) => number
  /** Drops a region that is gone (its glass unmounted). */
  forget: (regionId: string) => void
  /** How many regions it remembers (each one's glass is mounted, or it leaked). */
  size: () => number
}>

export function createRegionClock(): RegionClock {
  const last = new Map<string, number>()
  return {
    stamp(regionId, at) {
      const time = Math.max(at, last.get(regionId) ?? -Infinity)
      last.set(regionId, time)
      return time
    },
    forget(regionId) {
      last.delete(regionId)
    },
    size: () => last.size,
  }
}
