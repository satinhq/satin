import { expect, it } from 'vitest'
import { shaders } from '../../../../glass/dist/webgpu/shaders.js'

it('packs uniforms in WGSL declaration order for every shader', () => {
  for (const [name, shader] of Object.entries(shaders)) {
    const parameters = /\bstruct\s+Parameters\s*\{([^}]*)\}/.exec(shader.wgsl)?.[1]
    if (parameters === undefined) throw Error(`${name} is missing its Parameters struct`)

    const fields = parameters
      .split(',')
      .map(field => field.trim())
      .filter(Boolean)
      .map(field => /^(\w+)_slot\s*:\s*vec4\s*<\s*f32\s*>$/.exec(field)?.[1])
    // The exact bar kernel supplies this extra slot separately from the packed uniforms.
    const expected = name === 'bar' ? [...shader.uniforms, 'kernelScale'] : shader.uniforms
    expect(fields, `${name} uniform layout`).toEqual(expected)
  }
})
