import { pageWork, traceStage, traceStageStart } from '../webgpu/profile.ts'
import {
  GLASS_RENDERER_PROTOCOL,
  type GlassPresenter,
  type GlassInteraction,
} from '../rendererContract.ts'
import { glassPresenterBounds } from '../regions.ts'
import { contextSampleInset } from '../webgpu/contextComposite.ts'
import { FIELD_MOTION_DURATION } from '../fieldMotion.ts'
import { UnsupportedPaint } from './capture.ts'
import {
  capturePagePlanes,
  pageLayers,
  otherGlassSupport,
  pageWindowsCurrent,
  pageWindowsCover,
  pagePaintCovers,
  type PagePlane,
} from './planes.ts'
import { PageTransport } from './transport.ts'
import { observeAnimationChanges } from './animationChanges.ts'
import { PageAnimations } from './animations.ts'
import { pageFrames } from './frames.ts'
import { IMAGE_FETCH_INTERRUPTED } from './staticImages.ts'
import { pagePaintState, pageStyleRules, samePagePaint } from './paintState.ts'
import type { GlassProviderProps, GlassStatus, PageEffect } from './types.ts'

/** How long a container keeps the extent its members just left: the field spring settles
 * within FIELD_MOTION_DURATION. */
const ENVELOPE_HOLD_MS = FIELD_MOTION_DURATION + 200
/** A growing container envelope extends in steps of this many points. */
const ENVELOPE_STEP_POINTS = 128
/** The first retry after an interrupted image check, doubling for each further attempt. */
const IMAGE_RETRY_MS = 1000
const IMAGE_RETRY_LIMIT = 5

type PageBounds = { x: number; y: number; width: number; height: number }

/** The provider each registered glass element belongs to. A provider's backdrop leaves out every
 * glass element (capture.ts), as native glass never samples other glass: another provider's
 * glass in its sampled support is simply not part of what it refracts. Glass that no provider
 * owns, or overlapping glass of one provider, is still rejected. */
const glassOwners = new WeakMap<Element, PageAdapter>()

/** Places a presenter canvas, an absolutely positioned child of `host` (whose border box is
 * `anchor`), over `bounds`. Its offsets are from the host's padding box at its scroll origin. */
function placeCanvas(canvas: HTMLCanvasElement, bounds: PageBounds, anchor: DOMRect, host: HTMLElement) {
  canvas.style.left = `${bounds.x - anchor.x - host.clientLeft + host.scrollLeft}px`
  canvas.style.top = `${bounds.y - anchor.y - host.clientTop + host.scrollTop}px`
  canvas.style.width = `${bounds.width}px`
  canvas.style.height = `${bounds.height}px`
}

