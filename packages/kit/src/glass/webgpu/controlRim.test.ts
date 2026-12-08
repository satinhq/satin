import { expect, it } from 'vitest'
import {
  CONTROL_SPECULAR,
  CONTROL_INTERIOR_SHADE,
  CONTROL_RIM_LOW_LUMA_GAIN,
  CONTROL_RIM_HIGH_LUMA_GAIN,
  controlRimUniform,
  controlSizeResponse,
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
    [120, [1, 5.3554, 4.6237, 0.16]],
    [160, [1, 6.95, 5.333, 0.16]],
  ]
  for (const [s, expected] of pinned) {
    const actual = controlBlur(300, s)
    for (let i = 0; i < 4; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 3)
  }
  // Real cross5 -> oct9 kernel switch sits where blur.x crosses 0.999 (~91.938 pt),
  // and the piecewise high-branch formula joins smoothly at S = 92 pt.
  const belowSwitch = controlBlur(300, 91.9)
  const aboveSwitch = controlBlur(300, 91.96)
  expect(belowSwitch[0]).toBeLessThan(0.999)
  expect(aboveSwitch[0]).toBeGreaterThanOrEqual(0.999)
  for (let i = 0; i < 4; i++) expect(Math.abs(aboveSwitch[i]! - belowSwitch[i]!)).toBeLessThan(0.05)
  const below92 = controlBlur(300, 91.99)
  const above92 = controlBlur(300, 92.01)
  for (let i = 0; i < 4; i++) expect(Math.abs(above92[i]! - below92[i]!)).toBeLessThan(0.05)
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
  // by uControlBlur_slot.x > 0f) and uses an 8-tap octagonal ring on blur.x >= 0.999.
  const occurrences = shaders.bar.wgsl.match(/controlBackdropBlur\(/g) ?? []
  expect(occurrences).toHaveLength(2)
  expect(shaders.bar.wgsl).toContain('fn controlBackdropBlur(')
  expect(shaders.bar.wgsl).toContain('(global.uControlBlur_slot.x > 0f)')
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
      'global.uShape_slot.z': w * 0.5,
      'global.uShape_slot.w': h * 0.5,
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

  // Pinned rim scales at 120 pt (0.64 / 0.75) and >= 160 pt (0.77 dark / 0.76 light, tRimScale = 1.00),
  // plus interior transition checks at 116 pt and 156 pt (kills moved 120 / 160 smoothstep edges).
  expect(evalBackdropBlur(300, 116, 16, 'dark').oRimScale).toBeGreaterThan(0.64)
  expect(evalBackdropBlur(300, 120, 16, 'dark').oRimScale).toBeCloseTo(0.64, 6)
  expect(evalBackdropBlur(300, 120, 16, 'light').oRimScale).toBeCloseTo(0.64, 6)
  expect(evalBackdropBlur(300, 120, 16, 'dark').tRimScale).toBeCloseTo(0.75, 6)
  expect(evalBackdropBlur(300, 156, 16, 'dark').tRimScale).toBeLessThan(1)
  expect(evalBackdropBlur(300, 160, 16, 'dark').oRimScale).toBeCloseTo(0.77, 6)
  expect(evalBackdropBlur(300, 160, 16, 'light').oRimScale).toBeCloseTo(0.76, 6)
  expect(evalBackdropBlur(300, 160, 16, 'dark').tRimScale).toBe(1)
  expect(evalBackdropBlur(300, 160, 16, 'light').tRimScale).toBe(1)

  // Rim-to-centre monotonicity: rim must be sharper than mid, and mid sharper than centre
  // (kills inverted mix(1f, oRimScale, depthT) and mix(1f, tRimScale, depthT) ramps).
  for (const app of ['dark', 'light'] as const) {
    for (const s of [120, 160, 200, 240, 320]) {
      const hs = s * 0.5
      const rim = evalBackdropBlur(300, s, 8, app)
      const mid = evalBackdropBlur(300, s, hs * 0.4, app)
      const ctr = evalBackdropBlur(300, s, hs, app)
      expect(rim.oPt).toBeLessThan(mid.oPt)
      expect(mid.oPt).toBeLessThan(ctr.oPt)
      expect(ctr.oPt).toBeCloseTo(controlBlur(300, s)[1], 6)
    }
    const r120 = evalBackdropBlur(300, 120, 8, app)
    const c120 = evalBackdropBlur(300, 120, 60, app)
    expect(r120.tPt).toBeLessThan(c120.tPt)
    expect(r120.halfResLodDpr3).toBeLessThan(c120.halfResLodDpr3)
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
  expect(shaders.bar.wgsl).toContain('P = P - global.uControlSize_slot.x * c_4 * c_4;')
  expect(shaders.bar.wgsl).not.toContain('let sizeBackdrop = materialMip(uv_13')
  // Large-control 2D tangential radial lens pull (Large Shapes (b)): gated strictly on
  // S > 64 pt (uControlBlur_slot.x > 0f) and single-region contours, matching physical 16e
  // shape-vs-size & shape-axis sweeps (0.00 pt on 44/62 pt rounded rects; k = 0.50 on >= 68 pt).
  expect(shaders.bar.wgsl).toContain(
    'let radialGain = 0.5f * clamp(global.uControlBlur_slot.x / 0.4f, 0f, 1f);',
  )
  expect(shaders.bar.wgsl).toContain('let u_perp = u_norm - dot(u_norm, _e265) * _e265;')
  expect(shaders.bar.wgsl).toContain('_e267 = materialTransmission(_e264, n_trans, _e266);')
  expect(shaders.menu.wgsl).not.toContain('radialGain')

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
})
