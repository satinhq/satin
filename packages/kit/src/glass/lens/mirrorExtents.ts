import { changesMirrorSource } from './mirrorInvalidation.ts'
import { GLASS_SOURCE_DAMAGE_EVENT } from '../sourceDamage.ts'
import { paintRulesEpoch } from './mirrorPaint.ts'

/** Bounded mirror scans.
 *
 * A windowed capture (a long list) keeps only elements whose own box reaches its window, but a
 * whole-tree scan still read one rectangle per element: on a 1,200-message thread (~22,000
 * elements) that read was half of the main thread while a reply streamed. A subtree can be skipped
 * when no element in it reaches the window. Whether that holds is known from the last scan: each
 * element records how far its subtree's boxes reach beyond its own box ("extent", relative to the
 * element, so it survives the element moving). A later scan reads the element's box once and
 * skips the subtree when box plus extent misses the window.
 *
 * Skipping is a superset filter: every visited element is still judged by its own box exactly as
 * before, so a bounded scan returns the same nodes as a whole-tree scan whenever the recorded
 * extents are current. They are dropped when they may not be:
 * - a DOM change inside the subtree (children, text, attributes) drops the extents of its target
 *   and every ancestor;
 * - an attribute change can restyle descendants (selectors, inheritance), so it also drops every
 *   extent recorded inside its target before the change (a generation stamp);
 * - a nested scroller's scroll, an image load, and a running animation or transition do the same
 *   for their element;
 * - an element whose own size changed, or a host whose width changed, is measured again;
 * - an appearance or text size change clears them all;
 * - a subtree holding a fixed or sticky element is never skipped, and an element's reach includes
 *   what its own positioned pseudo-elements paint beyond its box.
 *
 * Layout that moves without any of these (`:hover` styles) is not tracked;
 * MIRROR_EXTENT_SLACK keeps small movements in the window. The audit hook
 * (`globalThis.__SATIN_MIRROR_AUDIT__`) compares every bounded scan with a whole-tree scan. */

/** Extra reach (points) a recorded extent is given before its subtree is skipped. */
export const MIRROR_EXTENT_SLACK = 32

type Extent = {
  /** How far the subtree's boxes reach above the element's own top (points, >= 0). */
  above: number
  /** How far they reach below its own bottom (points, >= 0). */
  below: number
  width: number
  height: number
  /** Where its box's top was at that scan, in the host's content (points from its first row). */
  top: number
  generation: number
  /** The subtree holds a fixed or sticky element: its reach moves with scrolling, so it is never
   * skipped by a scan that reads paint. */
  independent: boolean
  /** Recorded by a scan that read paint (pseudo-element reach and positioning). */
  painted: boolean
}

/** What a scan learns about an element beyond its box: how far its own painted pseudo-elements
 * reach above and below it, and whether it is positioned independently of its parent's flow
 * (fixed or sticky). */
export type MirrorPaint = { above: number; below: number; independent: boolean }

/** Framework flags no style reads (the presentation hold, its glass receipts and its motion flag):
 * a whole measurement survives them (mirrorReuse.ts). `data-satin-source-ready` is a navigation
 * readiness flag (NavigatorHost.tsx). */
const UNSTYLED_FLAGS = new Set([
  'data-satin-glass-hold',
  'data-satin-glass-source',
  'data-satin-glass-show',
  'data-satin-glass-presented',
  'data-satin-glass-presented-show',
  'data-satin-presentation-moving',
  'data-satin-source-ready',
  'inert',
])
/** Framework flags whose rules style only the element itself, never its descendants (the scroll
 * indicator flag hides the element's own scrollbar). A change drops the element's own extent but
 * keeps those recorded inside it: a descendant whose box it did change (a scrollbar gutter) is
 * measured again because its size no longer matches its record. */
