/**
 * Collected canvas draws. A scene install and the sample after it can ask the same canvas to
 * draw three times before the browser presents it once, and only the last of those draws is ever
 * seen: each one encodes every pass and acquires the canvas's texture again. While draws are
 * collected, each raster that asks to draw is remembered once (with the x of its last request)
 * and drawn, with its final state, in `drawCollected`, which must run before anything waits
 * beyond the current task.
 */
import { batchDraws } from './drawBatch.ts'

type CollectedRaster = { draw(x: number): void }

let collected: Map<CollectedRaster, number> | undefined
/** Set while a page frame (page/frames.ts) collects the draws of its scenes until its end. */
let frameHold = false

export function collectDraws() {
  collected ??= new Map()
}

/** Draws every collected raster once. Collecting then stops, unless a page frame holds it. */
export function drawCollected() {
  const rasters = collected
  collected = frameHold ? new Map() : undefined
  if (!rasters) return
  batchDraws(() => {
    for (const [raster, x] of rasters) raster.draw(x)
  })
}

/** Ends a page scene's collection: draws it now, or at the end of the page frame holding it. */
export function endCollectedScene() {
  if (!frameHold) drawCollected()
}

/** Collects draws until `releaseFrameDraws`, across scenes. Both run in the same animation
 * frame, before its paint, so a frame loop and the scenes of several providers that follow it
 * draw each canvas once. Waits beyond the task still submit first (`drawCollected`). */
export function holdFrameDraws() {
  frameHold = true
  collectDraws()
}

export function releaseFrameDraws() {
  frameHold = false
  drawCollected()
}

/** Remembers a draw instead of submitting it; false when draws are not being collected. */
export function collectDraw(raster: CollectedRaster, x: number) {
  if (!collected) return false
  collected.set(raster, x)
  return true
}

/** Removes a raster's collected draw and returns its x, if it had one. */
export function takeCollectedDraw(raster: CollectedRaster) {
  const x = collected?.get(raster)
  collected?.delete(raster)
  return x
}
