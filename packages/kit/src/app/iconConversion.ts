/**
 * Build-only check: will iOS make good Dark, Clear and Tinted versions of this icon?
 *
 * iOS has one bitmap to work from. It tries to separate the symbol from the background. When that
 * fails, the whole picture stays, so Clear shows a muddy square. A web app cannot supply the other
 * versions itself, so the only fix is an icon that separates cleanly.
 *
 * This estimates the result from simple measurements of the picture. The limits below come from
 * icons we generated and compared with what iOS did to them. Borderline icons are not reported.
 */
import sharp from 'sharp'

/** The size Safari stores for the Home Screen. Every length below is in these pixels. */
const size = 180
const pixelCount = size * size

type Color = readonly [number, number, number]

/** The measurements the advice is based on. Shares are 0 to 1; color distances are 0 to 255. */
export interface IconMeasurements {
  /** One color fills most of the border. */
  readonly solidBackground: boolean
  /** How far the border is from a plain top-to-bottom gradient. */
  readonly gradientError: number
  /** The strongest difference from the background, apart from a few stray pixels. */
  readonly contrast: number
  /** Share of the icon the symbol covers. */
  readonly symbolArea: number
  /** Share of the symbol that is edge. Outlines have more edge than filled shapes. */
  readonly edgeShare: number
  /** Share of the symbol a 7 px brush can paint. Small details are lost. */
  readonly paintedBySmallBrush: number
  /** Share of the symbol a 9 px brush can paint. Thin lines are lost. */
  readonly paintedByLargeBrush: number
  /** Share of the symbol that is not its main color, including gradients. */
  readonly otherColors: number
  /** Saturation of the symbol's main color. */
  readonly symbolSaturation: number
  /** Share of the icon where something fades into the background, such as a shadow or glow. */
  readonly softShading: number
}