const SELF_STYLED_FLAGS = new Set(['data-satin-scroll-indicator-owned'])
/** Attribute records of a batch whose attribute ends the batch with the value it had before it: a
 * value written again, or React's radio-group detach on every controlled input update (`name` set
 * to '' and back). */
export function rewrittenAttributes(records: readonly MutationRecord[]) {
  const before = new Map<Node, Map<string, string | null>>()
  for (const record of records) {
    if (record.type !== 'attributes') continue
    const values = before.get(record.target) ?? new Map<string, string | null>()
    before.set(record.target, values)
    if (!values.has(record.attributeName!)) values.set(record.attributeName!, record.oldValue)
  }
  return new Set(
    records.filter(
      record =>
        record.type === 'attributes' &&
        before.get(record.target)!.get(record.attributeName!) ===
          (record.target as Element).getAttribute(record.attributeName!),
    ),
  )
}
export const isUnstyledFlag = (record: Pick<MutationRecord, 'type' | 'attributeName'>) =>
  record.type === 'attributes' && UNSTYLED_FLAGS.has(record.attributeName ?? '')

/** The terminal inset is non-inherited and owned by ScrollSurface. It can resize
 * the scroller, but cannot restyle each message. The walk still checks each cached
 * subtree's width and height before reusing its relative extent. Other style
 * changes retain the conservative descendant invalidation. */
function terminalInsetChanged(record: MutationRecord, target: Element) {
  if (
    record.type !== 'attributes' ||
    record.attributeName !== 'style' ||
    !target.hasAttribute('data-satin-scroll') ||
    record.oldValue === null
  )
    return false
  const before = document.createElement('div').style
  const after = document.createElement('div').style
  before.cssText = record.oldValue
  after.cssText = target.getAttribute('style') ?? ''
  before.removeProperty('--satin-scroll-inset-bottom')
  after.removeProperty('--satin-scroll-inset-bottom')
  return before.cssText === after.cssText
}

/** One change counted in a tracker's revision (mirrorRevision), for a capture that can bound what
 * the change touches (captureTiles.ts) instead of measuring everything again. */
export type MirrorChange = {
  revision: number
  /** The element that changed (the host for a change of its whole subtree). */
  element: Element
  kind: 'attribute' | 'children' | 'text' | 'scroll' | 'load' | 'damage' | 'animation' | 'width'
  /** The attribute that changed (kind `attribute`). */
  attribute?: string
  /** The element's box and its subtree's reach when it was last scanned, if no change since had
   * dropped them: what it had before this change. */
  extent?: MirrorExtent
}

/** An element's border-box size and how far its subtree's boxes reach above and below it. */
export type MirrorExtent = {
  width: number
  height: number
  above: number
  below: number
  /** The box's top in the host's content (points), when it was scanned. */
  top: number
}

/** Changes a tracker keeps for `mirrorChangesSince`; an older revision reads as unknown. */
const CHANGE_LOG = 256

