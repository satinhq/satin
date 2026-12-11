import { registerCompactTabBar, tabBottomChrome } from '../../tabs/compactBar.ts'
import { ownPhysicalContact, PRESS_CONTACT_CLICK_WINDOW_MS } from '../../press/contactReceipt.ts'
import { beginMotionProbe, recordMotionEventCost } from '../../motionProbe.ts'
import { tabMinimizeInkFrame } from '../lens/tabMinimizeInk.ts'
import { TabCompactGesture } from '../lens/tabCompactGesture.ts'
import {
  restoreSample,
  restoreDuration,
  restoreDelay,
  retargetRestore,
  interruptedRestoreSample,
  INTERRUPTED_RESTORE_DURATION,
  type RestorePath,
  type TabMorphFrame,
} from '../lens/tabRestoreMotion.ts'
import {
  measuredMinimizeProgress,
  minimizedCircle,
  minimizePlacement,
  TAB_MINIMIZE_DURATION,
} from '../lens/tabMinimizeMotion.ts'
import {
  searchCircleCentre,
  searchMemberProgress,
  searchMemberShape,
  SEARCH_SPLIT_DELAY_MS,
  type SearchMemberGeometry,
} from '../lens/tabSearchMember.ts'
import { glassBlendRadius } from '../fieldGeometry.ts'
import type { CapsuleShape, RuntimeOptions, SurfaceRenderSpec } from '../renderSpecs.ts'
import { AccessoryMorph, accessoryMorphReadout } from './accessoryMorph.ts'
import { composePressGlowTint } from '@satinhq/glass/internal'
import {
  simplifySampledTracks,
  timelineOffset,
  timelineStart,
  type TrackReader,
} from '../../motion/animate.ts'

/** Canvas-vs-DOM presentation lag budget for tab glyphs (macOS WKWebView 12o minrec showed
 * glyphs up to ~50 pt outside a growing capsule; a 1–2 frame track lead did not remove it). */
const GLYPH_LAG_MS = 50
/** Half the visible glyph (icon or label) width, and the edge fade, in points. */
const GLYPH_HALF_WIDTH = 26
const GLYPH_EDGE_RAMP = 10
/** Portrait items stand their glyph above the label: CSS lifts each item 1.25 pt (0.5 pt with
 * custom icons), and the glyph drops 7 pt to the minimized circle's centre. Landscape items put
 * the glyph beside the label, already on the row's centre line. */
const PORTRAIT_GLYPH_DROP = 7
/** Where the tab ink rests vertically before a minimize moves it (CSS `translateY`, pt). */
export function glyphBaseline(rowLayout: boolean, customIcons: boolean, measuredPhone = false) {
  return rowLayout ? 0 : measuredPhone ? -1.5 : customIcons ? -0.5 : -1.25
}
/** The bar and its Search member are one glass field. At this spacing they join below a
 * 6 pt gap: native shows one shared seam frame as they part (owner's iPhone recording, Apple
 * Music) and joins the circle into the growing bar from about a 6 pt gap. */
const SEARCH_MEMBER_BLEND_RADIUS = glassBlendRadius(12)

