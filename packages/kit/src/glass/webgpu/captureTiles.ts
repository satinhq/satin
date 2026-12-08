import {
  CAPTURE_TILE_PIXELS,
  tilePoints,
  windowCoversScrollport,
  type CaptureWindow,
} from '../captureWindow.ts'
import {
  mirrorChangesSince,
  mirrorExtentOf,
  mirrorRevision,
  type MirrorExtent,
} from '../lens/mirrorExtents.ts'
import { ancestorChanged, ancestorsOf, documentInputs } from '../lens/mirrorReuse.ts'
import {
  attributeStaysInSubtree,
  interactionStateElements,
  styleRulesGeneration,
} from './captureScope.ts'

/** Tiled capture of a scrolling plane.
 *
 * A plane's capture (a window of a long list, or the whole content of a shorter one) is a column
 * of tiles on its content's grid: tile k holds content rows k·T to (k+1)·T, T being
 * CAPTURE_TILE_PIXELS device rows. Each tile has a fingerprint: every measured node that reaches
 * it (with the raster's 64 pt paint margin), as the raster draws it. Equal fingerprints draw equal
 * pixels, so a new capture keeps every tile whose fingerprint it shares with the capture before it,
 * and draws, reads back and uploads only the others (rasterProductionSourceTiles, the frame
 * graph's kept rows).
 *
 * A window that moves would otherwise be measured again in full to learn that the tiles it keeps
 * did not change. A stamp answers that instead: it holds what a measurement of the plane reads
 * outside its own scroll offset (the subtree's mutation revision, its ancestors' attributes, the
 * host's size and content height, the document inputs of mirrorReuse.ts). While the stamp holds,
 * the tiles measured under it are current wherever the plane has scrolled since, and only new
 * tiles are measured. A change that can only restyle one element's subtree (captureScope.ts: a
 * row's own data attribute, a nested scroller's scroll, a pointer or focus state) does not end it
 * as long as that element keeps its size: it marks the element damaged (`stampState`), and only
 * the tiles its subtree reaches are measured again with the new ones. A plane that holds content whose position follows its scroll (vertically
 * sticky or fixed) has its scroll offset in its stamp: every scroll ends the stamp, and the window
 * is measured in full, keeping the tiles whose fingerprints did not change.
 *
 * Pixels that no node describes:
 * - fonts (a loaded font changes glyphs without moving a box) and the text size are part of the
 *   capture's key (productionPlanes.ts): a font load draws the whole window again;
 * - width, resolution, appearance and fill are part of the key too;
 * - a photo the raster left out (pending, or failed to decode) marks its tiles provisional
 *   (markProvisionalTiles), and a photo the plane draws as unavailable is part of its node;
 * - `:hover`, `:active` and `:focus`: every pointer and focus change is recorded with the elements
 *   whose state some style reads (watchInteractions, captureScope.ts); the tiles their subtrees
 *   reach are measured again, and fingerprints see the new styles;
 * - `<canvas>` and `<video>` content is not captured (only its box's background), and CSS
 *   `url()` backgrounds are not drawn, so neither can go stale in a tile.
 * Not tracked, as for mirrorReuse.ts: CSSOM rule edits. The audit hook
 * (`globalThis.__SATIN_MIRROR_AUDIT__`) measures a stamped plane in full again and reports a kept
 * tile whose fingerprint differs as a GlassError. */

/** What a plane's capture holds, tile by tile. */
export type CaptureTiles = {
  /** The content tile of the capture's first row. */
  first: number
  /** Per tile from `first`: the nodes that reach it, as drawn. */
  fingerprints: readonly string[]
  /** Device rows of each tile (the last one ends with the content). */
  rows: readonly number[]
  /** What else the pixels depend on: width, resolution, appearance and fill. */
  key: string
  /** The plane as it was measured; tiles measured under a stamp that still holds are current. */
  stamp: CaptureStamp
}

