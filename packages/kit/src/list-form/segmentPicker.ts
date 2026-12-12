import { useLayoutEffect, useRef } from 'react'
import {
  boundHorizontalPaint,
  SegmentFollow,
  segmentProfile,
  segmentRest,
  segmentTravel,
  type SegmentFlight,
  type SegmentPose,
} from '@satinhq/glass/internal'
import { GlassContact } from '../glass/glassContact.ts'
import { ownPhysicalContact, PRESS_CONTACT_CLICK_WINDOW_MS } from '../press/contactReceipt.ts'
import { onPressTouchDown } from '../press/session/dispatcher.ts'
import { SegmentGesture, scrollPressDelay } from './segmentGesture.ts'

const now = () => performance.timeOrigin + performance.now()
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
// Approximate the slight enlargement of the single run of type in the
// 16e hold. Taper it towards the rim rather than duplicating captured ink.
const enlargement = 0.025
// Median lead of the first four moving 16e samples over the native
// recordings. Offset only a fresh takeoff, never a live retarget.
const presentationLeadMs = 58

type Props = {
  index: number
  count: number
  disabled: boolean
  select: (index: number) => void
}

/** The picker has a known opaque track. Transmit it directly through a
 * transparent aperture. Its rim and the retreating fill are sibling compositor
 * layers on one timeline, so neither depends on page capture or a worker's
 * first submission. Only a live finger needs page frames. */
