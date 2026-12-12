/** Fitted to the 16e Mail fixture, iOS 27.2.1. Times are ms, lengths are points.
 * Scope landing is a single coarse observation. Follow and the bounded strain
 * are approximations to the moving rim, not separately identified springs. */
export const segmentProfile = {
  picker: { inset: 2, liftWidth: 8, landing: 300, overhang: 3 },
  scope: { inset: 4, liftWidth: 26, landing: 490, overhang: 10 },
  // Fit to the three 16e releases, measured 6.7 pt below the top.
  // The clear centre initially follows the front edge, then shifts
  // towards the midpoint as the opaque pill re-forms.
  openingLeadWeight: 0.95,
  openingBlendMs: 50,
  lead: { omega: 15, ratio: 0.79 },
  trail: { omega: 9, ratio: 0.67 },
  follow: { omega: 13, ratio: 0.65 },
  // Velocity contribution fitted jointly with follow on the recorded
  // cosine sweeps. Limit coasting at each stop, including interior ones.
  followLeadSeconds: 0.065,
  // The reported 123 pt rim is a chord at y=167. In f-seg-lifted-240
  // the centre row spans about 139 pt. Only the clear aperture gets this
  // correction, never the opaque pill.
  rimToDiameter: 16,
  liftMs: 215,
  dimMs: 280,
  settleMs: 780,
  stopOvershoot: 5,
  stretchAtSpeed: 5,
  fullSpeed: 470,
} as const

export type SegmentPose = { x: number; width: number; height: number; lift: number }
export type SegmentFlight = {
  start: number
  from: SegmentPose
  to: SegmentPose
  kind: 'picker' | 'scope'
}

const unit = (n: number) => Math.min(1, Math.max(0, n))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
function smooth(t: number) {
  const u = unit(t)
  return u * u * (3 - 2 * u)
}

// Exact damped oscillator step. Both release and follow use elapsed time, so
// dropped frames don't lengthen the motion or integrate an unstable step.
function step(
  x: number,
  v: number,
  target: number,
  ms: number,
  spring: { omega: number; ratio: number },
) {
  const { omega, ratio } = spring
  const decay = omega * ratio
  const frequency = Math.sqrt(omega * omega - decay * decay)
  const t = Math.max(ms, 0) / 1000
  const envelope = Math.exp(-decay * t)
  const c = Math.cos(frequency * t)
  const s = Math.sin(frequency * t) / frequency
  const d = x - target
  return {
    x: target + envelope * (d * c + (v + decay * d) * s),
    v: envelope * (v * c - (omega * omega * d + decay * v) * s),
  }
}

export function segmentRest(
  kind: SegmentFlight['kind'],
  width: number,
  height: number,
  count: number,
  index: number,
): SegmentPose {
  const cell = width / count
  const pad = 2 * segmentProfile[kind].inset
  return { x: cell * (index + 0.5), width: Math.max(1, cell - pad), height: height - pad, lift: 0 }
}

/** The leading and trailing edges run independently. Their difference is a
 * strain, not extra travel: bound the visible stretch through the clear phase
 * (otherwise a long jump paints a lens almost two cells wide). */
export function segmentTravel({ start, from, to, kind }: SegmentFlight, at: number): SegmentPose {
  const ms = Math.max(0, at - start)
  if (ms >= segmentProfile.settleMs) return to
  const { landing, liftWidth } = segmentProfile[kind]
  const distance = to.x - from.x
  const lead = step(from.x, 0, to.x, ms, segmentProfile.lead).x
  const trail = step(from.x, 0, to.x, ms, segmentProfile.trail).x
  const strain = (lead - trail) * Math.sign(distance)
  const takeoff = Math.abs(distance) > 3 ? smooth(ms / 120) : 0
  const fade = 1 - smooth((ms - (from.lift > 0 ? 0 : landing - 90)) / 185)
  const lift = mix(from.lift, 1, takeoff) * fade
  const extra = Math.min(liftWidth + 4, Math.max(-to.width * 0.25, strain))
  const remaining = 1 - smooth(ms / 210)
  const opening =
    kind === 'picker' && !from.lift
      ? 1 - smooth((ms - segmentProfile.openingBlendMs) / (landing - segmentProfile.openingBlendMs))
      : 0
  return {
    x: mix(trail, lead, mix(0.5, segmentProfile.openingLeadWeight, opening)),
    width: to.width + extra + (from.width - to.width) * remaining,
    height: to.height + (Math.max(42, to.height + 14) - to.height) * lift,
    lift,
  }
}

/** A held lens has no frame work after it has come to rest. A new finger
 * sample wakes the follower from that position, without replaying the lift. */
export class SegmentFollow {
  private x: number
  private v = 0
  private target: number
  private direction = 0
  private at: number
  private movedAt: number
  private readonly start: number
  private readonly rest: SegmentPose
  private readonly from?: SegmentPose
  private readonly kind: SegmentFlight['kind']
  private readonly width: number
  moving = true

  constructor(
    kind: SegmentFlight['kind'],
    width: number,
    rest: SegmentPose,
    at: number,
    from?: SegmentPose,
  ) {
    this.kind = kind
    this.width = width
    this.rest = rest
    this.from = from
    this.x = from?.x ?? rest.x
    this.target = rest.x
    this.start = this.at = this.movedAt = at
  }

  move(x: number, at: number) {
    this.sample(at)
    const half = (this.rest.width + segmentProfile[this.kind].liftWidth) / 2
    const limit = Math.max(0, half - segmentProfile[this.kind].overhang)
    const next = Math.max(limit, Math.min(this.width - limit, x))
    if (next !== this.target) this.direction = Math.sign(next - this.target)
    this.target = next
    this.movedAt = this.at
    this.moving = true
  }

  sample(at: number): SegmentPose {
    const p = segmentProfile[this.kind]
    const next = step(this.x, this.v, this.target, at - this.at, segmentProfile.follow)
    this.at = Math.max(this.at, at)
    this.x = next.x
    this.v = next.v
    const progress = smooth((this.at - this.start) / segmentProfile.liftMs)
    const lift = mix(this.from?.lift ?? 0, 1, progress)
    this.moving =
      progress < 1 ||
      (this.at - this.movedAt < segmentProfile.settleMs &&
        (Math.abs(this.x - this.target) > 0.05 || Math.abs(this.v) > 0.5))
    if (!this.moving) {
      this.x = this.target
      this.v = 0
    }
    const speed = unit(Math.abs(this.v) / segmentProfile.fullSpeed)
    const width = this.rest.width + (p.liftWidth + segmentProfile.stretchAtSpeed * speed) * lift
    // At an end the rim compresses against the overhang instead of clipping.
    const edge = (this.rest.width + p.liftWidth) / 2 - p.overhang
    const projected = this.x + this.v * segmentProfile.followLeadSeconds
    const overrun = this.direction * (projected - this.target)
    const bounded = projected - this.direction * Math.max(0, overrun - segmentProfile.stopOvershoot)
    const limit = edge - segmentProfile.stopOvershoot
    // A caught flight may be stretched or beyond the drag stops. Ease
    // those constraints in without making its temporary width the new rest.
    const clamped = Math.max(limit, Math.min(this.width - limit, bounded))
    const x = this.from ? mix(bounded, clamped, progress) : clamped
    const heldWidth = Math.min(width, 2 * (Math.min(clamped, this.width - clamped) + p.overhang))
    return {
      x,
      width: this.from ? mix(this.from.width, heldWidth, progress) : heldWidth,
      height: this.rest.height + (Math.max(42, this.rest.height + 14) - this.rest.height) * lift,
      lift,
    }
  }
}
