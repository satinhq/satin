/**
 * What an exact (navigation band) mirror scan must read beyond an element's box, and which
 * subtrees it may skip.
 *
 * A bounded scan skips subtrees whose recorded boxes cannot reach its band. Two kinds of paint are
 * not boxes: an absolutely positioned ::before/::after (the mirror draws it as a node), and a fixed
 * or sticky element (it moves when its scroller scrolls, independently of its recorded parent).
 * Reading every element's pseudo-elements and position costs about as much as not bounding the
 * scan, so the document's style rules decide which elements are candidates; everything the rules
 * cannot prove harmless is a candidate (a miss costs time, never pixels):
 * - an unmarked ::before/::after rule that declares anything that can move it vertically (position,
 *   offsets physical or logical, sizes, margins, transforms, `all`) makes its owners candidates;
 * - a rule marked `--satin-mirror-paint: contained` is trusted only when its own declarations prove
 *   the pseudo-element stays inside its owner vertically (provablyContained); otherwise it is
 *   unmarked;
 * - a rule declaring a position other than static, relative, absolute or sticky (fixed, a custom
 *   property, a keyword), and any element with an inline position, are candidates; a sticky
 *   element is one only when a rule or its inline style gives it a vertical inset (top, bottom,
 *   inset, inset-block), since without one it never moves vertically;
 * - a sheet that cannot be read (cross-origin), nested style rules, a host inside a shadow root, or
 *   a selector that cannot be evaluated make every element a candidate.
 * A candidate's paint is read whenever it is visited, and a subtree holding one is never skipped:
 * whether it holds one is checked live on every scan (one selector match), so a class toggled on
 * an ancestor outside the scanned host is seen. The rules are read again whenever a style sheet is
 * added, removed or edited, and recorded extents are dropped (paintRulesEpoch).
 */

/** Opt-in marker for a pseudo-element rule whose paint stays inside its owner's box vertically. */
const CONTAINED = '--satin-mirror-paint'

/** Declarations that can move a pseudo-element vertically. Horizontal-only ones cannot. */
const VERTICAL = [
  'position',
  'top',
  'bottom',
  'inset',
  'inset-block',
  'inset-block-start',
  'inset-block-end',
  // Inline-axis properties are vertical in a vertical writing mode.
  'inset-inline',
  'inset-inline-start',
  'inset-inline-end',
  'inline-size',
  'min-inline-size',
  'max-inline-size',
  'margin-inline',
  'margin-inline-start',
  'margin-inline-end',
  'height',
  'min-height',
  'max-height',
  'block-size',
  'min-block-size',
  'max-block-size',
  'margin',
  'margin-top',
  'margin-bottom',
  'margin-block',
  'margin-block-start',
  'margin-block-end',
  'transform',
  'translate',
  'rotate',
  'scale',
  'offset',
  'offset-path',
  'offset-distance',
  'all',
]

/** Insets that make a sticky element stick vertically. */
const VERTICAL_INSETS = [
  'top',
  'bottom',
  'inset',
  'inset-block',
  'inset-block-start',
  'inset-block-end',
  // Vertical in a vertical writing mode.
  'inset-inline',
  'inset-inline-start',
  'inset-inline-end',
]

/** A declared value on one line. WebKit returns a value that holds a var() exactly as written, line
 * breaks included (a formatted `max(\n 0px,\n …)`); the checks below read one line. */
const declared = (style: CSSStyleDeclaration, name: string) =>
  style.getPropertyValue(name).replace(/\s+/g, ' ').trim()

/** A non-negative length that stays inside a box: 0, px or %. */
const insideLength = (value: string) => /^(0|\d*\.?\d+(px|%))$/.test(value)

/** A size that cannot exceed its owner: at most one literal pixel, or anything clamped to 100%
 * (`min(…, 100%)`). A custom property alone can be set to anything, on any element. */
function clampedSize(value: string) {
  const pixels = /^(\d*\.?\d+)px$/.exec(value)
  if (pixels) return Number(pixels[1]) <= 1
  return /^min\(.+,\s*100%\s*\)$/.test(value) || /^min\(\s*100%\s*,.+\)$/.test(value)
}

/** An inline inset that stays inside horizontally: an inside length, or anything clamped at zero
 * (`max(0px, …)`). */
