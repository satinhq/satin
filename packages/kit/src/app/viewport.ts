import { readKeyboardLayoutHeight } from '../keyboard/adapter.ts'
import { ADAPTIVE_LAYOUT_POLICY } from '../layout/layoutClass.ts'
import { SATIN_VIEWPORT, resolveViewportFit, type ViewportFitPolicy } from './viewportValue.ts'

const viewportSizeProperties = ['--satin-viewport-width', '--satin-viewport-height'] as const

let cachedViewport: Readonly<{ width: number; height: number }> | null = null
let cachedInnerW = -1
let cachedInnerH = -1
let cacheClearQueued = false
let policyObservers = 0

/** Clear the per-turn layout viewport cache so the next read queries the live DOM box. */
export function invalidateLayoutViewportCache() {
  cachedViewport = null
}

/** Read the live layout viewport size from one source of truth. On iPhone Duo fold/unfold,
 * WebKit updates `documentElement.clientWidth/Height` at t=0 while `window.innerWidth/Height`
 * can lag by ~74 ms (or report a transient height). Prefer positive client dimensions in
 * standards mode (both axes together) and fall back to window.inner*. Cached per microtask
 * turn while the viewport policy is installed so hot paths avoid repeat layout reads. */
export function readLayoutViewport(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
  win: Window = window,
): Readonly<{ width: number; height: number }> {
  const isDefault = doc === (typeof document === 'undefined' ? undefined : document) && win === window
  const iw = win.innerWidth
  const ih = win.innerHeight
  if (
    isDefault &&
    policyObservers > 0 &&
    cachedViewport &&
    cachedInnerW === iw &&
    cachedInnerH === ih
  ) {
    return cachedViewport
  }
  const root = doc?.documentElement ?? null
  let result: Readonly<{ width: number; height: number }>
  if (doc?.compatMode !== 'BackCompat' && root !== null) {
    const cw = root.clientWidth
    const ch = cw > 0 ? root.clientHeight : 0
    result = Object.freeze(cw > 0 && ch > 0 ? { width: cw, height: ch } : { width: iw, height: ih })
  } else {
    result = Object.freeze({ width: iw, height: ih })
  }
  if (isDefault && policyObservers > 0) {
    cachedViewport = result
    cachedInnerW = iw
    cachedInnerH = ih
    if (!cacheClearQueued) {
      cacheClearQueued = true
      queueMicrotask(() => {
        cacheClearQueued = false
        cachedViewport = null
      })
    }
  }
  return result
}

function applyViewportPolicy(
  root: HTMLElement,
  meta: HTMLMetaElement,
  policy: ViewportFitPolicy,
) {
  const { width, height } = readLayoutViewport()
  const fit = resolveViewportFit(
    policy,
    navigator.userAgent,
    navigator.platform,
    navigator.maxTouchPoints,
    width,
    readKeyboardLayoutHeight(width, height),
    ADAPTIVE_LAYOUT_POLICY.horizontal.regularMinimum,
    ADAPTIVE_LAYOUT_POLICY.vertical.regularMinimum,
  )
  const content = SATIN_VIEWPORT.replace('viewport-fit=cover', `viewport-fit=${fit}`)
  if (meta.content !== content) meta.content = content
  if (document.documentElement.dataset.satinViewportFit !== fit)
    document.documentElement.dataset.satinViewportFit = fit
  // During a turn the fixed wrapper and safe-area snapshot can still hold
  // either old dimension. Publish both from this resize before consumers run.
  const size = [width, height]
  for (const [index, property] of viewportSizeProperties.entries()) {
    const value = `${size[index]}px`
    if (root.style.getPropertyValue(property) !== value) root.style.setProperty(property, value)
  }
  return { width, height }
}

/** Re-sync viewport fit and scene dimensions when another observer (such as safe-area
 * metrics on a Duo fold/unfold) commits a new layout viewport size. */
export function syncViewportPolicy(root: HTMLElement, policy: ViewportFitPolicy = 'adaptive') {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (!meta) return
  applyViewportPolicy(root, meta, policy)
}

/** Keep the fitted scene and viewport policy on the same window resize. */
export function installViewportPolicy(
  root: HTMLElement,
  policy: ViewportFitPolicy = 'adaptive',
  onLayoutResize?: () => void,
) {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  const existing = meta
  const previous = meta?.getAttribute('content')
  const previousFit = document.documentElement.getAttribute('data-satin-viewport-fit')
  const previousSize = viewportSizeProperties.map(property => ({
    property,
    value: root.style.getPropertyValue(property),
    priority: root.style.getPropertyPriority(property),
  }))
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'viewport'
    document.head.appendChild(meta)
  }
  const activeMeta = meta
  let frame = 0
  let lastWidth = -1
  let lastHeight = -1
  let installing = true
  const apply = (notifyResize: boolean) => {
    invalidateLayoutViewportCache()
    const { width, height } = applyViewportPolicy(root, activeMeta, policy)
    const resized = width !== lastWidth || height !== lastHeight
    lastWidth = width
    lastHeight = height
    if (notifyResize && !installing && resized) onLayoutResize?.()
  }
  // On iPhone Duo fold/unfold or async orientation switches, WebKit can update window.innerWidth
  // on the next frame (or via visualViewport / ResizeObserver without a second window resize).
  // Apply synchronously for rotation turns, then re-check on the next animation frame.
  const schedule = () => {
    if (frame || typeof requestAnimationFrame !== 'function') return
    frame = requestAnimationFrame(() => {
      frame = 0
      apply(true)
    })
  }
  const onEvent = () => {
    apply(true)
    schedule()
  }
  const visualViewport = window.visualViewport
  const onVisualViewportResize = () => {
    // Pinch-zoom in a browser tab fires visualViewport.resize with scale !== 1 without
    // changing layout viewport dimensions; do not write zoomed dimensions or flip viewport-fit.
    if (visualViewport && Math.abs(visualViewport.scale - 1) > 0.01) return
    onEvent()
  }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onEvent)
  observer?.observe(document.documentElement)
  policyObservers++
  apply(false)
  installing = false
  window.addEventListener('resize', onEvent, true)
  window.addEventListener('orientationchange', onEvent)
  window.addEventListener('pageshow', onEvent)
  document.addEventListener('visibilitychange', schedule)
  visualViewport?.addEventListener('resize', onVisualViewportResize, { passive: true })
  return () => {
    policyObservers = Math.max(0, policyObservers - 1)
    invalidateLayoutViewportCache()
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
    observer?.disconnect()
    window.removeEventListener('resize', onEvent, true)
    window.removeEventListener('orientationchange', onEvent)
    window.removeEventListener('pageshow', onEvent)
    document.removeEventListener('visibilitychange', schedule)
    visualViewport?.removeEventListener('resize', onVisualViewportResize)
    if (!existing) activeMeta.remove()
    else if (previous === null || previous === undefined) activeMeta.removeAttribute('content')
    else activeMeta.content = previous
    if (previousFit === null) document.documentElement.removeAttribute('data-satin-viewport-fit')
    else document.documentElement.setAttribute('data-satin-viewport-fit', previousFit)
    for (const { property, value, priority } of previousSize) {
      if (value) root.style.setProperty(property, value, priority)
      else root.style.removeProperty(property)
    }
  }
}
