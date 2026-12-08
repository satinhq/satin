import { settleRevealedCanvases, settleViewportCanvases } from '@satinhq/glass/internal'
import { FallbackRegions } from '../fallback/regions.ts'
import { FallbackMaterial } from '../fallback/material.ts'
import { FallbackCanvasOwnership } from '../fallback/canvasOwnership.ts'
import type { RuntimeOptions, SurfaceRenderSpec } from '../renderSpecs.ts'

/** CSS samples the live layout while the replacement planes and their presenters
 * are being installed. The active renderer keeps all input and motion ownership. */
export class ViewportMaterial {
  private canvases = new FallbackCanvasOwnership()
  private regions: FallbackRegions
  private dock: FallbackMaterial
  private selection: FallbackMaterial
  private revealing = false
  private disposed = false
  private fades: Animation[] = []
  constructor(options: RuntimeOptions, canvases: HTMLCanvasElement[]) {
    this.canvases.update(canvases)
    this.regions = new FallbackRegions(options.regions, options.appearance, true, true)
    this.dock = new FallbackMaterial(options.elements.chrome.dock)
    this.selection = new FallbackMaterial(options.elements.chrome.dock)
    this.dock.element.style.zIndex = '-2'
  }

  update(options: RuntimeOptions, dock: SurfaceRenderSpec | undefined) {
    this.regions.setAppearance(options.appearance)
    this.regions.refresh()
    const hidden = !dock || options.geometry.tabBarSelectedIndex === undefined
    this.selection.element.hidden = this.dock.element.hidden = hidden
    if (!dock || hidden) return
    const spec = { ...dock, frameX: 0, frameY: 0 }
    this.dock.paint(spec, options.appearance)
    if (spec.tabSelection) {
      this.selection.paint({
        ...spec,
        opacity: spec.tabSelection.materialMix,
        shape: { ...spec.shape, first: spec.tabSelection.capsule, second: undefined, members: undefined },
        variant: 'clear',
        tint: [1, 1, 1, options.appearance === 'dark' ? 0.12 : 0.32],
      }, options.appearance)
    }
  }

  async reveal(done: () => void) {
    if (this.revealing) return
    this.revealing = true
    const canvases = [...new Set([...this.canvases.canvases, ...this.regions.canvasElements])]
    const settled = await settleViewportCanvases(canvases)
    if (this.disposed || !settled) return
    this.canvases.dispose()
    this.regions.releaseCanvases()
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const timing = { duration: 120, easing: 'ease-out', fill: 'both' } as const
      // Keep the underlay fully painted as the submitted glass fades over it.
      // Fading both lets sharp, uncovered artwork show through at the midpoint.
      for (const canvas of canvases) {
        if (!canvas.isConnected || canvas.style.visibility === 'hidden') continue
        this.fades.push(canvas.animate([{ opacity: 0 }, {}], timing))
      }
      await Promise.allSettled(this.fades.map(fade => fade.finished))
    }
    if (this.disposed) return
    const visible = await settleRevealedCanvases(canvases)
    if (visible && !this.disposed) done()
  }

  dispose() {
    this.disposed = true
    this.fades.forEach(fade => fade.cancel())
    this.regions.dispose()
    this.dock.dispose()
    this.selection.dispose()
    this.canvases.dispose()
  }
}