const nonNegative = (value: string) =>
  insideLength(value) || /^max\(\s*0(px)?\s*,.+\)$/.test(value) || /^max\(.+,\s*0(px)?\s*\)$/.test(value)

/** The top-level values of a shorthand (not split inside functions). */
function shorthandValues(value: string) {
  const parts: string[] = []
  let depth = 0,
    start = 0
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!
    if (char === '(') depth++
    else if (char === ')') depth--
    else if (depth === 0 && /\s/.test(char)) {
      if (index > start) parts.push(value.slice(start, index))
      start = index + 1
    }
  }
  if (value.length > start) parts.push(value.slice(start))
  return parts
}

/**
 * Whether a marked pseudo-element rule provably keeps its paint inside its owner vertically:
 * absolutely positioned (not fixed), no transform or vertical margin, no block-axis logical
 * offsets or sizes, and either both its top and bottom are inside lengths (top/bottom or `inset`),
 * or one of them is 0 and its height cannot exceed the owner (clampedSize). Inline insets must not
 * be negative, and are refused outright under a vertical writing mode (`horizontal` false), where
 * they are vertical offsets with no upper bound. Shared with the stylesheet contract test.
 */
export function provablyContained(style: CSSStyleDeclaration, horizontal = true) {
  if (declared(style, 'position') !== 'absolute') return false
  const inline = ['inset-inline', 'inset-inline-start', 'inset-inline-end']
  for (const name of VERTICAL) {
    if (['position', 'top', 'bottom', 'inset', 'height', ...inline].includes(name)) continue
    if (declared(style, name)) return false
  }
  const inlineValues = [
    ...shorthandValues(declared(style, 'inset-inline')),
    declared(style, 'inset-inline-start'),
    declared(style, 'inset-inline-end'),
  ].filter(Boolean)
  if (inlineValues.length && (!horizontal || !inlineValues.every(nonNegative))) return false
  const inset = declared(style, 'inset').split(/\s+/).filter(Boolean)
  const top = declared(style, 'top') || inset[0] || ''
  const bottom = declared(style, 'bottom') || (inset.length >= 3 ? inset[2] : inset[0]) || ''
  const height = declared(style, 'height')
  if (top && bottom) return insideLength(top) && insideLength(bottom) && !height
  const zero = (value: string) => /^0(px|%)?$/.test(value)
  if ((zero(top) || zero(bottom)) && height) return clampedSize(height)
  return false
}

type Rules = {
  /** Selector matching candidate pseudo-element owners; undefined: every element. */
  pseudo?: string
  /** Selector matching fixed (or undecidable) positions; undefined: every element. */
  positioned?: string
  /** Sticky rules, and rules giving any element a vertical inset; undefined: every element. */
  sticky?: string
  inset?: string
  /** Both together, for the live subtree check; undefined: never skip. */
  any?: string
}

let epoch = 0
let rules: (Rules & { epoch: number; adopted: readonly CSSStyleSheet[] }) | undefined
let watcher: MutationObserver | undefined
const unreadable = new WeakMap<CSSStyleSheet, boolean>()

/** Counts every change of the document's style sheets (added, removed, edited, adopted). */
export function paintRulesEpoch() {
  watch()
  // Changes made earlier in this task count before the observer's callback runs.
  if (watcher && changesStyles(watcher.takeRecords())) epoch++
  const adopted = (document as Document & { adoptedStyleSheets?: readonly CSSStyleSheet[] })
    .adoptedStyleSheets ?? []
  if (
    rules &&
    (rules.adopted.length !== adopted.length ||
      rules.adopted.some((sheet, index) => sheet !== adopted[index]))
  )
    epoch++
  // Rules inserted or deleted in place (insertRule, as CSS-in-JS does) change a sheet's rule
  // count. An edit that keeps every sheet's count is not seen (replaceSync with as many rules).
  // Counted once per task: a measure pass (every scan and element in it) runs within one.
  if (!counted) {
    counted = true
    queueMicrotask(() => (counted = false))
    const count = ruleCount([...document.styleSheets, ...adopted])
    if (count !== lastRuleCount) {
      if (lastRuleCount !== undefined) epoch++
      lastRuleCount = count
    }
  }
  return epoch
}
let lastRuleCount: string | undefined
let counted = false
/** Each sheet's top-level rule count, in order (an unreadable sheet reads as `x`). */
function ruleCount(sheets: readonly CSSStyleSheet[]) {
  return sheets
    .map(sheet => {
      if (unreadable.get(sheet)) return 'x'
      try {
        return String(sheet.cssRules.length)
      } catch {
        unreadable.set(sheet, true)
        return 'x'
      }
    })
    .join(',')
}