/** 180 by 180 RGB pixels, or undefined when the file is not an image sharp can read. */
async function readPixels(icon: Uint8Array): Promise<Uint8Array | undefined> {
  return (
    sharp(icon)
      // iOS puts transparent icons on black.
      .flatten({ background: '#000' })
      .resize(size, size, { fit: 'fill' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer()
      .catch(() => undefined)
  )
}

/** Reasons iOS is likely to keep the whole picture, each with its fix. Empty means none found, or an
 * unreadable file. */
export async function iconConversionProblems(icon: Uint8Array): Promise<string[]> {
  const pixels = await readPixels(icon)
  return pixels ? problemsFrom(measureIcon(pixels)) : []
}

/** One warning for the build log, or undefined when the icon looks fine or cannot be read. */
export async function iconConversionWarning(appName: string, src: string, icon: Uint8Array) {
  const problems = await iconConversionProblems(icon)
  if (!problems.length) return undefined
  return (
    `[Satin app icon] ${appName}: ${src} will probably look muddy in the Home Screen's Dark, ` +
    'Clear and Tinted modes, because iOS may not be able to separate the symbol from the ' +
    `background.\n${problems.map(problem => `  - ${problem}\n`).join('')}` +
    '  Change the icon and build again. To confirm on an iPhone, turn on Dark icons: the ' +
    'background should turn black. Then try Clear. Keep the icon as it is if it belongs to an ' +
    'existing brand, or if a fix would spoil the idea. ' +
    'This warning does not stop the build.'
  )
}

function problemsFrom(icon: IconMeasurements): string[] {
  if (icon.contrast < 6)
    return [
      'The icon looks blank. Give the symbol a color that stands out, and fill the whole square: ' +
        'transparent areas turn black.',
    ]
  if (!icon.solidBackground && icon.gradientError > 3.5)
    return [
      'The background changes from side to side, or has a glow, texture or picture in it. Use one ' +
        'solid color, or a gradient that only runs from top to bottom.',
    ]

  const problems: string[] = []
  const multicolored = icon.otherColors > 0.02
  if (icon.solidBackground) {
    // A one-color symbol with a shadow separates about half the time, so it is not reported.
    if (multicolored && icon.softShading > 0.003)
      problems.push(
        'A shadow or glow fades into the background, or part of the symbol does. Remove shadows ' +
          'and glows around the symbol, and keep its whole edge clearly different from the ' +
          'background. Shading inside the symbol is fine.',
      )
  } else {
    if (multicolored || icon.symbolSaturation > 40)
      problems.push(
        'A colored or shaded symbol sits on a gradient background. Make the background one solid ' +
          'color, or make the whole symbol plain white.',
      )
    if (icon.softShading > 0.05)
      problems.push(
        'A shadow, glow or gloss covers part of the background. Remove it, or make the background ' +
          'one solid color.',
      )
    if (icon.edgeShare > 0.25)
      problems.push(
        'An outlined symbol sits on a gradient background. Use a filled symbol, or make the ' +
          'background one solid color.',
      )
  }
  if (icon.symbolArea < 0.035) problems.push('The symbol is too small. Make it larger.')
  else if (icon.paintedBySmallBrush < 0.935 || icon.paintedByLargeBrush < 0.15)
    problems.push(
      'The symbol has thin lines or small details. Use a simpler, bolder shape, with lines at ' +
        'least 5% as wide as the icon.',
    )
  return problems
}

/** Takes 180 by 180 RGB pixels. */
export function measureIcon(pixels: Uint8Array): IconMeasurements {
  const background = findBackground(pixels)
  const distances = new Float32Array(pixelCount)
  for (let pixel = 0; pixel < pixelCount; pixel++)
    distances[pixel] = distance(colorAt(pixels, pixel), background.colorAt(pixel))

  // Half way between the background and the symbol. The strongest 1.5% of pixels are ignored, so a
  // small highlight does not decide it.
  const threshold = Math.max(12, percentile(distances, 0.985) / 2)
  const symbol = Uint8Array.from(distances, value => (value > threshold ? 1 : 0))
  removeRoundedCorners(symbol)
  const flatTones = findFlatTones(distances)
  const clearlyVisible = Uint8Array.from(distances, value => (value > 27 ? 1 : 0))

  let area = 0
  let edge = 0
  let shaded = 0
  const inside: number[] = []
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    if (symbol[pixel]) {
      area++
      if (touches(symbol, 0, pixel, 1)) edge++
      // Skip two pixels at the edge, where the symbol blends into the background.
      if (!touches(symbol, 0, pixel, 2)) inside.push(pixel)
    }
    // A crisp edge jumps from the symbol to the background. Shadows and glows fade, so they leave
    // a band of pixels that almost match the background.
    if (
      distances[pixel]! > 4 &&
      !touches(clearlyVisible, 1, pixel, 2) &&
      !touches(flatTones, 1, pixel, 4)
    )
      shaded++
  }
  const main = mostCommonColor(pixels, inside, 10)
  return {
    solidBackground: background.solid,
    gradientError: background.gradientError,
    contrast: percentile(distances, 0.999),
    symbolArea: area / pixelCount,
    edgeShare: edge / Math.max(1, area),
    paintedBySmallBrush: paintedArea(symbol, 3) / Math.max(1, area),
    paintedByLargeBrush: paintedArea(symbol, 4) / Math.max(1, area),
    otherColors: inside.length ? 1 - main.share : 0,
    symbolSaturation: Math.max(...main.color) - Math.min(...main.color),
    softShading: shaded / pixelCount,
  }
}

/**
 * Reads the background from a 3 px border: solid color, or a top-to-bottom gradient. Artwork may
 * reach the edges of a solid background, such as ground along the bottom, if it is flat too.
 */
function findBackground(pixels: Uint8Array) {
  const border: number[] = []
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      if (Math.min(x, y, size - 1 - x, size - 1 - y) < 3) border.push(y * size + x)

  const main = mostCommonColor(pixels, border, 4)
  const gradient = fitVerticalGradient(pixels, border)
  const gradientColorAt = (pixel: number) => gradient[Math.floor(pixel / size)]!
  const solid = main.share >= 0.5 || flatShare(pixels, border) >= 0.9
  return {
    solid,
    colorAt: solid ? () => main.color : gradientColorAt,
    gradientError: percentile(
      border.map(pixel => distance(colorAt(pixels, pixel), gradientColorAt(pixel))),
      0.9,
    ),
  }
}

/** Share of samples covered by up to three clearly different flat colors. */
function flatShare(pixels: Uint8Array, samples: readonly number[]) {
  let remaining = samples
  let covered = 0
  for (let count = 0; count < 3 && remaining.length; count++) {
    const { color, share } = mostCommonColor(pixels, remaining, 4)
    covered += share * remaining.length
    // Leaves nearby shades uncovered, so the steps of a gradient don't count as flat colors.
    remaining = remaining.filter(pixel => distance(colorAt(pixels, pixel), color) > 24)
  }
  return covered / samples.length
}

/** Least-squares curve a + b·y + c·y² for each channel, returned as one color per row. */
function fitVerticalGradient(pixels: Uint8Array, samples: readonly number[]): Color[] {
  const terms = (row: number) => {
    const y = row / (size - 1) - 0.5
    return [1, y, y * y]
  }
  // Normal equations: 3 unknowns, then one right-hand side per channel.
  const rows = [0, 1, 2].map(() => new Float64Array(6))
  for (const pixel of samples) {
    const t = terms(Math.floor(pixel / size))
    const color = colorAt(pixels, pixel)
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        rows[i]![j]! += t[i]! * t[j]!
        rows[i]![3 + j]! += t[i]! * color[j]!
      }
  }
  for (let i = 0; i < 3; i++) {
    const pivot = rows[i]![i]!
    for (let k = i; k < 6; k++) rows[i]![k]! /= pivot
    for (let other = 0; other < 3; other++) {
      if (other === i) continue
      const factor = rows[other]![i]!
      for (let k = i; k < 6; k++) rows[other]![k]! -= factor * rows[i]![k]!
    }
  }
  return Array.from({ length: size }, (_, row) => {
    const t = terms(row)
    const channel = (c: number) => t.reduce((sum, term, i) => sum + term * rows[i]![3 + c]!, 0)
    return [channel(0), channel(1), channel(2)] as const
  })
}

