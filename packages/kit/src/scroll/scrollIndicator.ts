/*
 * The vertical scroll indicator of a screen's primary scroll view.
 *
 * WebKit's own indicator spans the scroll view's whole frame, and the primary scroll view's frame
 * runs under the navigation bar and the bottom bars. Its indicator therefore starts under the bar
 * at rest and below it once scrolled. Native ranges the indicator over the content insets instead
 * (`verticalScrollIndicatorInsets`), so it never jumps. This draws that indicator in the screen's
 * frame: the track runs from 3 pt below the bar to 3 pt above the bottom inset chain (never into the
 * display's rounded corner), and the thumb
 * follows UIKit's proportions (iOS 27 native reference, iPhone 17 Pro Max: 3 pt wide, 3 pt from the edge,
 * top at the bar's safe edge + 3 pt even under a large title).
 */

import { afterNativeScroll, type NativeScrollSnapshot } from './nativeScroll.ts'

/** Minimum thumb length while not rubber-banding, as UIKit keeps. */
const MINIMUM_THUMB_PX = 36
/** Shortest the thumb gets while rubber-banding past an end. */
const MINIMUM_BANDED_THUMB_PX = 7
/** The indicator's distance from the bar's safe edge and from the bottom inset chain. */
const TRACK_INSET_PX = 3
/*
 * The indicator's floor above the bottom safe edge: UIKit keeps it clear of the display's rounded
 * corner (iOS 27 native reference, iPhone 17 Pro Max: 65 pt above the screen bottom with a 34 pt home
 * indicator, with or without a bottom toolbar; 86 pt over a tab bar; 95 pt over a 50 pt composer).
 */
const CORNER_FLOOR_PX = 31
/**
 * How long the indicator stays after the last scroll before it fades. iOS 27 Simulator, stock
 * List and ScrollView, flick and drag-and-lift alike: the fade starts 1.0 s after the
 * last visible movement.
 */
const HIDE_DELAY_MS = 1000
/** Recovery for a platform contact whose terminal event is lost; never a visual timing fit. */
const CONTACT_FAILSAFE_MS = 30_000

const indicatorOwners = new WeakMap<HTMLElement, () => void>()

export type ScrollIndicatorParts = Readonly<{
  /** The screen's frame the track is laid out in (the screen's motion layer). */
  frame: HTMLElement
  track: HTMLElement
  thumb: HTMLElement
  mode?: 'screen' | 'sheet'
}>

/** The bar's safe edge below the frame top: `--satin-screen-bar-inset` (styles.css). */
function barInset(frame: HTMLElement) {
  return parseFloat(getComputedStyle(frame).getPropertyValue('--satin-screen-bar-inset')) || 0
}

/** The bottom content inset the indicator respects: the inset chain without a bottom toolbar. */
function indicatorBottomInset(style: CSSStyleDeclaration) {
  const padding = parseFloat(style.paddingBottom) || 0
  const bottomBar = parseFloat(style.getPropertyValue('--satin-bottom-bar-inset')) || 0
  const safeBottom = parseFloat(style.getPropertyValue('--satin-inset-bottom')) || 0
  return Math.max(padding - bottomBar + TRACK_INSET_PX, safeBottom + CORNER_FLOOR_PX)
}

