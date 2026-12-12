import type { GlassInteraction } from '../rendererContract.ts'
import type { GlassRegion } from '../regions.ts'
import type { GlassTouchLight, SurfaceRenderSpec, TabSelectionShape } from '../renderSpecs.ts'
import { SCOPE_THUMB_HELD, SCOPE_THUMB_MOTION } from '../lens/controlLift.ts'
import { SCOPE_THUMB, segmentCentres } from '../lens/scopeSegments.ts'
import {
  segmentProfile,
  segmentRest,
  segmentTravel,
  SegmentFollow,
  type SegmentFlight,
  type SegmentPose,
} from '../lens/segmentMotion.ts'
import { TabMotion } from '../lens/tabMotion.ts'
import {
  InteractivePress,
  INTERACTIVE_GLASS_PRESS,
  interactivePressScale,
} from '../lens/interactivePress.ts'
import { InteractiveContact } from '../lens/interactiveContact.ts'
import { GLASS_CONTACT_PHYSICS } from '../contactPhysics.ts'
import { stableTabSelection } from '../lens/tabSelectionMaterial.ts'

type Selection = NonNullable<GlassRegion['selection']>
type Frame = GlassRegion['frame']

/**
 * The phone scope row uses the picker's edge springs and follower with
 * a wider lift and longer clear interval. TabMotion still supplies both
 * geometry and lens optics on the separately measured iPad row.
 * The page's finger arrives as glass interactions; a selection the page changes without a finger
 * (a tap's click, keyboard, VoiceOver, the app) slides the thumb the same way.
 *
 * A press anywhere on the bar also presses the bar itself, with the interactive glass press
 * (GLASS_CONTACT_PHYSICS.segmented): the bar grows wider, its pill and labels grow with it, and it
 * lights under the finger.
 */
export class SelectionThumb {
  readonly motion = new TabMotion(SCOPE_THUMB_MOTION, SCOPE_THUMB_HELD)
  /** The bar's press growth (0 rest, 1 held) and its light under the finger. */
  readonly press: InteractivePress
  readonly contact = new InteractiveContact(GLASS_CONTACT_PHYSICS.segmented)
  /** The light under the finger at the last sample. */
  touchLight?: GlassTouchLight
  /** When the current press began and ended (the press light's clock). */
  pressedAt?: number
  releasedAt?: number
  /** The segment the thumb is heading to: the page's selection once it catches up. */
  private target = 0
  private geometry = ''
  private phone?: { width: number; height: number; count: number; pose: SegmentPose }
  private follow?: SegmentFollow
  private flight?: SegmentFlight
  private dimIndex?: number
  private dim = 0

  private travel(index: number, at: number, reduced: boolean) {
    const bar = this.phone
    if (!bar) return
    const to = segmentRest('scope', bar.width, bar.height, bar.count, index)
    this.flight = reduced ? undefined : { kind: 'scope', start: at, from: bar.pose, to }
    this.follow = undefined
    if (reduced) bar.pose = to
  }

  constructor(frame: Frame, selection: Selection) {
    this.press = new InteractivePress(
      selection.phone ? { ...INTERACTIVE_GLASS_PRESS, delayMs: 0 } : undefined,
    )
    this.configure(frame, selection)
    this.motion.reset(selection.index)
    this.target = selection.index
  }

  /** Keeps the motion's segments on the region's current size and count. */
  configure(frame: Frame, selection: Selection) {
    const geometry = [frame.width, frame.height, selection.count, selection.phone].join(',')
    if (geometry === this.geometry) return
    this.geometry = geometry
    this.flight = this.follow = undefined
    this.phone = selection.phone
      ? {
          width: frame.width,
          height: frame.height,
          count: selection.count,
          pose: segmentRest('scope', frame.width, frame.height, selection.count, selection.index),
        }
      : undefined
    const segment = (frame.width - 2 * SCOPE_THUMB.inset) / Math.max(1, selection.count)
    this.motion.configure(
      segmentCentres(frame.width, selection.count),
      segment,
      SCOPE_THUMB.height,
      frame.width,
      {
        selected: this.target,
        centerY: frame.height / 2,
        parameters: SCOPE_THUMB_MOTION,
        heldGeometry: SCOPE_THUMB_HELD,
      },
    )
  }

  /** The page selected `index` (after a tap, or programmatically). A drag's release already
   * headed there, so only a different segment starts a slide. */
  select(index: number, now: number, reducedMotion: boolean) {
    if (index === this.target) return
    this.target = index
    if (this.phone) return this.travel(index, now, reducedMotion)
    if (reducedMotion) this.motion.reset(index)
    else this.motion.select(index, now)
  }

