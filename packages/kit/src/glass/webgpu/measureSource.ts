import { keyboardBackdropAnchor } from './keyboardBackdrop.ts'
import { searchBackdropAnchor } from '../../search/searchBackdrop.ts'
import { withZoomAtRest, zoomRestRect } from '../../navigation/zoomGlass.ts'
import {
  lastUnstableMeasurement,
  measureMirrorLayout,
  measureMirrorLayoutRelative,
  type MirrorLayout,
  type MirrorCaptureRange,
} from '../lens/Scene.tsx'
import { measureOrReuse } from '../lens/mirrorReuse.ts'
import { glassNow, glassTiming } from './profile.ts'
import type { MeasuredSource } from './measuredSource.ts'
/** A compositor transform may advance between synchronous DOM reads. Reject that
 * snapshot and retry at a bounded frame boundary before anything is rasterized. */
export function measureProductionSource(
  host: HTMLElement,
  moving = false,
  capture: 'viewport' | 'plane' = 'viewport',
  captureRange?: MirrorCaptureRange,
  /** Return the previous measurement when nothing it read has changed (mirrorReuse.ts). */
  reuse = false,
  /** Wait only for motion that moves `host` itself (a capture that glass is waiting for). */
  ownMotionOnly = false,
) {
  return measureSource(host, moving, capture, captureRange, reuse, ownMotionOnly, false)
}

/** A moving route measured in a range derived at each measurement attempt, so a source that
 * scrolls between attempts is measured where it is when it is read. The result names the range
 * it covered. */
export function measureMovingSourceInRange(host: HTMLElement, rangeOf: () => MirrorCaptureRange) {
  return measureSource(host, true, 'viewport', rangeOf, false, false, true)
}

async function measureSource(
  host: HTMLElement,
  moving: boolean,
  capture: 'viewport' | 'plane',
  captureRange: MirrorCaptureRange | (() => MirrorCaptureRange) | undefined,
  reuse: boolean,
  ownMotionOnly: boolean,
  /** Bounded exactly as a whole-tree measurement (lens/Scene.tsx measureConsumerNodes). */
  exact: boolean,
): Promise<MeasuredSource & { covered?: MirrorCaptureRange }> {
  const started = glassNow()
  let reused = false
  let covered: MirrorCaptureRange | undefined
  // A route inside a running navigation transform moves on every read; its own layout
  // is still stable, so it is measured relative to itself (two identical readings).
  const range = () => (typeof captureRange === 'function' ? captureRange() : captureRange)
  const read = (attempt = range()) => {
    covered = attempt
    return withZoomAtRest(
      host,
      () =>
        measureMirrorLayout(host, 'root', true, capture, attempt, exact) ??
        (moving
          ? measureMirrorLayoutRelative(host, 'root', true, capture, attempt, exact)
          : undefined),
    )
  }
  const measure = () => {
    if (!reuse || moving) return read()
    const attempt = range()
    covered = attempt
    const kept = measureOrReuse(host, capture, attempt, () => read(attempt))
    reused = kept.reused
    return kept.layout
  }
  const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  let layout: MirrorLayout | undefined
  for (let attempt = 0; !layout && attempt < 8; attempt++) {
    // Scheduling can precede a presentation transition. Do not spend the stable-layout
    // retry budget on its intentionally moving frames, or discard resident glass pixels.
    // Detached hosts must not keep a superseded preparation waiting on another dialog.
    const motion = '[data-satin-transition-active="true"],[data-satin-presentation-moving]'
    while (
      !moving &&
      host.isConnected &&
      (host.hasAttribute('data-satin-search-moving') ||
        (ownMotionOnly ? host.closest(motion) : document.querySelector(motion)))
    )
      await nextFrame()
    layout = measure()
    if (!layout) await nextFrame()
  }
  if (!layout)
    throw Error(
      `Glass source moved during all 8 layout measurement attempts${moving && lastUnstableMeasurement ? ` (${lastUnstableMeasurement})` : ''}`,
    )
  // A moving route's own rect includes its navigation transform (applied later as the
  // pose); its column origin is the screen container's untransformed parent.
  const column = moving
    ? (host.closest<HTMLElement>('[data-satin-screen-container]')?.parentElement ?? host)
    : host
  glassTiming('capture-measure', started, () =>
    JSON.stringify({
      host: host.dataset.satinScroll ?? host.dataset.satinScreen ?? host.tagName,
      nodes: layout.nodes.length,
      moving,
      reused,
    }),
  )
  return {
    layout,
    covered,
    searchAnchor: searchBackdropAnchor(host),
    keyboardAnchor: keyboardBackdropAnchor(host),
    top: zoomRestRect(host)?.y ?? host.getBoundingClientRect().top,
    left: column.getBoundingClientRect().left,
  }
}

/** A plane whose tiles are all kept (captureTiles.ts) is not measured: its source records only
 * what the capture is placed with. */
export function unmeasuredSource(host: HTMLElement): MeasuredSource {
  const bounds = host.getBoundingClientRect()
  return {
    layout: {
      contentHeight: host.scrollHeight,
      measuredAt: performance.now(),
      nodes: [],
      screen: 'root',
      width: bounds.width,
    },
    searchAnchor: searchBackdropAnchor(host),
    keyboardAnchor: keyboardBackdropAnchor(host),
    top: zoomRestRect(host)?.y ?? bounds.top,
    left: bounds.left,
  }
}
