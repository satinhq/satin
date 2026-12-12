/** The divider begins at the label, including arbitrary leading accessories. */
export function separatorInset(
  item: Pick<DOMRect, 'left' | 'right'>,
  label: Pick<DOMRect, 'left' | 'right'>,
  direction: string,
  resolution: number,
  editInset = 0,
): number {
  const distance =
    (direction === 'rtl' ? item.right - label.right : label.left - item.left) - editInset
  const pixelRatio = Number.isFinite(resolution) && resolution > 0 ? resolution : 1
  return Math.max(0, Math.round(distance * pixelRatio) / pixelRatio)
}

/** Resize notifications own geometry changes; scrolling does not remeasure rows. */
export function observeSeparatorInsets(container: HTMLElement): () => void {
  const selector = '[data-satin-row-label], [data-satin-text-field], [data-satin-button-content]'
  const itemSelector = '[data-satin-section-item]'
  const labels = new Map<Element, HTMLElement>()
  // The first label owns the inset. Rediscover it only where elements entered or left.
  function discover(item: Element) {
    const previous = labels.get(item)
    const label = container.contains(item) ? item.querySelector<HTMLElement>(selector) : null
    const next = label?.closest(itemSelector) === item ? label : null
    if (next === previous) return
    if (previous) {
      // A label may have moved to another observed row in the same batch.
      const owner = previous.closest(itemSelector)
      if (!owner || owner === item || labels.get(owner) !== previous) observer.unobserve(previous)
      labels.delete(item)
      if (!next) observer.unobserve(item)
    }
    if (next) {
      labels.set(item, next)
      observer.observe(item)
      observer.observe(next)
    }
  }
  function update(only: Iterable<HTMLElement> = labels.values()) {
    const measured: { item: HTMLElement; value: string }[] = []
    for (const label of only) {
      // Pending growth and the lifted top-layer row both leave the section's layout space.
      // Those rectangles no longer share a layout coordinate space. Keep the last
      // in-flow inset instead of feeding the preview's scale back into the list.
      if (label.closest('[data-satin-context-lift], [data-satin-context-pending="true"]')) continue
      const item = label.closest<HTMLElement>('[data-satin-section-item]')
      if (!item || item.dataset.satinEditAnimating) continue
      // Edit mode's controls add their own inset in CSS; the measured one excludes it, so the
      // separator follows the label through the edit-mode shift without re-measuring mid-motion.
      const editInset = Number.parseFloat(item.style.getPropertyValue('--satin-edit-leading-inset'))
      const inset = separatorInset(
        item.getBoundingClientRect(),
        label.getBoundingClientRect(),
        getComputedStyle(item).direction,
        window.devicePixelRatio || 1,
        Number.isFinite(editInset) ? editInset : 0,
      )
      measured.push({ item, value: `${inset}px` })
    }
    for (const { item, value } of measured) {
      if (item.style.getPropertyValue('--satin-row-separator-inset') !== value) {
        item.style.setProperty('--satin-row-separator-inset', value)
      }
    }
  }
  function measureItems(items: Set<Element>) {
    const affected = new Set<HTMLElement>()
    for (const item of items) {
      const label = labels.get(item)
      if (label) affected.add(label)
    }
    if (affected.size) update(affected)
  }
  let width: number | undefined
  const observer = new ResizeObserver((entries?: ResizeObserverEntry[]) => {
    if (!entries) return update()
    const items = new Set<Element>()
    for (const entry of entries) {
      if (entry.target === container) {
        // Inserting a row changes section height, not the leading edge.
        const next = entry.contentRect?.width
        if (next === undefined || width !== next) {
          width = next
          return update()
        }
      } else {
        const item = entry.target.closest(itemSelector)
        if (item) items.add(item)
      }
    }
    measureItems(items)
  })
  observer.observe(container)
  for (const item of container.querySelectorAll(itemSelector)) discover(item)
  update()
  const contentObserver = new MutationObserver(records => {
    const items = new Set<Element>()
    const structural = new Set<Element>()
    for (const record of records) {
      if (!(record.target instanceof Element)) continue
      const item = record.target.closest(itemSelector)
      if (record.type === 'attributes') {
        if (item && container.contains(item)) items.add(item)
        else for (const child of record.target.querySelectorAll(itemSelector)) items.add(child)
        continue
      }
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (!(node instanceof Element)) continue
        if (item && container.contains(item)) structural.add(item)
        if (node.matches(itemSelector)) structural.add(node)
        for (const child of node.querySelectorAll(itemSelector)) structural.add(child)
      }
    }
    for (const item of structural) {
      discover(item)
      items.add(item)
    }
    measureItems(items)
  })
  contentObserver.observe(container, {
    childList: true,
    subtree: true,
    attributes: true,
    // A row skipped during a lift or an edit animation is measured again when it ends.
    attributeFilter: [
      'style',
      'class',
      'hidden',
      'data-satin-edit-animating',
      'data-satin-context-lift',
      'data-satin-context-pending',
    ],
  })
  const directionObserver = new MutationObserver(records => {
    const items = new Set<Element>()
    for (const { target } of records) {
      if (!(target instanceof Element)) continue
      if (target.contains(container)) return update()
      if (!container.contains(target)) continue
      const item = target.closest(itemSelector)
      if (item) items.add(item)
      for (const child of target.querySelectorAll(itemSelector)) items.add(child)
    }
    measureItems(items)
  })
  directionObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['dir'],
    subtree: true,
  })
  return () => {
    observer.disconnect()
    directionObserver.disconnect()
    contentObserver.disconnect()
  }
}
