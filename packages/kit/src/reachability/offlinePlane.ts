/** Where the offline view is drawn: inside the top screen's sampled content (its outermost scroll
 * view, or the screen itself when it has none), so the glass bars over it show the view and not
 * the content it covers. A zero-height layer pinned to the top of that plane holds the view; the
 * layer's variables place the banner's lower edge at the top of the screen's bottom chrome (the tab
 * bar and its accessory, or a bottom toolbar) and size the full-screen view to the visible plane. */

const PLACING = '[data-satin-screen-container], [data-satin-scroll], [data-satin-navigation-motion-layer]'
const BOTTOM_CHROME = '[data-satin-tab-bottom-chrome], [data-satin-navigation-toolbar-slot="bottom"]'

const shown = (element: Element) => {
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

/** The top screen of `host`'s own navigator (not a nested one) and its sampled plane. */
export function offlinePlane(host: HTMLElement): HTMLElement | undefined {
  const screens = [
    ...host.querySelectorAll<HTMLElement>('[data-satin-screen-container][data-satin-covered="false"]'),
  ].filter(screen => screen.parentElement?.closest('[data-satin-navigator-host]') === host)
  const screen = screens.at(-1)
  if (!screen) return undefined
  const scrolls = [...screen.querySelectorAll<HTMLElement>('[data-satin-scroll]')].filter(shown)
  const scroll = scrolls.find(scroll => !scrolls.some(other => other !== scroll && other.contains(scroll)))
  // Without a scroll view the screen itself is the plane. The layer goes in its motion layer:
  // the screen's first child must stay that motion layer (NavigatorHost, press tracking).
  return scroll ?? screen.querySelector<HTMLElement>(':scope > [data-satin-navigation-motion-layer]') ?? screen
}

/** Mounts the offline layer in the top screen's plane while the view shows, follows navigation to
 * the new top screen, and, for the full-screen view, keeps everything else in the route out of
 * reach the way an inert route would, without making the view itself inert. */
let layers = 0

export function mountOfflineLayer(
  routeContent: HTMLElement,
  fullScreen: boolean,
  onLayer: (layer: HTMLElement | null) => void,
) {
  const host = routeContent.parentElement
  if (!host) return () => {}
  const document = host.ownerDocument
  const layer = document.createElement('div')
  layer.dataset.satinOfflineLayer = 'true'
  layer.id = `satin-offline-${++layers}`
  let plane: HTMLElement | undefined
  const madeInert = new Set<Element>()
  const releaseInert = () => {
    for (const element of madeInert) element.removeAttribute('inert')
    madeInert.clear()
  }
  // Inert everything in the route except the path to the layer: inert is inherited, so the
  // siblings at each level are marked rather than the route itself.
  const holdInert = () => {
    releaseInert()
    if (!fullScreen || !plane) return
    for (let node: Element = layer; node !== routeContent && node.parentElement; node = node.parentElement)
      for (const sibling of node.parentElement.children)
        if (sibling !== node && !sibling.hasAttribute('inert')) {
          sibling.setAttribute('inert', '')
          madeInert.add(sibling)
        }
  }
  const measure = () => {
    if (!plane) return
    // In viewport coordinates: the plane's visible bottom, raised to the top of any bottom chrome
    // over it (or to the safe area), measured from the layer's own pinned top.
    const rect = plane.getBoundingClientRect()
    const visibleBottom = Math.min(rect.bottom, document.defaultView?.innerHeight ?? rect.bottom)
    const safeBottom =
      parseFloat(getComputedStyle(plane).getPropertyValue('--satin-inset-bottom')) || 0
    let end = visibleBottom - safeBottom
    for (const chrome of document.querySelectorAll(BOTTOM_CHROME)) {
      if (!shown(chrome)) continue
      const bar = chrome.getBoundingClientRect()
      if (bar.right <= rect.left || bar.left >= rect.right || bar.top >= visibleBottom) continue
      end = Math.min(end, bar.top)
    }
    const origin = layer.getBoundingClientRect().top
    layer.style.setProperty('--satin-offline-top', `${-(parseFloat(getComputedStyle(plane).paddingTop) || 0)}px`)
    layer.style.setProperty('--satin-offline-end', `${Math.round(end - origin)}px`)
    layer.style.setProperty('--satin-offline-fill', `${Math.round(visibleBottom - origin)}px`)
  }
  const resize = new ResizeObserver(measure)
  const place = () => {
    const next = offlinePlane(host)
    if (next !== plane) {
      plane = next
      resize.disconnect()
      if (plane) {
        resize.observe(plane)
        for (const chrome of document.querySelectorAll(BOTTOM_CHROME)) resize.observe(chrome)
      } else layer.remove()
      onLayer(plane ? layer : null)
    }
    // First in the plane, and back there if anything took it out. A plane keeps its own children
    // in order after it: the layer is zero height and out of every child selector the plane's
    // styles use (a List's rows sit in its scroll content, the motion layer's dim stays last).
    if (plane && plane.firstElementChild !== layer) {
      plane.prepend(layer)
      measured = undefined
    }
    // Layout is read only when the layer lands somewhere new; resizes measure on their own.
    if (plane && measured !== plane) {
      measured = plane
      measure()
    }
    holdInert()
    holdReadingOrder()
  }
  // The layer is first in the plane (sticky, glass), but the view sits below the content, so it
  // is read after it: the plane's last content child owns it (aria-owns, honoured by VoiceOver in
  // Safari 17.4 and later). The full-screen view needs no reorder: everything else is inert.
  let owner: Element | undefined
  let ownerPrevious: string | null = null
  const releaseOwner = () => {
    if (!owner) return
    if (ownerPrevious === null) owner.removeAttribute('aria-owns')
    else owner.setAttribute('aria-owns', ownerPrevious)
    owner = undefined
  }
  const holdReadingOrder = () => {
    const next =
      plane && !fullScreen
        ? [...plane.children]
            .reverse()
            .find(child => child !== layer && child.getAttribute('aria-hidden') !== 'true')
        : undefined
    if (next === owner) return
    releaseOwner()
    if (!next) return
    owner = next
    ownerPrevious = next.getAttribute('aria-owns')
    next.setAttribute('aria-owns', [ownerPrevious, layer.id].filter(Boolean).join(' '))
  }
  let measured: HTMLElement | undefined
  place()
  // Only a screen or scroll view arriving or leaving, a coverage change, or the layer leaving its
  // plane can move it. Rows updating, images settling and text changing never do, and must not
  // cost a layout read each (offline, with a list that keeps updating).
  const placing = (node: Node) =>
    node === layer ||
    (node instanceof Element && (node.matches(PLACING) || node.querySelector(PLACING) !== null))
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.target === layer || layer.contains(record.target)) continue
      if (
        record.type === 'attributes' ||
        [...record.addedNodes].some(placing) ||
        [...record.removedNodes].some(placing)
      )
        return place()
    }
  })
  observer.observe(host, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-satin-covered'],
  })
  return () => {
    observer.disconnect()
    resize.disconnect()
    releaseInert()
    releaseOwner()
    layer.remove()
    onLayer(null)
  }
}