/**
 * An icon that was already cut to a rounded square has four small corners of another color. They
 * are not part of the symbol, so this clears them from the mask.
 */
function removeRoundedCorners(symbol: Uint8Array) {
  const corners = new Uint8Array(pixelCount)
  const pending = [0, size - 1, pixelCount - size, pixelCount - 1]
  if (!pending.every(pixel => symbol[pixel])) return
  let count = 0
  while (pending.length) {
    const pixel = pending.pop()!
    if (corners[pixel] || !symbol[pixel]) continue
    corners[pixel] = 1
    count++
    const x = pixel % size
    if (x > 0) pending.push(pixel - 1)
    if (x < size - 1) pending.push(pixel + 1)
    if (pixel >= size) pending.push(pixel - size)
    if (pixel < pixelCount - size) pending.push(pixel + size)
  }
  // A larger region is artwork that happens to reach the corners.
  if (count > pixelCount * 0.12) return
  for (let pixel = 0; pixel < pixelCount; pixel++) if (corners[pixel]) symbol[pixel] = 0
}

/** How many symbol pixels a round brush can paint without leaving the symbol. */
function paintedArea(symbol: Uint8Array, radius: number) {
  const brush: number[] = []
  for (let y = -radius; y <= radius; y++)
    for (let x = -radius; x <= radius; x++)
      if (Math.abs(x) + Math.abs(y) <= radius * 1.5) brush.push(y * size + x)

  const painted = new Uint8Array(pixelCount)
  for (let y = radius; y < size - radius; y++)
    for (let x = radius; x < size - radius; x++) {
      const center = y * size + x
      if (brush.every(offset => symbol[center + offset]))
        for (const offset of brush) painted[center + offset] = 1
    }
  return painted.reduce((sum, value) => sum + value, 0)
}

/** Whether a mask value occurs within `reach` pixels. */
function touches(mask: Uint8Array, value: 0 | 1, pixel: number, reach: number) {
  const x = pixel % size
  const y = Math.floor(pixel / size)
  for (let row = Math.max(0, y - reach); row <= Math.min(size - 1, y + reach); row++)
    for (let column = Math.max(0, x - reach); column <= Math.min(size - 1, x + reach); column++)
      if (mask[row * size + column] === value) return true
  return false
}

/** Marks pixels in the middle of a flat tone: nothing within two pixels differs from them. */
function findFlatTones(distances: Float32Array): Uint8Array {
  return Uint8Array.from(distances, (value, pixel) => {
    if (value <= 4) return 0
    const x = pixel % size
    const y = Math.floor(pixel / size)
    for (let row = Math.max(0, y - 2); row <= Math.min(size - 1, y + 2); row++)
      for (let column = Math.max(0, x - 2); column <= Math.min(size - 1, x + 2); column++)
        if (Math.abs(distances[row * size + column]! - value) > 1) return 0
    return 1
  })
}

/** The color that the most samples are close to. Tries about 60 candidates. */
function mostCommonColor(pixels: Uint8Array, samples: readonly number[], tolerance: number) {
  let color: Color = [0, 0, 0]
  let best = 0
  const step = Math.max(1, Math.floor(samples.length / 60))
  for (let index = 0; index < samples.length; index += step) {
    const candidate = colorAt(pixels, samples[index]!)
    let count = 0
    for (const pixel of samples)
      if (distance(colorAt(pixels, pixel), candidate) <= tolerance) count++
    if (count > best) {
      best = count
      color = candidate
    }
  }
  return { color, share: best / Math.max(1, samples.length) }
}

function colorAt(pixels: Uint8Array, pixel: number): Color {
  return [pixels[pixel * 3]!, pixels[pixel * 3 + 1]!, pixels[pixel * 3 + 2]!]
}

/** The largest difference in any channel. */
function distance(a: Color, b: Color) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))
}

function percentile(values: ArrayLike<number>, fraction: number) {
  const sorted = Float32Array.from(values).sort()
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0
}