/** The tiles a capture from `top` to `bottom` (points) spans. `top` is on the tile grid. */
export function tileSpan(top: number, bottom: number, resolution: number) {
  const tile = tilePoints(resolution)
  const first = Math.round(top / tile)
  const pixels = Math.ceil((bottom - top) * resolution - 1e-6)
  const count = Math.max(1, Math.ceil(pixels / CAPTURE_TILE_PIXELS))
  const rows = Array.from({ length: count }, (_, index) =>
    Math.min(CAPTURE_TILE_PIXELS, pixels - index * CAPTURE_TILE_PIXELS),
  )
  return { first, count, rows }
}

type FingerprintNode = {
  y: number
  height: number
  regionId?: string
  id?: unknown
  imageSource?: string
}

/** The raster's paint margin: a node draws into every tile it reaches within this many points. */
export const PAINT_OVERFLOW = 64

/** Each tile's fingerprint: the nodes the raster draws into it (those that reach it with the paint
 * margin, region foreground excluded, generated ids dropped), in paint order. A photo the plane
 * draws as unavailable (photoRecovery.ts gave up on it) says so: it draws other pixels. */
export function tileFingerprints(
  nodes: readonly FingerprintNode[],
  first: number,
  count: number,
  resolution: number,
  unavailable: ReadonlySet<string> = new Set(),
) {
  const drawn = nodes
    .filter(node => !node.regionId)
    .map(node => ({
      ...node,
      id: undefined,
      ...(node.imageSource && unavailable.has(node.imageSource) ? { unavailable: true } : {}),
    }))
  return Array.from({ length: count }, (_, index) =>
    JSON.stringify(nodesInTile(drawn, first + index, resolution)),
  )
}

/** The nodes that reach content tile `index` within the paint margin. */
function nodesInTile<Node extends FingerprintNode>(
  nodes: readonly Node[],
  index: number,
  resolution: number,
) {
  const tile = tilePoints(resolution)
  const top = index * tile - PAINT_OVERFLOW
  const bottom = (index + 1) * tile + PAINT_OVERFLOW
  return nodes.filter(node => node.y + node.height >= top && node.y <= bottom)
}

/** A tile drawn without all of its photo pixels (a photo still pending, or one that failed to
 * decode) holds pixels no fingerprint describes. Its fingerprint carries this mark: it never
 * equals a measured fingerprint, so the tile is never kept and the next capture draws it again. */
export const PROVISIONAL = 'provisional:'

/** The fingerprints of a capture once drawn: each drawn tile that holds a photo the raster left
 * out (`omitted`, by image source) is marked provisional. Kept tiles keep their fingerprints. */
export function markProvisionalTiles(
  tiles: Pick<CaptureTiles, 'first' | 'fingerprints'>,
  nodes: readonly FingerprintNode[],
  omitted: ReadonlySet<string>,
  drawn: readonly number[],
  resolution: number,
) {
  if (!omitted.size) return tiles.fingerprints
  return tiles.fingerprints.map((print, offset) => {
    const index = tiles.first + offset
    if (!drawn.includes(index) || print.startsWith(PROVISIONAL)) return print
    const missing = nodesInTile(nodes, index, resolution).some(
      node => !!node.imageSource && omitted.has(node.imageSource),
    )
    return missing ? PROVISIONAL + print : print
  })
}

/** Content tile indices of a new capture (`first`, `rows`) that `held` already holds with the same
 * rows. `fingerprints`, when given, keeps only tiles whose fingerprint is unchanged. */
export function keptTiles(
  held: CaptureTiles | undefined,
  first: number,
  rows: readonly number[],
  key: string,
  fingerprints?: readonly string[],
) {
  if (!held || held.key !== key) return []
  const kept: number[] = []
  for (let index = 0; index < rows.length; index++) {
    const heldIndex = first + index - held.first
    if (heldIndex < 0 || heldIndex >= held.rows.length) continue
    if (held.rows[heldIndex] !== rows[index]) continue
    if (held.fingerprints[heldIndex].startsWith(PROVISIONAL)) continue
    if (fingerprints && held.fingerprints[heldIndex] !== fingerprints[index]) continue
    kept.push(first + index)
  }
  return kept
}