/** A settled transaction's pose is sampled this long after its end (every spring at rest). */
const SETTLED_AFTER_MS = 10_000
/** One sample of the transaction: the bar's channels plus the Search member's own spring. */
type MinimizeFrame = TabMorphFrame & { search: number }
/** The same measured curves as the incumbent composite, transferred once to the worker. */
export class WorkerMinimize {
  private animations: Animation[] = []
  private refreshInkGeometry?: () => void
  private stopProbe?: () => void
  private button = document.createElement('button')
  private sample = (_at: number): MinimizeFrame => ({
    progress: 0,
    heightProgress: 0,
    fade: 0,
    search: 0,
  })
  private run?: { start: number; duration: number; direction: string }
  get active() {
    return !!this.run && performance.now() < this.run.start + this.run.duration
  }
  get inkTransformed() {
    const frame = this.sample(performance.now())
    return this.active || !atRest(frame)
  }
  private gesture: TabCompactGesture
  private retargetTrack?: (track: {
    at: number
    duration: number
    specs: SurfaceRenderSpec[]
  }) => void
  private options: RuntimeOptions
  /** The bottom accessory moves between its rows on this transaction's clock. */
  private accessory: AccessoryMorph
  private unregisterCompactBar?: () => void
  private compactBaseSpec?: SurfaceRenderSpec
  private compactPressed: 'leading' | 'trailing' | null = null
  private unbindCompactSearch?: () => void
  constructor(
    options: RuntimeOptions,
    restore: (path: RestorePath) => void,
    drag: { begin(x: number): void; move(x: number): void; end(cancelled: boolean): void },
    retargetTrack?: (track: { at: number; duration: number; specs: SurfaceRenderSpec[] }) => void,
  ) {
    this.options = options
    this.retargetTrack = retargetTrack
    this.accessory = new AccessoryMorph(options.elements.chrome.dock)
    const chrome = tabBottomChrome(options.elements.chrome.dock)
    if (chrome) {
      this.unregisterCompactBar = registerCompactTabBar(chrome, () => restore('tap'))
      const onSearchDown = (e: PointerEvent) => {
        if (!e.isPrimary || e.button !== 0 || this.button.hidden) return
        const target = (e.target as Element | null)?.closest('[data-satin-tab-compact-search]')
        if (!target) return
        this.setCompactPress('trailing')
      }
      const onSearchEnd = () => {
        if (this.compactPressed === 'trailing') this.setCompactPress(null)
      }
      chrome.addEventListener('pointerdown', onSearchDown, { capture: true, passive: true })
      chrome.addEventListener('pointerup', onSearchEnd, { capture: true, passive: true })
      chrome.addEventListener('pointercancel', onSearchEnd, { capture: true, passive: true })
      this.unbindCompactSearch = () => {
        chrome.removeEventListener('pointerdown', onSearchDown, { capture: true })
        chrome.removeEventListener('pointerup', onSearchEnd, { capture: true })
        chrome.removeEventListener('pointercancel', onSearchEnd, { capture: true })
      }
    }
    const b = this.button
    b.className = 'satin-lens-tab-minimize-restore'
    b.setAttribute('aria-label', 'Show tab bar')
    b.hidden = true
    this.placeRestoreControl()
    this.gesture = new TabCompactGesture({
      restore: dragging => restore(dragging ? 'drag' : 'tap'),
      ...drag,
    })
    b.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return
      if (this.run?.direction === 'collapse' && performance.now() < this.run.start + 44) {
        e.preventDefault()
        ownPhysicalContact(document, b, PRESS_CONTACT_CLICK_WINDOW_MS, { pointerId: e.pointerId })
        restore('mid')
        return
      }
      if (this.gesture.down(e.pointerId, e.clientX - this.options.geometry.dockX)) {
        e.preventDefault()
        b.setPointerCapture(e.pointerId)
        this.setCompactPress('leading')
      }
    }
    b.onpointermove = e => this.gesture.move(e.pointerId, e.clientX - this.options.geometry.dockX)
    b.onpointerup = e => {
      ownPhysicalContact(document, b, PRESS_CONTACT_CLICK_WINDOW_MS, { pointerId: e.pointerId })
      if (this.compactPressed === 'leading') this.setCompactPress(null)
      if (this.gesture.up(e.pointerId, e.clientX - this.options.geometry.dockX)) {
        e.preventDefault()
        if (b.hasPointerCapture(e.pointerId)) b.releasePointerCapture(e.pointerId)
        this.showCompactLayout(this.run?.direction !== 'restore')
      }
    }
    b.onpointercancel = b.onlostpointercapture = () => {
      if (this.compactPressed === 'leading') this.setCompactPress(null)
      this.gesture.cancel()
      this.showCompactLayout(this.run?.direction !== 'restore')
    }
    b.onclick = e => {
      if (e.detail === 0) restore('tap')
    }
    b.oncontextmenu = e => e.preventDefault()
    options.elements.chrome.dock.after(b)
  }
  start(direction: 'collapse' | 'restore', spec: SurfaceRenderSpec, path: RestorePath = 'tap') {
    this.compactPressed = null
    this.compactBaseSpec = direction === 'collapse' ? spec : undefined
    this.stopProbe?.()
    this.stopProbe = beginMotionProbe(
      direction === 'collapse' ? 'minimize' : 'restore',
      'webgpu-tab',
    )
    const at = performance.now(),
      from = this.sample(at),
      pending = path === 'mid' && this.run?.direction === 'collapse' && at - this.run.start < 44
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    const delay = reduced ? 0 : direction === 'collapse' ? 44 : pending ? 0 : restoreDelay(path)
    const duration = reduced
      ? 1
      : direction === 'collapse'
        ? TAB_MINIMIZE_DURATION
        : pending
          ? INTERRUPTED_RESTORE_DURATION
          : restoreDuration(path)
    const barSample = (elapsed: number): TabMorphFrame => {
      if (direction === 'restore')
        return pending
          ? interruptedRestoreSample(elapsed, from)
          : retargetRestore(from, restoreSample(path, elapsed))
      const p = measuredMinimizeProgress('collapse', elapsed),
        fade = measuredMinimizeProgress('collapse', elapsed, 2)
      return {
        progress: from.progress + (1 - from.progress) * p,
        heightProgress: from.heightProgress + (1 - from.heightProgress) * p,
        fade: from.fade + (1 - from.fade) * fade,
      }
    }
    // The Search member separates just after the bar starts to move and returns from the
    // bar's own onset, starting from wherever it is presented (an interrupted run).
    const searchTarget = direction === 'collapse' ? 1 : 0
    const searchDelay = delay + (direction === 'collapse' ? SEARCH_SPLIT_DELAY_MS : 0)
    this.sample = now => {
      const elapsed = reduced ? duration : now - at - delay
      const search = reduced
        ? searchTarget
        : searchMemberProgress(from.search, searchTarget, now - at - searchDelay)
      return { ...barSample(elapsed), search }
    }
    this.run = { start: at, duration: duration + delay, direction }
    for (const a of this.animations) a.cancel()
    this.animations = []
    const renderInk = (refresh: boolean) => {
      const g = this.options.geometry,
        dock = this.options.elements.chrome.dock
      const tabs = [...dock.querySelectorAll<HTMLElement>('[role="tab"]')]
      const selection = g.tabBarSelectedIndex ?? 0
      // Native keeps a regular shortcut at left when Search is selected. A fresh Search
      // selection uses the first regular tab; the Search member remains on the trailing side.
      const selected =
        tabs[selection]?.dataset.satinTabRole === 'search'
          ? Math.max(
              0,
              tabs.findIndex(tab => tab.dataset.satinTabRole !== 'search'),
            )
          : selection
      if (!refresh) {
        dock.classList.add('satin-lens-tab-minimize-owned')
        dock.inert = false
        this.showCompactLayout(direction === 'collapse' || this.gesture.active, at + delay)
      }
      const pose = this.compactPose()
      const frames = Array.from({ length: 241 }, (_, i) => {
        const time = at + ((duration + delay) * i) / 240
        const f = this.sample(time),
          p = minimizePlacement(f.progress, g.dockWidth, g.dockHeight, g.tabBarMinimizedOffsetX)
        return {
          ...p,
          ...f,
          height: g.dockHeight + (pose.circle.size - g.dockHeight) * f.heightProgress,
          y: pose.circle.inset * f.heightProgress,
          offset: i / 240,
          time,
        }
      })
      // The ink's tracks are collected, thinned together (`inkPositions`), then played.
      const tracks: { element: Element; samples: Keyframe[] }[] = []
      const inkTracks: InkTracks = { clip: -1, plane: -1, glyphs: [], width: g.dockWidth }
      const animate = (el: Element | null, samples: Keyframe[]) => {
        if (!el) return -1
        tracks.push({ element: el, samples })
        return tracks.length - 1
      }
      // The ink clip spans every member: the leading shortcut and, with a Search role, the
      // trailing Search member. Glyphs in the gap between them fade out (`covered` below).
      const searchMember = this.searchMemberGeometry()
      const clipRight = (f: (typeof frames)[number]) =>
        searchMember ? Math.max(f.x + f.width, g.dockWidth - searchMember.inset) : f.x + f.width
      inkTracks.clip = animate(
        dock.querySelector('.satin-lens-tab-ink-clip'),
        frames.map(f => ({
          offset: f.offset,
          transform: `translateX(${f.x}px) scaleX(${(clipRight(f) - f.x) / g.dockWidth})`,
        })),
      )
      inkTracks.plane = animate(
        dock.querySelector('.satin-lens-tab-ink-plane'),
        frames.map(f => ({
          offset: f.offset,
          transform: `scaleX(${g.dockWidth / (clipRight(f) - f.x)}) translateX(${-f.x}px)`,
        })),
      )
      const custom = !!dock.querySelector('[data-satin-custom-icons]')
      const rowLayout = isRowLayout(dock)
      const measuredPhone = !!dock.querySelector('[data-satin-tab-phone]')
      const baseline = glyphBaseline(rowLayout, custom, measuredPhone)
      const drop = rowLayout ? 0 : PORTRAIT_GLYPH_DROP
      // Each glyph's own centre and half extent: a landscape item centres its glyph and label
      // together, so the glyph sits left of the item's centre and the pair is wider than a glyph.
      const glyph = tabs.map((tab, index) => glyphFrame(tab, rowLayout, g.tabBarCentres?.[index]))
      // The glass capsule is a canvas frame that reaches the screen later than these DOM
      // keyframes. An unselected glyph shows only once the capsule as it was GLYPH_LAG_MS
      // earlier already contains it, so it never sits outside a lagging, growing capsule.
      const lagged = frames.map((_, i) => {
        const f = this.sample(at + ((duration + delay) * i) / 240 - GLYPH_LAG_MS)
        return minimizePlacement(f.progress, g.dockWidth, g.dockHeight, g.tabBarMinimizedOffsetX)
      })
      const searchIndex = searchMember
        ? tabs.findIndex(tab => tab.dataset.satinTabRole === 'search')
        : -1
      const covered = (index: number, x: number, i: number) => {
        if (index === selected || index === searchIndex) return 1
        const c = (glyph[index]?.fadeCentre ?? 53 + index * 85) + x,
          half = glyph[index]?.halfWidth ?? GLYPH_HALF_WIDTH,
          p = lagged[i]
        return Math.max(
          0,
          Math.min(
            1,
            (Math.min(c - half - p.x, p.x + p.width - c - half) + GLYPH_EDGE_RAMP) /
              GLYPH_EDGE_RAMP,
          ),
        )
      }
      dock.querySelectorAll('[role="tab"]').forEach((tab, index) => {
        const item = g.tabBarCentres?.[index] ?? 53 + index * 85
        const placed = (track: number) =>
          inkTracks.glyphs.push({
            track,
            item,
            centre: glyph[index]?.centre ?? item,
            halfWidth: glyph[index]?.halfWidth ?? GLYPH_HALF_WIDTH,
            halfHeight: g.dockHeight / 2,
          })
        if (index === searchIndex && searchMember) {
          const track = animate(
            tab,
            this.searchGlyphFrames(frames, glyph[index]?.centre, searchMember, baseline, drop),
          )
          placed(track)
          animate(
            tab.querySelector('small'),
            frames.map(f => ({ offset: f.offset, opacity: Math.max(0, Math.min(1, 1 - f.fade)) })),
          )
          return
        }
        const track = animate(
          tab,
          frames.map((f, i) => {
            const ink = tabMinimizeInkFrame({
              progress: f.progress,
              fade: f.fade,
              width: g.dockWidth,
              centre: g.tabBarCentres?.[index] ?? 53 + index * 85,
              selectedCentre: glyph[selected]?.centre ?? 53 + selected * 85,
              selected: index === selected,
              compactCentre: pose.centreX,
            })
            return {
              offset: f.offset,
              transform: `translate3d(${ink.x}px,${baseline + drop * f.progress}px,0) scale(${ink.scale})`,
              opacity: ink.opacity * covered(index, ink.x, i),
            }
          }),
        )
        placed(track)
        animate(
          tab.querySelector('small'),
          frames.map(f => ({ offset: f.offset, opacity: Math.max(0, Math.min(1, 1 - f.fade)) })),
        )
      })
      // One keyframe per sample would make WebKit measure 241 keyframes per layer in every
      // compositing update of a touch scroll; the composed ink stays within its bound.
      const thinned = simplifySampledTracks(
        tracks.map(track => track.samples),
        read => inkPositions(read, inkTracks),
      )
      for (const [index, { element }] of tracks.entries()) {
        const keys = thinned[index]!
        if (refresh) {
          const effect = this.animations[index]?.effect
          if (effect instanceof KeyframeEffect) effect.setKeyframes(keys)
          continue
        }
        const a = element.animate(keys, { duration: duration + delay, fill: 'both' })
        a.startTime = timelineStart(at)
        this.animations.push(a)
      }
      return frames
    }
    const frames = renderInk(false)
    const dock = this.options.elements.chrome.dock
    const run = this.run
    void this.animations[0]?.finished.then(
      () => {
        if (this.run === run) {
          dock.inert = direction === 'collapse'
          if (direction === 'restore') dock.classList.remove('satin-lens-tab-minimize-owned')
        }
      },
      () => {},
    )
    const stop = this.stopProbe
    const finished = Promise.resolve(this.animations[0]?.finished).then(
      () => {
        stop?.()
        if (this.stopProbe === stop) this.stopProbe = undefined
      },
      () => {
        stop?.()
      },
    )
    const track = {
      at,
      duration: duration + delay,
      finished,
      specs: this.withOccluder(frames).map(([f, occluder]) => this.apply(spec, f, occluder)),
    }
    this.refreshInkGeometry = () => {
      track.specs = this.withOccluder(renderInk(true)).map(([f, occluder]) =>
        this.apply(spec, f, occluder),
      )
      this.retargetTrack?.(track)
    }
    recordMotionEventCost('webgpu-minimize-track', at, performance.now())
    return track
  }
  /**
   * Commit the compact or expanded chrome layout. The restore control's visibility keys that
   * layout in CSS, so this is its only writer after construction; the bottom accessory moves
   * across the change from its presented position. `motionStart` is when the tab bar's own
   * motion starts (the accessory's measured delays count from there).
   */
  private showCompactLayout(compact: boolean, motionStart = performance.now()) {
    if (this.button.hidden === !compact) return
    this.accessory.move(compact ? 'collapse' : 'restore', motionStart, () => {
      this.button.hidden = !compact
    })
  }
  update(options: RuntimeOptions) {
    const previous = this.options.geometry
    this.options = options
    const geometryChanged =
      previous.dockWidth !== options.geometry.dockWidth ||
      previous.dockHeight !== options.geometry.dockHeight ||
      previous.tabBarMinimizedOffsetX !== options.geometry.tabBarMinimizedOffsetX ||
      previous.tabBarMinimizedTrailingX !== options.geometry.tabBarMinimizedTrailingX ||
      previous.tabBarSelectedIndex !== options.geometry.tabBarSelectedIndex ||
      previous.tabBarCentres?.some(
        (centre, index) => centre !== options.geometry.tabBarCentres?.[index],
      )
    // Filled WAAPI transforms survive rotation. Reproject the same samples into the new
    // slot, including the settled compact frame, without restarting the morph clock.
    if (geometryChanged) this.refreshInkGeometry?.()
    this.placeRestoreControl()
  }
  /**
   * The leading circle of the minimized bar, in the bar's frame: its size and inset
   * (`minimizedCircle`), its left edge and its centre.
   */
  private compactPose() {
    const g = this.options.geometry
    const circle = minimizedCircle(g.dockHeight)
    const offsetX = g.tabBarMinimizedOffsetX ?? circle.inset
    return { circle, offsetX, centreX: offsetX + circle.size / 2 }
  }
  /** The restore control is the leading circle's hit target: exactly where the glass draws it. */
  private placeRestoreControl() {
    const g = this.options.geometry
    const { circle, offsetX } = this.compactPose()
    Object.assign(this.button.style, {
      left: `${g.dockX + offsetX}px`,
      top: `${g.dockY + circle.inset}px`,
      width: `${circle.size}px`,
      height: `${circle.size}px`,
    })
  }
  current(spec: SurfaceRenderSpec) {
    const now = performance.now()
    const [[frame, occluder]] = this.withOccluder([{ ...this.sample(now), time: now }])
    return this.apply(spec, frame!, occluder)
  }
  /** Each sample with the bottom accessory's capsule at its time (`accessoryOccluder`). */
  private withOccluder<F extends MinimizeFrame & { time: number }>(frames: readonly F[]) {
    const dock = this.options.elements.chrome.dock.getBoundingClientRect()
    return frames.map(f => [f, this.accessoryOccluder(f.time, dock)] as const)
  }
  /**
   * The bottom accessory's capsule at `time` in the bar's frame points (`dock` is the bar's
   * frame in the viewport), while it moves. Native draws the accessory over the bar where they
   * overlap (both directions: the accessory rises through the growing bar, and drops beside the
   * shrinking one). The accessory's glass is in the page, below the bar's layer, so the bar
   * leaves this capsule empty instead.
   */
  private accessoryOccluder(time: number, dock: DOMRect): CapsuleShape | undefined {
    const capsule = this.accessory.capsuleAt(time)
    if (!capsule) return undefined
    return {
      centerX: capsule.x - dock.left + capsule.width / 2,
      centerY: capsule.y - dock.top + capsule.height / 2,
      halfWidth: capsule.width / 2,
      halfHeight: capsule.height / 2,
      radius: Math.min(capsule.width, capsule.height) / 2,
    }
  }
  /**
   * The Search member's geometry when the bar has a Search-role tab, else undefined. Both
   * compact members settle at the full dock's edges. A centred intrinsic platter therefore
   * has a negative inset, matching the leading shortcut's offset from that platter.
   */
  private searchMemberGeometry(): SearchMemberGeometry | undefined {
    const dock = this.options.elements.chrome.dock
    if (!dock.querySelector('[role="tab"][data-satin-tab-role="search"]')) return undefined
    const g = this.options.geometry
    const { circle, offsetX } = this.compactPose()
    // The trailing circle is placed by the tab bar layout (`tabBarMinimizedTrailingX`);
    // without one, it mirrors the leading circle.
    const trailingX = g.tabBarMinimizedTrailingX ?? g.dockWidth - offsetX - circle.size
    return {
      dockWidth: g.dockWidth,
      dockHeight: g.dockHeight,
      inset: g.dockWidth - trailingX - circle.size,
    }
  }

  /**
   * The Search tab's glyph travels with its member, from its slot in the bar to the centre of
   * the circle, at full opacity and size (native: the magnifier stays visible throughout and
   * settles centred in the circle; the label fades with the other labels).
   */
  private searchGlyphFrames(
    frames: readonly (MinimizeFrame & { offset: number })[],
    glyphCentre: number | undefined,
    member: SearchMemberGeometry,
    baseline: number,
    drop: number,
  ): Keyframe[] {
    const travel = searchCircleCentre(member) - (glyphCentre ?? member.dockWidth - 40)
    return frames.map(f => ({
      offset: f.offset,
      transform: `translate3d(${travel * f.search}px,${baseline + drop * f.progress}px,0) scale(1)`,
      opacity: 1,
    }))
  }

  private apply(
    spec: SurfaceRenderSpec,
    f: MinimizeFrame,
    occluder?: CapsuleShape,
  ): SurfaceRenderSpec {
    // Tracks can outlive a controlled selection update. Project from the committed tab,
    // never from a capsule captured before that update.
    const geometry = this.options.geometry
    const centre = geometry.tabBarCentres?.[geometry.tabBarSelectedIndex ?? 0]
    if (spec.tabSelection && centre !== undefined) {
      spec = {
        ...spec,
        tabSelection: {
          ...spec.tabSelection,
          capsule: { ...spec.tabSelection.capsule, centerX: centre },
        },
      }
    }
    if (atRest(f)) {
      // A retargeted track includes its pre-onset frames. They must use the current
      // slot too; returning the captured spec preserves the old expanded width.
      return {
        ...spec,
        frameWidth: geometry.dockWidth,
        frameHeight: geometry.dockHeight,
        shape: {
          ...spec.shape,
          first: {
            ...spec.shape.first,
            centerX: geometry.dockWidth / 2,
            centerY: geometry.dockHeight / 2,
            halfWidth: geometry.dockWidth / 2,
            halfHeight: geometry.dockHeight / 2,
            radius: geometry.dockRadius,
          },
        },
      }
    }
    const g = this.options.geometry,
      pose = this.compactPose(),
      p = minimizePlacement(f.progress, g.dockWidth, g.dockHeight, g.tabBarMinimizedOffsetX),
      height = g.dockHeight + (pose.circle.size - g.dockHeight) * f.heightProgress,
      y = pose.circle.inset * f.heightProgress,
      radius = pose.circle.size / 2,
      pill = spec.tabSelection?.capsule
    const bar = {
      centerX: p.x + p.width / 2,
      centerY: y + height / 2,
      halfWidth: p.width / 2,
      halfHeight: height / 2,
      radius: height / 2,
    }
    const searchMember = this.searchMemberGeometry()
    return {
      ...spec,
      ...(occluder ? { occluder } : {}),
      shaderAperture: true,
      shape: {
        ...spec.shape,
        first: bar,
        ...(searchMember
          ? {
              members: [bar, searchMemberShape(f.search, f.heightProgress, searchMember)],
              blendRadius: SEARCH_MEMBER_BLEND_RADIUS,
            }
          : {}),
      },
      tabSelection: pill
        ? {
            ...spec.tabSelection!,
            lensMix: 0,
            materialMix: spec.tabSelection!.materialMix * (1 - Math.max(0, Math.min(1, f.fade))),
            capsule: {
              centerX: pill.centerX * (1 - f.progress) + pose.centreX * f.progress,
              centerY: g.dockHeight / 2,
              halfWidth: pill.halfWidth * (1 - f.progress) + radius * f.progress,
              halfHeight: pill.halfHeight * (1 - f.progress) + radius * f.progress,
              radius: pill.radius * (1 - f.progress) + radius * f.progress,
            },
          }
        : undefined,
    }
  }

  /**
   * The page is being hidden: end a running transaction at its committed layout, with the bottom
   * accessory's run, so nothing is mid-motion across a suspension. The renderer settles its copy
   * of the track at the same end when it hides (`renderer.ts`, 'visible'), so on return the page
   * and the renderer start from one pose: the compact or expanded layout this transaction
   * committed. A transaction resumed on the far side of a suspension had no single owner: the
   * renderer had dropped its track while the page still held its run.
   */
  settle() {
    this.accessory.settle()
    const run = this.run
    if (!run || performance.now() >= run.start + run.duration) return
    this.stopProbe?.()
    this.stopProbe = undefined
    // Far enough past the end for the Search member's spring to have come to rest too.
    const end = this.sample(run.start + run.duration + SETTLED_AFTER_MS)
    this.sample = () => end
    run.duration = performance.now() - run.start
    // Their finish handlers (the `run` check passes) commit `inert` and the owned class.
    for (const animation of this.animations) animation.finish()
  }
  /** Debug readout (resume diagnostics). */
  readout() {
    const chrome = tabBottomChrome(this.options.elements.chrome.dock)
    const accessory = chrome?.querySelector<HTMLElement>(
      ':scope > [data-satin-tab-bottom-accessory]',
    )
    return {
      active: this.active,
      direction: this.run?.direction ?? null,
      compactLayout: !this.button.hidden,
      inert: this.options.elements.chrome.dock.inert,
      accessoryRun: this.accessory.running,
      timelineOffset: Math.round(timelineOffset()),
      accessory: accessory ? accessoryMorphReadout(accessory) : null,
    }
  }

  /** Apply tactile press expansion and highlight to a minimized circle while held. */
  private setCompactPress(member: 'leading' | 'trailing' | null) {
    if (this.compactPressed === member) return
    const previous = this.compactPressed
    this.compactPressed = member
    if (!this.retargetTrack || !this.compactBaseSpec || this.run?.direction !== 'collapse') return
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) return
    const now = performance.now()
    const base = this.apply(this.compactBaseSpec, this.sample(now))
    const activeMember = member ?? previous
    if (!activeMember) return
    const entering = member !== null
    const targetScale = activeMember === 'leading' ? 1.26 : 1.2
    const targetHighlight = 0.18
    const duration = entering ? 110 : 140
    const steps = 12
    const specs: SurfaceRenderSpec[] = []
    for (let i = 0; i <= steps; i++) {
      const u = i / steps
      const ease = 1 - (1 - u) * (1 - u) * (1 - u)
      const p = entering ? ease : 1 - ease
      const scale = 1 + (targetScale - 1) * p
      const highlight = targetHighlight * p
      const scaleCircle = (c: CapsuleShape): CapsuleShape => ({
        ...c,
        halfWidth: c.halfWidth * scale,
        halfHeight: c.halfHeight * scale,
        radius: c.radius * scale,
      })
      const members = base.shape.members
      if (members && members.length >= 2) {
        const idx = activeMember === 'leading' ? 0 : 1
        const nextMembers = members.map((m, mi) => (mi === idx ? scaleCircle(m) : m))
        specs.push({
          ...base,
          shape: {
            ...base.shape,
            first: idx === 0 ? nextMembers[0]! : base.shape.first,
            members: nextMembers,
          },
          memberHighlight: highlight > 0.002 ? { member: idx, amount: highlight } : undefined,
        })
      } else {
        specs.push({
          ...base,
          shape: { ...base.shape, first: scaleCircle(base.shape.first) },
          tint: composePressGlowTint(base.tint, highlight > 0.002 ? highlight * 0.65 : 0),
        })
      }
    }
    this.retargetTrack({ at: now, duration, specs })
  }

  dispose() {
    this.unbindCompactSearch?.()
    this.unregisterCompactBar?.()
    this.stopProbe?.()
    this.stopProbe = undefined
    for (const a of this.animations) a.cancel()
    this.accessory.dispose()
    this.button.remove()
    this.options.elements.chrome.dock.inert = false
    this.options.elements.chrome.dock.classList.remove('satin-lens-tab-minimize-owned')
  }
}

