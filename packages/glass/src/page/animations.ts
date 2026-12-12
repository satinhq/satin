import { horizontalPaint } from './animationChanges.ts'
import { captureDemand, paintInkBounds, type PageRect } from './capture.ts'
import { classify, sweepBounds, type Motion } from './sweep.ts'

export class PageAnimations {
  private motions = new WeakMap<Animation, { effect: KeyframeEffect; motion: Motion }>()
  private watched = new Set<Animation>()
  private wake?: () => void
  private ended = () => this.wake?.()
  readonly distant = new Set<Element>()
  sleeping = false
  reset() {
    for (const animation of this.watched) {
      animation.removeEventListener('finish', this.ended)
      animation.removeEventListener('cancel', this.ended)
    }
    this.watched.clear()
    this.motions = new WeakMap()
    this.distant.clear()
    this.sleeping = false
  }
  follows(document: Document, frames: () => PageRect[], wake: () => void, liveCSS = false) {
    this.wake = wake
    this.distant.clear()
    this.sleeping = false
    let demand: PageRect[] | undefined
    const view = document.defaultView!
    return document.getAnimations().some(animation => {
      if (animation.playState !== 'running') return false
      const effect = animation.effect as KeyframeEffect | null
      const target = effect?.target
      const glass = '[data-glass-effect], [data-glass-container]'
      if (
        !effect ||
        !(target instanceof view.HTMLElement) ||
        target.matches(glass) ||
        target.querySelector(glass) ||
        target.getRootNode() !== document
      )
        return true
      let cached = this.motions.get(animation)
      if (cached?.effect !== effect) {
        cached = { effect, motion: classify(effect, target) }
        this.motions.set(animation, cached)
      }
      if (cached.motion === 'unknown') return true
      demand ??= captureDemand(frames())
      const outside = (box: PageRect) =>
        demand!.every(
          part =>
            box.x + box.width < part.x ||
            box.x > part.x + part.width ||
            box.y + box.height < part.y ||
            box.y > part.y + part.height,
        )
      const band = horizontalPaint.get(effect)
      let bounded = false
      for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        const style = view.getComputedStyle(parent)
        if (
          (style.scale && style.scale !== 'none') ||
          (style.rotate && style.rotate !== 'none') ||
          (style.transform !== 'none' &&
            !/^matrix\(1, 0, 0, 1, [^,]+, [^,]+\)$/.test(style.transform)) ||
          (style.zoom && Number(style.zoom) !== 1) ||
          style.perspective !== 'none' ||
          style.filter !== 'none' ||
          parent.getAnimations().some(a => a.playState === 'running')
        )
          return true
        if (band?.host === parent) {
          const { top, bottom } = parent.getBoundingClientRect()
          // A live backdrop-filter already tracks overlapping paint. GPU
          // glass must keep following when the band reaches its sample area.
          bounded ||= liveCSS || demand.every(
            part => bottom + band.outset < part.y || top - band.outset > part.y + part.height,
          )
        }
        if (
          /\b(paint|strict|content)\b/.test(style.contain) &&
          style.display !== 'contents' &&
          style.display !== 'inline' &&
          (!style.overflowClipMargin || style.overflowClipMargin === '0px') &&
          outside(parent.getBoundingClientRect())
        )
          bounded = true
      }
      if (bounded && !target.childNodes.length && !target.shadowRoot) this.distant.add(target)
      if (
        !bounded &&
        cached.motion !== 'clipped' &&
        !target.childNodes.length &&
        !target.shadowRoot
      ) {
        const style = view.getComputedStyle(target)
        const ink = paintInkBounds(target, style)
        const bounds =
          ink && (cached.motion === 'paint' ? ink : sweepBounds(cached.motion, target, style, ink))
        // Capture can reject an entirely different element first. Once the
        // provider is on live backdrop-filter, WebKit already tracks every
        // frame of this paint. Retry on real changes, including finish/cancel.
        if (bounds && outside(bounds)) {
          bounded = true
          this.distant.add(target)
        } else bounded = !!bounds && liveCSS
      }
      if (bounded) {
        this.sleeping = true
        // Scripted animations don't dispatch CSS end events on the document.
        if (animation.addEventListener && !this.watched.has(animation)) {
          this.watched.add(animation)
          animation.addEventListener('finish', this.ended)
          animation.addEventListener('cancel', this.ended)
        }
      }
      return !bounded
    })
  }
}