/** Contiguous runs of tile indices (sorted, ascending). */
export function tileRuns(indices: readonly number[]) {
  const runs: { first: number; count: number }[] = []
  for (const index of indices) {
    const last = runs.at(-1)
    if (last && last.first + last.count === index) last.count++
    else runs.push({ first: index, count: 1 })
  }
  return runs
}

/** A tiled signature with other fingerprints (markProvisionalTiles): its geometry line kept. */
export function resignedTiles(signature: string, fingerprints: readonly string[]) {
  return signature.split('\n', 1)[0] + fingerprints.map(print => '\n' + print).join('')
}

/** The signature of a tiled capture: its geometry and every tile's fingerprint. */
export function tiledSignature(
  geometry: readonly unknown[],
  first: number,
  fingerprints: readonly string[],
) {
  return (
    JSON.stringify([...geometry, 'tiles', first]) + fingerprints.map(print => '\n' + print).join('')
  )
}

// ---------------------------------------------------------------------------------------------
// Budget

/** New tiles a capture of a moving window draws at most: about 512 pt of content at 3x. A tile
 * costs about 4 ms to measure, draw, verify, read back and upload in the Catalyst host (glass-s3
 * report), so the capture work of one preparation stays near a frame. */
export const TILES_PER_CAPTURE = 3

/** The window a scrolling plane moves to in this capture: `target`, or, when that needs more than
 * TILES_PER_CAPTURE tiles the current window does not hold, the current window moved that many
 * tiles towards it, the direction of travel first. A window between two that cover the scrollport
 * covers it too. A current window that no longer covers it (a jump, an outrun) moves all the way. */
export function budgetedWindow(
  current: CaptureWindow | 'full' | undefined,
  target: CaptureWindow | undefined,
  scroll: { top: number; viewport: number; contentHeight: number; velocity: number },
  resolution: number,
): CaptureWindow | undefined {
  if (!target || !current || current === 'full') return target
  const { top, viewport, contentHeight, velocity } = scroll
  if (!windowCoversScrollport(current, top, viewport, contentHeight)) return target
  const tile = tilePoints(resolution)
  const index = (value: number) => Math.round(value / tile)
  const end = (value: number) => Math.ceil(value / tile - 1e-6)
  const [c0, c1, t0, t1] = [
    index(current.top),
    end(current.bottom),
    index(target.top),
    end(target.bottom),
  ]
  const fresh = Math.max(0, c0 - t0) + Math.max(0, t1 - c1)
  if (fresh <= TILES_PER_CAPTURE) return target
  let [i0, i1] = [c0, c1]
  let budget = TILES_PER_CAPTURE
  for (const direction of velocity < 0 ? [-1, 1] : [1, -1]) {
    const add = Math.min(budget, direction > 0 ? Math.max(0, t1 - i1) : Math.max(0, i0 - t0))
    if (direction > 0) i1 += add
    else i0 -= add
    budget -= add
  }
  // As many tiles as the target holds: the side away from the travel gives them up.
  const size = t1 - t0
  if (i1 - i0 > size) {
    if (velocity < 0) i1 = i0 + size
    else i0 = i1 - size
  }
  return { top: i0 * tile, bottom: Math.min(contentHeight, i1 * tile), viewport }
}

// ---------------------------------------------------------------------------------------------
// Stamps

export type CaptureStamp = {
  host: HTMLElement
  inputs: string
  /** The scroll offset is one of its inputs: the capture holds something that follows the scroll
   * (`stampCapture`). */
  followsScroll: boolean
  /** The style rules it was taken under (`styleRulesGeneration`): any rule edit ends it. */
  rules: number
  revision: number
  /** The interaction log's length when the stamp was taken (watchInteractions). */
  interactions: number
  ancestors: readonly Element[]
  /** An ancestor attribute changed since the stamp was taken. */
  changed: string | false
  /** Absent where DOM changes cannot be observed: such a stamp never holds. */
  watch?: MutationObserver
}

/** The one live stamp of each host: a newer stamp replaces it (and its ancestor watch). */
const stamps = new Map<HTMLElement, CaptureStamp>()