class ExtentTracker {
  readonly extents = new WeakMap<Element, Extent>()
  readonly stamps = new WeakMap<Element, number>()
  generation = 0
  /** Counts every change the subtree's mirror could show (mirrorRevision). */
  revision = 0
  /** An animation or transition inside the host ran at the last sync. */
  animating = false
  /** Diagnostics (the mirror audit): the last change counted. */
  lastChange = ''
  /** The newest changes counted in `revision`, oldest first (at most CHANGE_LOG). */
  readonly changes: MirrorChange[] = []
  private log(element: Element, kind: MirrorChange['kind'], attribute?: string) {
    const known = this.extents.get(element)
    this.changes.push({
      revision: this.revision,
      element,
      kind,
      ...(attribute ? { attribute } : {}),
      ...(known ? { extent: extentOf(known) } : {}),
    })
    if (this.changes.length > CHANGE_LOG) this.changes.shift()
  }
  hostWidth = -1
  private readonly observer: MutationObserver
  /** The host's ancestors' own attributes: a class, style or data attribute set outside the host
   * can move what is inside it (a transform from an ancestor's class) without any mutation in it. */
  private readonly ancestors: MutationObserver
  private readonly host: HTMLElement
  constructor(host: HTMLElement) {
    this.host = host
    this.observer = new MutationObserver(records => this.apply(records))
    // Held by every ancestor (the document's root among them): the callback must not keep a
    // removed host's tracker alive.
    const self = new WeakRef(this)
    this.ancestors = new MutationObserver((records, observer) => {
      const tracker = self.deref()
      if (tracker) tracker.applyAncestors(records)
      else observer.disconnect()
    })
    this.watchAncestors()
    this.observer.observe(host, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeOldValue: true,
    })
    const touched = (event: Event) => {
      if (!(event.target instanceof Element)) return
      if (diagnosing()) this.lastChange = `${event.type} on ${describe(event.target)}`
      const kind = event.type === 'scroll' ? 'scroll' : event.type === 'load' ? 'load' : 'damage'
      if (event.target !== host) this.drop(event.target, true, true, kind)
      // The host's own scroll offset is part of a reused measurement's inputs (mirrorReuse.ts).
      else if (event.type !== 'scroll') {
        this.revision++
        this.log(host, kind)
      }
    }
    host.addEventListener('scroll', touched, { capture: true, passive: true })
    host.addEventListener('load', touched, true)
    // Broken images can reflow adjacent text without changing src or the host's size.
    host.addEventListener('error', touched, true)
    host.addEventListener(GLASS_SOURCE_DAMAGE_EVENT, touched, true)
  }
  /** Drop the extents of `element` and its ancestors up to the host; `stamp` also drops every
   * extent recorded inside `element` until now. */
  drop(
    element: Element,
    stamp: boolean,
    revise = true,
    kind: MirrorChange['kind'] = 'children',
    attribute?: string,
  ) {
    if (revise) {
      this.revision++
      this.log(element, kind, attribute)
    }
    if (stamp) this.stamps.set(element, ++this.generation)
    for (let node: Element | null = element; node; node = node.parentElement) {
      this.extents.delete(node)
      if (node === this.host) break
    }
  }
  private apply(records: readonly MutationRecord[]) {
    const rewritten = rewrittenAttributes(records)
    for (const record of records) {
      if (!changesMirrorSource(record)) continue
      // Reuse already treats these records as unchanged source. Preserve the
      // matching subtree extents too: stamping an unchanged ancestor turns the
      // next composer update into a full transcript walk.
      if (isUnstyledFlag(record) || rewritten.has(record)) continue
      const target = record.target instanceof Element ? record.target : record.target.parentElement
      if (!target) continue
      const kind =
        record.type === 'attributes'
          ? 'attribute'
          : record.type === 'characterData'
            ? 'text'
            : 'children'
      this.drop(
        target,
        record.type === 'attributes' &&
          !terminalInsetChanged(record, target) &&
          !SELF_STYLED_FLAGS.has(record.attributeName ?? ''),
        true,
        kind,
        record.attributeName ?? undefined,
      )
      if (diagnosing())
        this.lastChange =
          `${record.type}:${record.attributeName ?? ''} on ${describe(target)} ${record.oldValue ?? ''} -> ${record.attributeName ? (target.getAttribute(record.attributeName) ?? '') : ''}`.slice(
            0,
            200,
          )
    }
  }
  /** The appearance and text size the extents were recorded at. */
  environment = ''
  private parent: Element | null = null
  private watchAncestors() {
    this.ancestors.disconnect()
    this.parent = this.host.parentElement
    for (let node = this.parent; node; node = node.parentElement)
      this.ancestors.observe(node, { attributes: true, attributeOldValue: true })
  }
  /** Drops every recorded extent (the next scan of each subtree reads it again), without counting a
   * change of the host's own mirror. */
  private forget(reason: string) {
    this.stamps.set(this.host, ++this.generation)
    this.extents.delete(this.host)
    if (diagnosing()) this.lastChange = `ancestor ${reason}`
  }
  private applyAncestors(records: readonly MutationRecord[]) {
    const change = ancestorChanged(records.filter(restylesInside))
    if (change) this.forget(change)
  }
  /** Bring the extents up to date before a scan. */
  sync(width: number) {
    this.apply(this.observer.takeRecords())
    this.applyAncestors(this.ancestors.takeRecords())
    if (this.host.parentElement !== this.parent) {
      this.watchAncestors()
      this.forget('moved')
    }
    // An appearance or Dynamic Type change restyles everything outside this host's subtree, where
    // no mutation is recorded (a route can be off screen when it happens).
    const environment = mirrorEnvironment()
    if (width !== this.hostWidth || environment !== this.environment) {
      this.hostWidth = width
      this.environment = environment
      this.clear()
    }
    this.animating = false
    if (typeof document.getAnimations !== 'function') return
    for (const animation of document.getAnimations()) {
      const target = (animation.effect as KeyframeEffect | null)?.target
      if (
        target &&
        target !== this.host &&
        !(target instanceof Element && target.hasAttribute('data-satin-scroll-indicator-thumb')) &&
        this.host.contains(target)
      ) {
        this.drop(target, true, true, 'animation')
        this.animating = true
        if (diagnosing()) this.lastChange = `animation on ${describe(target)}`
      }
    }
  }
  clear() {
    this.revision++
    this.log(this.host, 'width')
    this.stamps.set(this.host, ++this.generation)
    this.extents.delete(this.host)
  }
}