/** Which collected tracks are the ink clip, its plane and the glyphs (-1: absent). */
type InkTracks = {
  clip: number
  plane: number
  glyphs: {
    track: number
    /** The item's centre in the bar: the glyph track's transform origin. */
    item: number
    centre: number
    halfWidth: number
    halfHeight: number
  }[]
  width: number
}

/**
 * Where the minimize ink sits on screen, composed as the DOM composes it: the clip's edges
 * (`translateX(x) scaleX(s)` from the bar's origin) and each glyph's corners, through the clip,
 * the counter-scaled plane inside it (`scaleX(p) translateX(t)`) and the glyph's own
 * `translate3d(dx, dy, 0) scale(k)` about its item's centre.
 */
function inkPositions(read: TrackReader, ink: InkTracks) {
  const clipX = ink.clip < 0 ? 0 : read(ink.clip, 'transform', 0)
  const clipScale = ink.clip < 0 ? 1 : read(ink.clip, 'transform', 1)
  const planeScale = ink.plane < 0 ? 1 : read(ink.plane, 'transform', 0)
  const planeX = ink.plane < 0 ? 0 : read(ink.plane, 'transform', 1)
  const onScreen = (x: number) => clipX + clipScale * planeScale * (x + planeX)
  const positions = [clipX, clipX + clipScale * ink.width]
  for (const glyph of ink.glyphs) {
    const dx = read(glyph.track, 'transform', 0)
    const dy = read(glyph.track, 'transform', 1)
    const scale = read(glyph.track, 'transform', 3)
    for (const side of [-1, 1]) {
      const x = glyph.centre - glyph.item + side * glyph.halfWidth
      positions.push(onScreen(glyph.item + dx + scale * x), dy + scale * side * glyph.halfHeight)
    }
  }
  return positions
}

