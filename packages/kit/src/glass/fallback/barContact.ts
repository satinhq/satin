import {
  InteractiveContact,
  InteractivePress,
  interactivePressScale,
} from '@satinhq/glass/internal'
import { GLASS_CONTACT_PHYSICS } from '../contactPhysics.ts'
import type { GlassInteraction } from '../rendererContract.ts'
import { toolbarMaterialContent, toolbarMenuContents } from '../toolbarMaterialContext.ts'

/** The CSS renderer has no worker painting the pressed icon. Carry the live ink and
 * material together without moving the slot used for hit testing or glass measurement. */
export class FallbackBarContact {
  private readonly contact: InteractiveContact
  readonly kind: 'bar' | 'menu'
  private readonly press = new InteractivePress()
  private reducedMotion?: MediaQueryList
  private frame = 0
  private released = false
  private previous?: ReturnType<InteractiveContact['pose']>
  private width = 0
  private height = 0
  private targets: {
    node: HTMLElement | SVGElement
    x: number
    y: number
    translate: string
    scale: string
  }[] = []

  private readonly material: HTMLElement
  constructor(material: HTMLElement, kind: 'bar' | 'menu' = 'bar') {
    this.kind = kind
    this.contact = new InteractiveContact(GLASS_CONTACT_PHYSICS[kind])
    this.material = material
  }

  input(input: GlassInteraction) {
    if (input.phase === 'rest') return this.dispose()
    if (input.phase === 'pressed') {
      this.restore()
      const host = this.material.parentElement
      if (!host) return
      const motion = matchMedia('(prefers-reduced-motion: reduce)')
      if (motion.matches) return this.dispose()
      // A bottom presenter can span the whole window. Its first painted shape
      // is the capsule around this run, including a vertical run on Duo.
      const bounds = (this.material.firstElementChild ?? host).getBoundingClientRect()
      this.width = bounds.width
      this.height = bounds.height
      if (!bounds.width || !bounds.height) return
      const members = toolbarMenuContents(toolbarMaterialContent(host))
      const nodes = [
        this.material,
        ...members.flatMap(member =>
          [...member.children].filter(
            (node): node is HTMLElement | SVGElement =>
              (node instanceof HTMLElement || node instanceof SVGElement) &&
              !node.matches('canvas, [data-satin-fallback-material]'),
          ),
        ),
      ]
      this.targets = nodes.map(node => {
        const box = node.getBoundingClientRect()
        return {
          node,
          x: box.left + box.width / 2 - bounds.left - bounds.width / 2,
          y: box.top + box.height / 2 - bounds.top - bounds.height / 2,
          translate: node.style.translate,
          scale: node.style.scale,
        }
      })
      // The animation loop sleeps during a still hold. Keep listening until restoration.
      this.reducedMotion = motion
      motion.addEventListener('change', this.motionChanged)
      this.released = false
      this.press.down(input.epoch)
    }
    if (!this.targets.length) return
    if (input.phase === 'releasing') {
      this.released = true
      this.press.up(input.epoch)
    }
    this.previous = undefined
    this.contact.input(input)
    if (!this.frame) this.frame = requestAnimationFrame(this.paint)
  }

  private motionChanged = () => {
    if (this.reducedMotion?.matches) this.dispose()
  }

  private paint = () => {
    this.frame = 0
    if (!this.material.isConnected || this.reducedMotion?.matches) return this.dispose()
    const now = performance.timeOrigin + performance.now()
    const pose = this.contact.pose(now)
    // Match pressedRegionSpec, including when the run is taller than it is wide.
    const scale = interactivePressScale(this.kind, this.width, this.press.sample(now))
    const sx = scale + pose.width / this.width
    const sy = scale + pose.height / this.height
    for (const { node, x, y } of this.targets) {
      node.style.translate = `${pose.x + (sx - 1) * x}px ${pose.y + (sy - 1) * y}px`
      node.style.scale = `${sx} ${sy}`
    }
    // A held finger can stop away from centre. Sleep when follow and strain
    // have settled, then resume on the next input.
    const prior = this.previous
    this.previous = pose
    const moving =
      !prior ||
      Math.max(
        Math.abs(pose.x - prior.x),
        Math.abs(pose.y - prior.y),
        Math.abs(pose.width - prior.width),
        Math.abs(pose.height - prior.height),
      ) > 0.01
    if (this.press.needsFrame || (this.released ? this.contact.needsFrame(now) : moving))
      this.frame = requestAnimationFrame(this.paint)
    else if (this.released) this.restore()
  }

  private restore() {
    this.reducedMotion?.removeEventListener('change', this.motionChanged)
    this.reducedMotion = undefined
    for (const { node, translate, scale } of this.targets) {
      node.style.translate = translate
      node.style.scale = scale
    }
    this.targets = []
  }

  dispose() {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.press.reset()
    this.restore()
  }
}