/** The document's appearance, the root's resolved text size (Dynamic Type), its style rules and
 * the viewport's size (a rotation or resize can flip a media query inside the host). */
function mirrorEnvironment() {
  const root = document.querySelector('[data-satin-root]')
  return `${document.documentElement.dataset.satinAppearance ?? ''}|${root ? getComputedStyle(root).fontSize : ''}|${paintRulesEpoch()}|${innerWidth}x${innerHeight}`
}

/** Style properties that move or fade a subtree as one, without changing any box inside it. */
const MOTION = ['transform', 'translate', 'opacity', 'will-change']
let scratch: HTMLElement | undefined
function withoutMotion(style: string | null, also: readonly string[] = []) {
  scratch ??= document.createElement('div')
  // Parse through CSSOM: setAttribute would violate hash-only style-src even
  // on this detached scratch element.
  scratch.style.cssText = style ?? ''
  for (const property of [...MOTION, ...also]) scratch.style.removeProperty(property)
  return scratch.style.cssText
}
/** What changed on an ancestor in this batch of records, if anything a descendant could show. */
export function ancestorChanged(records: readonly MutationRecord[]): string | false {
  const rewritten = rewrittenAttributes(records)
  for (const record of records) {
    const change = !rewritten.has(record) && ancestorRecordChanged(record)
    if (change) return change
  }
  return false
}
function ancestorRecordChanged(record: MutationRecord): string | false {
  if (isUnstyledFlag(record)) return false
  const target = record.target as Element
  const now = target.getAttribute(record.attributeName!)
  if (record.attributeName === 'style' && withoutMotion(record.oldValue) === withoutMotion(now))
    return false
  return `${target.tagName.toLowerCase()}[${record.attributeName}] ${record.oldValue ?? ''} -> ${now ?? ''}`.slice(
    0,
    160,
  )
}

const diagnosing = () => '__SATIN_MIRROR_AUDIT__' in globalThis
const describe = (element: Element) =>
  `${element.tagName.toLowerCase()}${element.className && typeof element.className === 'string' ? `.${element.className.trim().split(/\s+/).join('.')}` : ''}`.slice(
    0,
    80,
  )

/** Bounded scans need DOM change records (a browser document). */
export const canTrackMirrorExtents = () => typeof MutationObserver !== 'undefined'