  /** The finger, in region-local CSS px. A cancelled contact returns to the page's selection.
   * Only a press on the selected segment grabs the thumb: native holds the pill in place under a
   * press on another segment (that press dims its label and selects on release, as a tap). */
  input(input: GlassInteraction, reducedMotion: boolean) {
    if (input.selectionCommitted !== undefined) {
      this.select(input.selectionCommitted, input.epoch, reducedMotion)
      // A correction redirects travel without cancelling the bar's release or light.
      if (input.phase === 'rest') return
    }
    this.pressBar(input, reducedMotion)
    const x = input.contact?.x
    const bar = this.phone
    if (bar) {
      if (input.phase === 'pressed' && x !== undefined) {
        const cell = Math.max(0, Math.min(bar.count - 1, Math.floor((x * bar.count) / bar.width)))
        this.dimIndex = cell !== this.target ? cell : undefined
        if (cell === this.target && !reducedMotion) {
          this.flight = undefined
          this.follow = new SegmentFollow('scope', bar.width, bar.pose, input.epoch)
        }
      } else if (input.phase === 'dragging' && x !== undefined && this.follow) {
        const scale = interactivePressScale('segmented', bar.width, this.press.amount)
        this.follow.move(bar.width / 2 + (x - bar.width / 2) / scale, input.epoch)
      } else if (input.phase === 'releasing' || input.phase === 'rest') {
        this.dimIndex = undefined
        const dest = input.selectionRelease ?? this.target
        if (this.follow || dest !== this.target) {
          this.travel(dest, input.epoch, reducedMotion)
          this.target = dest
        }
      }
      return
    }
    if (input.phase === 'rest' || reducedMotion) {
      this.motion.reset(this.target)
      return
    }
    if (input.phase === 'pressed' && x !== undefined) {
      if (this.motion.nearest(x) === this.target) this.motion.down(x, this.target, input.epoch)
    } else if (input.phase === 'dragging' && x !== undefined) {
      this.motion.move(x)
    } else if (input.phase === 'releasing') {
      if (x !== undefined) this.motion.move(x)
      const released = this.motion.up(input.epoch, false, this.target, input.selectionRelease)
      if (released !== undefined) this.target = released
    }
  }

  /** The bar's own press: growth on the shared press spring, light from the contact. */
  private pressBar(input: GlassInteraction, reducedMotion: boolean) {
    this.contact.input(input)
    if (input.phase === 'rest') {
      this.press.reset()
      this.pressedAt = undefined
      this.releasedAt = undefined
      return
    }
    if (input.phase === 'pressed') {
      this.pressedAt = input.epoch
      this.releasedAt = undefined
    } else if (input.phase === 'releasing') this.releasedAt = input.epoch
    if (reducedMotion) this.press.reset()
    else if (input.phase === 'pressed') this.press.down(input.epoch)
    else if (input.phase === 'releasing') this.press.up(input.epoch)
  }

  /** Whether the thumb still moves, the bar is still pressed or its light still fades. */
  live(at: number) {
    // The bar holds its place, so only the contact's light (not its pose) can still be moving.
    return (
      !!this.flight ||
      !!this.follow?.moving ||
      (this.dimIndex !== undefined && this.dim < 1) ||
      this.motion.needsFrame ||
      this.press.needsFrame ||
      this.contact.light.needsFrame(at)
    )
  }

  sample(at: number, reducedMotion: boolean, appearance: 'light' | 'dark') {
    if (this.phone) {
      if (this.follow) this.phone.pose = this.follow.sample(at)
      if (this.flight) {
        this.phone.pose = reducedMotion ? this.flight.to : segmentTravel(this.flight, at)
        if (this.phone.pose === this.flight.to) this.flight = undefined
      }
      this.dim =
        this.dimIndex === undefined
          ? 0
          : reducedMotion
            ? 1
            : Math.min(1, Math.max(0, (at - (this.pressedAt ?? at)) / segmentProfile.dimMs))
    }
    if (this.motion.needsFrame) this.motion.sample(at, reducedMotion)
    this.press.sample(at, reducedMotion)
    this.touchLight = this.contact.light.sample(appearance, at)
  }

  /** The region's spec with the thumb where the motion has it. The resting pill gives way to the
   * lift overlay's lens as the press rises (the tab bar's `restMix`). */
  pose(spec: SurfaceRenderSpec, selection: Selection): SurfaceRenderSpec {
    const pose = this.phone?.pose
    const posed = {
      ...spec,
      ink:
        this.dimIndex === undefined || !spec.ink
          ? spec.ink
          : dimCell(spec, this.dimIndex, selection.count, this.dim),
      tabSelection: {
        ...selectionPill(spec, selection),
        capsule: pose
          ? {
              centerX: pose.x,
              centerY: spec.frameHeight / 2,
              halfWidth: pose.width / 2,
              halfHeight: pose.height / 2,
              radius: pose.height / 2,
            }
          : this.motion.capsule(),
        lensMix: 0,
        restMix: 1 - (pose?.lift ?? this.motion.lensMix),
      },
    }
    return pressedBar(posed, this.press.amount)
  }