/** Interaction that can restyle content without changing the DOM (`:hover`, `:active`, `:focus`):
 * every pointer press, release, cancel, enter and leave, and every focus change, with the elements
 * whose state some style reads (captureScope.ts) and their sizes as last measured. A stamp holds
 * through interaction outside its host. Inside it, the tiles those elements' subtrees reach are
 * measured again, unless their size changed or the state is read across siblings (`wide`). */
type Interaction = {
  elements: readonly Element[]
  extents: readonly (MirrorExtent | undefined)[]
  wide: boolean
}
const interactionLog: Interaction[] = []
/** Interactions recorded before the log's first entry (dropped from the front). */
let interactionsDropped = 0
const INTERACTION_LOG = 256
let interactionsWatched = false
function watchInteractions() {
  if (interactionsWatched || typeof document === 'undefined') return
  interactionsWatched = true
  const record = (event: Event) => {
    const { elements, wide } = interactionStateElements(event.type, event.target)
    interactionLog.push({ elements, extents: elements.map(recordedExtent), wide })
    if (interactionLog.length > INTERACTION_LOG) {
      interactionLog.shift()
      interactionsDropped++
    }
  }
  const events = ['pointerdown', 'pointerup', 'pointercancel', 'pointerover', 'pointerout']
  for (const type of [...events, 'focusin', 'focusout'])
    document.addEventListener(type, record, { capture: true, passive: true })
}

/** An element's box and reach at its last scan in the stamped host that holds it. */
function recordedExtent(element: Element) {
  for (const host of stamps.keys())
    if (host !== element && host.contains(element)) return mirrorExtentOf(host, element)
  return undefined
}

function stampInputs(host: HTMLElement, scrollDependent: boolean) {
  watchInteractions()
  const rect = host.getBoundingClientRect()
  return JSON.stringify([
    rect.width,
    rect.height,
    host.scrollHeight,
    scrollDependent ? host.scrollTop : null,
    // A capture holds the host's width only: a horizontal scroll shows other content.
    host.scrollLeft,
    ...documentInputs(host),
  ])
}

/** Stamp `host` as it is now: the tiles measured now stay current while the stamp holds.
 * `followsScroll`: the capture holds something that moves with the scroll (scrollportBackground
 * in productionPlanes.ts), so the scroll offset is part of the stamp. */
export function stampCapture(host: HTMLElement, followsScroll = false): CaptureStamp {
  for (const [other, stamp] of stamps)
    if (other === host || !other.isConnected) {
      stamp.watch?.disconnect()
      stamps.delete(other)
    }
  if (typeof MutationObserver === 'undefined')
    return {
      host,
      inputs: '',
      revision: NaN,
      interactions: NaN,
      followsScroll: false,
      rules: NaN,
      ancestors: [],
      changed: 'untracked',
    }
  const { revision } = mirrorRevision(host)
  const ancestors = ancestorsOf(host)
  const scrollDependent = followsScroll || scrollDependentContent(host)
  const stamp: CaptureStamp = {
    host,
    inputs: stampInputs(host, scrollDependent),
    followsScroll: scrollDependent,
    rules: styleRulesGeneration(),
    revision,
    interactions: interactionsDropped + interactionLog.length,
    ancestors,
    changed: false,
  }
  const watch = new MutationObserver(records => {
    stamp.changed ||= ancestorChanged(records)
  })
  for (const node of ancestors) watch.observe(node, { attributes: true, attributeOldValue: true })
  stamp.watch = watch
  stamps.set(host, stamp)
  return stamp
}

/** Whether nothing a measurement of the stamped host reads has changed since the stamp, not even
 * inside one element's subtree. */
export function stampHolds(stamp: CaptureStamp) {
  const state = stampState(stamp)
  return state.holds && !state.damaged.length
}

/** Whether a stamp holds, and which elements' subtrees changed under it (their own size kept,
 * their change restyling nothing outside them: captureScope.ts). Their tiles must be measured
 * again; the others are current. `ended` says what ended a stamp that no longer holds. */
export type StampState =
  { holds: true; damaged: readonly DamagedElement[] } | { holds: false; ended: string }

/** An element whose subtree changed under a stamp, with its box and reach before the change, and
 * what changed (for traces). */
