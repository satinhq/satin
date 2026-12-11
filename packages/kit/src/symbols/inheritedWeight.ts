import { useLayoutEffect, useState, type RefObject } from 'react'
import { symbolWeightForFont } from './metrics.ts'
import type { SymbolWeight } from './types.ts'

// A shared observer only reads styles for glyphs below changed font-bearing ancestors.
// Transform/opacity animation writes must not schedule O(symbol-count) style reads.
const subscriptions = new Map<Element, () => void>()
const pending = new Set<Element>()
let observer: MutationObserver | undefined
let frame: number | undefined
const mediaQueries: MediaQueryList[] = []
function schedule(elements: Iterable<Element>) {
  for (const element of elements) pending.add(element)
  if (!pending.size || frame !== undefined) return
  frame = requestAnimationFrame(() => {
    frame = undefined
    const updates = [...pending]
    pending.clear()
    for (const element of updates) subscriptions.get(element)?.()
  })
}
function refresh() {
  schedule(subscriptions.keys())
}
// High-frequency Satin runtime custom properties and attributes that never feed font-weight.
// Any custom property whose name contains `weight` or `font` is always exempt (REVIEW-18 S2).
const NON_FONT_CUSTOM_PROPERTY =
  /^--(?:satin-(?:scroll|keyboard|sheet|tab|pinned|dock|bar|search)-|tab-)/
const isNonFontCustomProperty = (name: string) =>
  NON_FONT_CUSTOM_PROPERTY.test(name) && !/(?:weight|font)/i.test(name)
const NON_FONT_RUNTIME_ATTRIBUTES = new Set([
  'data-satin-scroll-edge-visible',
  'data-satin-scroll-edge-fading',
  'data-satin-large-title-collapsed',
  'data-satin-scroll-edge-yielded',
  'data-satin-scroll-edge-search',
  'data-satin-scroll-edge-hidden',
  'data-satin-section-header-pinned',
  'data-satin-glass-presented',
  'data-satin-glass-presented-show',
  'data-satin-glass-show',
  'data-satin-glass-hold',
  'data-satin-image-state',
  'data-satin-image-concealed',
  'data-satin-transition-active',
  'data-satin-presentation-moving',
  'data-satin-keyboard-moving',
  'data-satin-row-swipe-moving',
  'data-satin-search-moving',
  'data-satin-covered',
  'data-satin-tab-active',
])
function fontDeclarations(style: string | null) {
  return (style ?? '')
    .split(';')
    .filter(declaration => {
      const match = /^\s*(font(?:-[\w-]+)?|all|--[\w-]+)\s*:/.exec(declaration)
      if (!match) return false
      return !isNonFontCustomProperty(match[1]!)
    })
    .join(';')
}
function onTransitionEnd(event: TransitionEvent) {
  const prop = event.propertyName
  if (
    prop &&
    prop !== 'font-weight' &&
    prop !== 'font' &&
    prop !== 'all' &&
    (!prop.startsWith('--') || isNonFontCustomProperty(prop))
  )
    return
  refresh()
}
function onMutations(mutations: MutationRecord[]) {
  // Elements whose own change can restyle the symbols inside them.
  const changed = new Set<Element>()
  for (const mutation of mutations) {
    const target =
      mutation.target instanceof Element ? mutation.target : mutation.target.parentElement
    if (!target) continue
    if (
      target.closest('style') ||
      [...mutation.addedNodes].some(
        node => node instanceof Element && node.matches('style, link[rel="stylesheet"]'),
      )
    ) {
      refresh()
      continue
    }
    if (mutation.type !== 'attributes') continue
    if (
      mutation.attributeName &&
      NON_FONT_RUNTIME_ATTRIBUTES.has(mutation.attributeName)
    )
      continue
    if (
      target.hasAttribute('data-satin-symbol') &&
      mutation.attributeName?.startsWith('data-satin-symbol')
    )
      continue
    if (
      mutation.attributeName === 'style' &&
      fontDeclarations(mutation.oldValue) === fontDeclarations(target.getAttribute('style'))
    )
      continue
    changed.add(target)
  }
  if (!changed.size) return
  // One pass over the symbols, each looking for a changed ancestor (or itself). Matching every
  // record against every symbol grew with both: mounting a 1,000-row list (12,000 records, a
  // symbol per row) spent ~5 s here.
  const affected: Element[] = []
  for (const element of subscriptions.keys())
    for (let node: Element | null = element; node; node = node.parentElement)
      if (changed.has(node)) {
        affected.push(element)
        break
      }
  schedule(affected)
}
export function useInheritedSymbolWeight(
  ref: RefObject<SVGSVGElement | null>,
  explicit?: SymbolWeight,
) {
  const [weight, setWeight] = useState<SymbolWeight>('regular')
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || explicit) return
    const update = () => setWeight(symbolWeightForFont(getComputedStyle(element).fontWeight))
    update()
    subscriptions.set(element, update)
    if (!observer) {
      observer = new MutationObserver(onMutations)
      observer.observe(document.documentElement, {
        attributes: true,
        attributeOldValue: true,
        childList: true,
        characterData: true,
        subtree: true,
      })
      window.addEventListener('resize', refresh)
      document.addEventListener('transitionend', onTransitionEnd)
      document.fonts?.addEventListener('loadingdone', refresh)
      if (window.matchMedia)
        for (const query of [
          '(prefers-color-scheme: dark)',
          '(prefers-contrast: more)',
          '(prefers-reduced-motion: reduce)',
        ]) {
          const media = window.matchMedia(query)
          media.addEventListener('change', refresh)
          mediaQueries.push(media)
        }
    }
    return () => {
      subscriptions.delete(element)
      pending.delete(element)
      if (!subscriptions.size) {
        observer?.disconnect()
        observer = undefined
        window.removeEventListener('resize', refresh)
        document.removeEventListener('transitionend', onTransitionEnd)
        document.fonts?.removeEventListener('loadingdone', refresh)
        for (const media of mediaQueries.splice(0)) media.removeEventListener('change', refresh)
        if (frame !== undefined) cancelAnimationFrame(frame)
        frame = undefined
        pending.clear()
      }
    }
  }, [ref, explicit])
  return explicit ?? weight
}
