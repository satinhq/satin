import { useContext, useLayoutEffect, useRef, useState } from 'react'
import { partitionMaterialFrame } from '../glass/partitionMorph.ts'
import {
  GlassContainerMembership,
  GlassEffect,
  GlassEffectContainer,
} from '../glass/GlassEffect.tsx'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { Glass, glassRadius } from '../glass/regions.ts'
import { NAVIGATION_CHROME_DISSOLVE } from './chromeCurves.ts'
import { ToolbarGlassMotion, toolbarCarriedContent } from './toolbarGlassMotion.ts'
import { toolbarCorrespondence, type ToolbarPair } from './toolbarCorrespondence.ts'
import { toolbarMotionAnimation } from './toolbarMotionOwner.ts'
import {
  glassApertureInFrame,
  glassShapeTrack,
  setGlassShapeTrack,
} from '../glass/shapeTrackRegistry.ts'
import { shapeTrackClock } from '../glass/shapeTrack.ts'
import {
  bindToolbarMaterialContent,
  bindToolbarMaterialRun,
  toolbarMaterialItems,
  toolbarMaterialRuns,
  toolbarMaterials,
  toolbarSearchHidden,
  type ToolbarMaterial,
} from '../glass/toolbarMaterialContext.ts'

type Placement = 'leading' | 'trailing' | 'principal' | 'bottom'
type Size = { width: number; height: number }
type Frame = Size & { x: number; y: number }
type Item = {
  key: string
  placement: Placement
  index: number
  /** The shared field of a slot that splits or merges during this transition. */
  union?: string
  frame: Frame
  canvasFrame: Frame
  radius: number
  opacity: number
  material: ToolbarMaterial
  content: HTMLElement
}
const placements: Placement[] = ['leading', 'trailing', 'principal', 'bottom']

/** Toolbar material and ink share this borderless, local containing block.
 * Viewport rects include the sheet's translation and content scale. Undo those
 * once at measurement, then let their common DOM ancestors carry both paints.
 * A fixed presenter would instead apply a transformed sheet's origin twice.
 *
 * WebKit can sample a running presentation animation anew between two reads in the same
 * frame, with no write in between (Catalyst, sheet entrance: the container moved 2.42 pt
 * between two consecutive reads, about 0.8 ms of travel). An item read across that step
 * would be placed off its label, so its frame is only taken from reads one sample answered:
 * the container reads on both sides of the item must agree. */
function itemFrame(content: HTMLElement, container: HTMLElement, layout: Size): Frame {
  for (let attempt = 1; ; attempt++) {
    const before = container.getBoundingClientRect()
    const rect = content.getBoundingClientRect()
    const after = container.getBoundingClientRect()
    const oneSample =
      before.left === after.left &&
      before.top === after.top &&
      before.width === after.width &&
      before.height === after.height
    // A second step within one item's three reads would need two resamples in well under a
    // millisecond; the third attempt is a guard, not a path that is expected to run.
    if (oneSample || attempt === 3) {
      const scaleX = after.width / layout.width || 1
      const scaleY = after.height / layout.height || 1
      const translation = toolbarCarriedContent.has(content)
        ? getComputedStyle(content)
            .translate.split(' ')
            .map(value => parseFloat(value) || 0)
        : [0, 0]
      return {
        x: (rect.left - after.left) / scaleX - translation[0]!,
        y: (rect.top - after.top) / scaleY - (translation[1] ?? 0),
        width: rect.width / scaleX,
        height: rect.height / scaleY,
      }
    }
  }
}

/** The padding between a merged capsule and its members' boxes (styles.css: 4 pt in the
 * navigation bar, 5 pt in the bottom bar). A single item's box is its capsule. */
function runPadding(run: readonly HTMLElement[], placement: Placement) {
  if (run.length === 1) return 0
  return placement === 'bottom' ? 5 : 4
}

/** A run of merged items: one capsule around its members, whose margins carry the capsule's
 * padding. */