export function useSegmentPicker(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLSpanElement>(null)
  const lens = useRef<HTMLSpanElement>(null)
  const latest = useRef(props)
  const controller = useRef<{ select: (index: number) => void } | null>(null)
  useLayoutEffect(() => {
    latest.current = props
  })

  useLayoutEffect(() => {
    const bar = host.current!
    const thumb = pill.current!
    const rim = lens.current!
    let labels: HTMLElement[] = []
    let index = latest.current.index
    let flight: SegmentFlight | undefined
    const animations: Animation[] = []
    let follow: SegmentFollow | undefined
    let frame = 0
    let delay: ReturnType<typeof setTimeout> | undefined
    let gesture: SegmentGesture | undefined
    let label: HTMLLabelElement | null = null
    let dim: Animation | undefined
    let glass = false
    let rtl = false
    let width = 0
    let height = 0
    let disposed = false
    const physical = (i: number) => (rtl ? props.count - i - 1 : i)
    const rest = (i: number) => segmentRest('picker', width, height, props.count, physical(i))
    function measure(w: number, h: number) {
      width = w
      height = h
      rtl = getComputedStyle(bar).direction === 'rtl'
      glass = !matchMedia('(prefers-reduced-transparency: reduce)').matches && !reduced()
      labels = Array.from(bar.querySelectorAll<HTMLElement>('[role=button] > span'))
    }
    function trackPaint(animation: Animation) {
      // A 42 pt aperture extends 5 pt above and below the 32 pt bar.
      // Allow another 2 pt of shadow offset and four blur radii (5 pt),
      // and cover magnified type at larger text sizes. No clipping layer.
      boundHorizontalPaint(animation, bar, Math.max(27, height))
    }
    function clear() {
      cancelAnimationFrame(frame)
      frame = 0
      for (const animation of animations.splice(0)) animation.cancel()
      flight = undefined
      follow = undefined
      for (const element of [thumb, rim, ...labels]) {
        element.style.removeProperty('transform')
        if (element === thumb || element === rim) element.style.removeProperty('opacity')
      }
    }
    const transform = (p: SegmentPose, aperture = false) => {
      const cell = width / props.count
      const w = aperture ? p.width + segmentProfile.rimToDiameter * p.lift : p.width
      const scaleX = w / (aperture ? cell + 20 : cell - 4)
      const scaleY = p.height / (aperture ? height + 10 : height - 4)
      return `translate3d(${p.x - cell / 2}px, 0, 0) scale(${scaleX}, ${scaleY})`
    }
    const magnify = (p: SegmentPose, i: number) => {
      const centre = ((physical(i) + 0.5) * width) / props.count
      const coverage = Math.max(0, 1 - (2 * Math.abs(p.x - centre)) / p.width)
      return `scale(${1 + enlargement * p.lift * coverage})`
    }
    function paint() {
      if (!follow) return
      const p = follow.sample(now())
      thumb.style.transform = transform(p)
      thumb.style.opacity = String(glass ? 1 - p.lift : 1)
      if (glass) {
        rim.style.transform = transform(p, true)
        rim.style.opacity = String(p.lift)
        labels.forEach((label, i) => {
          label.style.transform = magnify(p, i)
        })
      }
      if (follow.moving && !frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          paint()
        })
    }
    function currentPose() {
      if (follow) return follow.sample(now())
      if (!flight) return rest(index)
      const elapsed = animations[0]?.currentTime
      return segmentTravel(flight, typeof elapsed === 'number' ? elapsed : flight.start)
    }
    function select(next: number) {
      if (next === index && !follow) return
      const bounds = bar.getBoundingClientRect()
      measure(bounds.width, bounds.height)
      const opening = !flight && !follow && next !== index
      const from = currentPose()
      clear()
      index = next
      if (!width || !height || reduced() || !thumb.animate) return
      const leadMs = opening ? presentationLeadMs : 0
      const run = (flight = { kind: 'picker', start: leadMs, from, to: rest(next) })
      const duration = segmentProfile.settleMs
      const count = Math.ceil(duration / (1000 / 60))
      const poses = Array.from({ length: count + 1 }, (_, i) =>
        segmentTravel(run, leadMs + (duration * i) / count),
      )
      function play(node: HTMLElement, frames: Keyframe[]) {
        // Keep every layer active together from time zero. A Web
        // Animation delay left the origin label behind the fill and
        // still skipped the opening samples when the delay expired.
        if (leadMs) {
          frames.forEach((frame, i) => {
            frame.offset = (leadMs + (duration * i) / count) / (leadMs + duration)
          })
          frames.unshift({ ...frames[0], offset: 0 })
        }
        const animation = node.animate(frames, {
          duration: duration + leadMs,
          easing: 'linear',
          fill: 'backwards',
        })
        trackPaint(animation)
        animations.push(animation)
        void animation.finished?.catch(() => {})
        return animation
      }
      function launch() {
        frame = 0
        const fill = play(
          thumb,
          poses.map(p => ({
            transform: transform(p),
            opacity: glass ? 1 - p.lift : 1,
          })),
        )
        if (glass) {
          play(
            rim,
            poses.map(p => ({ transform: transform(p, true), opacity: p.lift })),
          )
          labels.forEach((label, i) => {
            const frames = poses.map(p => ({ transform: magnify(p, i) }))
            if (frames.some(frame => frame.transform !== 'scale(1)')) play(label, frames)
          })
        }
        thumb.style.removeProperty('transform')
        fill.onfinish = () => {
          if (flight === run) clear()
        }
      }
      // Start on a fresh rendering update, without resuming a paused
      // timeline. On the 16e resuming skipped up to 80 pt, while writing
      // every pose from JS stalled during the subsequent list commit.
      if (opening) {
        thumb.style.transform = transform(from)
        frame = requestAnimationFrame(launch)
      } else launch()
    }
    function lift(at: number) {
      if (!gesture || gesture.vertical) return
      if (gesture.start !== physical(index)) {
        dim = label?.animate?.([{ opacity: 1 }, { opacity: 0.55 }], {
          duration: reduced() ? 0 : segmentProfile.dimMs,
          fill: 'forwards',
        })
        if (dim) trackPaint(dim)
        void dim?.finished?.catch(() => {})
        return
      }
      if (reduced()) return
      // The controlled selection already names the destination. Catch
      // the visible thumb before cancelling its compositor timeline.
      const from = flight ? currentPose() : undefined
      clear()
      follow = new SegmentFollow('picker', width, rest(index), from ? now() : at, from)
      paint()
    }
    function cancelPress() {
      clearTimeout(delay)
      delay = undefined
      dim?.cancel()
      dim = undefined
    }
    const contact = new GlassContact({
      ownsNativePan: () => !!gesture?.horizontal,
      yieldsTo: owner => owner !== 'back-swipe',
      send(phase, point, epoch, end, session) {
        const bounds = session?.state().bounds
        if (phase === 'pressed' && bounds && point) {
          measure(bounds.right - bounds.left, bounds.bottom - bounds.top)
          if (!width) return
          const x = point.x - bounds.left
          const start = Math.min(
            props.count - 1,
            Math.max(0, Math.floor((x / width) * props.count)),
          )
          gesture = new SegmentGesture(x, point.y, start)
          if (bar.closest('[data-satin-scroll]'))
            delay = setTimeout(() => {
              delay = undefined
              lift(now())
            }, scrollPressDelay)
          else lift(epoch)
          return
        }
        if (!gesture) return
        const x = point && bounds ? point.x - bounds.left : 0
        const target =
          point && bounds
            ? gesture.update(x, point.y, bounds.right - bounds.left, props.count)
            : gesture.start
        if (phase === 'dragging') {
          if (gesture.vertical) {
            cancelPress()
            if (follow) select(index)
          } else if (gesture.horizontal) {
            if (delay !== undefined) {
              cancelPress()
              lift(epoch)
            }
            follow?.move(x, epoch)
            paint()
          }
          return
        }
        cancelPress()
        const commit = end === 'up' && !gesture.vertical
        if (session && (commit || gesture.horizontal || gesture.vertical))
          ownPhysicalContact(bar.ownerDocument, contact, PRESS_CONTACT_CLICK_WINDOW_MS, {
            pointerId: session.pointerId,
            matchGesture: true,
            nativeLabel: commit && !gesture.horizontal ? (label ?? undefined) : undefined,
          })
        const dest = physical(target)
        const enabled =
          bar.querySelectorAll('[role="button"]')[dest]?.getAttribute('aria-disabled') !== 'true'
        if (!disposed && commit && enabled && (dest !== index || !gesture.horizontal))
          latest.current.select(dest)
        if (!disposed && follow && (!commit || !enabled || dest === index)) select(index)
        gesture = undefined
      },
    })
    const stop = onPressTouchDown(bar, event => {
      if (!event.isPrimary || event.button !== 0 || props.disabled) return
      label = event.target instanceof Element ? event.target.closest('label') : null
      if (label?.getAttribute('aria-disabled') !== 'true') contact.down(event, bar, bar)
    })
    controller.current = { select }
    return () => {
      disposed = true
      stop()
      contact.end('rest')
      cancelPress()
      clear()
      controller.current = null
    }
  }, [props.count, props.disabled])
  useLayoutEffect(() => {
    controller.current?.select(props.index)
  }, [props.index])
  return { host, pill, lens }
}
