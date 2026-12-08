/** How far a change inside a captured plane can reach, judged from the document's style rules.
 *
 * A tiled capture keeps the tiles it holds while nothing they show has changed (captureTiles.ts).
 * Some changes can only restyle the element they happen to and its descendants: an attribute that
 * no rule reads across siblings or through `:has()`, or a pointer or focus state of an element
 * that only such rules (and the browser's own control styles) read. Such a change can only redraw
 * the tiles that element's subtree reaches, as long as its own box keeps its size (then nothing
 * outside it moves). Every other change, and any rule this module cannot read or reduce (a
 * cross-origin sheet, a nested rule), reaches the whole plane. Rules come from the document's
 * sheets and its adopted sheets; rules under a media query that does not match are not read, and
 * any rule added, removed or replaced since a capture was stamped ends that stamp. */

type State = 'hover' | 'active' | 'focus' | 'focus-visible' | 'focus-within'

/** The states a pointer event can change (focus has its own events). */
const POINTER_STATES: readonly State[] = ['hover', 'active']
const FOCUS_STATES: readonly State[] = ['focus', 'focus-visible', 'focus-within']

const STATE_PATTERN = /:(hover|active|focus-visible|focus-within|focus)(?![\w-])/g

/** Elements the browser's own style sheet can restyle on press or hover (links and controls), and
 * on focus (also anything focusable). Their subtree may change whatever the page's rules say. */
const BROWSER_PRESSABLE = 'a[href], area[href], button, input, select, textarea, summary'
const BROWSER_FOCUSABLE = `${BROWSER_PRESSABLE}, [tabindex], [contenteditable]`

/** Pseudo-elements, which are drawn inside the element they belong to. */
const PSEUDO_ELEMENT =
  /::[a-z-]+(\([^)]*\))?|:(before|after|first-line|first-letter|marker|placeholder|selection)\b/gi

/** What one style rule reads: under which media queries, the elements whose states it reads, the
 * states it reads across siblings or through `:has()`, the attributes it reads that way. */
type RuleRead = {
  media: readonly MediaQueryList[]
  states: readonly { state: State; element: string }[]
  wideStates: readonly State[]
  wideAttributes: readonly string[]
}

type Scope = {
  /** The style sheets and every rule in them (nested rules included) the scope was read from: a
   * rule inserted, deleted or replaced (`insertRule`, `replaceSync`) is another object. */
  sheets: readonly CSSStyleSheet[]
  seen: readonly CSSRule[]
  /** Counts the rule sets read so far (`styleRulesGeneration`). */
  generation: number
  /** False when some rule could not be read or reduced: every change reaches everything. */
  readable: boolean
  rules: readonly RuleRead[]
}

let scope: Scope | undefined
let generations = 0

/** Every style sheet whose rules can restyle captured content: the document's sheets and the
 * sheets adopted by the document. Sheets inside shadow trees restyle shadow content (never
 * captured) and their hosts' own boxes, which `interactionStateElements` takes as state-bearing. */
function styleSources() {
  return [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]
}

/** Every rule of `sheets`, nested rules included, in order; undefined when one cannot be read
 * (a cross-origin sheet). */
function everyRule(sheets: readonly CSSStyleSheet[]) {
  const rules: CSSRule[] = []
  const visit = (list: CSSRuleList) => {
    for (const rule of list) {
      rules.push(rule)
      const nested = (rule as Partial<CSSGroupingRule>).cssRules
      if (nested) visit(nested)
    }
  }
  try {
    for (const sheet of sheets) visit(sheet.cssRules)
  } catch {
    return undefined
  }
  return rules
}

const sameObjects = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((item, index) => item === b[index])

function documentScope(): Scope {
  const sheets = styleSources()
  const seen = everyRule(sheets)
  if (
    scope &&
    sameObjects(sheets, scope.sheets) &&
    !!seen === scope.readable &&
    (!seen || sameObjects(seen, scope.seen))
  )
    return scope
  const rules: RuleRead[] = []
  let readable = !!seen
  const visit = (list: CSSRuleList, media: readonly MediaQueryList[]) => {
    for (const rule of list) {
      if (rule instanceof CSSStyleRule) {
        const read = readSelector(rule.selectorText, media)
        if (!read) readable = false
        else if (read.states.length || read.wideStates.length || read.wideAttributes.length)
          rules.push(read)
      }
      const nested = (rule as Partial<CSSGroupingRule>).cssRules
      if (!nested) continue
      const condition =
        typeof CSSMediaRule !== 'undefined' && rule instanceof CSSMediaRule
          ? [matchMedia(rule.media.mediaText)]
          : []
      visit(nested, [...media, ...condition])
    }
  }
  if (seen)
    for (const sheet of sheets)
      visit(sheet.cssRules, sheet.media.mediaText ? [matchMedia(sheet.media.mediaText)] : [])
  scope = { sheets, seen: seen ?? [], generation: ++generations, readable, rules }
  return scope
}

/** Changes whenever a style rule is added, removed or replaced (or a sheet comes or goes): a
 * capture stamped under other rules is measured again in full (captureTiles.ts). */