export class PageAdapter {
  private document?: Document
  private get view() {
    return this.document!.defaultView!
  }
  private draining: Promise<void> = Promise.resolve()
  private effects = new Map<string, PageEffect>()
  private presenters = new Map<
    string,
    { canvas: HTMLCanvasElement; descriptor: GlassPresenter; anchorSize: string }
  >()
  private envelopes = new Map<
    string,
    {
      envelope: { left: number; top: number; right: number; bottom: number }
      layout: string
      until: number
    }
  >()
  private envelopeTimer = 0
  private envelopeTimerAt = 0
  private transport?: PageTransport
  private ready?: Promise<void>
  private planes: PagePlane[] = []
  private paintState?: ReturnType<typeof pagePaintState>
  private sourceDirty = true
  private geometryDirty = false
  private glassLocal = false
  private paintCheck = false
  /** Only another provider's glass changed since the last update (`checkForeignGlass`). */
  private foreignCheck = false
  private sentAppearance = ''
  private presented = ''
  private interactionRevision = 0
  /** The renderer's GPU device is lost and not yet rebuilt and answered: nothing can draw. */
  private deviceDown = false
  private restoreAttempts = 0
  private overflowVisible = false
  private scrollFrame = 0
  private lastScroll = { y: 0, at: 0 }
  private velocity = 0
  private installedRevision = 0
  private sceneRevision = 0
  private revision = 0
  private generation = 0
  /** Counts invalidations that can change what the page paints, not where its glass is. */
  private sourceGeneration = 0
  private animations = new PageAnimations()
  private frame = 0
  private active = false
  private busy = false
  private dirty = false
  private failed = false
  private pendingImages = new Map<HTMLImageElement, () => void>()
  private pinned = new WeakMap<Element, boolean>()
  private imageRetries = 0
  private imageRetryTimer = 0
  private cleanups: (() => void)[] = []
  private options: Omit<GlassProviderProps, 'children'> = {}
  private readonly publish: (status: GlassStatus) => void
  private readonly fatal: (error: Error) => void
  private currentStatus: GlassStatus = { material: 'pending' }
  constructor(publish: (status: GlassStatus) => void, fatal: (error: Error) => void) {
    this.publish = publish
    this.fatal = fatal
  }
  configure(options: Omit<GlassProviderProps, 'children'>) {
    const changed =
      this.options.scope !== options.scope ||
      this.options.mode !== options.mode
    const appearanceChanged = this.options.appearance !== options.appearance
    this.options = options
    if (changed) this.invalidate()
    else if (appearanceChanged) this.invalidateGeometry()
  }
  interaction = (interaction: GlassInteraction) => {
    if (!this.active || this.currentStatus.material !== 'gpu' || !this.transport) return
    this.interactionRevision++
    void this.transport.canonical({ type: 'interaction', interaction }).catch(this.fail)
  }
  register(effect: PageEffect) {
    if (this.document && this.document !== effect.element.ownerDocument)
      throw new Error('A GlassProvider cannot span documents')
    this.document = effect.element.ownerDocument
    if (this.active && !this.cleanups.length) this.connect()

    if (
      [...this.effects.values()].some(
        existing =>
          effect.descriptor.morph &&
          existing.descriptor.morph?.id === effect.descriptor.morph.id &&
          existing.descriptor.morph.namespace === effect.descriptor.morph.namespace,
      )
    )
      throw new Error('Duplicate active glassEffectID')
    this.presented = ''
    this.effects.set(effect.id, effect)
    glassOwners.set(effect.element, this)
    this.invalidateGeometry()
    return () => {
      this.effects.delete(effect.id)
      if (glassOwners.get(effect.element) === this) glassOwners.delete(effect.element)
      this.invalidateGeometry()
    }
  }
  private status(status: GlassStatus) {
    if (
      status.material === this.currentStatus.material &&
      status.reason === this.currentStatus.reason &&
      status.detail === this.currentStatus.detail
    )
      return
    this.currentStatus = status
    this.publish(status)
    this.options.onStatusChange?.(status)
  }
  private hide() {
    for (const { canvas } of this.presenters.values()) canvas.style.visibility = 'hidden'
  }
  private fallback(status: GlassStatus, error?: Error) {
    this.hide()
    if (error && this.options.mode === 'strict') {
      this.fail(error)
      return
    }
    if (status.material === 'css' || status.material === 'opaque') this.releaseRenderer()
    this.status(status)
  }
  private fail = (error: Error) => {
    if (!this.active || this.failed || error.name === 'AbortError') return
    this.failed = true
    this.hide()
    this.options.onError?.(error)
    if (this.options.mode === 'strict') this.fatal(error)
    else this.status({ material: 'css', reason: 'runtime-failure', detail: error.message })
    this.releaseRenderer()
  }
  start() {
    this.active = true
    this.failed = false
    if (this.document) this.connect()
    return () => this.dispose()
  }
  private connect() {
    this.cleanups.push(observeAnimationChanges(this.document!, () => {
      if (this.effects.size && this.options.mode !== 'css' && this.view.navigator.gpu &&
        this.currentStatus.material !== 'opaque' && !this.document!.hidden)
        this.invalidatePaint()
    }))
    const listen = (target: EventTarget, name: string, outsideGlass = this.invalidate) => {
      const changed = (event: Event) => {
        const glass = event.target instanceof this.view.Element
          ? event.target.closest('[data-glass-effect], [data-glass-container]')
          : null
        // An event on another provider's glass can still restyle this provider's backdrop
        // (an ancestor's :hover or :active), so it counts as an event outside glass.
        if (!glass || this.foreignGlass(glass)) outsideGlass()
        else this.invalidateGeometry()
      }
      target.addEventListener(name, changed, { capture: true, passive: true })
      this.cleanups.push(() => target.removeEventListener(name, changed, true))
    }
    for (const name of ['pageshow', 'visibilitychange', 'load']) listen(this.view, name)
    // These can change ordinary paint without a DOM mutation, and usually do not: every touch
    // on iOS fires pointerover and pointerout, and Safari's toolbar resizes the viewport.
    // Presses and form changes cover :active, :checked and similar states.
    for (const name of [
      'resize',
      'animationstart',
      'animationend',
      'animationcancel',
      'pointerover',
      'pointerout',
      'pointerdown',
      'pointerup',
      'pointercancel',
      'change',
      'input',
      'focusin',
      'focusout',
      'hashchange',
      'transitionrun',
      'transitionend',
      'transitioncancel',
    ])
      listen(this.view, name, this.invalidatePaint)
    // A new iteration of an already bounded spinner has the same sweep.
    // Recheck its bounds, but do not raster the page just because it looped.
    listen(this.view, 'animationiteration', () => {
      if (this.animations.sleeping) this.recheckAnimations()
      else this.invalidatePaint()
    })
    this.view.addEventListener('scroll', this.scroll, { capture: true, passive: true })
    this.cleanups.push(() => this.view.removeEventListener('scroll', this.scroll, true))
    const visual = this.view.visualViewport
    if (visual) {
      // WebKit also fires the visual viewport's scroll for ordinary document scrolling, and
      // moves the visual viewport inside the layout viewport while it scrolls. Neither changes
      // page paint, which is laid out in the layout viewport; only its size and zoom can.
      const placement = () => [visual.width, visual.height, visual.scale].join()
      const offset = () => [visual.offsetLeft, visual.offsetTop].join()
      let last = placement()
      let lastOffset = offset()
      const visualChanged = () => {
        const current = placement()
        const currentOffset = offset()
        const moved = currentOffset !== lastOffset
        lastOffset = currentOffset
        if (current === last) {
          // Fixed glass moved against the page it samples (screenRect), without a repaint.
          if (moved && this.currentStatus.material === 'gpu') {
            void this.refreshGeometry().catch(this.fail)
            this.recheckAnimations()
          }
          return
        }
        last = current
        this.invalidatePaint()
      }
      listen(visual, 'resize', visualChanged)
      listen(visual, 'scroll', visualChanged)
    }
    for (const query of [
      '(prefers-color-scheme: dark)',
      '(prefers-reduced-motion: reduce)',
      '(prefers-reduced-transparency: reduce)',
      '(prefers-contrast: more)',
    ])
      listen(this.view.matchMedia(query), 'change')
    // Each record is classified on its own: one task's batch can mix glass-local changes (a
    // glass element mounting) with changes inside glass-owned nodes, and only a change to
    // ordinary page paint makes the capture stale.
    const ownedOnly = (record: MutationRecord) =>
      record.type === 'childList' &&
      [...record.addedNodes, ...record.removedNodes].every(
        node => node.nodeType === 1 && (node as Element).hasAttribute('data-glass-owned'),
      )
    const glassOnly = (record: MutationRecord) =>
      record.type === 'childList' &&
      [...record.addedNodes, ...record.removedNodes].every(
        node =>
          node.nodeType === 1 &&
          (node as Element).matches('[data-glass-effect], [data-glass-container], [data-glass-owned]'),
      )
    const observer = new this.view.MutationObserver(records => {
      let source = false
      let local = false
      let geometry = false
      let foreign = false
      for (const record of records) {
        const element =
          record.target.nodeType === 1 ? (record.target as Element) : record.target.parentElement
        const material = record.type === 'attributes' && record.attributeName === 'data-glass-material'
        const owned = !!element?.closest('[data-glass-owned]') || ownedOnly(record)
        const glass = element?.closest('[data-glass-effect], [data-glass-container]')
        if (glass || glassOnly(record)) {
          local = true
          // Material changes and glass-owned canvases cannot move glass or change the backdrop.
          if (material || owned) continue
          if (glass && this.foreignGlass(glass)) foreign = true
          else geometry = true
        } else if (!material && !owned) source = true
      }
      if (source) this.invalidate()
      else if (local) {
        if (geometry) this.invalidateGeometry()
        else if (foreign) this.checkForeignGlass()
        this.glassLocal = !this.sourceDirty
      }
    })
    observer.observe(this.document!.documentElement, {
      subtree: true,
      attributes: true,
      childList: true,
      characterData: true,
    })
    this.cleanups.push(() => observer.disconnect())
    const resize = new this.view.ResizeObserver(this.invalidateGeometry)
    resize.observe(this.document!.documentElement)
    if (this.document!.body) resize.observe(this.document!.body)
    this.cleanups.push(() => resize.disconnect())
    this.document!.fonts.addEventListener('loadingdone', this.invalidate)
    this.cleanups.push(() =>
      this.document!.fonts.removeEventListener('loadingdone', this.invalidate),
    )
    this.invalidate()
  }
  invalidate = () => this.invalidateFrame(true)
  invalidateGeometry = () => this.invalidateFrame(false)
  /** The page may have repainted (hover, focus, a transition, a resize). The next update
   * compares its paint snapshot with the installed capture's and keeps that capture, without
   * hiding the glass, when nothing it painted changed. A real change hides the glass and
   * captures again, exactly as invalidate() does. */
  invalidatePaint = () => {
    this.paintCheck = true
    this.invalidateFrame(false)
  }
  private invalidateFrame(hide: boolean) {
    if (!this.active || this.failed) return
    this.generation++
    this.glassLocal = false
    this.dirty = true
    this.animations.reset()
    this.pinned = new WeakMap()
    if (!hide) this.geometryDirty = true
    if (hide) {
      this.sourceGeneration++
      this.sourceDirty = true
      this.hide()
      if (this.currentStatus.material === 'gpu') this.status({ material: 'pending' })
    }
    if (!this.frame && !this.busy && !this.document?.hidden)
      this.frame = pageFrames(this.view).request('update', () => {
        this.frame = 0
        void this.update()
      })
  }
  /** Whether `glass` (a glass element or container) belongs to another live provider. This
   * provider's backdrop leaves out every glass element, so another provider's glass moving
   * changes nothing it samples or draws, unless that glass reflows the page or restyles it
   * through a selector, which the paint snapshot sees (`checkForeignGlass`). */
  private foreignGlass(glass: Element) {
    for (const effect of this.effects.values())
      if (
        effect.element === glass ||
        effect.container?.element === glass ||
        glass.contains(effect.element) ||
        effect.element.contains(glass)
      )
        return false
    const effect = glass.matches('[data-glass-effect]') ? glass : glass.querySelector('[data-glass-effect]')
    const owner = effect ? glassOwners.get(effect) : undefined
    return owner !== undefined && owner !== this
  }
  /** Recheck page paint and placement without marking the source dirty. */
  private checkForeignGlass() {
    if (!this.active || this.failed) return
    this.foreignCheck = true
    this.dirty = true
    if (!this.frame && !this.busy && !this.document?.hidden)
      this.frame = pageFrames(this.view).request('update', () => {
        this.frame = 0
        void this.update()
      })
  }
  /** The renderer's GPU device was lost: its canvases keep their last frame, which no longer
   * follows scrolling or layout, so the glass shows its CSS material until it is rebuilt. */
  private deviceLost = () => {
    if (!this.active || this.failed) return
    // An update already in flight must not show its canvases or upload to the lost device.
    this.sentAppearance = ''
    this.deviceDown = true
    this.restoreAttempts = 0
    this.generation++
    this.sourceGeneration++
    this.sourceDirty = true
    this.hide()
    if (this.currentStatus.material === 'gpu') this.status({ material: 'pending' })
  }
  /** The device was rebuilt. The renderer draws again once it has the page's appearance for this
   * revision; the page is then captured again, as the textures went with the old device. */
  private deviceRestored = (appearanceRevision: number) => {
    if (!this.active || this.failed || !this.transport) return
    void this.transport
      .request({
        type: 'canonical',
        appearanceRevision,
        request: {
          type: 'appearance',
          value: this.appearance(),
          reducedMotion: this.view.matchMedia('(prefers-reduced-motion: reduce)').matches,
        },
      })
      .then(
        () => {
          this.deviceDown = false
          this.invalidate()
        },
        (error: Error) => {
          // A second loss during this reply sends its own restore; a reply that timed out or
          // threw is answered again a few times before the glass gives up.
          if (!this.active || this.failed || error.name === 'AbortError') return
          if (++this.restoreAttempts > 2) return this.fail(error)
          this.view.setTimeout(() => {
            if (this.deviceDown) this.deviceRestored(appearanceRevision)
          }, 1000)
        },
      )
  }
  private scroll = () => {
    // Author-chosen CSS material has nothing to capture or move.
    if (!this.active || this.failed || this.deviceDown || this.document!.hidden ||
      this.options.mode === 'css') return
    const at = performance.now()
    const y = this.document!.scrollingElement?.scrollTop ?? this.view.scrollY
    this.velocity = this.lastScroll.at
      ? ((y - this.lastScroll.y) * 1000) / Math.max(1, at - this.lastScroll.at)
      : 0
    this.lastScroll = { y, at }
    if (!this.transport || !this.planes.length) {
      // A first capture in progress is laid out in page coordinates and follows the scroll.
      if (this.busy) this.invalidateGeometry()
      else this.invalidate()
      return
    }
    // Never submit offsets outside the admitted texture. Pending CSS is expected motion.
    const frames = this.presenterFrames()
    if (!pageWindowsCover(this.planes, frames)) {
      this.fallback({ material: 'pending' })
      this.invalidateGeometry()
      return
    }
    // The shared fast path changes the held texture's sampling offset, without a source install.
    const layers = pageLayers(this.planes)
    for (const layer of layers)
      void this.transport
        .request({ type: 'backdrop-scroll', id: layer.id, x: layer.scroll.x, y: layer.scroll.y })
        .catch(this.fail)
    const overflowVisible = layers.slice(1).some(layer => layer.clip[2] > 0 && layer.clip[3] > 0)
    if (overflowVisible || this.overflowVisible)
      void this.transport
        .request({
          type: 'source-images',
          revision: this.installedRevision,
          images: [],
          layers,
        })
        .catch(this.fail)
    this.overflowVisible = overflowVisible
    void this.refreshGeometry(frames).catch(this.fail)
    this.recheckAnimations(frames)
    if (!pageWindowsCurrent(this.planes, this.view.devicePixelRatio, this.velocity)) {
      this.dirty = true
      if (!pageWindowsCover(this.planes, this.presenterFrames())) this.fallback({ material: 'pending' })
      if (!this.busy && !this.frame)
        this.frame = pageFrames(this.view).request('update', () => {
          this.frame = 0
          void this.update()
        })
    }
  }
  private liveCSS() {
    return this.currentStatus.material === 'css' && this.currentStatus.reason === 'unsupported-paint'
  }
  // Movement can bring previously unrelated ink into reach. Check only its
  // bounds after sending the immediate scroll scene, never recapture merely
  // because a distant spinner advanced since the last paint snapshot.
  private recheckAnimations(frames?: PageBounds[]) {
    if (!this.animations.sleeping) return
    const follows = this.animations.follows(
      this.document!, () => frames ?? this.presenterFrames(), this.invalidatePaint, this.liveCSS(),
    )
    if (follows) this.invalidate()
  }
  // Scroll has already validated these bounds in this synchronous turn. Other callers
  // (including post-upload placement) must take a fresh reading.
  private async refreshGeometry(
    coveredFrames?: PageBounds[],
    reuse = false,
    appearance?: string,
    reducedMotion?: boolean,
  ) {
    if (!this.transport || !this.active || this.deviceDown) return
    const frames = coveredFrames ?? this.presenterFrames()
    if (!coveredFrames && !pageWindowsCover(this.planes, frames)) return
    const layer = { id: 'chrome', depth: 0, attachment: { kind: 'fixed' as const } }
    for (const [id, presenter] of this.presenters) {
      const members = [...this.effects.values()].filter(
        effect => (effect.container?.id ?? effect.id) === id && effect.element.isConnected,
      )
      if (!members.length) continue
      const geometry = this.presenterGeometry(id, members)
      if (!geometry) continue
      const { bounds, anchor } = geometry
      if (
        presenter.descriptor.origin.x === bounds.x &&
        presenter.descriptor.origin.y === bounds.y &&
        presenter.descriptor.width === bounds.width &&
        presenter.descriptor.height === bounds.height
      )
        continue
      placeCanvas(presenter.canvas, bounds, anchor, presenter.canvas.parentElement ?? members[0].element)
      const next = {
        ...presenter.descriptor,
        origin: { x: bounds.x, y: bounds.y },
        fieldOrigin: { x: anchor.x, y: anchor.y },
        width: bounds.width,
        height: bounds.height,
      }
      for (const message of this.presenterMoves(presenter, next, anchor))
        void this.transport.canonical({ type: 'update-presenter', presenter: message }).catch(this.fail)
    }
    const regions = [...this.effects.values()].flatMap(entry => {
      const rect = this.screenRect(entry.element)
      if (!entry.element.isConnected || rect.width <= 0 || rect.height <= 0) return []
      return [
        {
          ...entry.descriptor,
          layer,
          frame: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        },
      ]
    })
    // Fast scroll and visual viewport moves always submit synchronously. Only an
    // admitted reuse of the same paint can skip. Compare the wire values, including
    // all region material/shape fields and the actual held container envelopes.
    const key = appearance === undefined ? '' : JSON.stringify([
      this.installedRevision, this.interactionRevision, appearance, reducedMotion,
      pageLayers(this.planes), frames, regions,
      [...this.presenters.values()].map(p => p.descriptor),
    ])
    if (reuse && key && key === this.presented && this.currentStatus.material === 'gpu') return
    this.presented = ''
    const revision = ++this.sceneRevision
    const transport = this.transport
    pageWork.scenes++
    pageWork.presents++
    await transport.canonical({
      type: 'scene',
      present: true,
      snapshot: {
        revision,
        sourceRevision: this.installedRevision,
        layers: [layer],
        scrolls: [],
        regions,
      },
    })
    // A scroll can overtake an asynchronous reply, or the transport can be replaced.
    if (revision === this.sceneRevision && transport === this.transport) this.presented = key
  }
  /** Where a presenter's glass can draw, and the element its canvas is placed in. A lone effect
   * draws inside its frame and the sample inset. A container draws around its members only,
   * never across its whole box: a container spanning a photograph would otherwise shade and
   * present millions of empty pixels every frame. A member that moves starts its field spring
   * from where it was drawn, so the envelope keeps every recent extent until that spring has
   * settled. Envelopes are kept in container coordinates, where scrolling is not movement. */
  private presenterGeometry(id: string, members: readonly PageEffect[]) {
    const container = members[0].container?.element
    const anchor = this.screenRect(container ?? members[0].element)
    const inset = contextSampleInset()
    if (!container) return { bounds: glassPresenterBounds(anchor, inset), anchor }
    const rects = members
      .map(member => this.screenRect(member.element))
      .filter(rect => rect.width > 0 && rect.height > 0)
    if (!rects.length) return undefined
    // The sample inset, plus how far a smooth union can reach past its members (morphField.ts).
    const spacing = members[0].descriptor.container?.spacing ?? 0
    const margin = inset + (spacing * (rects.length - 1)) / 4
    let envelope = {
      left: Math.min(...rects.map(rect => rect.left)) - anchor.x - margin,
      top: Math.min(...rects.map(rect => rect.top)) - anchor.y - margin,
      right: Math.max(...rects.map(rect => rect.right)) - anchor.x + margin,
      bottom: Math.max(...rects.map(rect => rect.bottom)) - anchor.y + margin,
    }
    // Scrolling moves members and container together, but their difference picks up float
    // noise; a 1/64 pt grid keeps scrolling from reading as movement.
    const grid = (value: number) => Math.round(value * 64)
    const layout = JSON.stringify(
      rects.map(rect => [rect.x - anchor.x, rect.y - anchor.y, rect.width, rect.height].map(grid)),
    )
    const now = performance.now()
    const held = this.envelopes.get(id)
    const moved = !held || held.layout !== layout
    if (held && (moved || now < held.until))
      envelope = {
        left: Math.min(envelope.left, held.envelope.left),
        top: Math.min(envelope.top, held.envelope.top),
        right: Math.max(envelope.right, held.envelope.right),
        bottom: Math.max(envelope.bottom, held.envelope.bottom),
      }
    // Whole steps keep a growing envelope from reallocating its targets on every move.
    const step = ENVELOPE_STEP_POINTS
    if (held && moved)
      envelope = {
        left: Math.floor(envelope.left / step) * step,
        top: Math.floor(envelope.top / step) * step,
        right: Math.ceil(envelope.right / step) * step,
        bottom: Math.ceil(envelope.bottom / step) * step,
      }
    // Never beyond the container's own presenter: a canvas reaching past it could widen the
    // document's scrollable overflow, which admission rejects.
    envelope = {
      left: Math.max(envelope.left, -inset),
      top: Math.max(envelope.top, -inset),
      right: Math.min(envelope.right, anchor.width + inset),
      bottom: Math.min(envelope.bottom, anchor.height + inset),
    }
    if (envelope.right <= envelope.left || envelope.bottom <= envelope.top)
      return { bounds: glassPresenterBounds(anchor, inset), anchor }
    const until = moved && held ? now + ENVELOPE_HOLD_MS : (held?.until ?? 0)
    this.envelopes.set(id, { envelope, layout, until })
    if (until > now) this.releaseEnvelopesAt(until)
    return {
      bounds: {
        x: anchor.x + envelope.left,
        y: anchor.y + envelope.top,
        width: envelope.right - envelope.left,
        height: envelope.bottom - envelope.top,
      },
      anchor,
    }
  }
  /** The update-presenter messages that move `presenter` to `next`, and records `next`. The
   * renderer reads a size-preserving move of the field origin as scrolling, which carries the
   * retained shapes along, and any resize as layout, which keeps their screen pose for the
   * morph. An envelope step resizes the presenter inside an unchanged container, so when one
   * lands in the same update as a scroll, the scroll goes first as its own translation. */
  private presenterMoves(
    presenter: { descriptor: GlassPresenter; anchorSize: string },
    next: GlassPresenter,
    anchor: DOMRect,
  ) {
    const previous = presenter.descriptor
    const anchorSize = `${anchor.width},${anchor.height}`
    const from = previous.fieldOrigin
    const to = next.fieldOrigin
    const messages: GlassPresenter[] = []
    if (
      from && to && (from.x !== to.x || from.y !== to.y) &&
      presenter.anchorSize === anchorSize &&
      (previous.width !== next.width || previous.height !== next.height)
    )
      messages.push({
        ...previous,
        origin: { x: previous.origin.x + to.x - from.x, y: previous.origin.y + to.y - from.y },
        fieldOrigin: to,
      })
    messages.push(next)
    presenter.descriptor = next
    presenter.anchorSize = anchorSize
    return messages
  }
  /** Shrinks held envelopes back to their members once their springs have settled. */
  private releaseEnvelopesAt(until: number) {
    if (this.envelopeTimer && this.envelopeTimerAt >= until) return
    this.view.clearTimeout(this.envelopeTimer)
    this.envelopeTimerAt = until
    this.envelopeTimer = this.view.setTimeout(() => {
      this.envelopeTimer = 0
      this.invalidateGeometry()
    }, until - performance.now() + 16)
  }
  /** Where the compositor shows `element`, in the viewport coordinates scrolling content uses.
   * During a rubber-band overscroll, and while Safari's toolbar moves, WebKit on iOS reports
   * fixed elements in a layout viewport that it moves with the overscroll, while the compositor
   * keeps them pinned to the screen. At page zoom 1 the visual viewport's offset is exactly
   * that difference, and zero otherwise; under pinch zoom it is a real pan and is kept. */
  private screenRect(element: Element): DOMRect {
    const rect = element.getBoundingClientRect()
    const visual = this.view.visualViewport
    if (!visual || Math.abs(visual.scale - 1) > 0.001) return rect
    if ((!visual.offsetLeft && !visual.offsetTop) || !this.pinnedToViewport(element)) return rect
    return new this.view.DOMRect(
      rect.x + visual.offsetLeft,
      rect.y + visual.offsetTop,
      rect.width,
      rect.height,
    )
  }
  /** Whether `element` is laid out against the viewport (it or an ancestor is fixed). Cached
   * until the next invalidation, because scrolling reads it for every glass element. */
  private pinnedToViewport(element: Element) {
    const cached = this.pinned.get(element)
    if (cached !== undefined) return cached
    let pinned = false
    for (let node: Element | null = element; node && !pinned; node = node.parentElement)
      pinned = this.view.getComputedStyle(node).position === 'fixed'
    this.pinned.set(element, pinned)
    return pinned
  }
  private presenterFrames() {
    return [...this.effects.values()].map(entry =>
      glassPresenterBounds(this.screenRect(entry.container?.element ?? entry.element), contextSampleInset()),
    )
  }
  private releaseRenderer() {
    this.sentAppearance = ''
    this.planes = []
    // A new transport brings a new renderer and device.
    this.deviceDown = false
    this.presented = ''
    const transport = this.transport
    if (transport) {
      const closed = transport.close()
      this.draining = Promise.all([this.draining, closed]).then(() => {})
    }
    this.transport = undefined
    this.ready = undefined
    for (const { canvas } of this.presenters.values()) canvas.remove()
    this.presenters.clear()
    this.envelopes.clear()
  }
  private async update() {
    if (!this.active || this.failed || this.deviceDown) return
    const started = traceStageStart()
    this.busy = true
    this.dirty = false
    const paintCheck = this.paintCheck
    this.paintCheck = false
    // Only another provider's glass moved: nothing this provider samples or shows changed,
    // unless that move repainted the page.
    const foreignOnly = this.foreignCheck && !paintCheck && !this.geometryDirty && !this.sourceDirty &&
      this.currentStatus.material === 'gpu'
    this.foreignCheck = false
    const generation = this.generation
    const sourceGeneration = this.sourceGeneration
    // Only a source change makes a new capture stale: glass that moved or re-registered while it
    // was rasterized or uploaded keeps it, and the next update places the glass again. An update
    // that reuses the installed capture is cheap, and its light paint check below relies on any
    // event during it starting another update, so for it every invalidation counts.
    let followAnimations = false
    let reused = false
    const stale = () =>
      !this.active ||
      (reused ? generation !== this.generation : sourceGeneration !== this.sourceGeneration)
    try {
      const scope = this.options.scope ? this.options.scope.current : this.document!.body
      if (!scope) {
        this.fallback({ material: 'pending', reason: 'scope' })
        return
      }
      if (this.document!.hidden) {
        this.fallback({ material: 'pending', reason: 'hidden' })
        return
      }
      if (this.options.mode === 'css') {
        this.fallback({ material: 'css', reason: 'author' })
        return
      }
      if (
        this.view.matchMedia('(prefers-reduced-transparency: reduce)').matches ||
        this.view.matchMedia('(prefers-contrast: more)').matches
      ) {
        this.fallback({ material: 'opaque', reason: 'accessibility' })
        return
      }
      if (!this.view.navigator.gpu) {
        this.fallback({ material: 'css', reason: 'capability' }, new Error('WebGPU is unavailable'))
        return
      }
      // Only live effects that can use GPU paint need animation sampling. An unrelated
      // spinner must not keep a CSS, accessibility, hidden or empty provider awake.
      followAnimations = this.effects.size > 0
      const entries = [...this.effects.values()].filter(entry => {
        const rect = entry.element.getBoundingClientRect()
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          this.view.getComputedStyle(entry.element).visibility !== 'hidden'
        )
      })
      if (!entries.length) {
        this.releaseRenderer()
        this.status({ material: 'pending' })
        return
      }
      if (entries.some(entry => !scope.contains(entry.element)))
        throw new UnsupportedPaint(scope, 'effect outside capture scope')
      const frames = entries.map(entry => this.screenRect(entry.element))
      const allGlass = [...this.document!.querySelectorAll<HTMLElement>('[data-glass-effect]')]
      const admit = (
        planes: readonly PagePlane[],
      ) => {
        // Effects share ancestors and every pair of glass is checked, so each element's style
        // and box is read once per admission (they cannot change while it runs).
        const admittedAncestors = new Set<HTMLElement>()
        const positions = new Map<HTMLElement, string>()
        const position = (element: HTMLElement) => {
          let value = positions.get(element)
          if (value === undefined) {
            value = this.view.getComputedStyle(element).position
            positions.set(element, value)
          }
          return value
        }
        const visibleGlass = allGlass
          .filter(other => !glassOwners.has(other) || glassOwners.get(other) === this)
          .filter(other => this.view.getComputedStyle(other).visibility !== 'hidden')
          .map(other => ({ other, rect: other.getBoundingClientRect() }))
          .filter(({ rect }) => rect.width > 0 && rect.height > 0)
        for (let index = 0; index < entries.length; index++) {
          const entry = entries[index]
          for (
            let ancestor: HTMLElement | null = entry.element;
            ancestor && !admittedAncestors.has(ancestor);
            ancestor = ancestor.parentElement
          ) {
            const style = this.view.getComputedStyle(ancestor)
            if (
              style.transform !== 'none' ||
              style.perspective !== 'none' ||
              Number(style.opacity) !== 1 ||
              style.filter !== 'none' ||
              style.mixBlendMode !== 'normal' ||
              style.maskImage !== 'none'
            )
              throw new UnsupportedPaint(ancestor, 'effect ancestor compositing')
            admittedAncestors.add(ancestor)
          }
          for (const { other, rect } of visibleGlass) {
            if (other === entry.element) continue
            const support = otherGlassSupport(entry.element, other, planes, position)
            if (
              rect.left < support.x + support.width &&
              rect.right > support.x &&
              rect.top < support.y + support.height &&
              rect.bottom > support.y
            )
              throw new UnsupportedPaint(other, 'other glass in sampled support')
          }
        }
      }
      const resolution = this.view.devicePixelRatio
      // Every provider of this page reads the same snapshot in a frame (frames.ts).
      const paintState = pageFrames(this.view).shared(scope, () =>
        pagePaintState(scope, this.glassLocal ? this.paintState : undefined),
      )
      const reuse = !paintState.container && !this.sourceDirty && samePagePaint(this.paintState, paintState) &&
        pageWindowsCurrent(this.planes, resolution, this.velocity) &&
        pagePaintCovers(this.planes, this.presenterFrames())
      reused = reuse
      if (reuse) admit(this.planes)
      else if ((paintCheck || foreignOnly) && !samePagePaint(this.paintState, paintState)) {
        // The page really repainted: from here this is a source change, as after invalidate().
        this.sourceDirty = true
        this.fallback({ material: 'pending' })
      } else if (this.geometryDirty || !pagePaintCovers(this.planes, this.presenterFrames()))
        this.fallback({ material: 'pending' })
      const revision = reuse ? this.installedRevision : ++this.revision
      // Hidden glass shows its CSS material until the capture is installed, so a capture that is
      // not replacing visible glass is spread over frames instead of holding one.
      const spread = this.currentStatus.material === 'gpu' ? undefined : { stale }
      if (!reuse) pageWork.captures++
      const capture = reuse ? { planes: this.planes, images: [] } : await capturePagePlanes(
        scope,
        frames,
        resolution,
        revision,
        this.planes,
        this.velocity,
        admit,
        this.presenterFrames(),
        { spread },
      )
      if (stale()) {
        for (const { image } of capture.images) image.close()
        return
      }
      await this.draining
      if (stale()) {
        for (const { image } of capture.images) image.close()
        return
      }
      if (!this.transport) {
        this.transport = new PageTransport(this.fail, this.view, {
          lost: this.deviceLost,
          restored: this.deviceRestored,
        })
        const transport = this.transport
        this.ready = (async () => {
          await transport.request({ type: 'capability' })
          await transport.canonical({
            type: 'initialize',
            protocol: GLASS_RENDERER_PROTOCOL,
            appearance: this.appearance(),
            reducedMotion: this.view.matchMedia('(prefers-reduced-motion: reduce)').matches,
          })
        })()
      }
      const transport = this.transport
      try {
        await this.ready
      } catch (error) {
        for (const { image } of capture.images) image.close()
        throw error
      }
      if (stale()) {
        for (const { image } of capture.images) image.close()
        return
      }
      const appearance = this.appearance()
      const reducedMotion = this.view.matchMedia('(prefers-reduced-motion: reduce)').matches
      const appearanceKey = appearance + reducedMotion
      if (this.sentAppearance !== appearanceKey) {
        await transport.canonical({ type: 'appearance', value: appearance, reducedMotion })
        if (transport === this.transport && !this.deviceDown) this.sentAppearance = appearanceKey
      }
      const groups = new Map<string, PageEffect[]>()
      for (const entry of entries) {
        const id = entry.container?.id ?? entry.id
        const members = groups.get(id) ?? []
        members.push(entry)
        groups.set(id, members)
      }
      for (const [id, existing] of this.presenters)
        if (!groups.has(id)) {
          await transport.canonical({ type: 'detach-presenter', id })
          existing.canvas.remove()
          this.presenters.delete(id)
          this.envelopes.delete(id)
        }
      for (const [id, members] of groups) {
        const element = members[0].container?.element ?? members[0].element
        const rect = this.screenRect(element)
        const { bounds, anchor } = this.presenterGeometry(id, members) ?? {
          bounds: glassPresenterBounds(rect, contextSampleInset()),
          anchor: rect,
        }
        const descriptor: GlassPresenter = {
          id,
          layerId: 'chrome',
          regionIds: members.map(member => member.id),
          origin: { x: bounds.x, y: bounds.y },
          fieldOrigin: { x: anchor.x, y: anchor.y },
          width: bounds.width,
          height: bounds.height,
          resolution,
        }
        const existing = this.presenters.get(id)
        if (existing) {
          placeCanvas(existing.canvas, bounds, anchor, element)
          if (JSON.stringify(existing.descriptor) === JSON.stringify(descriptor)) {
            existing.anchorSize = `${anchor.width},${anchor.height}`
            continue
          }
          for (const message of this.presenterMoves(existing, descriptor, anchor))
            await transport.canonical({ type: 'update-presenter', presenter: message })
        } else {
          const canvas = this.document!.createElement('canvas')
          canvas.setAttribute('data-glass-owned', '')
          canvas.setAttribute('aria-hidden', 'true')
          canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:-1;visibility:hidden'
          element.prepend(canvas)
          placeCanvas(canvas, bounds, anchor, element)
          this.presenters.set(id, { canvas, descriptor, anchorSize: `${anchor.width},${anchor.height}` })
          const offscreen = canvas
          await transport.canonical(
            { type: 'attach-presenter', presenter: descriptor, canvas: offscreen },
            [],
          )
        }
      }
      this.planes = capture.planes
      if (!pageWindowsCover(this.planes, this.presenterFrames())) {
        for (const { image } of capture.images) image.close()
        this.fallback({ material: 'pending' })
        this.sourceDirty = true
        this.glassLocal = false
        this.dirty = true
        return
      }
      this.installedRevision = revision
      if (!reuse) await transport.request(
        {
          type: 'source-images',
          revision,
          images: capture.images,
          layers: pageLayers(this.planes),
          backdrop: {
            regions: true,
            key: capture.images[0].key,
            revision,
            appearance: this.appearance(),
            reducedMotion: this.view.matchMedia('(prefers-reduced-motion: reduce)').matches,
            resolution,
          },
        },
        capture.images.map(entry => entry.image),
      )
      if (!pageWindowsCover(this.planes, this.presenterFrames())) {
        this.fallback({ material: 'pending' })
        this.sourceDirty = true
        this.glassLocal = false
        this.dirty = true
        return
      }
      await this.refreshGeometry(undefined, reuse, appearance, reducedMotion)
      if (stale()) return
      // Async renderer work can span hover, CSSOM and Web Animation paint changes.
      // Never publish a bitmap paired with a snapshot from before those changes. A reused
      // capture is kept while glass moves, often every frame: hover, animation and DOM changes
      // during its update arrive as events that start another update, so it only needs to see
      // a CSSOM edit, which nothing announces.
      let repainted: boolean
      if (reuse) repainted = pageStyleRules(this.document!).rules !== paintState.rules
      else {
        const after = pagePaintState(scope, this.glassLocal ? paintState : undefined)
        repainted = !samePagePaint(paintState, after)
        // A strip capture can span several frames. An animated leaf present
        // at both ends could not have been rasterized (admission rejects it).
        // Its changing matrix must not invalidate every upload when its whole
        // sweep still misses the lens. Check every other snapshot field as usual.
        if (repainted && paintState.animatedLeaves.size &&
          !this.animations.follows(this.document!, () => this.presenterFrames(), this.invalidatePaint))
          repainted = !samePagePaint(paintState, after, this.animations.distant)
      }
      if (repainted) {
        this.invalidate()
        return
      }
      this.glassLocal = false
      this.paintState = paintState
      this.sourceDirty = false
      this.geometryDirty = false
      for (const { canvas } of this.presenters.values()) canvas.style.visibility = 'visible'
      this.imageRetries = 0
      // A capture succeeded: a retry still pending from an earlier interrupted check would hide
      // this glass and capture again for nothing.
      this.view.clearTimeout(this.imageRetryTimer)
      this.imageRetryTimer = 0
      this.status({ material: 'gpu' })
    } catch (error) {
      if (!this.active || generation !== this.generation) return
      if (error instanceof UnsupportedPaint) {
        const loading = error.reason === 'image pending'
        if (loading) this.awaitImage(error.element as HTMLImageElement)
        const retrying = error.reason === IMAGE_FETCH_INTERRUPTED && this.retryInterruptedImage()
        const pending = loading || retrying
        this.fallback(
          {
            material: pending ? 'pending' : 'css',
            reason: 'unsupported-paint',
            element: error.element,
            detail: error.reason,
          },
          pending ||
            error.reason === 'image origin is not readable' ||
            error.reason === IMAGE_FETCH_INTERRUPTED
            ? undefined
            : error,
        )
      } else this.fail(error instanceof Error ? error : new Error(String(error)))
    } finally {
      traceStage('page-update', started)
      this.busy = false
      const animated =
        followAnimations &&
        this.active &&
        !this.failed &&
        !this.document!.hidden &&
        this.animations.follows(
          this.document!, () => this.presenterFrames(), this.invalidatePaint, this.liveCSS(),
        )
      if ((this.dirty || animated) && this.active && !this.failed && !this.frame && !this.document!.hidden)
        this.frame = pageFrames(this.view).request('update', () => {
          this.frame = 0
          void this.update()
        })
    }
  }
  /** Captures again, without input, after the network interrupted an image check: the image
   * itself loaded, so its server works. Gives up as CSS after a few backed-off attempts. */
  private retryInterruptedImage() {
    if (this.imageRetries >= IMAGE_RETRY_LIMIT) return false
    const delay = IMAGE_RETRY_MS * 2 ** this.imageRetries
    this.imageRetries++
    this.view.clearTimeout(this.imageRetryTimer)
    this.imageRetryTimer = this.view.setTimeout(() => {
      this.imageRetryTimer = 0
      this.invalidate()
    }, delay)
    return true
  }
  private awaitImage(image: HTMLImageElement) {
    if (this.pendingImages.has(image)) return
    const finish = () => {
      if (!this.pendingImages.delete(image)) return
      image.removeEventListener('load', loaded)
      image.removeEventListener('error', finish)
      this.invalidate()
    }
    const loaded = () => { void image.decode().then(finish, finish) }
    image.addEventListener('load', loaded)
    image.addEventListener('error', finish)
    this.pendingImages.set(image, () => {
      image.removeEventListener('load', loaded)
      image.removeEventListener('error', finish)
    })
    // decode also resolves images whose load event preceded this capture.
    void image.decode().then(finish, () => {
      if (image.complete) finish()
    })
  }
  private appearance(): 'light' | 'dark' {
    return this.options.appearance && this.options.appearance !== 'system'
      ? this.options.appearance
      : this.view.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
  }
  dispose() {
    this.active = false
    this.animations.reset()
    for (const cleanup of this.pendingImages.values()) cleanup()
    this.pendingImages.clear()
    this.generation++
    if (this.document) {
      this.view.cancelAnimationFrame(this.scrollFrame)
      pageFrames(this.view).cancel(this.frame)
      this.view.clearTimeout(this.envelopeTimer)
      this.envelopeTimer = 0
      this.view.clearTimeout(this.imageRetryTimer)
      this.imageRetryTimer = 0
    }
    this.frame = 0
    for (const cleanup of this.cleanups.splice(0)) cleanup()
    this.releaseRenderer()
  }
}
