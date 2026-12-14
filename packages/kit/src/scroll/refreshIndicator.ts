/*
 * The pull-to-refresh indicator's motion, from our 60 fps captures of a native iPhone list
 * (iPhone 16e, iOS 27.2, dark appearance; eased 300 and 420 pt pulls).
 *
 * Native drives the indicator from content overscroll and arms at about 167 pt of it. This surface
 * arms in finger travel (RefreshControl.tsx) because WebKit's rubber band is tighter, so every
 * overscroll figure below was scaled by 290 / 167 (about 1 / 0.58), so native's arm lands on ours.
 */

/** Finger travel past the top at which the refresh starts (see RefreshControl.tsx). */
export const refreshArmTravel = 290

/**
 * Finger travel over which each spoke fades in, clockwise from 12 o'clock. Native spokes ramp
 * roughly linearly in overscroll and overlap: the 12 o'clock spoke from 36 to 152 pt, the last
 * from 134 to 167 pt (least-squares lines through each spoke's 5-90% crossings, two takes, scaled as
 * above). A spoke written for a touch reaches the screen later than native's does for the same
 * finger. On the same 300 and 420 pt pulls, the previous ramps put each spoke's half brightness on
 * screen 28-47 pt of travel after their own half point (iPhone 16e, five takes); each ramp keeps its
 * end and starts so that, with that lag, its half point lands on native's (mean of the two pulls).
 * Native's spokes are all fully drawn at its arm, so the last ramp ends at the arm: the indicator is
 * fully drawn first by the move that arms. An earlier spoke is never dimmer than a later one, so the
 * last two ramps share their start. The ramps are a fixed function of travel: a paused pull holds
 * them still, a reversing pull dims them in the same order, and they never move ahead of the finger.
 */
export const refreshSpokeRamps: readonly (readonly [start: number, end: number])[] = [
  [6, 218],
  [69, 246],
  [126, 248],
  [152, 252],
  [172, 259],
  [180, 262],
  [186, 278],
  [186, 290],
]

/** A spoke's opacity, relative to the fully drawn indicator, after this much finger travel. */
export function refreshSpokeOpacity(spoke: number, travel: number) {
  const [start, end] = refreshSpokeRamps[spoke]!
  return Math.min(1, Math.max(0, (travel - start) / (end - start)))
}

/** How many spokes are drawn at all (opacity above zero) after this much finger travel. */
export function refreshVisibleSpokes(travel: number) {
  return refreshSpokeRamps.filter(([start]) => travel > start).length
}

/**
 * While refreshing, a brightness gradient steps clockwise one spoke every 125 ms. Relative to the
 * fully drawn indicator, the head is at 0.59 and the trail falls linearly to the spoke just
 * clockwise of the head, which is dark. Median 8-bit levels head to tail over 255 frames:
 * 77 66 56 45 34 23 12 0, against 130 for the fully drawn indicator.
 */
export const refreshStepMs = 125
export const refreshStepLevels = Array.from(
  { length: 8 },
  (_, behind) => Math.round(((0.59 * (7 - behind)) / 7) * 1000) / 1000,
)

/**
 * At the arm the whole indicator turns half a revolution clockwise, and the fully drawn spokes
 * fade into the stepping gradient in proportion to that turn. The turn is critically damped:
 * progress = 1 - (1 + ωt)·e^(-ωt). Native fits: ω 3.3-3.4 /s on an eased 300 pt pull (RMS
 * 0.3-0.4°, four takes), 6.3-6.5 /s on a 420 pt pull (RMS 0.3-0.9°, four takes). This control arms
 * at 290 pt of travel, where its finger-speed estimate reads about 290 pt/s on the 300 pt pull and
 * 900 pt/s on the 420 pt one, so those speeds anchor the two fits. Between, ω follows the finger's
 * speed linearly; outside, it holds the nearer fit.
 */
const slowArm = { speed: 290, omega: 3.4 }
const fastArm = { speed: 900, omega: 6.5 }
export function refreshArmOmega(fingerSpeed: number) {
  const along = (fingerSpeed - slowArm.speed) / (fastArm.speed - slowArm.speed)
  return slowArm.omega + (fastArm.omega - slowArm.omega) * Math.min(1, Math.max(0, along))
}

