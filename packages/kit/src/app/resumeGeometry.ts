/** Return-from-background geometry for installed iOS apps. iOS resizes the page for its
 * app-switcher pictures, first while it is still visible and then while hidden, and on return
 * reports provisional sizes before the real window. The geometry owner (the viewport policy,
 * installed only where those pictures happen) holds the committed layout through all of that,
 * lets the returning window settle, then commits it once; readers that measure layout run after
 * that commit in phase order: scroll positions, then the glass renderer. With no owner, nothing
 * is held and readers run from their own visibility listeners. */
export type ResumePhase = 'scroll' | 'renderer'

/** Before it hides an app, iOS flips prefers-color-scheme to draw its light and dark switcher
 * pictures, then resizes and rotates the page for them, 45–120 ms after the flip, with gaps under
 * 100 ms between steps. The hold lasts until no such step has come for SNAPSHOT_IDLE_MS, and never
 * longer than SNAPSHOT_PRELUDE_MS after the flip. Appearance itself is never delayed. */
export const SNAPSHOT_IDLE_MS = 150
export const SNAPSHOT_PRELUDE_MS = 600
/** After a hold, the window is provisional until it has been still for two frames with the window
 * and document sizes agreeing, or for at most this long. */
export const SETTLE_MAX_MS = 120

let preludeTimer: ReturnType<typeof setTimeout> | undefined
let preludeDeadline = 0
let settling = false
let generation = 0
const preludeEnds = new Set<() => void>()

function armPrelude(ms: number) {
  clearTimeout(preludeTimer)
  preludeTimer = setTimeout(() => {
    preludeTimer = undefined
    for (const end of [...preludeEnds]) end()
  }, ms)
}

/** Starts a hold; readers use the count to tell one hold from the next. */
export function beginHold() {
  generation++
}

/** The current hold's number. */
export function holdGeneration() {
  return generation
}

/** Opens the window after a colour-scheme change. */
export function beginSnapshotPrelude() {
  if (preludeTimer === undefined && !settling) beginHold()
  preludeDeadline = Date.now() + SNAPSHOT_PRELUDE_MS
  armPrelude(SNAPSHOT_IDLE_MS)
}

/** A window resize or rotation inside the window: wait for the pictures to go quiet. */
export function extendSnapshotPrelude() {
  if (preludeTimer === undefined) return
  armPrelude(Math.max(0, Math.min(SNAPSHOT_IDLE_MS, preludeDeadline - Date.now())))
}

/** Whether a colour-scheme window is open. */
export function snapshotPreludeActive() {
  return preludeTimer !== undefined
}

/** Ends the window without its listeners, as a return from the background does. */
export function endSnapshotPrelude() {
  clearTimeout(preludeTimer)
  preludeTimer = undefined
}

/** Runs `end` whenever a window runs out on its own. */
export function onSnapshotPreludeEnd(end: () => void) {
  preludeEnds.add(end)
  return () => {
    preludeEnds.delete(end)
  }
}

/** Marks the returning window as provisional (or no longer). */
export function setSettling(value: boolean) {
  settling = value
}

const phases: readonly ResumePhase[] = ['scroll', 'renderer']
const readers: Record<ResumePhase, Set<() => void>> = { scroll: new Set(), renderer: new Set() }
let owners = 0

/** Whether a geometry owner holds switcher-picture geometry and runs the readers on return. */
export function resumeGeometryOwned() {
  return owners > 0
}

/** Whether the switcher pictures are being drawn or the page is hidden (owner present). */
export function snapshotHeld() {
  return owners > 0 && (document.visibilityState === 'hidden' || preludeTimer !== undefined)
}

/** Whether window geometry is not yet the person's: switcher pictures, hidden, or a returning
 * window still settling. Always false without an owner. */
export function geometryHeld() {
  return snapshotHeld() || (owners > 0 && settling)
}

/** Registers the geometry owner for the lifetime of the returned release. */
export function ownResumeGeometry() {
  owners++
  let released = false
  return () => {
    if (released) return
    released = true
    owners--
    // Nobody is left to apply held geometry.
    if (owners === 0) {
      endSnapshotPrelude()
      settling = false
    }
  }
}

/** Runs `reader` after the owner has committed the returning window's geometry. */
export function afterResumeGeometry(phase: ResumePhase, reader: () => void) {
  readers[phase].add(reader)
  return () => {
    readers[phase].delete(reader)
  }
}

/** Called by the owner once the returning geometry is committed. */
export function runResumeReaders() {
  for (const phase of phases) for (const reader of [...readers[phase]]) reader()
}

/** A reader's own visibility listener: run now without an owner; otherwise leave it to the
 * owner, with a fallback after the longest settle so a missed owner pass can never leave the
 * reader waiting. */
export function resumeFromVisibility(reader: () => void) {
  if (!resumeGeometryOwned()) {
    reader()
    return
  }
  setTimeout(reader, SETTLE_MAX_MS + 50)
}
