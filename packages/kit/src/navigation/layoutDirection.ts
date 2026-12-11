import { useLayoutEffect, useState, type RefObject } from 'react'

export type LayoutDirection = 'ltr' | 'rtl'

/** The element's resolved writing direction (its own or an ancestor's `dir`, or CSS). */
export function readLayoutDirection(element: Element | null | undefined): LayoutDirection {
  if (!element) return 'ltr'
  const declared = element.closest('[dir]')?.getAttribute('dir')?.toLowerCase()
  if (declared === 'rtl' || declared === 'ltr') return declared
  if (typeof getComputedStyle !== 'function') return 'ltr'
  return getComputedStyle(element).direction === 'rtl' ? 'rtl' : 'ltr'
}

/** The host's writing direction, following `dir` changes anywhere in the document. */
export function useLayoutDirection(ref: RefObject<HTMLElement | null>): LayoutDirection {
  const [direction, setDirection] = useState<LayoutDirection>('ltr')
  useLayoutEffect(() => {
    const read = () => setDirection(readLayoutDirection(ref.current))
    read()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(read)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['dir'],
      subtree: true,
    })
    return () => observer.disconnect()
  }, [ref])
  return direction
}
