import { pageWork } from '../webgpu/profile.ts'
import { holdFrameDraws, releaseFrameDraws } from '../webgpu/drawCollection.ts'

/**
 * The animation frames of a window's glass providers, in a fixed order within each frame:
 *
 * 1. `render`: the renderers' frame loops (springs, presses, the field of a moving member);
 * 2. `update`: the providers' page updates, which send the new glass geometry as a scene;
 * 3. the canvases drawn in this frame are presented.
 *
 * A lens drag needs both in every frame: the loop advances the press and field motion, then each
 * provider's update sends its scene. Each of those drew the lens canvas, and the browser showed
 * only the last draw. When an update is due in a frame, its draws are collected from the start of
 * the frame (drawCollection.ts) and each canvas is drawn once, with its final state, at its end.
 * All three steps are callbacks of the same animation frame, so nothing is held past its paint.
 */
type Phase = 'render' | 'update'
type Callback = (at: number) => void

type Frame = { render: Map<number, Callback>; update: Map<number, Callback> }

class PageFrames {
  private readonly view: Window
  private next = 0
  /** The frame that requests made now will run in: one whose callbacks have not started. */
  private upcoming?: Frame
  /** The frame each callback that has not run yet belongs to. */
  private readonly waiting = new Map<number, Frame>()
  /** Values shared by the update callbacks of the frame now running them (`shared`). */
  private updateValues?: WeakMap<object, unknown>
  constructor(view: Window) {
    this.view = view
  }
  request(phase: Phase, callback: Callback) {
    const token = ++this.next
    this.upcoming ??= this.schedule()
    this.upcoming[phase].set(token, callback)
    this.waiting.set(token, this.upcoming)
    return token
  }
  cancel(token: number) {
    const frame = this.waiting.get(token)
    this.waiting.delete(token)
    frame?.render.delete(token)
    frame?.update.delete(token)
  }
  private schedule(): Frame {
    pageWork.frames++
    const frame: Frame = { render: new Map(), update: new Map() }
    let collecting = false
    this.view.requestAnimationFrame(at => {
      if (this.upcoming === frame) this.upcoming = undefined
      collecting = frame.update.size > 0
      if (collecting) holdFrameDraws()
      this.run(frame.render, at)
    })
    this.view.requestAnimationFrame(at => {
      this.updateValues = new WeakMap()
      try {
        this.run(frame.update, at)
      } finally {
        this.updateValues = undefined
      }
    })
    this.view.requestAnimationFrame(() => {
      if (collecting) releaseFrameDraws()
    })
    return frame
  }
  /** `compute()`, once for `key` among the update callbacks of a frame. They all start before
   * any of them yields, and up to their first await they only read the page, so a page snapshot
   * one of them takes there is the snapshot each of the others would take. */
  shared<T>(key: object, compute: () => T): T {
    const values = this.updateValues
    if (!values) return compute()
    if (!values.has(key)) values.set(key, compute())
    return values.get(key) as T
  }
  /** Runs each callback; one that throws is reported and does not stop the others, as with
   * separate animation frame callbacks. */
  private run(callbacks: Map<number, Callback>, at: number) {
    for (const [token, callback] of callbacks) {
      this.waiting.delete(token)
      try {
        callback(at)
      } catch (error) {
        queueMicrotask(() => {
          throw error
        })
      }
    }
    callbacks.clear()
  }
}

const windows = new WeakMap<Window, PageFrames>()

export function pageFrames(view: Window) {
  let frames = windows.get(view)
  if (!frames) {
    frames = new PageFrames(view)
    windows.set(view, frames)
  }
  return frames
}
