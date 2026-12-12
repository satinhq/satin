// Keep this list aligned with capture.ts admission and raster inputs. Geometry and text
// below cover layout changes, including selectors rooted in excluded glass.
const paintProperties = [
  'background-attachment',
  'background-blend-mode',
  'background-clip',
  'background-color',
  'background-image',
  'background-position',
  'background-repeat',
  'background-size',
  'border-bottom-left-radius',
  'border-bottom-right-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'box-shadow',
  'clip-path',
  'color',
  'content-visibility',
  'float',
  'direction',
  'display',
  'filter',
  'backdrop-filter',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'letter-spacing',
  'text-align',
  'text-align-last',
  'text-indent',
  'line-height',
  'white-space',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'mask-image',
  'mix-blend-mode',
  'object-fit',
  'object-position',
  'opacity',
  'order',
  'outline-style',
  'outline-width',
  'overflow-x',
  'overflow-y',
  'perspective',
  'position',
  'text-decoration-line',
  'text-shadow',
  'text-transform',
  'transform',
  'translate',
  'rotate',
  'scale',
  'visibility',
  'writing-mode',
  'z-index',
  'top',
  'right',
  'bottom',
  'left',
  'animation-name',
]

/** Glass is excluded from capture, but its layout and selectors can change ordinary paint. */
type PaintState = {
  animatedLeaves: Set<Element>
  elements: Element[]
  values: string[]
  styles: string[][]
  structural: (Element | null)[]
  lines: string[]
  lineCacheSafe: boolean
  rules: string
  container: boolean
}

/** The document's style rules as text, with what they let a paint snapshot reuse. Text, not
 * the live rule objects: a CSSOM edit changes no DOM and fires no event, so comparing this text
 * is the only way to see one. */