const styling = (node: Node) =>
  node instanceof HTMLStyleElement ||
  (node instanceof HTMLLinkElement && /stylesheet/i.test(node.rel)) ||
  (node instanceof Element && node.querySelector('style, link[rel~="stylesheet" i]') !== null)

function changesStyles(records: readonly MutationRecord[]) {
  return records.some(record => {
    const target = record.target
    return (
      (record.type === 'childList' &&
        ([...record.addedNodes, ...record.removedNodes].some(styling) ||
          target instanceof HTMLStyleElement)) ||
      (record.type === 'characterData' && target.parentNode instanceof HTMLStyleElement) ||
      (record.type === 'attributes' &&
        (target instanceof HTMLStyleElement || target instanceof HTMLLinkElement))
    )
  })
}

function watch() {
  if (watcher || typeof MutationObserver === 'undefined') return
  watcher = new MutationObserver(records => {
    if (changesStyles(records)) epoch++
  })
  watcher.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['href', 'media', 'disabled', 'rel', 'type'],
  })
}

/** Selector list split at its top-level commas (not inside brackets, parentheses or strings, nor an
 * escaped comma). */
export function selectorList(text: string) {
  const parts: string[] = []
  let depth = 0,
    quote = '',
    start = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (char === '\\') index++
    else if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') depth--
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts.filter(Boolean)
}

