import { readKeyboardLayoutHeight } from '../keyboard/adapter.ts'
import { ADAPTIVE_LAYOUT_POLICY } from '../layout/layoutClass.ts'
import {
  SETTLE_MAX_MS,
  beginHold,
  beginSnapshotPrelude,
  endSnapshotPrelude,
  extendSnapshotPrelude,
  geometryHeld,
  onSnapshotPreludeEnd,
  ownResumeGeometry,
  runResumeReaders,
  setSettling,
  snapshotHeld,
  snapshotPreludeActive,
} from './resumeGeometry.ts'
import {
  SATIN_VIEWPORT,
  resolveViewportFit,
  supportsStatusColumn,
  type ViewportFitPolicy,
} from './viewportValue.ts'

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
  const isDefault =
    doc === (typeof document === 'undefined' ? undefined : document) && win === window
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

function applyViewportPolicy(root: HTMLElement, meta: HTMLMetaElement, policy: ViewportFitPolicy) {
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
    supportsStatusColumn(navigator.userAgent),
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
  if (!meta || geometryHeld()) return
  applyViewportPolicy(root, meta, policy)
}

/** Whether text input owns the keyboard, and with it any document scroll WebKit makes: a focused
 * field (inside shadow roots too), a focused frame, or a keyboard still on screen. */
function editing(root: HTMLElement) {
  if (root.dataset.satinKeyboard === 'visible') return true
  let active = document.activeElement as HTMLElement | null
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement as HTMLElement
  return (
    !!active &&
    (active.isContentEditable ||
      active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.tagName === 'SELECT' ||
      active.tagName === 'IFRAME')
  )
}

