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
export async function measureProductionSource(
  host: HTMLElement,
  moving = false,
  capture: 'viewport' | 'plane' = 'viewport',
  captureRange?: MirrorCaptureRange,
  /** Return the previous measurement when nothing it read has changed (mirrorReuse.ts). */
  reuse = false,
  /** Wait only for motion that moves `host` itself (a capture that glass is waiting for). */
  ownMotionOnly = false,
): Promise<MeasuredSource> {
  const started = glassNow()
  let reused = false
  // A route inside a running navigation transform moves on every read; its own layout
  // is still stable, so it is measured relative to itself (two identical readings).
  const read = () =>
    withZoomAtRest(
      host,
      () =>
        measureMirrorLayout(host, 'root', true, capture, captureRange) ??
        (moving
          ? measureMirrorLayoutRelative(host, 'root', true, capture, captureRange)
          : undefined),
    )
  const measure = () => {
    if (!reuse || moving) return read()
    const kept = measureOrReuse(host, capture, captureRange, read)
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
