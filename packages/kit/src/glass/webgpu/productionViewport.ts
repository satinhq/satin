import type { RuntimeGeometry, SurfaceRenderSpec } from '../renderSpecs.ts'
import type { WebGPURequest as Request } from '../worker/protocol.ts'

/** [left, top, width, height] in CSS px. */
export type CanvasViewport = readonly [number, number, number, number]

/** The chrome and lift canvases a runtime presents on. */
export type SurfaceCanvases = {
  chrome: HTMLCanvasElement
  chromeLift: HTMLCanvasElement
}

/** Place a canvas element on its band of the layer. */
export function placeCanvas(canvas: HTMLCanvasElement, [left, top, width, height]: CanvasViewport) {
  Object.assign(canvas.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  })
}

/** The dock's band spans the full width from its highest painted row to the bottom. */
export function surfaceViewport(
  spec: SurfaceRenderSpec,
  geometry: RuntimeGeometry,
  lift: boolean,
): CanvasViewport {
  // The resting dock needs room for its shadow. Its lift overlay keeps the full sample inset
  // so a lifted tab lens is never clipped.
  const headroom = lift ? spec.sampleInsetY : Math.min(spec.sampleInsetY, 44)
  const top = Math.max(0, Math.floor(spec.frameY - headroom))
  return [0, top, Math.ceil(geometry.width), Math.ceil(geometry.height) - top]
}

/** Move each surface's canvas (and its lift canvas) onto the band it reaches. Returns the
 * `layer-viewport` requests for the bands that changed; `installed` holds each layer's band key. */
export function placeSurfaceCanvases(
  specs: readonly SurfaceRenderSpec[],
  geometry: RuntimeGeometry,
  canvases: SurfaceCanvases,
  liftAttached: boolean,
  installed: Map<string, string>,
) {
  const requests: Request[] = []
  const placements = specs.flatMap(spec => [
    {
      spec,
      lift: false,
      layerId: 'chrome',
      canvas: canvases.chrome,
    },
    ...(liftAttached
      ? [
          {
            spec,
            lift: true,
            layerId: 'chrome-lift',
            canvas: canvases.chromeLift,
          },
        ]
      : []),
  ])
  for (const { spec, lift, layerId, canvas } of placements) {
    const viewport = surfaceViewport(spec, geometry, lift)
    const key = JSON.stringify(viewport)
    if (installed.get(layerId) === key || viewport[2] <= 0 || viewport[3] <= 0) continue
    installed.set(layerId, key)
    placeCanvas(canvas, viewport)
    requests.push({ type: 'layer-viewport', layerId, viewport })
  }
  return requests
}
