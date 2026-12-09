import { expect, it } from 'vitest'
import {
  CONTROL_SPECULAR,
  CONTROL_INTERIOR_SHADE,
  CONTROL_RIM_LOW_LUMA_GAIN,
  CONTROL_RIM_HIGH_LUMA_GAIN,
  controlRimUniform,
  controlSizeResponse,
  controlBoundarySizeResponse,
  controlOpticalScale,
  controlShadowScale,
  controlTransmission,
  controlBlur,
} from '../../../../glass/dist/webgpu/controlRim.js'
import recipes from '../../../../glass/dist/lens/materialGlassRecipes.json'
import {
  SEARCH_FIELD_RECIPE,
  materialUniformValues,
} from '../../../../glass/dist/lens/materialUniforms.js'
import { shaders } from '../../../../glass/dist/webgpu/shaders.js'

// Independent reference samples are native default-setting screenshot pixels at DPR 2.
// The software checks supplement, rather than replace, paired installed captures.
function rimPixel(appearance: 'light' | 'dark', background: number, outsidePt: number, nx: number) {
  const [support, opacity, darkAppearance, vertical] = controlRimUniform(appearance)
  const b = background / 255
  const response =
    opacity +
    CONTROL_RIM_LOW_LUMA_GAIN * Math.max(0.5 - b, 0) +
    CONTROL_RIM_HIGH_LUMA_GAIN[darkAppearance] * Math.max(2 * b - 1, 0)
  const alpha = Math.min(
    1,
    response * Math.max(0, 1 - outsidePt / support) * (nx * nx + vertical * (1 - nx * nx)),
  )
  const light = Math.max(0, b * (b - 0.5))
  const dark = 0.6 * Math.max(b - 0.5, 0) * (1 - b)
  return (
    (light * (1 - darkAppearance) + dark * darkAppearance) * 255 * alpha + background * (1 - alpha)
  )
}

it('reproduces the hardware exterior line and clears its next physical pixel', () => {
  for (const [appearance, background, near, far] of [
    ['light', 128, 64, 128],
    ['dark', 128, 64, 128],
    ['light', 255, 188, 254],
    ['dark', 255, 113, 254],
  ] as const) {
    expect(Math.abs(rimPixel(appearance, background, 0.25, 1) - near)).toBeLessThan(2)
    expect(Math.abs(rimPixel(appearance, background, 0.75, 1) - far)).toBeLessThan(2)
  }
})

it('does not invent a black-room outline or a left/right light source', () => {
  for (const appearance of ['light', 'dark'] as const)
    for (const nx of [0, 0.25, 0.5, 1]) {
      expect(rimPixel(appearance, 0, 0.25, nx)).toBe(0)
      expect(rimPixel(appearance, 192, 0.25, nx)).toBe(rimPixel(appearance, 192, 0.25, -nx))
    }
  expect(rimPixel('dark', 128, 0.25, 0)).toBe(128)
  expect(Math.abs(rimPixel('light', 128, 0.25, 0) - 109)).toBeLessThan(2)
})

it('matches hardware face levels before directional edge attenuation', () => {
  for (const [appearance, values] of [
    ['light', [133, 195, 253]],
    ['dark', [32, 134, 185]],
  ] as const) {
    const recipe = recipes[`${appearance}-bar`]
    for (const [i, background] of [0, 128, 255].entries()) {
      const b = background / 255
      const adjusted = b * (1 - b * recipe.colour[0]!)
      const face = recipe.face[0]!
      const output = (adjusted * (face[0]! + face[1]! + face[2]!) + face[3]!) * 255
      expect(Math.abs(output - values[i]!)).toBeLessThan(1)
    }
  }
})

it('separates the greyer sides and top band from the bright specular', () => {
  // White/light native side at 3 pt inside: ~248; top at 8 pt: ~249; bottom at 8 pt: 253.
  expect(Math.abs(253 * (1 - CONTROL_INTERIOR_SHADE[0]) - 248)).toBeLessThan(1)
  expect(Math.abs(253 * (1 - CONTROL_INTERIOR_SHADE[2]) - 249)).toBeLessThan(1)
  const [support, amount, diffuseSupport, diffuseAmount] = CONTROL_SPECULAR
  // Compare fully covered native bottom pixels. At 0.25 pt the screenshot
  // includes contour antialiasing, which this point-sample colour calculation
  // does not model; that peak remains checked by the installed image gate.
  for (const [depth, light, dark] of [
    [0.75, 155, 62],
    [1.25, 140, 43],
    [2.25, 136, 38],
  ]) {
    const h =
      amount * Math.max(0, 1 - depth / support) +
      diffuseAmount * Math.max(0, 1 - depth / diffuseSupport)
    for (const [interior, peak] of [
      [133, light],
      [32, dark],
    ]) {
      // The specular is applied after the vertical interior attenuation.
      const t = Math.min(1, depth)
      const ramp = t * t * (3 - 2 * t)
      const shaded = interior * (1 - CONTROL_INTERIOR_SHADE[1] * ramp)
      expect(Math.abs(shaded + h * (37.5105 - 0.0882 * shaded) - peak)).toBeLessThan(4.1)
    }
  }
})

it('wires the measured model to the active bar kernel and leaves menu optics separate', () => {
  expect(shaders.bar.wgsl).toContain('H = controlSpecular(signedPt_7, n_9)')
  expect(shaders.bar.wgsl).toContain('P = P * (1.0 - controlInteriorShade(signedPt_7, n_9))')
  expect(shaders.bar.wgsl).toContain('normal.x * normal.x')
  expect(shaders.bar.wgsl).not.toContain('contour = dot(')
  expect(shaders.menu.wgsl).not.toContain('controlInteriorShade')
})

