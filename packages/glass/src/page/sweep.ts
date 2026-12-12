import type { PageRect } from './capture.ts'

// A transform list is applied right to left. Keep the largest translation and
// scale of each corresponding pair of functions, not just the two end boxes.
// A rotation can turn a following horizontal translation into a vertical one.
type Step = { kind: string; x: number; y: number; scale: number }
type Sweep = { properties: Set<string>; steps: Step[] }
export type Motion = 'unknown' | 'clipped' | 'paint' | Sweep

const number = /^[-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?(px|%)?$/i
function length(value: string, extent: number) {
  const match = number.exec(value)
  if (!match) return NaN
  return Math.abs(parseFloat(value)) * (match[1] === '%' ? extent / 100 : 1)
}

function step(name: string, args: string, width: number, height: number): Step | undefined {
  const kind = name.toLowerCase()
  const values = args.trim().split(/(?:\s*,\s*|\s+)/)
  const [a, b = '0', z = '0'] = values
  const result = { kind, x: 0, y: 0, scale: 1 }
  if (kind === 'rotate' || kind === 'rotatez') {
    if (!/^(?:z\s+)?[-+\d.e]+(?:deg|turn|grad|rad)$/i.test(args)) return
  } else if (/^translate(?:x|y|3d)?$/.test(kind)) {
    if (values.length > 3 || length(z, 1) !== 0) return
    result.x = kind === 'translatey' ? 0 : length(a, width)
    result.y = length(kind === 'translatey' ? a : b, height)
  } else if (/^scale[xy]?$/.test(kind)) {
    if (values.length > 2) return
    result.scale = Math.max(1, ...values.map(value => length(value, 1)))
  } else return
  return Number.isFinite(result.x + result.y + result.scale) ? result : undefined
}

function list(key: string, value: string, width: number, height: number) {
  if (value === 'none') return []
  if (key !== 'transform') return [step(key, value, width, height)]
  const functions = /([a-z0-9]+)\(([^()]*)\)\s*/gi
  if (value.replace(functions, '') !== '') return
  return [...value.matchAll(functions)].map(([, name, args]) => step(name, args, width, height))
}

// With overshoot the keyframe extrema don't bound translation or scale.
function boundedEasing(easing = 'linear') {
  if (/^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|steps\(.+\))$/.test(easing))
    return true
  const bezier = /^cubic-bezier\((.+)\)$/.exec(easing)
  if (!bezier) return false
  const values = bezier[1].split(',').map(Number)
  return [values[1], values[3]].every(y => y >= 0 && y <= 1)
}

export function classify(effect: KeyframeEffect, target: HTMLElement): Motion {
  if (!effect.getKeyframes || effect.pseudoElement) return 'unknown'
  const frames = effect.getKeyframes()
  if (!frames.length) return 'unknown'
  const properties = new Set<string>()
  for (const frame of frames) {
    for (const key of Object.keys(frame)) {
      if (
        [
          'offset',
          'computedOffset',
          'easing',
          'composite',
          'opacity',
          'backgroundPosition',
          'backgroundPositionX',
          'backgroundPositionY',
        ].includes(key)
      )
        continue
      if (!['transform', 'translate', 'scale', 'rotate', 'filter'].includes(key)) return 'unknown'
      properties.add(key)
    }
  }
  if (!properties.size) return 'paint'
  if (
    properties.has('filter') ||
    effect.composite !== 'replace' ||
    effect.iterationComposite === 'accumulate' ||
    frames.some(frame => frame.composite && !['auto', 'replace'].includes(frame.composite))
  )
    return 'clipped'

  const steps: Step[] = []
  const width = target.offsetWidth + 1
  const height = target.offsetHeight + 1
  for (const key of ['translate', 'rotate', 'scale', 'transform']) {
    if (!properties.has(key)) continue
    const track = frames.filter(frame => frame[key] !== undefined)
    // CSS supplies the computed underlying value for a missing endpoint (often
    // "none"). A missing WAAPI endpoint really is unknown, not necessarily zero.
    if (track[0]?.computedOffset !== 0 || track.at(-1)?.computedOffset !== 1) return 'clipped'
    const maxima: Step[] = []
    for (const frame of track) {
      const functions = list(key, String(frame[key]), width, height)
      if (!functions) return 'clipped'
      for (const [index, current] of functions.entries()) {
        if (!current) return 'clipped'
        const largest = (maxima[index] ??= current)
        // Mismatched lists can interpolate as decomposed matrices.
        if (largest.kind !== current.kind) return 'clipped'
        largest.x = Math.max(largest.x, current.x)
        largest.y = Math.max(largest.y, current.y)
        largest.scale = Math.max(largest.scale, current.scale)
      }
    }
    steps.push(...maxima)
  }
  if (
    steps.some(s => !s.kind.startsWith('rotate')) &&
    (!boundedEasing(effect.getTiming?.().easing) || frames.some(f => !boundedEasing(f.easing)))
  )
    return 'clipped'
  return { steps, properties }
}

export function sweepBounds(
  motion: Sweep,
  target: HTMLElement,
  style: CSSStyleDeclaration,
  ink: PageRect,
) {
  const width = target.offsetWidth
  const height = target.offsetHeight
  if (
    style.filter !== 'none' ||
    style.outlineStyle !== 'none' ||
    !['border-box', 'view-box'].includes(style.transformBox) ||
    style.transformOrigin !== `${width / 2}px ${height / 2}px` ||
    (style.offsetPath && style.offsetPath !== 'none') ||
    (style.zoom && Number(style.zoom) !== 1)
  )
    return
  for (const key of ['transform', 'translate', 'scale', 'rotate'] as const)
    if (!motion.properties.has(key) && style[key] && style[key] !== 'none') return

  let rotates = false
  let scale = 1
  let dx = 0
  let dy = 0
  for (const step of motion.steps) {
    rotates ||= step.kind.startsWith('rotate')
    const distance = Math.hypot(step.x, step.y)
    dx += scale * (rotates ? distance : step.x)
    dy += scale * (rotates ? distance : step.y)
    scale *= step.scale
  }
  // The measured centre already includes a translation of up to dx,dy.
  // Cover a trip to its opposite extreme and offsetWidth/Height rounding.
  const diameter = Math.hypot(width + 1, height + 1)
  const x = 2 * dx + (scale * (rotates ? diameter : width + 1)) / 2 + 2
  const y = 2 * dy + (scale * (rotates ? diameter : height + 1)) / 2 + 2
  return {
    x: ink.x + ink.width / 2 - x,
    y: ink.y + ink.height / 2 - y,
    width: 2 * x,
    height: 2 * y,
  }
}