export function styleRulesGeneration() {
  return documentScope().generation
}

/** Split `text` at top-level separators (outside parentheses, brackets and quotes), keeping each
 * separator as its own part. */
function splitTopLevel(text: string, isSeparator: (char: string) => boolean) {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let start = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (char === quote && text[index - 1] !== '\\') quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') depth--
    else if (depth === 0 && isSeparator(char)) {
      parts.push(text.slice(start, index), char)
      start = index + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

/** What a rule's selector list reads, or undefined when it cannot be reduced. */
function readSelector(
  selectorText: string,
  media: readonly MediaQueryList[],
): RuleRead | undefined {
  // A nested rule's selector is relative to its parent's, which is not resolved here.
  if (selectorText.includes('&')) return undefined
  const read = {
    media,
    states: [] as { state: State; element: string }[],
    wideStates: [] as State[],
    wideAttributes: [] as string[],
  }
  const list = splitTopLevel(selectorText, char => char === ',').filter(part => part !== ',')
  for (const complex of list) {
    // Compounds and the combinators between them: '>', '+', '~' or ' '.
    const normalized = complex
      .trim()
      .replace(/\s*([>+~])\s*/g, '$1')
      .replace(/\s+/g, ' ')
    const tokens = splitTopLevel(normalized, char => '>+~ '.includes(char))
    for (let index = 0; index < tokens.length; index += 2) {
      const compound = tokens[index]
      if (!compound) continue
      const combinatorsAfter = tokens.slice(index + 1).filter((_, offset) => offset % 2 === 0)
      const wide =
        combinatorsAfter.includes('+') || combinatorsAfter.includes('~') || /:has\(/i.test(compound)
      if (wide)
        for (const match of compound.matchAll(/\[\s*([^\s~|^$*=\]]+)/g))
          read.wideAttributes.push(match[1].toLowerCase())
      const states = [...compound.matchAll(STATE_PATTERN)].map(match => match[1] as State)
      if (!states.length) continue
      // A state inside a functional pseudo-class (`:not(:hover)`, `:is()`, `:has()`) is not
      // reduced to the element that takes it.
      const outer = compound.replace(/\([^()]*\)/g, '()')
      const outerStates = [...outer.matchAll(STATE_PATTERN)].map(match => match[1] as State)
      if (wide || outerStates.length !== states.length) {
        read.wideStates.push(...states)
        continue
      }
      // The element that takes the state: the compound without its states and pseudo-elements.
      const element = compound.replace(STATE_PATTERN, '').replace(PSEUDO_ELEMENT, '') || '*'
      try {
        document.createElement('div').matches(element)
      } catch {
        return undefined
      }
      for (const state of states) read.states.push({ state, element })
    }
  }
  return read
}

/** Rules whose media queries match now. */
function activeRules(read: Scope) {
  return read.rules.filter(rule => rule.media.every(query => query.matches))
}

/** Whether a change of `attribute` on an element can restyle only that element's subtree. Only
 * `data-*` and `aria-*` attributes can: others carry meaning of their own to the browser. */
export function attributeStaysInSubtree(attribute: string) {
  const name = attribute.toLowerCase()
  if (!name.startsWith('data-') && !name.startsWith('aria-')) return false
  const read = documentScope()
  return read.readable && !activeRules(read).some(rule => rule.wideAttributes.includes(name))
}

/** The elements whose state an event of `type` on `target` can change that some style reads:
 * `target` and its ancestors (hover, active and focus-within apply to the whole chain) that a
 * rule's state selector or the browser's own control styles match. `wide` when a rule reads such
 * a state across siblings or through `:has()`, or the rules cannot be read: then the event can
 * restyle anything. */
export function interactionStateElements(
  type: string,
  target: EventTarget | null,
): { elements: Element[]; wide: boolean } {
  const read = documentScope()
  if (!read.readable) return { elements: [], wide: true }
  const states = type.startsWith('focus') ? FOCUS_STATES : POINTER_STATES
  const rules = activeRules(read)
  if (rules.some(rule => rule.wideStates.some(state => states.includes(state))))
    return { elements: [], wide: true }
  const selectors = rules.flatMap(rule =>
    rule.states.filter(entry => states.includes(entry.state)).map(entry => entry.element),
  )
  const browser = type.startsWith('focus') ? BROWSER_FOCUSABLE : BROWSER_PRESSABLE
  const selector = [browser, ...new Set(selectors)].join(', ')
  const elements: Element[] = []
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement)
    if (node.matches(selector) || shadowHost(node)) elements.push(node)
  return { elements, wide: false }
}

/** An element whose own box a shadow tree's rules can restyle (`:host(:hover)`), which this
 * module cannot read: one with an open shadow root, or a custom element (which may hold a closed
 * one). Its state is taken to restyle its subtree. */
function shadowHost(element: Element) {
  return !!element.shadowRoot || element.localName.includes('-')
}

/** Tests: read the style sheets again. */
export function forgetCaptureScope() {
  scope = undefined
}