function readRules(): Rules {
  const pseudo = new Set<string>()
  const positioned = new Set<string>()
  const sticky = new Set<string>()
  const inset = new Set<string>()
  // Owners of marked rules contained only while every writing mode is horizontal.
  const horizontalOnly = new Set<string>()
  let vertical = false
  let failed = typeof CSSStyleRule === 'undefined'
  const visitSheet = (sheet: CSSStyleSheet) => {
    if (unreadable.get(sheet)) return (failed = true)
    let list: CSSRuleList
    try {
      list = sheet.cssRules
    } catch {
      unreadable.set(sheet, true)
      return (failed = true)
    }
    visit(list)
  }
  const visit = (list: CSSRuleList) => {
    for (const rule of list) {
      if (typeof CSSImportRule !== 'undefined' && rule instanceof CSSImportRule) {
        if (rule.styleSheet) visitSheet(rule.styleSheet)
        else failed = true
        continue
      }
      if (rule instanceof CSSStyleRule) {
        // Nested style rules are relative to their parent selector: not evaluated alone.
        if (rule.parentRule instanceof CSSStyleRule || (rule.cssRules?.length ?? 0) > 0) {
          failed = true
          continue
        }
        const position = declared(rule.style, 'position')
        if (/^(vertical|sideways)/.test(declared(rule.style, 'writing-mode'))) vertical = true
        for (const selector of selectorList(rule.selectorText)) {
          const match = /::?(before|after)\b/i.exec(selector)
          if (match) {
            const moves = VERTICAL.some(name => declared(rule.style, name))
            const marked = declared(rule.style, CONTAINED) === 'contained'
            const owner = selector.slice(0, match.index)
            const key = !owner.trim() || /[\s>+~]$/.test(owner) ? `${owner}*` : owner
            if (moves && !(marked && provablyContained(rule.style))) pseudo.add(key)
            else if (moves && !provablyContained(rule.style, false)) horizontalOnly.add(key)
          } else {
            if (
              (position && !['static', 'relative', 'absolute', 'sticky'].includes(position)) ||
              declared(rule.style, 'all')
            )
              positioned.add(selector)
            if (position === 'sticky') sticky.add(selector)
            if (VERTICAL_INSETS.some(name => declared(rule.style, name))) inset.add(selector)
          }
        }
        continue
      }
      if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules)
        visit((rule as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of document.styleSheets) visitSheet(sheet)
  for (const sheet of (document as Document & { adoptedStyleSheets?: readonly CSSStyleSheet[] })
    .adoptedStyleSheets ?? [])
    visitSheet(sheet)
  if (failed) return {}
  if (vertical) for (const owner of horizontalOnly) pseudo.add(owner)
  const combined = (selectors: Set<string>) => {
    const joined = selectors.size ? [...selectors].join(',') : ':not(*)'
    try {
      document.createElement('div').matches(joined)
      return joined
    } catch {
      return undefined
    }
  }
  const result: Rules = {
    pseudo: combined(pseudo),
    positioned: combined(positioned),
    sticky: combined(sticky),
    inset: combined(inset),
  }
  if ([result.pseudo, result.positioned, result.sticky, result.inset].every(Boolean))
    result.any = `${result.pseudo},${result.positioned}`
  return result
}

function currentRules(): Rules {
  const now = paintRulesEpoch()
  if (rules?.epoch === now) return rules
  const adopted = (document as Document & { adoptedStyleSheets?: readonly CSSStyleSheet[] })
    .adoptedStyleSheets ?? []
  rules = { ...readRules(), epoch: now, adopted: [...adopted] }
  return rules
}

/** What a scan learns about an element beyond its box (see MirrorPaint in mirrorExtents.ts). */
export function mirrorPaint(element: HTMLElement, rect: DOMRect) {
  const { pseudo } = currentRules()
  const shadowed = element.getRootNode() !== document
  let above = 0,
    below = 0
  if (shadowed || pseudo === undefined || element.matches(pseudo))
    for (const which of ['::before', '::after']) {
      const paint = getComputedStyle(element, which)
      if (
        !paint.content ||
        paint.content === 'none' ||
        paint.content === 'normal' ||
        paint.display === 'none' ||
        paint.position !== 'absolute'
      )
        continue
      const height = Number.parseFloat(paint.height) || 0
      if (height <= 0) continue
      const top =
        paint.top === 'auto'
          ? rect.height - height - (Number.parseFloat(paint.bottom) || 0)
          : Number.parseFloat(paint.top) || 0
      above = Math.max(above, -top)
      below = Math.max(below, top + height - rect.height)
    }
  return { above, below, independent: independent(element, shadowed) }
}

/** An inline position declaration (its computed value decides: the cascade or a custom property
 * may resolve it to anything). Reading it from the element's own style is not a style resolution. */
const inlinePosition = (element: Element) =>
  (element as HTMLElement).style?.getPropertyValue('position') !== ''
const inlineVerticalInset = (element: Element) =>
  VERTICAL_INSETS.some(name => (element as HTMLElement).style?.getPropertyValue(name) !== '')

/** Whether `element` moves when its scroller scrolls, independently of its parent: fixed, or sticky
 * with a vertical inset. Undecidable rules or an inline position read its computed position. */
function independent(element: Element, shadowed = element.getRootNode() !== document) {
  const { positioned, sticky, inset } = currentRules()
  if (shadowed || positioned === undefined || sticky === undefined || inset === undefined)
    return independentNow(element)
  if (element.matches(positioned) || inlinePosition(element)) return independentNow(element)
  return element.matches(sticky) && (element.matches(inset) || inlineVerticalInset(element))
}
function independentNow(element: Element) {
  const style = getComputedStyle(element)
  if (style.position === 'fixed') return true
  if (style.position !== 'sticky') return false
  return VERTICAL_INSETS.slice(0, 2).some(name => style.getPropertyValue(name) !== 'auto')
}

/** Whether a scan may skip `element`'s subtree on its recorded extent: nothing in it is a candidate
 * now (checked live, so state outside the scanned host is seen). */
export function mirrorSubtreeSkippable(element: Element) {
  const { any, sticky } = currentRules()
  if (any === undefined || sticky === undefined || element.getRootNode() !== document) return false
  if (element.matches(any) || element.querySelector(any) !== null) return false
  for (const candidate of [element, ...element.querySelectorAll(sticky)])
    if (candidate.matches(sticky) && independent(candidate)) return false
  // Inline positions: a prefilter on the attribute, then each element's own declaration.
  for (const inline of [element, ...element.querySelectorAll('[style*="position" i]')])
    if (inlinePosition(inline)) return false
  return true
}