function runFrame(
  run: readonly HTMLElement[],
  placement: Placement,
  frameOf: (content: HTMLElement) => Frame,
): Frame {
  if (run.length === 1) return frameOf(run[0]!)
  const frames = run.map(frameOf)
  const pad = runPadding(run, placement)
  const left = Math.min(...frames.map(frame => frame.x)) - pad
  const top = Math.min(...frames.map(frame => frame.y)) - pad
  const right = Math.max(...frames.map(frame => frame.x + frame.width)) + pad
  const bottom = Math.max(...frames.map(frame => frame.y + frame.height)) + pad
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** The scale a run's dissolve has on it now (transitionChrome.ts slotScaleTargets: every member
 * scales by the same amount about the capsule's centre). */
function dissolveScale(run: readonly HTMLElement[]) {
  const scale = parseFloat(getComputedStyle(run[0]!).scale)
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/** A run's capsule as laid out, without its dissolve's scale. A place both screens occupy keeps
 * one capsule while only the symbols dissolve (native), so its glass must not swell with them. */
function restingFrame(
  run: readonly HTMLElement[],
  placement: Placement,
  frameOf: (content: HTMLElement) => Frame,
): Frame {
  const frame = runFrame(run, placement, frameOf)
  const scale = dissolveScale(run)
  if (scale === 1) return frame
  const pad = runPadding(run, placement)
  const width = (frame.width - 2 * pad) / scale + 2 * pad
  const height = (frame.height - 2 * pad) / scale + 2 * pad
  return {
    x: frame.x + (frame.width - width) / 2,
    y: frame.y + (frame.height - height) / 2,
    width,
    height,
  }
}

function runMaterial(run: readonly HTMLElement[] | undefined): ToolbarMaterial | undefined {
  const material = run && toolbarMaterials.get(run[0]!)
  if (!material || run.length === 1) return material
  return { ...material, shape: 'capsule', press: 'bar' }
}

function slotOpacity(slot: HTMLElement | undefined) {
  return slot ? Number(getComputedStyle(slot).opacity || 1) : 0
}

/** A visible back control's glass circle: during a push from (or pop to) a root with a leading
 * glass item, both share one spot and the back control's glass carries the circle. */
function backGlassFrame(
  visual: HTMLElement | null,
  frameOf: (content: HTMLElement) => Frame,
): Frame | undefined {
  return visual ? frameOf(visual) : undefined
}

let measuredFrame = 0
/** Whether chrome the glass is measured from is animating: the back control's visual or a bar
 * slot (a leading glass swap's swell, whose tail outlives its transition, or a dissolve). WebKit
 * answers rect reads with an element's pre-animation box while only compositor-run animations
 * change it (Catalyst, pop to a root: the swelling circle read 44 pt while its scale was 1.2), and
 * glass regions are drawn from those rects. A style write each measured frame makes every later
 * read this frame see the animated box. */
function refreshAnimatedChrome(elements: readonly HTMLElement[]) {
  let animating = false
  for (const element of elements) {
    if (
      ['opacity', 'scale', 'transform'].some(property =>
        toolbarMotionAnimation(element, property as 'opacity' | 'scale' | 'transform'),
      )
    )
      continue
    // A forward fill remains in getAnimations even after its last changing frame.
    const running = element
      .getAnimations?.()
      .some(animation => animation.pending || animation.playState === 'running')
    if (running) {
      element.style.setProperty('--satin-measured-frame', String(++measuredFrame % 1024))
      animating = true
    } else if (element.style.getPropertyValue('--satin-measured-frame'))
      element.style.removeProperty('--satin-measured-frame')
  }
  return animating
}

function mostlyCovers(cover: Frame, item: Frame) {
  const width = Math.min(cover.x + cover.width, item.x + item.width) - Math.max(cover.x, item.x)
  const height = Math.min(cover.y + cover.height, item.y + item.height) - Math.max(cover.y, item.y)
  return width > 0 && height > 0 && width * height > 0.5 * item.width * item.height
}

/** A capsule keeps one glass for as long as its content run lasts. A morph pair shares the
 * outgoing run's glass, a departing run keeps its own until it leaves, and the incoming run
 * keeps the pair's glass at rest. Glass already on screen claims its key before arrivals do.
 * (Keys by position handed a departing capsule's glass to its neighbour when a transition
 * began, and the departing ink showed without material until a new glass was presented.) */
function assignGlassKeys(
  pairs: readonly ToolbarPair[],
  owners: WeakMap<HTMLElement, string>,
  newKey: () => string,
) {
  const used = new Set<string>()
  const claim = (run: readonly HTMLElement[]) => {
    const key = owners.get(run[0]!)
    if (key === undefined || used.has(key)) return undefined
    used.add(key)
    return key
  }
  const keys = new Map<ToolbarPair, string>()
  for (const pair of pairs) if (pair.start) keys.set(pair, claim(pair.start) ?? newKey())
  for (const pair of pairs) if (!pair.start && pair.end) keys.set(pair, claim(pair.end) ?? newKey())
  for (const [pair, key] of keys) {
    if (pair.start) owners.set(pair.start[0]!, key)
    if (pair.end) owners.set(pair.end[0]!, key)
  }
  return keys
}

/** Each capsule's glass is one persistent region, shared by a morph pair, including its live shape. */
export function ToolbarGlass() {
  const root = useRef<HTMLDivElement>(null)
  const liquid = useContext(MaterialEffectContext)
  const [occupied, setOccupied] = useState<Item[]>([])
  const occupiedKeys = useRef('')
  const glassOwners = useRef(new WeakMap<HTMLElement, string>())
  const glassCount = useRef(0)
  const frames = useRef(new Map<string, Item>())
  const transitionOrigins = useRef(new Map<string, Item>())
  const transitionKey = useRef('')
  const inheritedAnimations = useRef(new Set<Animation>())
  // Observer subscriptions can change while a capsule's chrome tail is running.
  // Its transaction belongs to the mounted material, not to that subscription.
  const motions = useRef(new Map<HTMLElement, ToolbarGlassMotion>()).current
  useLayoutEffect(
    () => () => {
      for (const motion of motions.values()) motion.clear()
      motions.clear()
    },
    [motions],
  )
  useLayoutEffect(() => {
    const header = root.current?.closest<HTMLElement>('[data-satin-navigation-chrome]')
    if (!header) return
    // While its presentation moves (entrance, drag, dismissal), layout inside the sheet can still
    // settle under a transform no observer sees. Measure every frame until the motion ends.
    const presentation = header.closest('dialog')
    const presenting = () => presentation?.hasAttribute('data-satin-presentation-moving') === true
    let animationFrame = 0
    const measure = () => {
      animationFrame = 0
      const container = root.current
      if (!container || document.hidden) return
      const style = getComputedStyle(container)
      // Untransformed size: the scale is read from the same sample as each item's origin.
      const layout = { width: parseFloat(style.width), height: parseFloat(style.height) }
      // A run can supply both an endpoint and the current material. Reuse its
      // coherent local sample within this pass; resample on the next frame so
      // sheet layout changes and interrupted navigation remain observable.
      const measuredFrames = new Map<HTMLElement, Frame>()
      const frameOf = (content: HTMLElement) => {
        let frame = measuredFrames.get(content)
        if (!frame) {
          frame = itemFrame(content, container, layout)
          measuredFrames.set(content, frame)
        }
        return frame
      }
      const toolbars = [...header.querySelectorAll<HTMLElement>('[data-satin-entry-toolbar]')]
      const outgoing = toolbars
        .filter(toolbar => toolbar.dataset.satinToolbarMotion === 'outgoing')
        .reverse()
      const incoming = toolbars.find(toolbar => toolbar.dataset.satinToolbarMotion === 'incoming')
      const active = toolbars.find(toolbar => toolbar.dataset.satinEntryToolbarActive === 'true')
      const key =
        incoming && outgoing.length
          ? `${outgoing.map(toolbar => toolbar.dataset.satinEntryToolbar).join(',')}:${incoming.dataset.satinEntryToolbar}`
          : ''
      if (!key) {
        inheritedAnimations.current = new Set(
          toolbars.flatMap(toolbar =>
            [...toolbar.querySelectorAll<HTMLElement>('[data-satin-navigation-toolbar-slot]')]
              .map(slot => toolbarMotionAnimation(slot, 'opacity'))
              .filter((animation): animation is Animation => animation !== undefined),
          ),
        )
      }
      if (key !== transitionKey.current) {
        const at = shapeTrackClock()
        transitionOrigins.current = key
          ? new Map(
              [...frames.current].map(([itemKey, item]) => {
                const owner = container.querySelector<HTMLElement>(
                  `[data-satin-toolbar-glass-key="${itemKey}"]`,
                )
                if (!owner || !glassShapeTrack(owner)) return [itemKey, item]
                const aperture = glassApertureInFrame(
                  owner,
                  {
                    x: parseFloat(owner.style.left),
                    y: parseFloat(owner.style.top),
                    width: parseFloat(owner.style.width),
                    height: parseFloat(owner.style.height),
                  },
                  at,
                )
                return [itemKey, { ...item, frame: aperture, radius: aperture.radius }]
              }),
            )
          : new Map()
        transitionKey.current = key
      }
      const next: Item[] = []
      const backVisual = header.querySelector<HTMLElement>(
        '[data-satin-navigation-back-visible="true"] [data-satin-navigation-back-visual]',
      )
      const chromeAnimating = refreshAnimatedChrome([
        ...(backVisual ? [backVisual] : []),
        ...header.querySelectorAll<HTMLElement>('[data-satin-navigation-toolbar-slot]'),
        // A slot's items carry its dissolve's scale (transitionChrome.ts slotScaleTargets).
        ...header.querySelectorAll<HTMLElement>(
          '[data-satin-navigation-toolbar-slot] [data-satin-glass-slot-content]',
        ),
      ])
      const backGlass = backGlassFrame(backVisual, frameOf)
      for (const placement of placements) {
        const stableCanvas = placement === 'bottom' && layout.width > 0
        const selector = `[data-satin-navigation-toolbar-slot="${placement}"]:not([data-satin-rail-occluded])`
        // A screen presenting search has given its items way to the field: it owns no glass.
        const slot = (toolbar: HTMLElement | undefined) =>
          toolbar && !toolbarSearchHidden(toolbar)
            ? (toolbar.querySelector<HTMLElement>(selector) ?? undefined)
            : undefined
        // Pop-to-root carries the nearest outgoing screen that actually owns this placement.
        const outgoingSlot = outgoing
          .map(slot)
          .find(candidate => toolbarMaterialItems(candidate).length)
        // Covered intermediate screens may contribute a missing placement, never duplicate ink
        // over the nearest outgoing screen's occupied placement.
        for (const toolbar of toolbars) {
          const candidate = slot(toolbar)
          if (!candidate) continue
          const suppressed = key && outgoing.includes(toolbar) && candidate !== outgoingSlot
          const visibility = suppressed ? 'hidden' : ''
          if (candidate.style.visibility !== visibility) candidate.style.visibility = visibility
        }
        const incomingSlot = slot(incoming)
        const activeSlot = slot(active)
        const starts = toolbarMaterialRuns(outgoingSlot)
        const ends = toolbarMaterialRuns(incomingSlot)
        const settled = toolbarMaterialRuns(activeSlot)
        const incomingAnimation = toolbarMotionAnimation(incomingSlot, 'opacity')
        // An explicitly held pose can exist without a running animation after
        // interruption. The default fully-visible layout is not such a pose.
        const heldOpacity = incomingSlot?.style.opacity
        const heldPose = heldOpacity !== undefined && heldOpacity !== '' && Number(heldOpacity) < 1
        const preparing = Boolean(
          key &&
          ((!incomingAnimation && !heldPose) ||
            (incomingAnimation && inheritedAnimations.current.has(incomingAnimation))),
        )
        const pairs: ToolbarPair[] = key
          ? toolbarCorrespondence(starts, ends, run => restingFrame(run, placement, frameOf))
          : settled.map((end, index) => ({ start: undefined, startIndex: undefined, end, index }))
        const glassKeys = assignGlassKeys(
          pairs,
          glassOwners.current,
          () => `${placement}:${++glassCount.current}`,
        )
        for (const pair of pairs) {
          const { start, end, index, partition, splitFrom, mergeInto, splitting } = pair
          const itemKey = glassKeys.get(pair)!
          const content = end ?? start
          if (!content) continue
          const startMaterial = runMaterial(start)
          const endMaterial = runMaterial(end)
          const progress = key ? (preparing ? 0 : slotOpacity(incomingSlot)) : 1
          const material = (key
            ? progress > 0.5
              ? (endMaterial ?? startMaterial)
              : (startMaterial ?? endMaterial)
            : runMaterial(content)) ?? {
            glass: Glass.regular.interactive(),
            shape: 'capsule' as const,
            press: 'bar' as const,
          }
          // Only a place both screens occupy morphs, between its resting capsules. An item that
          // only leaves or only arrives stays on its own measured frame, which carries its
          // dissolve's scale: native scales that item's platter with its symbol.
          const branch = splitFrom ? 'split' : mergeInto ? 'merge' : undefined
          const morphing = Boolean((start && end) || branch)
          const frameFor = morphing ? restingFrame : runFrame
          const startFrame = start && frameFor(start, placement, frameOf)
          const endFrame = end && frameFor(end, placement, frameOf)
          const previous = start ? transitionOrigins.current.get(itemKey) : undefined
          const origin =
            previous?.frame ??
            startFrame ??
            (splitFrom && restingFrame(splitFrom, placement, frameOf)) ??
            endFrame
          const target =
            endFrame ?? (mergeInto && restingFrame(mergeInto, placement, frameOf)) ?? startFrame
          let frame = runFrame(content, placement, frameOf)
          let opacity = 1
          let radius = glassRadius(material.shape, frame.width, frame.height)
          if (key && origin && target) {
            const from = morphing ? origin : target
            frame = {
              x: from.x + (target.x - from.x) * progress,
              y: from.y + (target.y - from.y) * progress,
              width: from.width + (target.width - from.width) * progress,
              height: from.height + (target.height - from.height) * progress,
            }
            const targetRadius = glassRadius(
              (endMaterial ?? startMaterial ?? material).shape,
              target.width,
              target.height,
            )
            const originRadius = morphing
              ? (previous?.radius ??
                glassRadius(
                  (startMaterial ?? endMaterial ?? material).shape,
                  from.width,
                  from.height,
                ))
              : targetRadius
            radius = originRadius + (targetRadius - originRadius) * progress
            // A place both screens occupy keeps its one capsule fully shown: native's glass
            // there neither fades nor blurs while its symbols dissolve in place (iOS 27.0,
            // identical "…" and bottom "+": centres within 0.33 pt through push and pop).
            if (!start) opacity = progress
            else if (!end) opacity = slotOpacity(outgoingSlot)
          }
          if (key && branch && origin && target) {
            frame = partitionMaterialFrame(
              branch === 'split' ? origin : target,
              branch === 'split' ? target : origin,
              // A preparing transition holds every capsule where it was, merge branches too:
              // the branch's ink is not clipped until its motion starts.
              branch === 'split' ? progress : preparing ? 1 : slotOpacity(outgoingSlot),
              branch,
            )
            radius = glassRadius(material.shape, frame.width, frame.height)
            opacity = 1
          }
          // One circle, never two stacked: the back control's glass draws it (transitionChrome.ts
          // leadingGlassSwap cross-fades only the symbols).
          if (placement === 'leading' && backGlass && mostlyCovers(backGlass, frame)) opacity = 0
          const inkRun = key && progress <= 0.5 ? (start ?? end!) : content
          const ink = inkRun[0]!
          const item = {
            key: itemKey,
            placement,
            index,
            // Only a splitting or merging slot needs a shared field. All other glass stays
            // standalone, so a bar at rest or under a moving sheet does no field work.
            union: key && partition !== undefined ? `${placement}:${partition}` : undefined,
            frame,
            canvasFrame: stableCanvas
              ? {
                  ...frame,
                  x: 0,
                  width: layout.width,
                  ...(branch && origin && target
                    ? {
                        y: Math.min(origin.y, target.y),
                        height:
                          Math.max(origin.y + origin.height, target.y + target.height) -
                          Math.min(origin.y, target.y),
                      }
                    : {}),
                }
              : frame,
            radius,
            opacity,
            material,
            content: ink,
          }
          next.push(item)
          frames.current.set(itemKey, item)
          const owner = root.current?.querySelector<HTMLElement>(
            `[data-satin-toolbar-glass-key="${itemKey}"]`,
          )
          if (!owner) continue
          bindToolbarMaterialContent(owner, ink)
          bindToolbarMaterialRun(owner, [...(start ?? []), ...(end ?? [])])
          // A menu emerging from any member takes the run's whole capsule with it.
          const emerged = inkRun.some(member =>
            Boolean(
              member.closest('[data-satin-menu-emerged="true"]') ||
              member.querySelector('[data-satin-menu-emerged="true"]'),
            ),
          )
          let motion = motions.get(owner)
          if (!motion) {
            motion = new ToolbarGlassMotion(owner)
            motions.set(owner, motion)
          }
          const moving = motion.update({
            slot: preparing ? undefined : key ? (end ? incomingSlot : outgoingSlot) : activeSlot,
            content: content[0]!,
            from: origin ?? frame,
            to: branch ? (target ?? frame) : restingFrame(content, placement, frameOf),
            morph: Boolean(key && morphing),
            partition: key ? branch : undefined,
            preserveSymbols: !splitting,
            canvasWidth: stableCanvas ? layout.width : undefined,
            ink: [
              ...(start ?? []).map(element => ({
                element,
                frame: frameOf(element),
                incoming: false,
              })),
              ...(end ?? []).map(element => ({ element, frame: frameOf(element), incoming: true })),
            ],
            padding: runPadding(content, placement),
            shape: material.shape,
            fromRadius:
              previous?.radius ??
              (origin &&
                glassRadius((startMaterial ?? material).shape, origin.width, origin.height)),
            toRadius: glassRadius(
              (endMaterial ?? startMaterial ?? material).shape,
              (endFrame ?? startFrame ?? frame).width,
              (endFrame ?? startFrame ?? frame).height,
            ),
            hidden:
              emerged || (placement === 'leading' && !!backGlass && mostlyCovers(backGlass, frame)),
          })
          const style = {
            left: `${item.canvasFrame.x}px`,
            top: `${item.canvasFrame.y}px`,
            width: `${item.canvasFrame.width}px`,
            height: `${item.canvasFrame.height}px`,
            borderRadius: `${radius}px`,
            opacity: String(emerged ? 0 : opacity),
            // A leaving or arriving item's dissolve (chromeCurves.ts chromeDissolve) blurs its
            // ink; the platter blurs with it. Its scale is already in the measured frame.
            filter:
              key && opacity > 0 && opacity < 0.999
                ? `blur(${NAVIGATION_CHROME_DISSOLVE.blur * (1 - opacity)}px)`
                : '',
          }
          if (
            !moving &&
            Object.entries(style).some(([name, value]) => owner.style[name as 'left'] !== value)
          ) {
            Object.assign(owner.style, style)
            liquid?.regions?.invalidate()
          }
          if (!moving && stableCanvas) {
            const aperture = {
              x: frame.x,
              y: frame.y - item.canvasFrame.y,
              width: frame.width,
              height: frame.height,
            }
            const previousTrack = glassShapeTrack(owner)
            if (
              previousTrack?.duration !== 0 ||
              JSON.stringify(previousTrack.frames[0]) !== JSON.stringify(aperture) ||
              previousTrack.radii?.[0] !== radius
            ) {
              setGlassShapeTrack(owner, {
                epoch: 0,
                duration: 0,
                frames: [aperture],
                radii: [radius],
              })
            }
          }
          const regionId = owner.dataset.satinGlassRegionId
          if (regionId)
            liquid?.regions?.updatePresentation(regionId, {
              material: {
                ...material.glass.material,
                press: material.press ?? 'bar',
              },
              shape:
                key && !moving
                  ? { kind: 'roundedRectangle', cornerRadius: radius }
                  : material.shape,
            })
        }
      }
      const keys = next.map(item => `${item.key}/${item.union ?? ''}`).join(',')
      for (const existing of frames.current.keys()) {
        if (!next.some(item => item.key === existing)) frames.current.delete(existing)
      }
      for (const [owner, motion] of motions) {
        if (!owner.isConnected) {
          motion.clear()
          motions.delete(owner)
        }
      }
      if (keys !== occupiedKeys.current) {
        occupiedKeys.current = keys
        setOccupied(next)
      }
      if (key || presenting() || chromeAnimating) animationFrame = requestAnimationFrame(measure)
    }
    const schedule = () => {
      if (!animationFrame && !document.hidden) animationFrame = requestAnimationFrame(measure)
    }
    const visibilityChanged = () => {
      cancelAnimationFrame(animationFrame)
      animationFrame = 0
      if (!document.hidden) measure()
    }
    const mutation = new MutationObserver(records => {
      if (
        records.some(
          record => !(record.target instanceof Element) || !root.current?.contains(record.target),
        )
      )
        schedule()
    })
    mutation.observe(header, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-satin-toolbar-motion',
        'data-satin-status-rail',
        'data-satin-rail-occluded',
        'data-satin-entry-toolbar-active',
        'data-satin-menu-emerged',
        'data-satin-navigation-back-visible',
        'data-satin-search-presented',
        'style',
      ],
    })
    const resize = new ResizeObserver(schedule)
    resize.observe(header)
    const motion = new MutationObserver(schedule)
    if (presentation)
      motion.observe(presentation, {
        attributes: true,
        attributeFilter: ['data-satin-presentation-moving'],
      })
    document.addEventListener('visibilitychange', visibilityChanged)
    header.addEventListener('satin-toolbar-material', schedule)
    measure()
    return () => {
      cancelAnimationFrame(animationFrame)
      mutation.disconnect()
      motion.disconnect()
      resize.disconnect()
      document.removeEventListener('visibilitychange', visibilityChanged)
      header.removeEventListener('satin-toolbar-material', schedule)
    }
  }, [liquid, occupied, motions])
  return (
    <div
      ref={root}
      data-satin-toolbar-materials="true"
      aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
    >
      {occupied.length > 0 && (
        <GlassEffectContainer style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          {occupied.map(item => (
            <GlassContainerMembership key={item.key} joined={item.union !== undefined}>
              <GlassEffect
                namespace={item.union ? 'toolbar-material' : undefined}
                union={item.union}
                glass={item.material.glass}
                shape={item.material.shape}
                recipe={item.material.recipe}
                press={item.material.press ?? 'bar'}
                data-satin-toolbar-glass={item.placement}
                data-satin-toolbar-glass-item={item.index}
                data-satin-toolbar-glass-key={item.key}
                style={{
                  position: 'absolute',
                  left: item.canvasFrame.x,
                  top: item.canvasFrame.y,
                  width: item.canvasFrame.width,
                  height: item.canvasFrame.height,
                  opacity: item.opacity,
                  pointerEvents: 'none',
                }}
              />
            </GlassContainerMembership>
          ))}
        </GlassEffectContainer>
      )}
    </div>
  )
}
