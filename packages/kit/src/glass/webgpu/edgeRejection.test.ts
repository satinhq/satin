import { expect, it } from 'vitest'
import { prewarmScrollEdges } from '../../../../glass/dist/webgpu/edgePass.js'

it('guards vertical sampling with the existing clip, occlusion and mask tests, before cap tint', async () => {
  const sources = new Map<string, string>()
  await prewarmScrollEdges({
    createShaderModule: ({ label, code }: GPUShaderModuleDescriptor) => {
      sources.set(label!, code)
      return { getCompilationInfo: async () => ({ messages: [] }) }
    },
    createRenderPipelineAsync: async () => ({}),
  } as unknown as GPUDevice, undefined, [])
  const code = sources.get('scroll-edge-blur-composite')!
  const order = ['p.occlusion[index]', 'if(p.zoomClip.z>0)', 'if(!inside){return b;}',
    'var g=b;', 'if(mask*p.fade.y!=0.0)', 'round(saturate(blurAt(pos))*255.0)/255.0',
    'let material=mix(b,treated,mask*p.fade.y)', 'if(inside&&p.cap.a>0.0)']
  let previous = -1
  for (const token of order) {
    const index = code.indexOf(token)
    expect(index, token).toBeGreaterThan(previous)
    previous = index
  }
  expect(code.match(/blurAt\(/g)).toHaveLength(2) // definition and guarded call
  expect(sources.get('scroll-edge-composite')).not.toContain('blurAt(')
})

it('keeps all four output bytes across seams, rounded zoom masks, occlusion and cap-only pixels', () => {
  // The blur and colour response are unchanged. Use an adversarial treated value
  // independent of the base to detect any premature rejection of a contributing tap.
  const insideRound = (x: number, y: number, radius: number) =>
    Math.hypot(Math.max(0, Math.abs(x) - 4 + radius), Math.max(0, Math.abs(y) - 4 + radius)) <= radius
  const mix = (a: number, b: number, t: number) => a * (1 - t) + b * t
  const base = [255, 0, 103, 47]
  const treated = [0, 255, 81, 255]
  const cap = [19, 169, 237]
  let skipped = 0
  let contributing = 0
  for (const x of [-4, -3.999, -2, 0, 3.999, 4])
    for (const y of [-4.001, -4, -3, 0, 2, 3.999, 4])
      for (const zoom of [false, true])
        for (const strength of [0, 0.01, 1])
          for (const capAlpha of [0, 0.75]) {
            const clipped = zoom && (!insideRound(x, y, 2) || insideRound(x + 5, y + 3, 1))
            const inside = x >= -4 && x < 4 && y >= -4 && y < 4
            const mask = inside ? Math.min(1, Math.max(0, (2 - y) / 4)) : 0
            const t = mask * strength
            const blend = (skip: boolean) => base.map((b, i) => {
              if (clipped || (skip && !inside)) return b
              const material = mix(b, skip && t === 0 ? b : treated[i]!, t)
              return Math.round(i === 3 ? material : mix(material, cap[i]!, inside ? capAlpha : 0))
            })
            expect(blend(true)).toEqual(blend(false))
            if (clipped || !t) skipped++
            else contributing++
          }
  expect(skipped).toBeGreaterThan(0)
  expect(contributing).toBeGreaterThan(0)
})