function atRest(frame: MinimizeFrame) {
  return (
    frame.progress === 0 && frame.heightProgress === 0 && frame.fade === 0 && frame.search === 0
  )
}

/** A short bottom dock lays each item out as a row: glyph, then label. */
function isRowLayout(dock: HTMLElement) {
  return dock.dataset.satinTabLayout === 'compact'
}

/**
 * A tab's glyph in the bar's frame: its centre, and the centre and half width of what must stay
 * inside the shrinking capsule (the glyph; in landscape, the glyph and its label). A portrait item's glyph is centred on the item; a landscape item centres
 * glyph and label together, so its glyph lies left of the item's centre. Offsets are read from
 * unrounded boxes and divided by the item's presented scale, which this transaction animates.
 */
function glyphFrame(tab: HTMLElement, rowLayout: boolean, itemCentre: number | undefined) {
  if (itemCentre === undefined) return undefined
  const portrait = { centre: itemCentre, fadeCentre: itemCentre, halfWidth: GLYPH_HALF_WIDTH }
  const icon = rowLayout ? tab.querySelector<HTMLElement>('.satin-lens-tab-icon') : null
  if (!icon) return portrait
  const label = tab.querySelector<HTMLElement>('small')
  const item = tab.getBoundingClientRect()
  if (!item.width || !tab.offsetWidth) return portrait
  const scale = item.width / tab.offsetWidth
  const glyph = icon.getBoundingClientRect()
  const content = label ? label.getBoundingClientRect().right : glyph.right
  const itemMiddle = item.left + item.width / 2
  return {
    centre: itemCentre + (glyph.left + glyph.width / 2 - itemMiddle) / scale,
    // The fade keeps glyph and label inside the capsule together.
    fadeCentre: itemCentre + ((glyph.left + content) / 2 - itemMiddle) / scale,
    halfWidth: (content - glyph.left) / scale / 2,
  }
}