it('matches the hardware size response without using corner radius', () => {
  for (const [height, white, grey] of [
    [44, 185, 134],
    [62, 185, 134],
    [80, 159, 127],
  ]) {
    const amount = controlSizeResponse('dark', 120, height) * 255
    for (const [background, original, measured] of [
      [1, 185, white],
      [128 / 255, 134, grey],
    ])
      expect(Math.abs(original - amount * background ** 2 - measured)).toBeLessThan(1)
    expect(controlSizeResponse('light', 120, height)).toBe(0)
    expect(controlSizeResponse('dark', height, 120)).toBe(controlSizeResponse('dark', 120, height))
  }
  // Light large-card mid-tone response stays 0 through 80 pt, rises C1-smoothly across
  // 80..160 pt, is transpose-invariant, and plateaus at 160 pt and above.
  let prevLight = 0
  for (const s of [80, 92, 104, 120, 136, 148, 160, 200, 320]) {
    const v = controlSizeResponse('light', 300, s)
    expect(controlSizeResponse('light', s, 300)).toBe(v)
    expect(v).toBeGreaterThanOrEqual(prevLight)
    expect(v).toBeLessThanOrEqual(1)
    if (s <= 80) expect(v).toBe(0)
    if (s >= 160) expect(v).toBe(1)
    prevLight = v
  }
  expect(controlSizeResponse('light', 300, 120)).toBeGreaterThan(0.3)
  expect(controlSizeResponse('light', 300, 120)).toBeLessThan(0.7)
  // C1 zero slopes at both 80 pt onset and 160 pt plateau
  expect(
    controlSizeResponse('light', 300, 81) - controlSizeResponse('light', 300, 80),
  ).toBeLessThan(0.001)
  expect(
    controlSizeResponse('light', 300, 160) - controlSizeResponse('light', 300, 159),
  ).toBeLessThan(0.001)

  // Evaluate the WGSL light lift expression directly: monotonic total face luminance over [0, 1],
  // mid-tone lift near +8 levels, and bounded black/white endpoints.
  const liftMatch = shaders.bar.wgsl.match(
    /let lightLift = \(([\d.]+)f \+ L \* \(([\d.]+)f \+ L \* \(([-.\d]+)f - ([\d.]+)f \* L\)\)\) \/ 255\.0f;/,
  )
  expect(liftMatch).not.toBeNull()
  const [a0, a1, a2, a3] = [
    Number(liftMatch![1]),
    Number(liftMatch![2]),
    Number(liftMatch![3]),
    -Number(liftMatch![4]),
  ]
  const evalLift = (L: number) => a0 + L * (a1 + L * (a2 + L * a3))
  const lightRecipe = recipes['light-bar']
  const faceRow = lightRecipe.face[0]!
  const faceSum = faceRow[0]! + faceRow[1]! + faceRow[2]!
  let prevTotal = -1
  for (let i = 0; i <= 100; i++) {
    const L = i / 100
    const baseFace = (L * (1 - L * lightRecipe.colour[0]!) * faceSum + faceRow[3]!) * 255
    const total = baseFace + evalLift(L)
    expect(total).toBeGreaterThan(prevTotal)
    expect(total).toBeGreaterThanOrEqual(0)
    expect(total).toBeLessThanOrEqual(255)
    prevTotal = total
  }
  expect(evalLift(0.5)).toBeGreaterThan(7)
  expect(evalLift(0.5)).toBeLessThan(10)
  expect(Math.abs(evalLift(0))).toBeLessThanOrEqual(5)
  expect(Math.abs(evalLift(1))).toBeLessThanOrEqual(3)
})

it('matches hardware broad exterior shadow independently of the narrow rim', () => {
  for (const [appearance, height, native] of [
    ['light', 44, 252],
    ['dark', 62, 252],
    ['light', 80, 248],
    ['dark', 80, 246],
  ] as const) {
    const r = recipes[`${appearance}-bar`]
    const s = 2 * r.units[0]! + r.units[2]! - r.shadowOffset[1]!
    const x = 4 * Math.max(0, Math.min(1, 0.5 + (0.25 * s) / r.shadowResponse[0]!)) - 2
    const x2 = x * x
    const response = Math.max(
      0,
      Math.min(
        1,
        (((0.002954483 * x2 - 0.034454346) * x2 + 0.16821289) * x2 - 0.5605469) * x + 0.5,
      ),
    )
    const predicted =
      255 * (1 - r.shadowResponse[1]! * response * controlShadowScale(appearance, 120, height))
    expect(Math.abs(predicted - native)).toBeLessThan(1)
  }
})

function predictedFoldPt(
  lineTopPt: number,
  transmission: readonly [number, number, number, number],
) {
  const [amplitude, support, onset] = transmission
  // Isolated 2-device-px line at DPR 3 has its centre at d + 1/3 pt.
  const lineCenterPt = lineTopPt + 1 / 3
  const samplePt = (y: number) => {
    const t = Math.max(0, Math.min(1, (y - onset) / support))
    return y + amplitude * (1 - Math.sqrt(t * (2 - t)))
  }
  const causticY = onset + support * (1 - support / Math.hypot(amplitude, support))
  const causticMin = onset + support + amplitude - Math.hypot(amplitude, support)
  if (lineCenterPt <= causticMin) return causticY
  if (lineCenterPt >= samplePt(0)) return 0
  let lo = 0
  let hi = causticY
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi)
    if (samplePt(mid) > lineCenterPt) lo = mid
    else hi = mid
  }
  return 0.5 * (lo + hi)
}

it('sweeps short side smoothly and caps rim support at 20.0 pt and amplitude at 57.12 pt', () => {
  const sizes = [0, 1, 4, 20, 36, 44, 50, 62, 72, 80, 120, 160, 200, 400]
  let prevAmp = -1
  let prevSupport = 0
  for (const s of sizes) {
    const t = controlTransmission(s + 100, s)
    expect(controlTransmission(s, s + 100)).toEqual(t)
    expect(Number.isFinite(t[0])).toBe(true)
    expect(Number.isFinite(t[1])).toBe(true)
    expect(t[0]).toBeGreaterThanOrEqual(0)
    expect(t[1]).toBeGreaterThanOrEqual(0.001)
    expect(t[2]).toBe(0.2)
    expect(t[3]).toBe(1)
    if (s > 0) {
      expect(t[0]).toBeGreaterThanOrEqual(prevAmp)
      expect(t[1]).toBeGreaterThanOrEqual(prevSupport)
    }
    if (s > 0 && s <= 72) {
      expect(t[0] / s).toBeCloseTo(0.476, 6)
      expect(t[1] / s).toBeCloseTo(0.2535, 6)
    }
    if (s >= 80) {
      expect(t[1]).toBe(20.0)
    }
    if (s >= 120) {
      expect(t[0]).toBeCloseTo(57.12, 6)
    }
    const causticMin = t[2] + t[1] + t[0] - Math.hypot(t[0], t[1])
    expect(Number.isFinite(causticMin)).toBe(true)
    prevAmp = t[0]
    prevSupport = t[1]
  }
  expect(controlTransmission(300, 160)).toEqual(controlTransmission(300, 120))
  expect(controlTransmission(300, 320)).toEqual(controlTransmission(300, 120))
})

