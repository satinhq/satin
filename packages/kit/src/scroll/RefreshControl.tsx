import { useContext, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { ScreenContext } from '../navigation/navigationContext.tsx'
import { TabActivityContext } from '../tabs/context.ts'
import type { TaskAction } from '../tasks/useTask.ts'
import {
  refreshArmLeadInMs,
  refreshArmOmega,
  refreshArmSpokeTrack,
  refreshArmTrack,
  refreshArmTravel,
  refreshSpokeOpacity,
  refreshSpokeRamps,
  refreshStepCycle,
  refreshStepMs,
} from './refreshIndicator.ts'
import {
  refreshHeight,
  refreshRelease,
  refreshReleaseOffset,
  refreshSettle,
} from './refreshMotion.ts'
import { useRefreshAction } from './refreshable.ts'
import { animateElement } from '../motion/animate.ts'

// The refresh starts once the finger has travelled this far past the top, during the pull, as a
// native iPhone list's does (iPhone 16e, iOS 27.2, eased 700 ms pull: 280 pt did not arm, 300 pt
// did). Measured in finger travel because the rubber band differs: the same 300 pt pull overscrolls
// a native list 168 pt and this surface 131 pt, so a native overscroll figure cannot be reached
// here. A pull that reached this point keeps its refresh if the finger eases back.
const pullThreshold = refreshArmTravel
/** The indicator's box. */
const indicatorSize = 30
/**
 * Its centre below the top of the refreshing gap: a native list's sits 3.6 pt above the gap's middle
 * (iPhone 16e: 130.7 pt from the top of the screen, every frame, where this list's gap starts at
 * 104.3 pt and its large title lands where native's does).
 */
const indicatorCentre = 26.5

type Parts = Readonly<{ holder: HTMLDivElement; turn: HTMLDivElement; spokes: HTMLSpanElement[] }>
type PullState = {
  touching: boolean
  armed: boolean
  spinning: boolean
  running: boolean
  gapOpen: boolean
  /** Content overscroll at the last scroll event, relative to the resting position. */
  overscroll: number
  placed: number
  travel: number
  opacities: number[]
  shown: boolean
  liftTravel: number
  liftOverscroll: number
  turn: Animation[]
  /** The frame request that will start the armed tracks, while one is pending. */
  armFrame: number | undefined
}

/**
 * The indicator holds its place on screen while the content is pulled below rest. A scroll event
 * reports a position the compositor has already shown, so the counter-move lands about one event
 * late; leading it by the last event's movement keeps the indicator still while the list moves
 * (iPhone 16e, 420 pt pull: without the lead it trailed by up to 5.8 pt at 4-5 pt per frame).
 */
function place(parts: Parts, state: PullState, overscroll: number, lead = 0) {
  state.overscroll = overscroll
  const shown = overscroll > 0 ? Math.max(0, Math.round((overscroll + lead) * 10) / 10) : 0
  if (state.placed === shown) return
  state.placed = shown
  parts.holder.style.transform = shown > 0 ? `translateY(${-shown}px)` : ''
}

/** Spokes drawn for this much finger travel, written to each spoke. While any is shown, the turn
 * and every spoke have a compositing layer of their own (styles.css), so the armed tracks can run
 * on the compositor from their first frame and keep running while the page is busy. */
function showTravel(parts: Parts, state: PullState, travel: number) {
  if (state.travel === travel) return
  state.travel = travel
  parts.spokes.forEach((spoke, index) => {
    const opacity = Math.round(refreshSpokeOpacity(index, travel) * 1000) / 1000
    if (state.opacities[index] === opacity) return
    state.opacities[index] = opacity
    spoke.style.opacity = String(opacity)
  })
  const shown = travel > 0 || state.spinning
  if (shown === state.shown) return
  state.shown = shown
  parts.holder.style.visibility = shown ? '' : 'hidden'
  if (shown) parts.holder.dataset.satinRefreshShown = 'true'
  else delete parts.holder.dataset.satinRefreshShown
}

function animateTrack(element: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (typeof element.animate !== 'function') return undefined
  const animation = element.animate(frames, options)
  // Cancelled when the refresh ends; that is not an error.
  animation.finished.catch(() => {})
  return animation
}

/**
 * Armed: fully drawn and held still, then the half-turn and the hand-over to the stepping gradient.
 * The tracks are created on the next frame, once the arm's own work (the app's refresh action and
 * the render it causes) has let the page draw, together and with no delay, so they share one start
 * time; the turn and the hand-over open with the same flat lead-in and the steps' cycle is shifted
 * by it, so all three stay in phase. They run on the compositor: the turn rotates the whole indicator and
 * each spoke's brightness is its own layer's opacity, so a busy page does not stop them. A native
 * list does all of this with Reduce Motion on as well.
 */
function startSpinning(parts: Parts, state: PullState, fingerSpeed: number) {
  showTravel(parts, state, pullThreshold)
  state.spinning = true
  const omega = refreshArmOmega(fingerSpeed)
  const start = () => {
    state.armFrame = undefined
    if (!state.spinning) return
    const leadIn = refreshArmLeadInMs
    const animations: (Animation | undefined)[] = []
    parts.spokes.forEach((spoke, index) => {
      // Created before the hand-over, so the hand-over covers it until it ends.
      animations.push(
        animateTrack(spoke, refreshStepCycle(index, leadIn), {
          duration: refreshStepMs * 8,
          easing: 'linear',
          iterations: Infinity,
        }),
      )
      const { duration, frames } = refreshArmSpokeTrack(index, omega, leadIn)
      animations.push(animateTrack(spoke, frames, { duration, easing: 'linear' }))
    })
    const { duration, samples } = refreshArmTrack(omega, leadIn)
    animations.push(
      animateTrack(
        parts.turn,
        samples.map(sample => ({
          transform: `rotate(${180 * sample.progress}deg)`,
          offset: sample.offset,
        })),
        { duration, easing: 'linear', fill: 'forwards' },
      ),
    )
    state.turn = animations.filter(animation => animation !== undefined)
  }
  if (typeof requestAnimationFrame === 'function') state.armFrame = requestAnimationFrame(start)
  else start()
}

/** A finished refresh's indicator disappears at once, before the gap closes. */
function stopSpinning(parts: Parts, state: PullState) {
  if (state.armFrame !== undefined) cancelAnimationFrame(state.armFrame)
  state.armFrame = undefined
  for (const animation of state.turn) animation.cancel()
  state.turn = []
  state.spinning = false
  showTravel(parts, state, 0)
}

/** The finger's speed (pt/s) over about the last 30 ms of move events. */
function fingerSpeed(samples: readonly (readonly [time: number, y: number])[]) {
  const last = samples.at(-1)
  if (!last) return 0
  for (let index = samples.length - 2; index >= 0; index -= 1) {
    const [time, y] = samples[index]!
    if (last[0] - time >= 30) return ((last[1] - y) / (last[0] - time)) * 1000
  }
  const first = samples[0]!
  return last[0] > first[0] ? ((last[1] - first[1]) / (last[0] - first[0])) * 1000 : 0
}

/** An additive control inside the existing native WebKit scroll surface. */
export function RefreshControl({
  surface,
  content,
  action,
}: {
  surface: RefObject<HTMLDivElement | null>
  content: RefObject<HTMLDivElement | null>
  action: TaskAction
}) {
  const screen = useContext(ScreenContext)
  const tabActive = useContext(TabActivityContext)
  const active = tabActive && !screen?.lifecycle.isCovered
  const { running, run } = useRefreshAction(action, active)
  const container = useRef<HTMLDivElement>(null)
  const holder = useRef<HTMLDivElement>(null)
  const spinner = useRef<HTMLDivElement>(null)
  const release = useRef<Animation | null>(null)
  const pull = useRef<PullState>({
    touching: false,
    armed: false,
    spinning: false,
    running: false,
    gapOpen: false,
    overscroll: 0,
    placed: 0,
    travel: 0,
    opacities: [0, 0, 0, 0, 0, 0, 0, 0],
    shown: false,
    liftTravel: 0,
    liftOverscroll: 0,
    turn: [],
    armFrame: undefined,
  })
  const partsRef = useRef((): Parts | undefined =>
    holder.current && spinner.current
      ? {
          holder: holder.current,
          turn: spinner.current,
          spokes: [...spinner.current.querySelectorAll('span')],
        }
      : undefined,
  )
  // Once the finger lifts from a pull whose refresh is running, the list rests with the gap open.
  const openGap = useRef(() => {
    const state = pull.current
    const element = container.current
    const scroller = surface.current
    const carrier = content.current
    const indicator = partsRef.current()
    if (state.gapOpen || !state.running || !element || !indicator) return
    state.gapOpen = true
    // Where the finger left the content, relative to rest (positive: pulled down).
    const before = scroller ? -scroller.scrollTop : 0
    element.style.height = `${refreshHeight}px`
    // Setting the position ends WebKit's rubber band (a negative position cannot be kept), so the
    // content is carried from where the finger left it into the gap, as a native list's bounce is.
    if (scroller) scroller.scrollTop = 0
    place(indicator, state, 0)
    const displacement = before - refreshHeight
    if (!carrier || Math.abs(displacement) < 0.5) return
    release.current?.cancel()
    const { duration, samples } = refreshSettle(displacement)
    const animation = animateElement(
      carrier,
      samples.map(sample => ({
        transform: `translateY(${sample.value}px)`,
        offset: sample.offset,
      })),
      { duration, easing: 'linear', fill: 'both' },
    )
    release.current = animation
    void animation.finished.then(
      () => {
        if (release.current !== animation) return
        animation.cancel()
        release.current = null
      },
      () => {},
    )
  })

  useEffect(() => {
    const element = surface.current
    const indicator = partsRef.current()
    if (!element || !indicator || !active) return
    const state = pull.current
    let eligible = false
    let origin = 0
    let samples: [number, number][] = []
    let lastScroll = 0
    let leadFrame: number | undefined
    // A lead stays only while the content keeps moving. The first rendering update with no scroll
    // event in it takes the lead back out: the content has stopped, and no later event would (iPhone
    // 16e: after a 150 ms stall at the arm, a catch-up event 14 ms behind the first moved 3 pt, the
    // content then stopped, and the indicator sat 3 pt high until the lift).
    const settleLead = (frameTime: number) => {
      leadFrame = undefined
      if (lastScroll >= frameTime) leadFrame = requestAnimationFrame(settleLead)
      else place(indicator, state, state.overscroll)
    }
    const scroll = () => {
      const overscroll = Math.max(0, -element.scrollTop)
      const now = performance.now()
      // Lead only by a movement made over about one display frame. After a busy main thread, scroll
      // events arrive after a long gap or back to back, and what they carry is catch-up, not the
      // movement of the next frame.
      const interval = now - lastScroll
      const recent = interval >= 6 && interval <= 34
      lastScroll = now
      // A new pull owns the list. The previous release must not keep translating the content.
      if (overscroll > 0 && state.touching && release.current) {
        release.current.cancel()
        release.current = null
        if (content.current) content.current.style.transform = ''
      }
      const moved = overscroll - state.overscroll
      const lead =
        recent && overscroll > 0 && state.overscroll > 0 ? Math.max(-12, Math.min(12, moved)) : 0
      place(indicator, state, overscroll, lead)
      if (lead !== 0 && leadFrame === undefined && typeof requestAnimationFrame === 'function')
        leadFrame = requestAnimationFrame(settleLead)
      // An un-armed pull's spokes leave with the content as it springs back.
      if (!state.touching && !state.spinning && state.liftOverscroll > 0) {
        showTravel(
          indicator,
          state,
          state.liftTravel * Math.min(1, overscroll / state.liftOverscroll),
        )
        if (overscroll === 0) state.liftOverscroll = 0
      }
    }
    const start = (event: TouchEvent) => {
      state.touching = event.touches.length === 1
      state.armed = false
      state.liftOverscroll = 0
      eligible = state.touching && element.scrollTop <= 0
      origin = event.touches[0]?.clientY ?? 0
      samples = []
      if (!state.spinning) showTravel(indicator, state, 0)
    }
    const move = (event: TouchEvent) => {
      if (!state.touching || !eligible || state.armed || event.touches.length !== 1) return
      const y = event.touches[0]!.clientY
      samples.push([event.timeStamp, y])
      if (samples.length > 6) samples.shift()
      // A running refresh (an earlier pull's) keeps its spinner; this pull only moves the list.
      if (state.spinning) return
      // The pull starts at the top, so travel below the first contact is travel past the top; it
      // only counts while the content is actually pulled down.
      const pulled = element.scrollTop < 0
      const travel = pulled ? Math.max(0, y - origin) : 0
      if (travel >= pullThreshold) {
        state.armed = true
        startSpinning(indicator, state, fingerSpeed(samples))
        // The indicator follows the action itself: if its start and end reach React in one render,
        // `running` never changes, and the spinner must still stop.
        if (!run(() => stopSpinning(indicator, state))) stopSpinning(indicator, state)
      } else showTravel(indicator, state, travel)
    }
    const end = () => {
      if (state.touching && eligible && !state.spinning) {
        state.liftTravel = state.travel
        state.liftOverscroll = state.overscroll
        if (state.overscroll === 0) showTravel(indicator, state, 0)
      }
      state.touching = false
      eligible = false
      openGap.current()
    }
    element.addEventListener('touchstart', start, { passive: true })
    element.addEventListener('touchmove', move, { passive: true })
    element.addEventListener('scroll', scroll, { passive: true })
    element.addEventListener('touchend', end, { passive: true })
    element.addEventListener('touchcancel', end, { passive: true })
    return () => {
      element.removeEventListener('touchstart', start)
      element.removeEventListener('touchmove', move)
      element.removeEventListener('scroll', scroll)
      element.removeEventListener('touchend', end)
      element.removeEventListener('touchcancel', end)
      if (leadFrame !== undefined) cancelAnimationFrame(leadFrame)
      state.touching = false
    }
  }, [surface, content, active, run])

  useLayoutEffect(() => {
    const element = container.current
    const indicator = partsRef.current()
    const carrier = content.current
    if (!element || !indicator || !carrier) return
    const state = pull.current
    const cancelRelease = () => {
      release.current?.cancel()
      release.current = null
      carrier.style.transform = ''
    }
    state.running = running
    if (running) {
      cancelRelease()
      if (!state.touching) openGap.current()
      return
    }
    stopSpinning(indicator, state)
    if (!state.gapOpen) {
      cancelRelease()
      return
    }
    state.gapOpen = false
    if (!active) {
      cancelRelease()
      element.style.height = '0px'
      return
    }
    // Commit layout once. Native scroll clamping/anchoring may consume some of the spacer
    // change, so retain the actual visible displacement, not a guessed 60 pt. Read it before
    // ending a settle into the gap that is still running, so the close starts where the content is.
    const before = carrier.getBoundingClientRect().top
    cancelRelease()
    element.style.height = '0px'
    const displacement = before - carrier.getBoundingClientRect().top
    if (displacement === 0) return
    // The close opens with the same flat lead-in as the turn, instead of a start time fixed now: on
    // the iPhone 16e the compositor showed it about 100 ms into its curve (first frame 60 -> 38-44 pt;
    // native 59-57), and the indicator was gone 100 ms before it moved (native 33 ms). Its starting
    // offset is also the content's own style, so the frames before the compositor has the animation
    // show the content where it was, not at rest.
    const lead = refreshArmLeadInMs
    const curve = refreshRelease.at(-1)!.time
    const duration = lead + curve
    const from = `translateY(${refreshReleaseOffset(refreshHeight, displacement)}px)`
    carrier.style.transform = from
    const animation = animateElement(
      carrier,
      [
        { transform: from, offset: 0 },
        ...refreshRelease.map(sample => ({
          transform: `translateY(${refreshReleaseOffset(sample.height, displacement)}px)`,
          offset: (lead + sample.time) / duration,
        })),
      ],
      { duration, easing: 'linear', fill: 'both' },
    )
    release.current = animation
    void animation.finished.then(
      () => {
        if (release.current !== animation) return
        animation.cancel()
        release.current = null
        carrier.style.transform = ''
      },
      () => {},
    )
  }, [running, active, content])
  useLayoutEffect(
    () => () => {
      release.current?.cancel()
      const carrier = content.current
      if (carrier) carrier.style.transform = ''
      const state = pull.current
      if (state.armFrame !== undefined) cancelAnimationFrame(state.armFrame)
      for (const animation of state.turn) animation.cancel()
    },
    [content],
  )

  return (
    <div ref={container} style={{ height: 0, position: 'relative', flexShrink: 0 }}>
      <div
        ref={holder}
        data-satin-refresh-indicator="true"
        style={{
          position: 'absolute',
          left: `calc(50% - ${indicatorSize / 2}px)`,
          top: indicatorCentre - indicatorSize / 2,
          width: indicatorSize,
          height: indicatorSize,
          visibility: 'hidden',
          pointerEvents: 'none',
        }}
      >
        <div
          ref={spinner}
          data-satin-refresh-turn="true"
          role={running ? 'progressbar' : undefined}
          aria-label={running ? 'Refreshing' : undefined}
          aria-hidden={!running}
        >
          {refreshSpokeRamps.map((_, index) => (
            <span
              key={index}
              data-satin-refresh-spoke="true"
              style={{ opacity: 0, transform: `rotate(${index * 45}deg)` }}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