export type DamagedElement = { element: Element; extent: MirrorExtent; cause: string }

export function stampState(stamp: CaptureStamp): StampState {
  const ended = (reason: string): StampState => ({ holds: false, ended: reason })
  const { host, watch } = stamp
  if (!watch) return ended('untracked')
  if (stamps.get(host) !== stamp || !host.isConnected) return ended('replaced')
  stamp.changed ||= ancestorChanged(watch.takeRecords())
  if (stamp.changed) return ended(`ancestor ${stamp.changed}`)
  const { revision, animating } = mirrorRevision(host)
  if (animating) return ended('animating')
  if (styleRulesGeneration() !== stamp.rules) return ended('style rules changed')
  const inputs = changedInput(stamp)
  if (inputs) return ended(inputs)
  const damaged = new Map<Element, { extent?: MirrorExtent; cause: string }>()
  if (revision !== stamp.revision) {
    const changes = mirrorChangesSince(host, stamp.revision)
    if (!changes) return ended('mutation (too many to bound)')
    for (const change of changes) {
      const { element, kind, attribute } = change
      const local =
        element !== host &&
        (kind === 'scroll' ||
          (kind === 'attribute' && !!attribute && attributeStaysInSubtree(attribute)))
      if (!local) return ended(`mutation ${kind}${attribute ? ' ' + attribute : ''}`)
      // Its box and reach before its first change since the stamp.
      if (!damaged.has(element))
        damaged.set(element, { extent: change.extent, cause: attribute ?? kind })
    }
  }
  const first = stamp.interactions - interactionsDropped
  if (first < 0) return ended('interaction (too many to bound)')
  for (const interaction of interactionLog.slice(first)) {
    // Some rule reads a state across elements, or the rules cannot be read: any state can
    // restyle anything.
    if (interaction.wide) return ended('interaction (state read across elements)')
    for (const [index, element] of interaction.elements.entries()) {
      // A state of the host or of an element above it can restyle every row.
      if (element === host || element.contains(host)) return ended('interaction above its rows')
      if (!host.contains(element)) continue
      if (!damaged.has(element))
        damaged.set(element, { extent: interaction.extents[index], cause: 'interaction' })
    }
  }
  const known: DamagedElement[] = []
  for (const [element, { extent, cause }] of damaged) {
    if (!element.isConnected || !host.contains(element)) return ended('damaged element removed')
    // Never measured, or measured at another size: what is around it may have moved.
    if (!extent) return ended('damaged element not measured')
    const box = element.getBoundingClientRect()
    const resized =
      Math.abs(box.width - extent.width) > 1 / 64 || Math.abs(box.height - extent.height) > 1 / 64
    if (resized) return ended('damaged element resized')
    known.push({ element, extent, cause })
  }
  return { holds: true, damaged: known }
}

/** A new stamp of a held stamp's host, taken now, that follows the scroll if the held one did.
 * Taken before the damaged tiles are measured, so that a change made while they are measured
 * is seen by the next capture. */
export function restampCapture(stamp: CaptureStamp) {
  return stampCapture(stamp.host, stamp.followsScroll)
}

/** The content tiles a damaged element's subtree can reach in `host`, where its box was when it
 * was last measured and where it is now (a transform or offset can move it), each with its
 * recorded reach and the raster's paint margin: their fingerprints may hold its nodes. */
export function damagedTiles(
  host: HTMLElement,
  damaged: Pick<DamagedElement, 'element' | 'extent'>,
  resolution: number,
) {
  const { extent } = damaged
  const box = damaged.element.getBoundingClientRect()
  const now = box.top - host.getBoundingClientRect().top + host.scrollTop
  const tile = tilePoints(resolution)
  const tiles = new Set<number>()
  for (const top of [extent.top, now]) {
    const from = top - extent.above - PAINT_OVERFLOW
    const to = top + extent.height + extent.below + PAINT_OVERFLOW
    for (let index = Math.floor(from / tile); index * tile <= to; index++) tiles.add(index)
  }
  return [...tiles].sort((a, b) => a - b)
}