export function installScrollIndicator(scroller: HTMLElement, parts: ScrollIndicatorParts) {
  indicatorOwners.get(scroller)?.()
  scroller.dataset.satinScrollIndicatorOwned = 'true'
  const { frame, track, thumb, mode = 'screen' } = parts
  let trackLength = 0
  let cachedVisible = 0
  let cachedTotal = 0
  let lastLength = -1
  let lastPosition = -1
  let hideTimer = 0
  let hideDeadline = 0
  let interacting = false
  let heldPointer: number | undefined
  let contactTimer = 0
  let layoutFrame = 0
  let disposed = false
  // Use a paused WAAPI transform animation on real browsers so moving the thumb on scroll never
  // mutates the DOM `style` attribute (eliminating per-frame style recalcs and MutationObserver
  // wakes across the document). Falls back to inline style.transform where WAAPI is unavailable.
  const WAAPI_RANGE_PX = 10_000
  const useWaapiPosition =
    typeof thumb.animate === 'function' &&
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('animation-timeline: scroll()')
  let positionAnimation: Animation | undefined
  const setThumbPosition = (position: number) => {
    if (useWaapiPosition) {
      if (!positionAnimation) {
        positionAnimation = thumb.animate(
          [
            { transform: 'translate3d(0, 0px, 0)' },
            { transform: `translate3d(0, ${WAAPI_RANGE_PX}px, 0)` },
          ],
          { duration: WAAPI_RANGE_PX, fill: 'both', easing: 'linear' },
        )
        positionAnimation.finished?.catch(() => {})
        positionAnimation.pause()
      }
      positionAnimation.currentTime = Math.max(0, Math.min(WAAPI_RANGE_PX, position))
      return
    }
    thumb.style.transform = `translate3d(0, ${position}px, 0)`
  }
  // Navigation entries also publish a presentation kind; only dialogs own sheet motion/insets.
  const nearestPresentation = frame.closest('dialog[data-satin-presentation]')
  const presentation =
    nearestPresentation?.getAttribute('data-satin-presentation') === 'sheet'
      ? nearestPresentation
      : null
  const sheetSurface = presentation
    ? frame.closest<HTMLElement>('.satin-presentation-surface')
    : null

  const setScrollable = (value: 'true' | 'false') => {
    if (track.dataset.satinScrollIndicatorScrollable !== value)
      track.dataset.satinScrollIndicatorScrollable = value
  }
  const place = (scrollTop?: number) => {
    const visible = cachedTotal > 0 ? cachedVisible : scroller.clientHeight
    const total = cachedTotal > 0 ? cachedTotal : scroller.scrollHeight
    const range = total - visible
    if (range <= 0 || trackLength <= 0) {
      setScrollable('false')
      return
    }
    setScrollable('true')
    const offset = scrollTop ?? scroller.scrollTop
    const overshoot = offset < 0 ? -offset : Math.max(0, offset - range)
    const resting = Math.max(MINIMUM_THUMB_PX, (trackLength * visible) / total)
    const length = Math.max(MINIMUM_BANDED_THUMB_PX, resting - overshoot)
    const progress = Math.min(1, Math.max(0, offset / range))
    const position = progress * (trackLength - length)
    if (Math.abs(length - lastLength) >= 0.01) {
      lastLength = length
      thumb.style.height = `${length}px`
    }
    if (Math.abs(position - lastPosition) >= 0.01) {
      lastPosition = position
      setThumbPosition(position)
    }
  }

  // Detents supply the scale. A rounded clientHeight/border-box ratio is not that transform.
  const measure = () => {
    const frameBox = frame.getBoundingClientRect()
    const scrollerBox = scroller.getBoundingClientRect()
    cachedVisible = scroller.clientHeight
    cachedTotal = scroller.scrollHeight
    const frameStyle = getComputedStyle(frame)
    const declaredScale = parseFloat(frameStyle.getPropertyValue('--satin-sheet-content-scale'))
    const scale = declaredScale > 0 ? declaredScale : 1
    const frameHeight = frame.clientHeight === 0 ? 0 : frameBox.height / scale
    const scrollerStyle = getComputedStyle(scroller)
    const padding = parseFloat(scrollerStyle.paddingBottom) || 0
    const bottomBar = parseFloat(scrollerStyle.getPropertyValue('--satin-bottom-bar-inset')) || 0
    let top = (scrollerBox.top - frameBox.top) / scale + TRACK_INSET_PX
    if (mode === 'screen') top += barInset(frame)
    let bottom = (frameBox.bottom - scrollerBox.bottom) / scale
    if (sheetSurface) {
      const surfaceBox = sheetSurface.getBoundingClientRect()
      const surfaceStyle = getComputedStyle(sheetSurface)
      const topRadius = parseFloat(surfaceStyle.borderTopRightRadius) || 0
      const bottomRadius = parseFloat(surfaceStyle.borderBottomRightRadius) || 0
      // The grabber/title precede this content frame. Corners belong to the unscaled surface.
      top = Math.max(top, (surfaceBox.top + topRadius - frameBox.top) / scale)
      bottom = Math.max(
        bottom + Math.max(TRACK_INSET_PX, padding - bottomBar + TRACK_INSET_PX),
        (frameBox.bottom - surfaceBox.bottom + bottomRadius) / scale,
      )
    } else bottom += indicatorBottomInset(scrollerStyle)
    track.style.top = `${top}px`
    track.style.bottom = `${bottom}px`
    trackLength = Math.max(0, frameHeight - top - bottom)
    place()
  }
  const dragging = () => presentation?.getAttribute('data-satin-presentation-moving') === 'drag'
  const scheduleMeasure = () => {
    if (disposed || layoutFrame || dragging()) return
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0
      if (!disposed && !dragging()) measure()
    })
  }

  const hide = () => {
    hideTimer = 0
    if (heldPointer !== undefined) return
    const remaining = hideDeadline - performance.now()
    if (remaining > 8) {
      hideTimer = window.setTimeout(hide, remaining)
      return
    }
    interacting = false
    track.dataset.satinScrollIndicatorVisible = 'false'
  }
  const scheduleHide = () => {
    if (heldPointer !== undefined) {
      if (hideTimer) {
        window.clearTimeout(hideTimer)
        hideTimer = 0
      }
      return
    }
    hideDeadline = performance.now() + HIDE_DELAY_MS
    if (!hideTimer) hideTimer = window.setTimeout(hide, HIDE_DELAY_MS)
  }
  const endContact = () => {
    if (heldPointer === undefined) return
    heldPointer = undefined
    window.clearTimeout(contactTimer)
    window.removeEventListener('pointerup', ended, true)
    window.removeEventListener('pointercancel', ended, true)
    window.removeEventListener('lostpointercapture', ended, true)
    window.removeEventListener('blur', windowBlurred, true)
    document.removeEventListener('visibilitychange', visibilityChanged, true)
    scheduleHide()
  }
  const ended = (event: PointerEvent) => {
    if (event.pointerId === heldPointer) endContact()
  }
  const windowBlurred = (event: FocusEvent) => {
    if (event.target === window) endContact()
  }
  const visibilityChanged = () => {
    if (document.visibilityState === 'hidden') endContact()
  }
  const targetElement = (target: EventTarget | null) =>
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  const startInteraction = (event: PointerEvent) => {
    const target = targetElement(event.target)
    if (!target || !scroller.contains(target)) return
    if (event.pointerType !== 'touch') {
      endContact()
      interacting = true
      scheduleHide()
      return
    }
    if (heldPointer !== undefined) return
    interacting = true
    heldPointer = event.pointerId
    if (hideTimer) {
      window.clearTimeout(hideTimer)
      hideTimer = 0
    }
    // Ancestors may actually scroll by chaining. Input arms them; only their own scroll shows them.
    window.addEventListener('pointerup', ended, true)
    window.addEventListener('pointercancel', ended, true)
    window.addEventListener('lostpointercapture', ended, true)
    window.addEventListener('blur', windowBlurred, true)
    document.addEventListener('visibilitychange', visibilityChanged, true)
    contactTimer = window.setTimeout(endContact, CONTACT_FAILSAFE_MS)
  }
  const wheel = () => {
    endContact()
    interacting = true
    scheduleHide()
  }
  const scrolled = (snapshot: NativeScrollSnapshot) => {
    if (!interacting) return
    place(snapshot.top)
    if (track.dataset.satinScrollIndicatorVisible !== 'true')
      track.dataset.satinScrollIndicatorVisible = 'true'
    scheduleHide()
  }

  const resize = new ResizeObserver(scheduleMeasure)
  resize.observe(frame)
  resize.observe(scroller)
  for (const child of scroller.children) resize.observe(child)
  const children = new MutationObserver(records => {
    for (const record of records) {
      for (const child of record.removedNodes) if (child instanceof Element) resize.unobserve(child)
      for (const child of record.addedNodes) if (child instanceof Element) resize.observe(child)
    }
    scheduleMeasure()
  })
  children.observe(scroller, { childList: true })
  const releaseScroll = afterNativeScroll(scroller, scrolled)
  scroller.addEventListener('pointerdown', startInteraction, true)
  scroller.addEventListener('wheel', wheel, { passive: true, capture: true })
  const motion = new MutationObserver(scheduleMeasure)
  if (presentation)
    motion.observe(presentation, {
      attributes: true,
      attributeFilter: ['data-satin-presentation-moving'],
    })
  measure()
  const release = () => {
    if (disposed) return
    disposed = true
    endContact()
    window.clearTimeout(hideTimer)
    hideTimer = 0
    cancelAnimationFrame(layoutFrame)
    motion.disconnect()
    resize.disconnect()
    children.disconnect()
    releaseScroll()
    positionAnimation?.cancel()
    positionAnimation = undefined
    scroller.removeEventListener('pointerdown', startInteraction, true)
    scroller.removeEventListener('wheel', wheel, true)
    hideDeadline = 0
    hide()
    track.dataset.satinScrollIndicatorScrollable = 'false'
    if (indicatorOwners.get(scroller) === release) indicatorOwners.delete(scroller)
    delete scroller.dataset.satinScrollIndicatorOwned
  }
  indicatorOwners.set(scroller, release)
  return release
}
