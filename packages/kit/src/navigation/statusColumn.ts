import { supportsStatusColumn } from '../app/viewportValue.ts'
import { currentKeyboardHeight, subscribeKeyboardMetrics } from '../keyboard/adapter.ts'
import type { SafeAreaMetrics } from '../safe-area/useSafeAreaMetrics.ts'
import type { DeviceIdiom } from '../layout/deviceIdiom.ts'

// Native controls are 48 pt tall. Leave one group gap before lower actions.
export const STATUS_RESERVED_TOP = 224
export function statusToolbarCapacity(capacity: number | undefined, backVisible: boolean) {
  return capacity && backVisible ? Math.max(0, capacity - 48 - 12) : capacity
}

/** The status column is a physical obstruction. Even a fitted or older window must
 * keep its text clear. A usable strip below the indicators is a stricter test. */
export function statusColumn(
  metrics: Pick<SafeAreaMetrics, 'layoutViewport' | 'screen' | 'insets' | 'standalone'>,
  idiom: DeviceIdiom,
  userAgent: string,
) {
  const { layoutViewport: view, screen, insets, standalone } = metrics
  if (!insets || insets.right < 72 || insets.left !== 0) return undefined
  // The measured unfolded window has no system band outside the layout viewport.
  // Older fitted windows lose 21 pt. WebKit can freeze its OS version in the UA.
  const full =
    view.width === Math.max(screen.width, screen.height) &&
    view.height === Math.min(screen.width, screen.height)
  // On 27.3 the unfolded simulator keeps the cover display's screen.width and
  // screen.height. Only accept the measured full canvas in that case. A covered
  // 951 x 648 window must never gain a rail based on a version number alone.
  const unfolded = view.width === 951 && view.height === 669 && insets.right === 84
  const folded = view.width === 466 && view.height === 678 && insets.right === 84
  const rail =
    supportsStatusColumn(userAgent) &&
    standalone &&
    idiom === 'phone' &&
    (folded || unfolded || (full && view.width > view.height)) &&
    view.height >= 660 &&
    insets.top === 0
  // The upper 224 points belong to status and live activities. Keep the lower safe
  // inset even on windows whose horizontal toolbar normally draws into it.
  return {
    capacity: rail ? view.height - STATUS_RESERVED_TOP - Math.max(32, insets.bottom) : 0,
  }
}

/** Inspect actual portal contents. Unknown controls and editable fields retain their
 * horizontal arrangement. Account for group padding before changing the axis. */
export function fitsStatusColumn(slot: HTMLElement, capacity: number) {
  let height = 0
  let group = false
  let actions = 0
  for (const item of slot.children) {
    if (
      item.hasAttribute('data-satin-toolbar-spacer') ||
      item.getAttribute('data-satin-toolbar-item') === 'spacer'
    ) {
      group = false
      height += 12
    } else {
      if (
        item.getAttribute('data-satin-toolbar-item') !== 'item' ||
        item.querySelectorAll('[data-satin-toolbar-button][data-satin-icon-only]').length !== 1 ||
        item.childElementCount !== 1
      )
        return false
      height += group ? 52 : 48
      group = true
      actions++
    }
  }
  return actions > 0 && height <= capacity
}

export function observeStatusColumn(slot: HTMLElement, capacity: number) {
  // A zero-height visual viewport after unfolding is a WebKit transition artifact.
  // Use the keyboard adapter's reconciled geometry instead of reading the raw viewport.
  const update = () => {
    const rail = fitsStatusColumn(slot, capacity)
    const keyboard = currentKeyboardHeight()
    // Search in another pane must never turn reader actions into a keyboard
    // accessory. Keep the axis stable and withdraw a group that no longer fits.
    slot.toggleAttribute('data-satin-status-rail', rail)
    slot.toggleAttribute(
      'data-satin-rail-occluded',
      rail && keyboard > 0 && !fitsStatusColumn(slot, capacity - keyboard),
    )
  }
  const observer = new MutationObserver(update)
  observer.observe(slot, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-satin-icon-only', 'data-satin-toolbar-button'],
  })
  const unsubscribe = subscribeKeyboardMetrics(update)
  update()
  return () => {
    observer.disconnect()
    unsubscribe()
    slot.removeAttribute('data-satin-status-rail')
    slot.removeAttribute('data-satin-rail-occluded')
  }
}