export function pageStyleRules(document: Document) {
  const view = document.defaultView!
  const structuralSelectors: string[] = []
  let opaqueStructural = false
  let opaqueRules = false
  let dependentSelectors = false
  const structuralSelector = /:(?:nth-[\w-]+|first-[\w-]+|last-[\w-]+|only-[\w-]+|empty)\b/i
  const mediaState = (rules: CSSRuleList, parent = ''): string =>
    [...rules].map(rule => {
      let selector = parent
      if ('selectorText' in rule) {
        const local = (rule as CSSStyleRule).selectorText
        // Ampersands inside quoted attributes are not nesting tokens. Read fresh styles
        // for that grammar rather than approximating a CSS selector tokenizer.
        if (local.includes('&') && /["']/.test(local)) opaqueStructural = true
        selector = parent ? (local.includes('&')
          ? local.replaceAll('&', () => ':is(' + parent + ')')
          : ':is(' + parent + ') :is(' + local + ')') : local
        // nth arithmetic is not a sibling combinator. Other + selectors remain conservative.
        const dependencies = selector.replace(/:nth-[\w-]+\([^)]*\)/gi, '')
        if (/:has\s*\(|[+~\\]/i.test(dependencies)) dependentSelectors = true
        if (structuralSelector.test(selector)) {
          if (/::|:(?:before|after|first-letter|first-line)\b/i.test(selector)) opaqueStructural = true
          else structuralSelectors.push(selector)
        }
      }
      const media = 'media' in rule ? (rule as CSSMediaRule).media.mediaText : ''
      const nested = 'cssRules' in rule ? mediaState((rule as CSSGroupingRule).cssRules, selector) : ''
      return (media ? String(view.matchMedia(media).matches) : '') + nested
    }).join('')
  let rules = ''
  try {
    rules = [...document.styleSheets, ...document.adoptedStyleSheets]
      .map(sheet => [
        String(sheet.disabled),
        String(view.matchMedia(sheet.media.mediaText || 'all').matches),
        mediaState(sheet.cssRules),
        ...[...sheet.cssRules].map(rule => rule.cssText),
      ].join(''))
      .join('')
  } catch {
    // Cross-origin rules can contain dependencies we cannot inspect.
    opaqueRules = true
  }
  return { rules, structuralSelectors, opaqueStructural, opaqueRules, dependentSelectors }
}

export function pagePaintState(scope: HTMLElement, previous?: PaintState): PaintState {
  const view = scope.ownerDocument.defaultView!
  // Flush pending structural restyles before querying selector match sets.
  scope.getBoundingClientRect()
  const structural: (Element | null)[] = []
  const { rules, structuralSelectors, opaqueStructural, opaqueRules, dependentSelectors } =
    pageStyleRules(scope.ownerDocument)
  if (opaqueRules) previous = undefined
  const cacheDisabled = opaqueRules || opaqueStructural || dependentSelectors ||
    /@import|@container|@scope/i.test(rules)
  if (!cacheDisabled && structuralSelectors.length) {
    // Only captured descendants and inherited ancestor paint can affect this snapshot.
    const selectorElements: Element[] = [scope, ...scope.querySelectorAll('*')]
    for (let ancestor = scope.parentElement; ancestor; ancestor = ancestor.parentElement)
      selectorElements.push(ancestor)
    try {
      for (const selector of structuralSelectors)
        structural.push(null, ...selectorElements.filter(element => element.matches(selector)))
    } catch {
      // An unenumerable selector needs fresh computed styles, not a document-wide reuse ban.
      previous = undefined
    }
  }
  if (cacheDisabled || rules !== previous?.rules ||
    structural.length !== previous?.structural.length ||
    structural.some((element, index) => element !== previous?.structural[index]))
    previous = undefined
  // Out-of-flow glass cannot reflow ordinary text when its selectors and boxes are stable.
  // Custom fonts keep live line measurement because FontFace changes can alter metrics.
  const glassSelector = '[data-glass-effect], [data-glass-container], [data-glass-owned]'
  const lineCacheSafe = scope.ownerDocument.fonts.size === 0 &&
    [...scope.ownerDocument.querySelectorAll(glassSelector)].every(element =>
      element.parentElement?.closest(glassSelector) ||
      (view.getComputedStyle(element).display !== 'contents' &&
        /^(absolute|fixed)$/.test(view.getComputedStyle(element).position)),
    )
  const lines: string[] = []
  const animatedLeaves = new Set<Element>()
  const elements: Element[] = []
  const styles: string[][] = []
  const values: string[] = []
  const visit = (element: Element, descend: boolean) => {
    if (element.matches('[data-glass-effect], [data-glass-container], [data-glass-owned]')) return
    elements.push(element)
    const rect = element.getBoundingClientRect()
    const index = elements.length - 1
    const animated = element.getAnimations().some(animation => animation.playState !== 'idle')
    if (animated && !element.childNodes.length && !element.shadowRoot) animatedLeaves.add(element)
    const cached =
      !animated && previous?.elements[index] === element ? previous.styles[index] : undefined
    const style = cached ? undefined : view.getComputedStyle(element)
    const paint = cached ?? [
      ...paintProperties.map(property => style!.getPropertyValue(property)),
      ...['::before', '::after', '::marker'].map(
        pseudo => view.getComputedStyle(element, pseudo).content,
      ),
    ]
    styles.push(paint)
    // The root element's client box is the viewport, which Safari's toolbar resizes without
    // repainting anything. Layout that depends on the viewport moves the boxes recorded here.
    const viewportBox = element === scope.ownerDocument.documentElement
    // Snapshot values, not the live CSSStyleDeclaration. This also catches :has() rules
    // and inherited changes caused by mutations inside excluded glass.
    const value = JSON.stringify([
        rect.width || rect.height ? rect.x + view.scrollX : rect.x,
        rect.width || rect.height ? rect.y + view.scrollY : rect.y,
        rect.width,
        rect.height,
        element.shadowRoot !== null,
        animated,
        viewportBox ? 0 : element.clientWidth,
        viewportBox ? 0 : element.clientHeight,
        paint[paintProperties.indexOf('overflow-x')] === 'visible' ? 0 : element.scrollWidth,
        paint[paintProperties.indexOf('overflow-y')] === 'visible' ? 0 : element.scrollHeight,
        paint,
        [...element.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent),
        element instanceof view.HTMLImageElement
          ? [element.currentSrc, element.complete, element.naturalWidth, element.naturalHeight]
          : null,
      ])
    values.push(value)
    const cachedLines = cached && lineCacheSafe && previous?.lineCacheSafe &&
      previous.values[index] === value
    lines.push(cachedLines ? previous!.lines[index] : JSON.stringify(
      [...element.childNodes].filter(node => node.nodeType === 3 && node.textContent?.trim()).map(node => {
          const range = scope.ownerDocument.createRange()
          range.selectNodeContents(node)
          return [...range.getClientRects()].map(line => [
            line.x + view.scrollX, line.y + view.scrollY, line.width, line.height,
          ])
        }),
    ))
    if (descend) for (const child of element.children) visit(child, true)
  }
  for (let ancestor = scope.parentElement; ancestor; ancestor = ancestor.parentElement)
    visit(ancestor, false)
  visit(scope, true)
  return { animatedLeaves, elements, values, styles, structural, lines, lineCacheSafe, rules, container: opaqueRules || /@container/i.test(rules) }
}

export function samePagePaint(
  previous: ReturnType<typeof pagePaintState> | undefined,
  current: ReturnType<typeof pagePaintState>,
  distant?: ReadonlySet<Element>,
) {
  return (
    previous !== undefined &&
    previous.rules === current.rules &&
    previous.elements.length === current.elements.length &&
    current.elements.every(
      (element, index) =>
        element === previous.elements[index] &&
        ((current.values[index] === previous.values[index] && current.lines[index] === previous.lines[index]) ||
          (distant?.has(element) && previous.animatedLeaves.has(element) && current.animatedLeaves.has(element))),
    )
  )
}