/** Installed iOS apps are the ones whose switcher pictures are announced by a colour-scheme flip. */
function switcherPicturesAnnounced() {
  const agent = navigator.userAgent
  const ios =
    /iPhone|iPad|iPod/i.test(agent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone =
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches) ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  return ios && standalone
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
  // Only installed iOS apps get app-switcher pictures; elsewhere nothing is held or reset.
  const scoped = switcherPicturesAnnounced()
  // For its pictures iOS lays the page out at other sizes, first while it is still visible
  // (announced by a colour-scheme flip), then while hidden, and on return reports provisional
  // sizes before the real window. None of them is the person's window: the page keeps its
  // committed layout, lets the returning window settle, then commits it once.
  let heldGeometry = false
  let pendingReaders = false
  let wasHidden = scoped && document.visibilityState === 'hidden'
  let returnFrame = 0
  let returnRetry: ReturnType<typeof setTimeout> | undefined
  let settling = false
  let settleFrame = 0
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let quietFrames = 0
  const returning = () => wasHidden && document.visibilityState !== 'hidden'
  const apply = (notifyResize: boolean): boolean => {
    if (!installing && returning()) {
      onReturn()
      return false
    }
    if (!installing && geometryHeld()) {
      heldGeometry = true
      return false
    }
    invalidateLayoutViewportCache()
    const { width, height } = applyViewportPolicy(root, activeMeta, policy)
    const resized = width !== lastWidth || height !== lastHeight
    lastWidth = width
    lastHeight = height
    settleDocumentScroll()
    if (!notifyResize || installing || !resized) return false
    onLayoutResize?.()
    return true
  }
  // The document never scrolls: html clips it, but the mount's large-viewport minimum can exceed
  // a short window, and WebKit then scrolls the root itself when it resizes the page for a
  // switcher picture, moving every bar above the window. Put it back once the pictures are done.
  // Keyboard avoidance owns the document while text is being edited.
  function settleDocumentScroll() {
    if (!scoped) return
    if (returning()) {
      onReturn()
      return
    }
    const scroller = document.scrollingElement
    if (!scroller || (scroller.scrollTop === 0 && scroller.scrollLeft === 0)) return
    if (snapshotHeld() || editing(root)) return
    window.scrollTo(0, 0)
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
    // A new report restarts the returning window's quiet frames.
    quietFrames = 0
    apply(true)
    schedule()
  }
  // Only window resizes and rotations belong to the switcher pictures; keyboard and observer
  // reports do not extend their window.
  const onWindowEvent = () => {
    extendSnapshotPrelude()
    onEvent()
  }
  // Commits the settled window, then lets scroll positions and the glass renderer measure it.
  const release = () => {
    const held = heldGeometry
    const ended = pendingReaders || held
    heldGeometry = false
    pendingReaders = false
    const committed = apply(true)
    // Safe-area insets can change without a size change; commit them in this same pass.
    if (held && !committed) onLayoutResize?.()
    if (ended) runResumeReaders()
    schedule()
  }
  const windowSettled = () => {
    const client = document.documentElement
    const agree = (inner: number, measured: number) => measured === 0 || measured === inner
    return (
      agree(window.innerWidth, client.clientWidth) && agree(window.innerHeight, client.clientHeight)
    )
  }
  const finishSettle = () => {
    if (!settling) return
    settling = false
    setSettling(false)
    clearTimeout(settleTimer)
    if (settleFrame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(settleFrame)
    settleFrame = 0
    release()
  }
  const watchSettle = () => {
    if (typeof requestAnimationFrame !== 'function') return
    settleFrame = requestAnimationFrame(() => {
      settleFrame = 0
      if (!settling) return
      quietFrames++
      if (quietFrames >= 2 && windowSettled()) finishSettle()
      else watchSettle()
    })
  }
  // The window after a hold is provisional: wait until it has been still for two frames with
  // window and document agreeing, at most SETTLE_MAX_MS from the first sign of the return.
  const settle = () => {
    if (settling) return
    settling = true
    setSettling(true)
    quietFrames = 0
    settleTimer = setTimeout(finishSettle, SETTLE_MAX_MS)
    watchSettle()
  }
  // The first sign of being visible again (focus, a frame, a resize, a document scroll,
  // visibilitychange, pageshow or resume) begins the return.
  function onReturn() {
    if (!scoped) {
      apply(true)
      schedule()
      return
    }
    if (document.visibilityState === 'hidden') {
      if (!wasHidden && !snapshotPreludeActive()) beginHold()
      wasHidden = true
      pendingReaders = true
      armReturnFrame()
      return
    }
    const ended = wasHidden || heldGeometry
    wasHidden = false
    if (!ended && !settling) {
      apply(true)
      schedule()
      return
    }
    endSnapshotPrelude()
    // The pictures are over: the document goes back to the top now, before the window settles.
    settleDocumentScroll()
    settle()
  }
  // Frames stop while hidden; the first one after the return arrives here before it paints.
  function armReturnFrame() {
    if (returnFrame || typeof requestAnimationFrame !== 'function') return
    returnFrame = requestAnimationFrame(() => {
      returnFrame = 0
      if (returning()) onReturn()
      // A frame drawn for a picture while still hidden: watch for the next one.
      else if (wasHidden) returnRetry = setTimeout(armReturnFrame, 100)
    })
  }
  const onFocus = () => {
    if (returning()) onReturn()
  }
  // Still visible when the pictures' window runs out (no pictures followed, or the switch was
  // abandoned): settle and commit. Hidden by then: the return does.
  const stopPrelude = onSnapshotPreludeEnd(() => {
    if (document.visibilityState !== 'hidden' && heldGeometry) settle()
  })
  const scheme =
    scoped && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : undefined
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
  const releaseResume = scoped ? ownResumeGeometry() : () => {}
  apply(false)
  installing = false
  window.addEventListener('resize', onWindowEvent, true)
  window.addEventListener('orientationchange', onWindowEvent)
  window.addEventListener('pageshow', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  document.addEventListener('resume', onReturn)
  window.addEventListener('focus', onFocus)
  window.addEventListener('scroll', settleDocumentScroll, { passive: true })
  scheme?.addEventListener?.('change', beginSnapshotPrelude)
  visualViewport?.addEventListener('resize', onVisualViewportResize, { passive: true })
  return () => {
    policyObservers = Math.max(0, policyObservers - 1)
    releaseResume()
    invalidateLayoutViewportCache()
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
    observer?.disconnect()
    window.removeEventListener('resize', onWindowEvent, true)
    window.removeEventListener('orientationchange', onWindowEvent)
    window.removeEventListener('pageshow', onReturn)
    document.removeEventListener('visibilitychange', onReturn)
    document.removeEventListener('resume', onReturn)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('scroll', settleDocumentScroll)
    if (typeof cancelAnimationFrame === 'function') {
      if (returnFrame) cancelAnimationFrame(returnFrame)
      if (settleFrame) cancelAnimationFrame(settleFrame)
    }
    clearTimeout(settleTimer)
    clearTimeout(returnRetry)
    if (settling) setSettling(false)
    scheme?.removeEventListener?.('change', beginSnapshotPrelude)
    stopPrelude()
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