/** The rows a damaged element's nodes can lie in, where it was and where it is now (points). */
export function damagedRows(
  host: HTMLElement,
  damaged: Pick<DamagedElement, 'element' | 'extent'>,
) {
  const { extent } = damaged
  const now =
    damaged.element.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop
  return [extent.top, now].map(
    top => [top - extent.above, top + extent.height + extent.below] as const,
  )
}

/** What ended a stamp (for traces), or undefined while it holds (damage inside it included). */
export function stampChange(stamp: CaptureStamp) {
  const state = stampState(stamp)
  return state.holds ? undefined : state.ended
}

/** The stamp input that changed (for traces), or undefined. */
function changedInput(stamp: CaptureStamp) {
  const { host } = stamp
  const ancestors = ancestorsOf(host)
  if (
    ancestors.length !== stamp.ancestors.length ||
    ancestors.some((node, index) => node !== stamp.ancestors[index])
  )
    return 'ancestors'
  const inputs = stampInputs(host, stamp.followsScroll)
  if (inputs === stamp.inputs) return undefined
  const before = JSON.parse(stamp.inputs) as unknown[]
  const after = JSON.parse(inputs) as unknown[]
  const changed = after.findIndex(
    (value, index) => JSON.stringify(value) !== JSON.stringify(before[index]),
  )
  return `input ${STAMP_INPUTS[changed] ?? changed}`
}

/** The names of `stampInputs`, in order, for traces. */
const STAMP_INPUTS = ['width', 'height', 'content height', 'scroll', 'scroll left']

/** Tests: forget every stamp. */
export function forgetCaptureStamps() {
  for (const stamp of stamps.values()) stamp.watch?.disconnect()
  stamps.clear()
}

// ---------------------------------------------------------------------------------------------
// Content that follows the plane's scroll

let stickyRules: { sheets: number; selector: string | undefined } | undefined

/** Selectors of every style rule that positions content sticky or fixed, or undefined when a
 * stylesheet cannot be read (then any content may). Read again when the stylesheets change. */
function stickySelector() {
  const sheets = document.styleSheets.length
  if (stickyRules?.sheets === sheets) return stickyRules.selector
  const selectors = new Set<string>(['[style*="sticky"]', '[style*="fixed"]'])
  let readable = true
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        const position = rule.style.getPropertyValue('position')
        if (position === 'sticky' || position === 'fixed') {
          // A nested rule's selector is relative to its parent's: its parent stands in for it.
          if (rule.selectorText.includes('&')) readable = false
          else selectors.add(rule.selectorText)
        }
      }
      const nested = (rule as Partial<CSSGroupingRule>).cssRules
      if (nested) visit(nested)
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      visit(sheet.cssRules)
    } catch {
      readable = false
    }
  }
  const selector = readable ? [...selectors].join(',') : undefined
  stickyRules = { sheets, selector }
  return selector
}

const UNCAPTURED =
  '[data-satin-search], [data-satin-search-toolbar], [aria-hidden="true"], [data-satin-liquid], [data-satin-covered="true"]'

/** Whether `host` holds painted content whose position follows its vertical scroll: vertically
 * sticky or fixed elements (a plain list's section headers). A zero-size marker with nothing in
 * it paints nothing the capture holds. */
export function scrollDependentContent(host: HTMLElement) {
  const selector = stickySelector()
  if (selector === undefined) return true
  let candidates: NodeListOf<Element>
  try {
    candidates = host.querySelectorAll(selector)
  } catch {
    return true
  }
  for (const element of candidates) {
    const style = getComputedStyle(element)
    const inset = (value: string) => value !== '' && value !== 'auto'
    const vertical =
      style.position === 'fixed' ||
      (style.position === 'sticky' && (inset(style.top) || inset(style.bottom)))
    if (!vertical) continue
    // Content the capture leaves out (measureMirrorLayout): the search drawer and hidden content.
    if (element.closest(UNCAPTURED)) continue
    const box = element.getBoundingClientRect()
    if ((box.width === 0 || box.height === 0) && element.childElementCount === 0) continue
    return true
  }
  return false
}