const trackers = new WeakMap<HTMLElement, ExtentTracker>()
const trackerFor = (host: HTMLElement) => {
  let tracker = trackers.get(host)
  if (!tracker) {
    tracker = new ExtentTracker(host)
    trackers.set(host, tracker)
  }
  return tracker
}

/** A counter of every change `host`'s mirror could show since the last call: DOM changes in its
 * subtree (unstyled framework flags aside), a nested scroll, an image load, source damage, a running
 * animation or transition inside it, a new host width. Equal counters mean no such change; a
 * reading taken while something inside animates can be outdated as soon as it ends. */
export function mirrorRevision(host: HTMLElement) {
  const tracker = trackerFor(host)
  tracker.sync(host.getBoundingClientRect().width)
  return {
    revision: tracker.revision,
    animating: tracker.animating,
    lastChange: tracker.lastChange,
  }
}

/** The changes counted in `host`'s revision after `revision`, oldest first, or undefined when
 * some of them are no longer kept. */
export function mirrorChangesSince(host: HTMLElement, revision: number) {
  const tracker = trackerFor(host)
  tracker.sync(host.getBoundingClientRect().width)
  if (tracker.revision === revision) return []
  const changes = tracker.changes.filter(change => change.revision > revision)
  // Every revision after `revision` must still be in the log.
  return changes[0]?.revision === revision + 1 ? changes : undefined
}

/** How far `element`'s subtree reaches beyond its own box (points), as of its last scan in
 * `host`, if no change since has dropped it. */
export function mirrorExtentOf(host: HTMLElement, element: Element): MirrorExtent | undefined {
  const extent = trackers.get(host)?.extents.get(element)
  return extent && extentOf(extent)
}

const extentOf = ({ width, height, above, below, top }: Extent): MirrorExtent => ({
  width,
  height,
  above,
  below,
  top,
})

type Open = {
  element: Element
  top: number
  bottom: number
  independent: boolean
  /** Largest generation stamp on this element or any ancestor below the host. */
  stamp: number
  rect: DOMRect
}

/** Visit `host` and its descendants in document order, reading each visited element's box once.
 * `visit` returns whether the element's own box reaches the window. A subtree whose recorded
 * extent misses `[top, bottom]` (viewport points, the window's paint margin included) is skipped
 * when `bounded`; otherwise every element is visited, and the extents are recorded either way. */