  /** The phone lens samples the finished scope row, including its labels.
   * It has a single clock. Tab optics would keep the old lens alive even
   * after the pill has landed and bend the upper and lower glyphs apart. */
  lift() {
    if (this.phone)
      return {
        amount: this.phone.pose.lift,
        profile: 'scope' as const,
        source: 'composed' as const,
        optics: {
          foregroundScaleX: 0,
          foregroundScaleY: 0,
          foregroundChroma: 0,
          foregroundLabelScaleX: 0,
          foregroundLabelScaleY: 0,
          motionMix: 0,
          travelWarpPt: 0,
        },
      }
    return {
      amount: this.motion.lensMix,
      source: 'composed' as const,
      optics: this.motion.optics(),
    }
  }
}

/** The resting selection pass of a segmented region: the native pill at `selection.index`. The
 * labels are the region's foreground ink (selectionInk), one glyph anchor per end segment. */
export function selectionPill(spec: SurfaceRenderSpec, selection: Selection): TabSelectionShape {
  if (selection.phone) {
    const { frameWidth, frameHeight } = spec
    const { index, count } = selection
    const p = segmentRest('scope', frameWidth, frameHeight, count, index)
    const first = frameWidth / count / 2
    return {
      ...stableTabSelection('light'),
      glyphCount: count,
      glyphAnchors: [first, frameWidth - first],
      lensMix: 0,
      capsule: {
        centerX: p.x,
        centerY: frameHeight / 2,
        halfWidth: p.width / 2,
        halfHeight: p.height / 2,
        radius: p.height / 2,
      },
    }
  }
  const { height } = SCOPE_THUMB
  const centres = segmentCentres(spec.frameWidth, selection.count)
  const index = Math.max(0, Math.min(selection.count - 1, Math.round(selection.index)))
  const width =
    centres.length > 1 ? centres[1] - centres[0] : spec.frameWidth - 2 * SCOPE_THUMB.inset
  return {
    ...stableTabSelection('light'),
    glyphCount: selection.count,
    glyphAnchors: [centres[0], centres[centres.length - 1]] as const,
    lensMix: 0,
    capsule: {
      centerX: centres[index],
      centerY: spec.frameHeight / 2,
      halfWidth: width / 2,
      halfHeight: height / 2,
      radius: height / 2,
    },
  }
}

/**
 * The pressed scope bar (native: 400 → 416 pt wide, 36 pt tall throughout). The glass grows wider
 * but not taller; the pill and the labels (the region's ink) grow by the same scale about the
 * bar's centre, as one piece of content. `amount` is the press (0 rest, 1 held).
 */
export function pressedBar(spec: SurfaceRenderSpec, amount: number): SurfaceRenderSpec {
  if (amount === 0) return spec
  const scale = interactivePressScale('segmented', spec.frameWidth, amount)
  const centreX = spec.frameWidth / 2
  const centreY = spec.frameHeight / 2
  const aboutX = (x: number) => centreX + (x - centreX) * scale
  const aboutY = (y: number) => centreY + (y - centreY) * scale
  const glass = spec.shape.first
  const pill = spec.tabSelection
  return {
    ...spec,
    shape: { ...spec.shape, first: { ...glass, halfWidth: glass.halfWidth * scale } },
    tabSelection: pill && {
      ...pill,
      capsule: {
        centerX: aboutX(pill.capsule.centerX),
        centerY: aboutY(pill.capsule.centerY),
        halfWidth: pill.capsule.halfWidth * scale,
        halfHeight: pill.capsule.halfHeight * scale,
        radius: pill.capsule.radius * scale,
      },
      glyphAnchors: pill.glyphAnchors && [
        aboutX(pill.glyphAnchors[0]),
        aboutX(pill.glyphAnchors[1]),
      ],
    },
    ink: spec.ink && {
      ...spec.ink,
      layers: spec.ink.layers.map(layer => ({
        ...layer,
        frame: {
          x: aboutX(layer.frame.x),
          y: aboutY(layer.frame.y),
          width: layer.frame.width * scale,
          height: layer.frame.height * scale,
        },
      })),
    },
  }
}

// Split the retained atlas only at the two boundaries of the pressed cell.
// Dimming never invalidates the label bitmap or changes an adjacent label.
function dimCell(spec: SurfaceRenderSpec, index: number, count: number, amount: number) {
  const ink = spec.ink!
  const cell = spec.frameWidth / count
  const layers = ink.layers.flatMap(layer => {
    const cuts = [
      0,
      index * cell - layer.frame.x,
      (index + 1) * cell - layer.frame.x,
      layer.frame.width,
    ]
    return cuts.slice(1).flatMap((end, i) => {
      const start = cuts[i]
      const scale = layer.source.width / layer.frame.width
      if (end <= start) return []
      return [
        {
          ...layer,
          source: {
            ...layer.source,
            x: layer.source.x + start * scale,
            width: (end - start) * scale,
          },
          frame: { ...layer.frame, x: layer.frame.x + start, width: end - start },
          opacity: layer.opacity * (i === 1 ? 1 - 0.45 * amount : 1),
        },
      ]
    })
  })
  return { ...ink, layers }
}