it('matches derived physical iPhone 16e native fold positions across 44, 62, 72, 80, and 120 pt', () => {
  // Derived centroid fold positions (y_out in pt) from physical iPhone 16e ParityReference
  // isolated 2-px impulse sweeps (DPR 3; system glass setting 0.5 baseline).
  const bar62: readonly [number, number][] = [
    // [lineTopPt, nativeFoldY] — dark and light combined across d = 13..20 pt
    [13, 4.96],
    [13, 4.76],
    [14, 4.03],
    [14, 3.85],
    [15, 3.27],
    [15, 3.27],
    [16, 2.72],
    [16, 2.73],
    [16.25, 2.55],
    [16.25, 2.57],
    [18, 1.86],
    [18, 1.86],
    [20, 1.24],
    [20, 1.24],
  ]
  const size44: readonly [number, number][] = [
    // 44 pt capsule (straight edge) and 44 pt circle (top pole), dark and light
    [10, 2.67],
    [10, 2.68],
    [12, 1.5],
    [12, 1.5],
    [14, 0.83],
    [14, 0.83],
    [10, 2.93],
    [10, 2.93],
    [12, 1.76],
    [12, 1.75],
    [14, 1.1],
    [14, 1.11],
  ]
  const card80: readonly [number, number][] = [
    // 80 pt rounded rectangle (dark & light, d = 15.5..24 pt)
    [15.5, 8.18],
    [15.5, 8.17],
    [16, 7.09],
    [16, 6.95],
    [16.25, 6.84],
    [16.25, 6.79],
    [17, 5.84],
    [17, 5.85],
    [18, 4.9],
    [18, 4.94],
    [20, 3.56],
    [20, 3.51],
    [22, 2.64],
    [22, 2.73],
    [24, 1.82],
    [24, 1.86],
  ]
  const card120: readonly [number, number][] = [
    // 120 pt rounded rectangle (dark d = 23..28, light d = 23..36)
    [23, 6.38],
    [24, 5.33],
    [26, 4.8],
    [28, 3.82],
    [23, 5.52],
    [24, 4.92],
    [26, 4.46],
    [28, 3.51],
    [32, 2.31],
    [36, 1.51],
  ]

  const barT = controlTransmission(274, 62)
  const size44T = controlTransmission(220, 44)
  const card80T = controlTransmission(300, 80)
  const card120T = controlTransmission(300, 120)
  const rmsOf = (
    pts: readonly [number, number][],
    tr: readonly [number, number, number, number],
  ) => {
    const sq = pts.map(([d, nat]) => (predictedFoldPt(d, tr) - nat) ** 2)
    return Math.sqrt(sq.reduce((a, b) => a + b, 0) / sq.length)
  }
  expect(rmsOf(bar62, barT)).toBeLessThan(0.08)
  // Applying the 62 pt law to 44 pt folds misses significantly, proving size dependence.
  expect(rmsOf(size44, barT)).toBeGreaterThan(0.5)
  const smallSq = [
    ...bar62.map(([d, nat]) => (predictedFoldPt(d, barT) - nat) ** 2),
    ...size44.map(([d, nat]) => (predictedFoldPt(d, size44T) - nat) ** 2),
  ]
  expect(Math.sqrt(smallSq.reduce((a, b) => a + b, 0) / smallSq.length)).toBeLessThan(0.11)
  expect(rmsOf(card80, card80T)).toBeLessThan(0.15)
  expect(rmsOf(card120, card120T)).toBeLessThan(0.35)

  // 62 pt caustic minimum stays near the native d = 12 caustic floor (~12.0 pt).
  const barCausticMin = barT[2] + barT[1] + barT[0] - Math.hypot(barT[0], barT[1])
  expect(Math.abs(barCausticMin - 12.0)).toBeLessThan(0.15)

  // Unreachable search-baseline uniforms stay removed from the bar WGSL.
  expect(shaders.bar.wgsl).not.toContain('uSearchBaselineTransmission')
  expect(shaders.bar.wgsl).not.toContain('uSearchBaselineFill')
  expect(shaders.bar.wgsl).not.toContain('uSearchBaselineBlur')
})