export function scanMirrorTree(
  host: HTMLElement,
  window: { top: number; bottom: number },
  bounded: boolean,
  visit: (element: HTMLElement, rect: DOMRect, paint?: MirrorPaint) => void,
  /** Each visited element's paint beyond its box (recorded with its extent). */
  paintOf?: (element: HTMLElement, rect: DOMRect) => MirrorPaint,
  /** Whether a subtree may be skipped on its extent at all (checked before skipping it). */
  skippable?: (element: Element) => boolean,
) {
  const tracker = trackerFor(host)
  const hostRect = host.getBoundingClientRect()
  /** Where the host's content starts in the viewport (its rows' positions do not depend on the
   * scroll offset in content coordinates). */
  const contentTop = hostRect.top - host.scrollTop
  tracker.sync(hostRect.width)
  const open: Open[] = []
  const close = (entry: Open) => {
    const { element, rect } = entry
    if (rect.width && rect.height)
      tracker.extents.set(element, {
        above: rect.top - entry.top,
        below: entry.bottom - rect.bottom,
        width: rect.width,
        height: rect.height,
        top: rect.top - contentTop,
        generation: tracker.generation,
        independent: entry.independent,
        painted: !!paintOf,
      })
    const parent = open.at(-1)
    if (parent) {
      parent.top = Math.min(parent.top, entry.top)
      parent.bottom = Math.max(parent.bottom, entry.bottom)
      parent.independent ||= entry.independent
    }
  }
  // An element's reach: its box and what its own pseudo-elements paint beyond it, even when the
  // box itself is empty.
  const reach = (rect: DOMRect, paint?: MirrorPaint) => {
    const box =
      rect.width && rect.height
        ? { top: rect.top, bottom: rect.bottom }
        : { top: Infinity, bottom: -Infinity }
    return paint && (paint.above || paint.below)
      ? {
          top: Math.min(box.top, rect.top - paint.above),
          bottom: Math.max(box.bottom, rect.bottom + paint.below),
        }
      : box
  }
  const walk = (element: Element, rect: DOMRect) => {
    const stamp = Math.max(open.at(-1)?.stamp ?? 0, tracker.stamps.get(element) ?? 0)
    const paint = element === host ? undefined : paintOf?.(element as HTMLElement, rect)
    visit(element as HTMLElement, rect, paint)
    const own = reach(rect, paint)
    open.push({ element, rect, stamp, independent: paint?.independent ?? false, ...own })
  }
  walk(host, hostRect)
  for (let next: Element | null = host.firstElementChild; open.length;) {
    if (!next) {
      const done = open.pop()!
      close(done)
      next = open.length ? done.element.nextElementSibling : null
      continue
    }
    const rect = next.getBoundingClientRect()
    const known = bounded ? tracker.extents.get(next) : undefined
    const parentStamp = open.at(-1)!.stamp
    if (
      known &&
      rect.width === known.width &&
      rect.height === known.height &&
      known.generation >= Math.max(parentStamp, tracker.stamps.get(next) ?? 0) &&
      (!paintOf || (known.painted && !known.independent)) &&
      (rect.bottom + known.below + MIRROR_EXTENT_SLACK < window.top ||
        rect.top - known.above - MIRROR_EXTENT_SLACK > window.bottom) &&
      (!skippable || skippable(next))
    ) {
      known.top = rect.top - contentTop
      const parent = open.at(-1)!
      parent.top = Math.min(parent.top, rect.top - known.above)
      parent.bottom = Math.max(parent.bottom, rect.bottom + known.below)
      next = next.nextElementSibling
      continue
    }
    walk(next, rect)
    next = next.firstElementChild ?? (close(open.pop()!), next.nextElementSibling)
  }
}

/** Framework flags set on a host's ancestors during navigation transitions. Their rules (styles.css,
 * held by mirrorExtents.styles.test.ts) set only will-change, pointer-events, visibility or a
 * transform of a whole layer, show the flagged element's own scroll indicator track, or (while a
 * menu is shown) show the unpainted, out-of-flow touch catchers over embedded web views: nothing
 * inside a host moves against the host. */
export const ANCESTOR_TRANSITION_FLAGS = [
  'data-satin-automatic-push',
  'data-satin-covered',
  'data-satin-interaction-blocked',
  'data-satin-menu-shown',
  'data-satin-motion-prepared',
  'data-satin-push-playing',
  'data-satin-render-suspended',
  'data-satin-scroll-indicator-owner',
  'data-satin-transition',
  'data-satin-transition-active',
]
/** Style properties the framework writes on ancestors during transitions that move no box: paint,
 * and custom properties the kit uses only for paint or touch handling (held by the same test). */
export const ANCESTOR_PAINT_PROPERTIES = [
  'background-color',
  'box-shadow',
  '--satin-status-band',
  '--satin-row-compositor-touch-action',
]
const transitionFlags = new Set(ANCESTOR_TRANSITION_FLAGS)

/** An ancestor attribute change that can move something inside the host against it: its class,
 * style (beyond motion and paint) or a data attribute other than a transition flag. */
function restylesInside(record: MutationRecord) {
  const name = record.attributeName ?? ''
  if (name === 'style')
    return (
      withoutMotion(record.oldValue, ANCESTOR_PAINT_PROPERTIES) !==
      withoutMotion((record.target as Element).getAttribute('style'), ANCESTOR_PAINT_PROPERTIES)
    )
  return name === 'class' || (name.startsWith('data-') && !transitionFlags.has(name))
}