/**
 * After the arm, the turn, the hand-over and the steps are created on the next frame (once the
 * arm's own work, the app's refresh action and the render it causes, has let the page draw). The
 * turn and the hand-over begin with this long a flat stretch inside their own keyframes, not a
 * delay: the compositor's first frames of a new animation were 40-50 ms late on the iPhone 16e
 * (six takes), and an animation that is already running when they come loses its flat stretch
 * instead of the start of its curve. With 33 ms the first rotated frame showed 0.9° on a slow pull
 * and 2.5° on a fast one, each following frame turning more, after 3 and 2 fully drawn frames;
 * native shows 0.5-1.3° and 1.3-3.6° after 3-4 and 2-3 (six takes each). 50 ms held 4-6 frames.
 */
export const refreshArmLeadInMs = 33

export function refreshArmProgress(omega: number, ms: number) {
  const x = (omega * Math.max(0, ms)) / 1000
  return 1 - (1 + x) * Math.exp(-x)
}
/** Until the turn is within 0.2° of its half revolution. */
export function refreshArmDuration(omega: number) {
  return (9.6 / omega) * 1000
}
/** A spoke's level in the stepping gradient, this long after the arm (head at 12 o'clock first). */
export function refreshStepLevel(spoke: number, ms: number) {
  const head = ((Math.floor(ms / refreshStepMs) % 8) + 8) % 8
  return refreshStepLevels[(head - spoke + 8) % 8]!
}

/**
 * One spoke's endless stepping cycle as linear keyframes that hold each level and change in
 * 0.01 ms, so the compositor can run them (a stepped easing may not be). The cycle starts with the
 * other armed tracks and is shifted by the lead-in, so spoke 0 leads when the turn's curve begins.
 * It has no delay of its own: on the iPhone 16e a delayed opacity animation came out on top of the
 * hand-over created after it once its delay ended, and the spokes jumped to the gradient.
 */
export function refreshStepCycle(spoke: number, leadIn = 0) {
  const cycle = refreshStepMs * 8
  const hold = 0.01
  const level = (ms: number) => refreshStepLevel(spoke, ms - leadIn)
  const first = ((leadIn % refreshStepMs) + refreshStepMs) % refreshStepMs || refreshStepMs
  const frames = [{ offset: 0, opacity: level(0) }]
  for (let at = first; at < cycle; at += refreshStepMs) {
    frames.push({ offset: (at - hold) / cycle, opacity: level(at - hold) })
    frames.push({ offset: at / cycle, opacity: level(at) })
  }
  frames.push({ offset: 1, opacity: level(cycle) })
  return frames
}

/**
 * One spoke from the arm until the half-turn settles: the fully drawn spoke fading, in step with
 * the turn, over the stepping gradient, as alpha adds (gradient + (1 - gradient) · (1 - turn)).
 * Sampled every 60 Hz frame and on both sides of every step, so the steps stay sharp. With a
 * lead-in, the spoke holds fully drawn for that long first, as the turn does.
 */
export function refreshArmSpokeTrack(spoke: number, omega: number, leadIn = 0) {
  const turn = refreshArmDuration(omega)
  const duration = leadIn + turn
  const times = new Set<number>()
  for (let ms = 0; ms < turn; ms += 1000 / 60) times.add(ms)
  for (let step = refreshStepMs; step < turn; step += refreshStepMs) {
    times.add(step - 0.01)
    times.add(step)
  }
  times.add(turn)
  const value = (ms: number) => {
    const level = refreshStepLevel(spoke, ms)
    return level + (1 - level) * (1 - refreshArmProgress(omega, ms))
  }
  const frames = [...times]
    .sort((a, b) => a - b)
    .map(ms => ({ offset: (leadIn + ms) / duration, opacity: Math.round(value(ms) * 1000) / 1000 }))
  return { duration, frames: leadIn > 0 ? [{ offset: 0, opacity: 1 }, ...frames] : frames }
}

/**
 * The half-turn as keyframe samples (offset 0 to 1, progress 0 to 1). It starts from rest and
 * speeds up for its first ~150-300 ms, so straight segments there would turn equal amounts each
 * frame: the first 400 ms are sampled at 240 Hz (each 60 or 120 Hz frame turns more than the one
 * before), the rest at 60 Hz. A lead-in holds it at rest for that long first.
 */
export function refreshArmTrack(omega: number, leadIn = 0) {
  const turn = refreshArmDuration(omega)
  const duration = leadIn + turn
  const times: number[] = []
  for (let ms = 0; ms < Math.min(400, turn); ms += 1000 / 240) times.push(ms)
  for (let ms = 400; ms < turn; ms += 1000 / 60) times.push(ms)
  times.push(turn)
  const samples = times.map(ms => ({
    offset: (leadIn + ms) / duration,
    progress: ms === turn ? 1 : refreshArmProgress(omega, ms),
  }))
  return { duration, samples: leadIn > 0 ? [{ offset: 0, progress: 0 }, ...samples] : samples }
}