it('grows uniform two-scale card blur across 68..160 pt, holds above 160 pt, and keeps outer untouched', () => {
  // 44 pt and 62 pt controls (and 64 pt boundary) stay at zero blur (1-tap lod-0 fast path).
  for (const [w, h] of [
    [44, 44],
    [220, 44],
    [274, 62],
    [300, 64],
  ]) {
    expect(controlBlur(w, h)).toEqual([0, 0, 0, 0])
  }
  // Continuous onset just above 64 pt (no pop) and pinned fits at the measured sizes.
  expect(controlBlur(300, 64.5)[0]).toBeGreaterThan(0)
  expect(controlBlur(300, 64.5)[0]).toBeLessThan(0.2)

  const pinned: readonly [number, readonly [number, number, number, number]][] = [
    [68, [0.4167, 1.0252, 1.4511, 0.25]],
    [72, [0.5692, 1.2148, 1.5945, 0.25]],
    [80, [0.7775, 1.6372, 2.0079, 0.25]],
    [160, [1, 6.95, 5.333, 0.16]],
  ]
  for (const [s, expected] of pinned) {
    const actual = controlBlur(300, s)
    for (let i = 0; i < 4; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 3)
  }
  // Real cross5 -> oct9 kernel switch sits where blur.x crosses 0.999 (~91.938 pt),
  // and the piecewise high-branch formula joins with C1 derivative continuity at S = 92 pt
  // and strict monotonicity across the full 64.5..160 pt transition.
  const belowSwitch = controlBlur(300, 91.9)
  const aboveSwitch = controlBlur(300, 91.96)
  expect(belowSwitch[0]).toBeLessThan(0.999)
  expect(aboveSwitch[0]).toBeGreaterThanOrEqual(0.999)
  for (let i = 0; i < 4; i++) expect(Math.abs(aboveSwitch[i]! - belowSwitch[i]!)).toBeLessThan(0.05)
  const below92 = controlBlur(300, 91.99)
  const at92 = controlBlur(300, 92)
  const above92 = controlBlur(300, 92.01)
  for (let i = 0; i < 4; i++) expect(Math.abs(above92[i]! - below92[i]!)).toBeLessThan(0.05)
  // C1 slope match at S = 92 pt (eliminates the previous 2.67x derivative kink).
  for (const idx of [1, 2] as const) {
    const slopeLeft = (at92[idx]! - below92[idx]!) / 0.01
    const slopeRight = (above92[idx]! - at92[idx]!) / 0.01
    expect(slopeRight / slopeLeft).toBeGreaterThan(0.98)
    expect(slopeRight / slopeLeft).toBeLessThan(1.02)
  }
  const secantLeft = (controlBlur(300, 92)[1] - controlBlur(300, 88)[1]) / 4
  const secantRight = (controlBlur(300, 96)[1] - controlBlur(300, 92)[1]) / 4
  expect(secantRight / secantLeft).toBeLessThan(1.45)
  // Strictly monotonic offsetPt and texelPt across 65..160 pt.
  for (let s = 65; s < 160; s += 1) {
    const a = controlBlur(300, s)
    const b = controlBlur(300, s + 1)
    expect(b[1]).toBeGreaterThan(a[1])
    expect(b[2]).toBeGreaterThan(a[2])
  }
  // Half-resolution pyramid ceiling at DPR 3 (physicalPixelsPerPoint = 1.5): lod <= 3.0 (full-res lod <= 4.0).
  const maxTexelPt = controlBlur(300, 160)[2]
  expect(maxTexelPt).toBeLessThanOrEqual(5.334)
  expect(Math.log2(maxTexelPt * 1.5)).toBeLessThanOrEqual(3.0)

  // Transpose-invariant and held flat at the 160 pt plateau for all larger sizes (validated 200-320 pt).
  expect(controlBlur(80, 300)).toEqual(controlBlur(300, 80))
  expect(controlBlur(120, 300)).toEqual(controlBlur(300, 120))
  expect(controlBlur(300, 220)).toEqual(controlBlur(300, 160))
  expect(controlBlur(300, 320)).toEqual(controlBlur(300, 160))

  // controlBackdropBlur has exactly one declaration and one call site (inside inner, guarded
  // by effControlBlur.x > 0f) and uses an 8-tap octagonal ring on blur.x >= 0.999.
  const occurrences = shaders.bar.wgsl.match(/controlBackdropBlur\(/g) ?? []
  expect(occurrences).toHaveLength(2)
  expect(shaders.bar.wgsl).toContain('fn controlBackdropBlur(')
  expect(shaders.bar.wgsl).toContain('(effControlBlur.x > 0f)')
  expect(shaders.bar.wgsl).toContain('let o = oPt * pointToUv;')
  expect(shaders.bar.wgsl).toContain('let od = o * 0.70710678f;')
  expect(shaders.bar.wgsl).toContain('materialMip(uv, lod)')
  expect(shaders.menu.wgsl).not.toContain('controlBackdropBlur')

  // Explicit appearance flag uControlRim_slot.z (0 = light, 1 = dark) invariant check.
  expect(controlRimUniform('light')[2]).toBe(0)
  expect(controlRimUniform('dark')[2]).toBe(1)

  // Behavioural evaluation of the actual WGSL controlBackdropBlur ramp and its call-site
  // edgeDist argument (extracts and executes the shader's scalar `let` statements directly
  // rather than mirroring constants in JS, so mutations to constants, mix direction, halfShort
  // min/max, smoothstep edges, lod expression, or call-site edgeDist all fail).
  const rampBlockMatch = shaders.bar.wgsl.match(
    /fn controlBackdropBlur\([\s\S]*?if \(blur\.x >= 0\.999f\) \{\n([\s\S]*?)\n\s*let o = oPt \* pointToUv;/,
  )
  expect(rampBlockMatch).not.toBeNull()
  const callMatch = shaders.bar.wgsl.match(
    /inner = controlBackdropBlur\([^,]+,\s*pointToUv,\s*physicalPixelsPerPoint,\s*([^;]+)\);/,
  )
  expect(callMatch).not.toBeNull()

  const rampLets = rampBlockMatch![1]
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(line => {
      const m = line.match(/^let\s+([A-Za-z_]\w*)\s*=\s*(.+);$/)
      expect(m, `unexpected WGSL statement in controlBackdropBlur ramp: ${line}`).not.toBeNull()
      return [m![1], m![2]] as const
    })
  const callEdgeDistExpr = callMatch![1].trim()

  const evalWgslScalar = (expr: string, env: Record<string, number>): number => {
    const tokens =
      expr.match(/\d+(?:\.\d+)?(?:e[-+]?\d+)?f?|[A-Za-z_][\w.]*|<=|>=|[<>+\-*/(),]/g) ?? []
    expect(tokens.join('')).toBe(expr.replace(/\s+/g, ''))
    let pos = 0
    const peek = () => tokens[pos]
    const next = () => tokens[pos++]
    const parseCmp = (): number => {
      let v = parseAdd()
      while (peek() === '<' || peek() === '>' || peek() === '<=' || peek() === '>=') {
        const op = next()
        const r = parseAdd()
        v =
          op === '<'
            ? Number(v < r)
            : op === '>'
              ? Number(v > r)
              : op === '<='
                ? Number(v <= r)
                : Number(v >= r)
      }
      return v
    }
    const parseAdd = (): number => {
      let v = parseMul()
      while (peek() === '+' || peek() === '-') {
        const op = next()
        const r = parseMul()
        v = op === '+' ? v + r : v - r
      }
      return v
    }
    const parseMul = (): number => {
      let v = parseUnary()
      while (peek() === '*' || peek() === '/') {
        const op = next()
        const r = parseUnary()
        v = op === '*' ? v * r : v / r
      }
      return v
    }
    const parseUnary = (): number => {
      if (peek() === '-') {
        next()
        return -parseUnary()
      }
      return parsePrimary()
    }
    const parsePrimary = (): number => {
      const tok = next()
      if (tok === '(') {
        const v = parseCmp()
        expect(next()).toBe(')')
        return v
      }
      if (/^\d/.test(tok)) return Number(tok.replace(/f$/, ''))
      if (peek() === '(') {
        next()
        const args: number[] = []
        if (peek() !== ')') {
          args.push(parseCmp())
          while (peek() === ',') {
            next()
            args.push(parseCmp())
          }
        }
        expect(next()).toBe(')')
        switch (tok) {
          case 'min':
            return Math.min(args[0], args[1])
          case 'max':
            return Math.max(args[0], args[1])
          case 'clamp':
            return Math.min(args[2], Math.max(args[1], args[0]))
          case 'mix':
            return args[0] + (args[1] - args[0]) * args[2]
          case 'smoothstep': {
            const t = Math.max(0, Math.min(1, (args[2] - args[0]) / (args[1] - args[0])))
            return t * t * (3 - 2 * t)
          }
          case 'pow':
            return args[0] ** args[1]
          case 'log2':
            return Math.log2(args[0])
          case 'select':
            return args[2] !== 0 ? args[1] : args[0]
          default:
            throw new Error(`Unsupported WGSL builtin: ${tok}`)
        }
      }
      if (tok in env) return env[tok]
      throw new Error(`Unknown WGSL identifier: ${tok}`)
    }
    const result = parseCmp()
    expect(pos).toBe(tokens.length)
    return result
  }

  const evalBackdropBlur = (
    w: number,
    h: number,
    edgeDistPt: number,
    appearance: 'dark' | 'light' = 'dark',
    dpr = 3,
  ) => {
    const [, blurY, blurZ] = controlBlur(w, h)
    const rim = controlRimUniform(appearance)
    const callEnv: Record<string, number> = { signedPt_1: -edgeDistPt }
    const edgeDist = evalWgslScalar(callEdgeDistExpr, callEnv)
    const env: Record<string, number> = {
      effHalfShort: Math.min(w, h) * 0.5,
      'global.uControlRim_slot.z': rim[2],
      'blur.y': blurY,
      'blur.z': blurZ,
      edgeDist,
      physicalPixelsPerPoint: dpr * 0.5,
    }
    for (const [name, rhs] of rampLets) {
      env[name] = evalWgslScalar(rhs, env)
    }
    return {
      edgeDist,
      halfShort: env.halfShort,
      rimActive: env.rimActive,
      sHi: env.sHi,
      oRimScale: env.oRimScale,
      tRimScale: env.tRimScale,
      depthT: env.depthT,
      oPt: env.oPt,
      tPt: env.tPt,
      halfResLodDpr3: env.lod,
    }
  }

  // Call-site edgeDist must equal interior distance max(-signedPt, 0) (kills halved edgeDist).
  expect(evalBackdropBlur(300, 200, 16, 'dark').edgeDist).toBe(16)
  expect(evalBackdropBlur(300, 200, 98, 'dark').edgeDist).toBe(98)
  expect(evalBackdropBlur(300, 200, -5, 'dark').edgeDist).toBe(0)

  // S <= 92 pt: rimActive = 0 -> kernel scales stay strictly 1.0 in BOTH dark and light,
  // while S = 96 pt activates the ramp (pins the 92 pt lower edge).
  for (const app of ['dark', 'light'] as const) {
    for (const s of [80, 91.95, 92]) {
      const r = evalBackdropBlur(300, s, 16, app)
      expect(r.oRimScale).toBe(1)
      expect(r.tRimScale).toBe(1)
      expect(r.oPt).toBeCloseTo(controlBlur(300, s)[1], 6)
      expect(r.tPt).toBeCloseTo(controlBlur(300, s)[2], 6)
    }
    expect(evalBackdropBlur(300, 96, 16, app).oRimScale).toBeLessThan(1)
  }

  // Rim scales ramp across 92..104 pt to 0.48 / 0.58 at 104 pt, relax monotonically across
  // 104..148 pt, and hold >= 148 pt (0.785 dark / 0.76 light, dark oCtrScale 0.968, tRimScale = 1.00).
  expect(evalBackdropBlur(300, 98, 16, 'dark').oRimScale).toBeGreaterThan(0.48)
  expect(evalBackdropBlur(300, 98, 16, 'dark').oRimScale).toBeLessThan(1)
  expect(evalBackdropBlur(300, 104, 16, 'dark').oRimScale).toBeCloseTo(0.48, 6)
  expect(evalBackdropBlur(300, 104, 16, 'light').oRimScale).toBeCloseTo(0.48, 6)
  expect(evalBackdropBlur(300, 104, 16, 'dark').tRimScale).toBeCloseTo(0.58, 6)
  expect(evalBackdropBlur(300, 120, 16, 'dark').oRimScale).toBeGreaterThan(0.48)
  expect(evalBackdropBlur(300, 120, 16, 'dark').oRimScale).toBeLessThan(0.785)
  expect(evalBackdropBlur(300, 120, 16, 'dark').tRimScale).toBeGreaterThan(0.58)
  expect(evalBackdropBlur(300, 120, 16, 'dark').tRimScale).toBeLessThan(1)
  expect(evalBackdropBlur(300, 144, 16, 'dark').tRimScale).toBeLessThan(1)
  expect(evalBackdropBlur(300, 148, 16, 'dark').oRimScale).toBeCloseTo(0.785, 6)
  expect(evalBackdropBlur(300, 148, 16, 'light').oRimScale).toBeCloseTo(0.76, 6)
  expect(evalBackdropBlur(300, 148, 16, 'dark').tRimScale).toBe(1)
  expect(evalBackdropBlur(300, 160, 16, 'dark').oRimScale).toBeCloseTo(0.785, 6)
  expect(evalBackdropBlur(300, 160, 16, 'light').oRimScale).toBeCloseTo(0.76, 6)
  expect(evalBackdropBlur(300, 160, 16, 'dark').tRimScale).toBe(1)
  expect(evalBackdropBlur(300, 160, 16, 'light').tRimScale).toBe(1)

  // Rim-to-centre monotonicity: rim must be sharper than mid, and mid sharper than centre
  // (kills inverted mix(1f, oRimScale, depthT) and mix(1f, tRimScale, depthT) ramps).
  for (const app of ['dark', 'light'] as const) {
    for (const s of [104, 120, 136, 148, 160, 200, 240, 320]) {
      const hs = s * 0.5
      const rim = evalBackdropBlur(300, s, 8, app)
      const mid = evalBackdropBlur(300, s, hs * 0.4, app)
      const ctr = evalBackdropBlur(300, s, hs, app)
      expect(rim.oPt).toBeLessThan(mid.oPt)
      expect(mid.oPt).toBeLessThan(ctr.oPt)
      const expectedCtrScale = app === 'dark' ? 1 - 0.032 * ctr.sHi : 1
      expect(ctr.oPt).toBeCloseTo(controlBlur(300, s)[1] * expectedCtrScale, 6)
    }
    for (const s of [104, 120, 136]) {
      const r = evalBackdropBlur(300, s, 8, app)
      const c = evalBackdropBlur(300, s, s * 0.5, app)
      expect(r.tPt).toBeLessThan(c.tPt)
      expect(r.halfResLodDpr3).toBeLessThan(c.halfResLodDpr3)
    }
  }

  for (const app of ['dark', 'light'] as const) {
    for (const [w, h] of [
      [300, 104],
      [300, 120],
      [300, 136],
      [300, 148],
      [300, 160],
      [300, 200],
      [358, 200],
      [200, 410],
      [300, 240],
      [300, 320],
    ]) {
      const hs = Math.min(w, h) * 0.5
      for (const d of [0, 8, 16, 24, 40, hs * 0.98, hs]) {
        const r = evalBackdropBlur(w, h, d, app)
        expect(r.halfShort).toBe(hs)
        expect(r.tRimScale).toBeLessThanOrEqual(1)
        expect(r.halfResLodDpr3).toBeLessThanOrEqual(3.0)
      }
      // Ramp onset at u = 0.06, concave rise at midpoint u = 0.52, and C1 plateau end at u = 0.98
      expect(evalBackdropBlur(w, h, hs * 0.06, app).depthT).toBeCloseTo(0, 6)
      expect(evalBackdropBlur(w, h, hs * 0.52, app).depthT).toBeCloseTo(1 - 0.5 ** 1.6, 5)
      expect(evalBackdropBlur(w, h, hs * 0.9, app).depthT).toBeLessThan(1)
      expect(evalBackdropBlur(w, h, hs * 0.98, app).depthT).toBeCloseTo(1, 6)
      expect(evalBackdropBlur(w, h, hs, app).depthT).toBe(1)
      // C1 slope vanishes approaching u = 0.98 from below
      const slopeEnd =
        (evalBackdropBlur(w, h, hs * 0.98, app).depthT -
          evalBackdropBlur(w, h, hs * 0.979, app).depthT) /
        0.001
      expect(slopeEnd).toBeLessThan(0.05)
    }
  }
  // Non-square cards sharing short side S = 200 pt (300x200, 358x200, 200x410) have identical
  // halfShort, depthT, scales, oPt, tPt, and lod (kills halfShort = max(z, w)).
  for (const d of [16, 24, 40, 60, 80, 100]) {
    expect(evalBackdropBlur(358, 200, d, 'dark')).toEqual(evalBackdropBlur(300, 200, d, 'dark'))
    expect(evalBackdropBlur(200, 410, d, 'light')).toEqual(evalBackdropBlur(300, 200, d, 'light'))
  }
  // At d = 16 pt, oPt shrinks monotonically as S grows 160 -> 200 -> 240 -> 300 (300x320)
  // while tPt stays at 5.333 (same half-res lod ~2.9999 at DPR 3 as uniform blur),
  // with smooth 4 pt steps (< 0.8%).
  const expectedUniformLodDpr3 = Math.log2(5.333 * 1.5)
  for (const app of ['dark', 'light'] as const) {
    let prev16 = evalBackdropBlur(300, 160, 16, app)
    expect(prev16.halfResLodDpr3).toBeCloseTo(expectedUniformLodDpr3, 5)
    for (let s = 164; s <= 200; s += 4) {
      const cur = evalBackdropBlur(300, s, 16, app)
      expect(cur.oPt).toBeLessThan(prev16.oPt)
      expect(cur.tPt).toBeCloseTo(5.333, 6)
      expect(cur.halfResLodDpr3).toBeCloseTo(expectedUniformLodDpr3, 5)
      expect((prev16.oPt - cur.oPt) / prev16.oPt).toBeLessThan(0.008)
      prev16 = cur
    }
    expect(evalBackdropBlur(300, 240, 16, app).oPt).toBeLessThan(
      evalBackdropBlur(300, 200, 16, app).oPt,
    )
    expect(evalBackdropBlur(300, 320, 16, app).oPt).toBeLessThan(
      evalBackdropBlur(300, 240, 16, app).oPt,
    )
  }
  // Dark large-control size darkening must read transmitted c_4 rather than un-refracted uv_13,
  // otherwise blind-zone features leak un-refracted bright ghosts onto dark cards.
  expect(shaders.bar.wgsl).toContain('P = P - effControlSize.x * c_4 * c_4;')
  expect(shaders.bar.wgsl).not.toContain('let sizeBackdrop = materialMip(uv_13')
  // Large-control 2D tangential radial lens pull: gated strictly on S > 64 pt (effControlBlur.x > 0f),
  // using per-member normalized coordinates on multi-member morph fields and single-region coordinates otherwise.
  expect(shaders.bar.wgsl).toContain(
    'let radialGain = 0.5f * clamp(effControlBlur.x / 0.4f, 0f, 1f);',
  )
  expect(shaders.bar.wgsl).toContain(
    'let u_perp = effNormCoord - dot(effNormCoord, _e265) * _e265;',
  )
  expect(shaders.bar.wgsl).toContain('_e267 = materialTransmission(_e264, n_trans, _e266);')
  expect(shaders.menu.wgsl).not.toContain('radialGain')
  // Multi-member morph fields derive per-pixel optics via initMorphOptics while single-region
  // surfaces retain direct uniform reads.
  expect(shaders.bar.wgsl).toContain('fn initMorphOptics(point: vec2<f32>)')
  expect(shaders.bar.wgsl).toContain('fn evalControlBlur(side: f32) -> vec4<f32>')
  expect(shaders.bar.wgsl).toContain('fn evalControlTransmission(side: f32) -> vec4<f32>')
  expect(shaders.bar.wgsl).toContain(
    'fn evalControlSize(side: f32, isDark: bool, isSearch: bool) -> vec4<f32>',
  )
  expect(shaders.bar.wgsl).toContain('let kw = global.uMorphParams_slot.y * 0.5f;')

  // CPU reference check of the tangential radial pull direction & gating:
  // on the top straight edge (n = (0, -1)), u_perp = (p.x / halfW, 0), pulling outward
  // proportionally to x/halfW at k = 0.50 for S >= 68 pt and 0 for S <= 64 pt.
  const radialShiftX = (w: number, h: number, px: number) => {
    const blurX = controlBlur(w, h)[0]
    if (blurX <= 0) return 0
    const gain = 0.5 * Math.min(1, blurX / 0.4)
    return gain * (px / (w * 0.5))
  }
  expect(radialShiftX(274, 62, 100)).toBe(0)
  expect(radialShiftX(300, 64, 100)).toBe(0)
  expect(radialShiftX(300, 80, 0)).toBe(0)
  expect(radialShiftX(300, 80, 75)).toBeCloseTo(0.25, 6)
  expect(radialShiftX(300, 80, -75)).toBeCloseTo(-0.25, 6)

  // Two-scale light-bar fill:
  // 1. Recipe invariant: the > 12f gate relies on light-bar being the ONLY
  //    recipe above 12 while every other recipe (including SEARCH_FIELD_RECIPE) stays <= 12.
  const gateMatch = shaders.bar.wgsl.match(/if \(global\.uMaterialBlurFill_slot\.x > ([\d.]+)f\)/)
  expect(gateMatch).not.toBeNull()
  const gate = Number(gateMatch![1])
  for (const [key, row] of Object.entries(recipes)) {
    const blurFillX = row.blurFill[0]
    if (key === 'light-bar') expect(blurFillX).toBeGreaterThan(gate)
    else expect(blurFillX).toBeLessThanOrEqual(gate)
  }
  expect(SEARCH_FIELD_RECIPE.light.blurFill[0]).toBeLessThanOrEqual(gate)
  expect(SEARCH_FIELD_RECIPE.dark.blurFill[0]).toBeLessThanOrEqual(gate)
  for (const surface of ['bar', 'searchField', 'menu'] as const) {
    for (const appearance of ['light', 'dark'] as const) {
      const bf0 = materialUniformValues(surface, appearance).uMaterialBlurFill[0]
      if (surface === 'bar' && appearance === 'light') expect(bf0).toBeGreaterThan(gate)
      else expect(bf0).toBeLessThanOrEqual(gate)
    }
  }
  expect(shaders.menu.wgsl).not.toContain('uMaterialBlurFill_slot.x >')

  // 2. WGSL-parsed constant & JS box-filter model check (does not execute WGSL on GPU):
  //    verify coreTexelPt is calibrated to ~10.67 pt (unclamped across DPR 1/2/3 and avoiding
  //    half-res mip 5 at DPR 3), flat-field unity, and tighter B/W step halo than the 71.3 pt tail.
  const coreMatch = shaders.bar.wgsl.match(/log2\(max\(1f, \(([\d.]+)f \* ppp\)\)\)/)
  const o1Match = shaders.bar.wgsl.match(
    /let o1 = \(vec2<f32>\(([-.\d]+)f, ([-.\d]+)f\) \* ptToUv\);/,
  )
  const o2Match = shaders.bar.wgsl.match(
    /let o2 = \(vec2<f32>\(([-.\d]+)f, ([-.\d]+)f\) \* ptToUv\);/,
  )
  const mixMatch = shaders.bar.wgsl.match(
    /return mix\(core, materialMip\(uv, min\(lod, maxLod\)\), ([\d.]+)f\);/,
  )
  expect(coreMatch && o1Match && o2Match && mixMatch).toBeTruthy()
  const coreTexelPt = Number(coreMatch![1])
  const tapsX = [
    Number(o1Match![1]),
    -Number(o1Match![1]),
    Number(o2Match![1]),
    -Number(o2Match![1]),
  ]
  const tailMix = Number(mixMatch![1])

  // Calibrated core footprint (~10.67 pt): unclamped by max(1, ...) at DPR 1/2/3 and <= mip 4 at DPR 3
  expect(coreTexelPt).toBeGreaterThan(10.5)
  expect(coreTexelPt).toBeLessThan(10.8)
  for (const [dpr, expectedLod] of [
    [1, Math.log2(10.666667 * 0.5)],
    [2, Math.log2(10.666667 * 1.0)],
    [3, 4.0],
  ] as const) {
    const ppp = dpr * 0.5
    expect(coreTexelPt * ppp).toBeGreaterThan(1)
    const coreLod = Math.log2(Math.max(1, coreTexelPt * ppp))
    expect(coreLod).toBeCloseTo(expectedLod, 4)
    if (dpr === 3) expect(coreLod).toBeLessThanOrEqual(4.0001)
  }

  // Exact 1D B/W step response (box-filtered at coreTexelPt vs wide 71.3 pt tail):
  const boxStep = (xPt: number, widthPt: number) =>
    Math.min(1, Math.max(0, (xPt + widthPt * 0.5) / widthPt))
  const twoScaleStep = (xPt: number) => {
    const core = tapsX.reduce((s, ox) => s + boxStep(xPt + ox, coreTexelPt), 0) / tapsX.length
    const tail = boxStep(xPt, 71.3)
    return (1 - tailMix) * core + tailMix * tail
  }
  expect(twoScaleStep(-60)).toBeCloseTo(0, 6)
  expect(twoScaleStep(60)).toBeCloseTo(1, 6)
  // On the dark side near the step (dx = -25, -15 pt), two-scale fill cuts white bleed substantially vs tail
  expect(boxStep(-25, 71.3) - twoScaleStep(-25)).toBeGreaterThan(0.1)
  expect(boxStep(-15, 71.3) - twoScaleStep(-15)).toBeGreaterThan(0.12)
  // Preserves some soft wide tail at dx = -25 pt (strictly > 0, not a hard step)
  expect(twoScaleStep(-25)).toBeGreaterThan(0.03)
  expect(twoScaleStep(-25)).toBeLessThan(0.08)

  // Dark-bar two-scale crawl-free fill (gated strictly on uControlRim_slot.z > 0.5f):
  // matches light-bar's 5-tap (4, 12) core at half-res mip 4 (one wider tail read, exact 32 pt
  // and 16 pt Fourier nulls) mixed 70/30 with the wide lod+1 tail (~6.74 at DPR 3) so point
  // lights and white text avoid the wide (±4, ±20) 4-copy ghosting while preserving native
  // ~40 pt B/W step width and +1-tap GPU cost.
  const darkFillBlock = shaders.bar.wgsl.match(
    /if \(global\.uControlRim_slot\.z > 0\.5f\) \{\n([\s\S]*?)\n    \}\n    let level =/,
  )
  expect(darkFillBlock).not.toBeNull()
  const do1M = darkFillBlock![1].match(
    /let o1 = \(vec2<f32>\(([-.\d]+)f, ([-.\d]+)f\) \* ptToUv\);/,
  )
  const do2M = darkFillBlock![1].match(
    /let o2 = \(vec2<f32>\(([-.\d]+)f, ([-.\d]+)f\) \* ptToUv\);/,
  )
  const dmixM = darkFillBlock![1].match(
    /return mix\(core, materialMip\(uv, min\(\(lod \+ 1f\), maxLod\)\), ([\d.]+)f\);/,
  )
  expect(do1M && do2M && dmixM).toBeTruthy()
  const darkTapsX = [Number(do1M![1]), -Number(do1M![1]), Number(do2M![1]), -Number(do2M![1])]
  const darkTapsY = [Number(do1M![2]), -Number(do1M![2]), Number(do2M![2]), -Number(do2M![2])]
  expect(Number(dmixM![1])).toBeCloseTo(0.3, 4)
  for (const periodPt of [32, 16]) {
    const respX = darkTapsX.reduce((s, ox) => s + Math.cos((2 * Math.PI * ox) / periodPt), 0) / 4
    const respY = darkTapsY.reduce((s, oy) => s + Math.cos((2 * Math.PI * oy) / periodPt), 0) / 4
    expect(Math.abs(respX)).toBeLessThan(1e-5)
    expect(Math.abs(respY)).toBeLessThan(1e-5)
  }
})

it('evaluates WGSL per-member morph optics formulas numerically equal to TypeScript across sizes and pins 120 pt blur', () => {
  // Pin the C1 controlBlur(300, 120) curve values explicitly.
  const b120 = controlBlur(300, 120)
  expect(b120[0]).toBe(1)
  expect(b120[1]).toBeCloseTo(5.197128, 5)
  expect(b120[2]).toBeCloseTo(4.266816, 5)
  expect(b120[3]).toBeCloseTo(0.16, 6)

  // Extract the actual WGSL function bodies from shaders.bar.wgsl and evaluate them numerically
  // in JS so any constant or formula drift between shaders.ts and controlRim.ts fails loudly.
  const extractFn = (name: string) => {
    const m = shaders.bar.wgsl.match(
      new RegExp(`fn ${name}\\(([^)]*)\\) -> vec4<f32> \\{([\\s\\S]*?)\\n\\}`),
    )
    expect(m, `missing WGSL fn ${name}`).not.toBeNull()
    return { params: m![1]!, body: m![2]! }
  }
  const wgslToJs = (body: string) =>
    body
      .replace(/\blet\b/g, 'const')
      .replace(/(\d+(?:\.\d+)?)f\b/g, '$1')
      .replace(/vec4<f32>\(/g, 'vec4(')
  const runtimeHelpers = {
    vec4: (a: number, b?: number, c?: number, d?: number) =>
      b === undefined ? [a, a, a, a] : [a, b, c!, d!],
    min: Math.min,
    max: Math.max,
    pow: Math.pow,
    clamp: (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)),
    select: (fVal: number, tVal: number, cond: boolean) => (cond ? tVal : fVal),
  }
  const compileWgslVec4 = <A extends unknown[]>(name: string, argNames: string[]) => {
    const { body } = extractFn(name)
    const fn = new Function(...Object.keys(runtimeHelpers), ...argNames, wgslToJs(body)) as (
      ...args: unknown[]
    ) => number[]
    return (...args: A) => fn(...Object.values(runtimeHelpers), ...args)
  }

  const wgslEvalBlur = compileWgslVec4<[number]>('evalControlBlur', ['side'])
  const wgslEvalTrans = compileWgslVec4<[number]>('evalControlTransmission', ['side'])
  const wgslEvalSize = compileWgslVec4<[number, boolean, boolean]>('evalControlSize', [
    'side',
    'isDark',
    'isSearch',
  ])

  const sizes = [36, 44, 56, 62, 64, 68, 72, 80, 88, 92, 96, 104, 120, 136, 148, 160, 200, 240, 320]
  for (const s of sizes) {
    const w = Math.max(300, s)
    const tsBlur = controlBlur(w, s)
    const shBlur = wgslEvalBlur(s)
    for (let k = 0; k < 4; k++) expect(shBlur[k]).toBeCloseTo(tsBlur[k]!, 5)

    const tsTrans = controlTransmission(w, s)
    const shTrans = wgslEvalTrans(s)
    for (let k = 0; k < 4; k++) expect(shTrans[k]).toBeCloseTo(tsTrans[k]!, 5)

    for (const appearance of ['dark', 'light'] as const) {
      const isDark = appearance === 'dark'
      for (const isSearch of [false, true]) {
        const tsSize = [
          controlSizeResponse(appearance, w, s),
          controlShadowScale(appearance, w, s),
          controlBoundarySizeResponse(appearance, w, s),
          isSearch ? 1 : controlOpticalScale(w, s),
        ]
        const shSize = wgslEvalSize(s, isDark, isSearch)
        for (let k = 0; k < 4; k++) expect(shSize[k]).toBeCloseTo(tsSize[k]!, 5)
      }
    }
  }

  // Verify initMorphOptics extracts kw = blendRadius * 0.5 and routes effRest/effLive into the
  // three WGSL evaluators, then evaluate the extracted finite-support ownership weighting.
  const initMatch = shaders.bar.wgsl.match(
    /fn initMorphOptics\(point: vec2<f32>\) \{([\s\S]*?)\n\}/,
  )
  expect(initMatch).not.toBeNull()
  const initBody = initMatch![1]!
  const kwMatch = initBody.match(/let kw = global\.uMorphParams_slot\.y \* ([\d.]+)f;/)
  expect(kwMatch).not.toBeNull()
  const kwScale = Number(kwMatch![1])
  expect(kwScale).toBe(0.5)
  expect(initBody).toContain('effControlSize = evalControlSize(effLive, isDark, isSearch);')
  expect(initBody).toContain('evalControlTransmission(effLive)')
  expect(initBody).toContain('evalControlBlur(effRest)')

  type Member = { cx: number; cy: number; hw: number; hh: number; r: number; rest?: number }
  const sdMember = (px: number, py: number, m: Member) => {
    const qx = Math.abs(px - m.cx) - m.hw + m.r
    const qy = Math.abs(py - m.cy) - m.hh + m.r
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - m.r
  }
  const evalMorph = (px: number, py: number, members: readonly Member[], blendRadius: number) => {
    const dists = members.map(m => sdMember(px, py, m))
    const bMin = Math.min(...dists)
    const kw = blendRadius * kwScale
    let wSum = 0,
      liveSum = 0,
      restSum = 0,
      nxSum = 0,
      nySum = 0
    for (let i = 0; i < members.length; i++) {
      const m = members[i]!
      const diff = dists[i]! - bMin
      const w = kw <= 0.001 ? (diff <= 0.0001 ? 1 : 0) : Math.max(0, 1 - diff / kw) ** 2
      if (w > 0) {
        const liveSide = Math.min(m.hw, m.hh) * 2
        const restSide = m.rest ?? liveSide
        wSum += w
        liveSum += w * liveSide
        restSum += w * restSide
        nxSum += w * ((px - m.cx) / Math.max(m.hw, 0.001))
        nySum += w * ((py - m.cy) / Math.max(m.hh, 0.001))
      }
    }
    const effLive = liveSum / wSum
    const effRest = restSum / wSum
    return {
      effLive,
      effRest,
      effNorm: [nxSum / wSum, nySum / wSum] as const,
      blur: wgslEvalBlur(effRest),
      trans: wgslEvalTrans(effLive),
    }
  }

  // Separated mixed-size group: 300x160 card and 220x44 button, gap = 40 pt > blendRadius/2.
  const card160: Member = { cx: 195, cy: 200, hw: 150, hh: 80, r: 22, rest: 160 }
  const btn44: Member = { cx: 195, cy: 342, hw: 110, hh: 22, r: 22, rest: 44 }
  const blend = 23.5
  for (const [px, py] of [
    [195, 200],
    [195, 279],
    [100, 140],
    [195, 342],
    [195, 321],
    [120, 342],
  ] as const) {
    const ab = evalMorph(px, py, [card160, btn44], blend)
    const ba = evalMorph(px, py, [btn44, card160], blend)
    expect(ab.effLive).toBeCloseTo(ba.effLive, 10)
    expect(ab.effRest).toBeCloseTo(ba.effRest, 10)
    expect(ab.blur).toEqual(ba.blur)
    expect(ab.trans).toEqual(ba.trans)
  }
  for (const py of [121, 200, 279]) {
    const r = evalMorph(195, py, [btn44, card160], blend)
    expect(r.blur.map(v => +v.toFixed(5))).toEqual(controlBlur(300, 160).map(v => +v.toFixed(5)))
    expect(r.trans.map(v => +v.toFixed(5))).toEqual(
      controlTransmission(300, 160).map(v => +v.toFixed(5)),
    )
  }
  for (const py of [321, 342, 363]) {
    const r = evalMorph(195, py, [card160, btn44], blend)
    expect(r.blur).toEqual([0, 0, 0, 0])
    expect(r.trans.map(v => +v.toFixed(5))).toEqual(
      controlTransmission(220, 44).map(v => +v.toFixed(5)),
    )
  }

  // Merged mixed-size group: gap = 6 pt < blendRadius/2 transitions monotonically across neck.
  const btnMerged: Member = { cx: 195, cy: 308, hw: 22, hh: 22, r: 22, rest: 44 }
  let prevSide = 160
  for (let py = 276; py <= 290; py += 2) {
    const ab = evalMorph(195, py, [card160, btnMerged], blend)
    const ba = evalMorph(195, py, [btnMerged, card160], blend)
    expect(ab.effLive).toBeCloseTo(ba.effLive, 10)
    expect(ab.effLive).toBeLessThanOrEqual(prevSide + 1e-9)
    prevSide = ab.effLive
  }
  expect(prevSide).toBeLessThan(80)
})
