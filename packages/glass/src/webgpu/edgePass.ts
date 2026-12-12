import { renderPipeline, shaderModule } from './errors.ts'
import { glassNow, glassTiming } from './profile.ts'
import { realizePipelines, type RealizeOp } from './pipelineWarmup.ts'
import {
  bindGroup,
  bindGroupLayoutOf,
  encodePass,
  viewOf,
  type Target,
  type UniformBinding,
} from './passes.ts'
import type { ScrollEdge } from './scrollEdge.ts'

const vertex = `@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {let p=array<vec2f,3>(vec2f(-1,1),vec2f(3,1),vec2f(-1,-3))[i];return vec4f(p,0,1);}`
/** Separable Gaussian in texel space; bilinear taps every `step` texels, edge-clamped (as CSS blur()).
 * size.z/size.w optionally mix in a wider Gaussian (sigma, weight); each part is normalised, so the
 * weight is its share of the result. Per axis, the mix is an approximation of the 2D mixture. */
const blurAt = `fn blurAt(pos:vec2f)->vec4f {
 let sigma=p.axis.z; let step=p.axis.w; let wide=max(p.size.z,sigma); let share=p.size.w;
 let reach=ceil(3.0*wide/step);
 var sum=vec4f(0); var weight=0.0;
 for(var i=-reach;i<=reach;i+=1.0){
  let o=i*step;
  let w=(1.0-share)*exp(-.5*(o/sigma)*(o/sigma))/sigma+share*exp(-.5*(o/wide)*(o/wide))/wide;
  let uv=clamp((pos+p.axis.xy*o)/p.size.xy,vec2f(.5)/p.size.xy,vec2f(1)-vec2f(.5)/p.size.xy);
  sum+=textureSampleLevel(source,s,uv,0)*w; weight+=w;
 }
 return sum/weight;
}`
const blur = `${vertex}
struct P { axis:vec4f, size:vec4f }
@group(0) @binding(0) var<uniform> p:P;
@group(0) @binding(1) var s:sampler;
@group(0) @binding(2) var source:texture_2d<f32>;
${blurAt}
@fragment fn fragment(@builtin(position) pos:vec4f)->@location(0) vec4f { return blurAt(pos.xy); }`
/** The edge treatment's uniforms (after the blur's `axis` and `size` in the merged pass). */
const treatmentFields = `origin:vec4f, edge:vec4f, fade:vec4f, tint:vec4f, cap:vec4f, viewportScale:vec4f, mask:array<vec4f,10>, zoomClip:vec4f, zoomRadius:vec4f, occlusion:array<vec4f,8>, occlusionRadius:array<vec4f,8>`
/** out = mix(base, saturate(mix(blurred, tint, tint.a)), mask * strength) inside the edge
 * rectangle; viewportScale.z is the saturation (1 leaves the tinted colour unchanged). */
const treat = (
  vertical: boolean,
) => `fn treat(pos:vec2f, b:vec4f${vertical ? '' : ', g:vec4f'})->vec4f {
 let point=pos/p.origin.z*p.viewportScale.xy+p.origin.xy;
 for(var index=0u;index<8u;index++){
  let window=p.occlusion[index];
  if(window.z>0){
   let radius=min(p.occlusionRadius[index].x,min(window.z,window.w)*0.5);
   let delta=abs(point-window.xy-window.zw*0.5)-window.zw*0.5+vec2f(radius);
   if(length(max(delta,vec2f(0)))+min(max(delta.x,delta.y),0)-radius<=0){return b;}
  }
 }
 if(p.zoomClip.z>0){
  let radius=min(p.zoomRadius.x,min(p.zoomClip.z,p.zoomClip.w)*0.5);
  let delta=abs(point-p.zoomClip.xy-p.zoomClip.zw*0.5)-p.zoomClip.zw*0.5+vec2f(radius);
  if(length(max(delta,vec2f(0)))+min(max(delta.x,delta.y),0)-radius>0){return b;}
 }
 let inside=point.x>=p.edge.x&&point.x<p.edge.z&&point.y>=p.edge.y&&point.y<p.edge.w;
 var mask=0.0;
 if(inside){
  mask=select(clamp((p.edge.w-point.y)/max(1e-3,p.edge.w-p.fade.x),0.0,1.0),1.0,point.y<p.fade.x);
  let count=u32(p.origin.w);
  if(count>0u){
   mask=p.mask[0].y;
   for(var index=1u;index<count;index+=1u){
    let start=p.mask[index-1u]; let end=p.mask[index];
    if(point.y>=start.x){
     let progress=clamp((point.y-start.x)/max(1e-3,end.x-start.x),0.0,1.0);
     mask=mix(start.y,end.y,progress);
    }
   }
  }
 }
${
  vertical
    ? ` // Outside the edge both masks are zero. A cap inside the edge can still
 // tint the base even where the material mask vanishes.
 if(!inside){return b;}
 var g=b;
 if(mask*p.fade.y!=0.0){
  g=round(saturate(blurAt(pos))*255.0)/255.0;
 }
`
    : ''
} let tinted=mix(g.rgb,p.tint.rgb,p.tint.a);
 let luma=dot(tinted,vec3f(.2126,.7152,.0722));
 let saturated=vec3f(luma)+(tinted-vec3f(luma))*p.viewportScale.z;
 let treated=vec4f(clamp(saturated,vec3f(0),vec3f(1)),g.a);
 let material=mix(b,treated,mask*p.fade.y);
 var capMask=0.0;
 if(inside&&p.cap.a>0.0){capMask=clamp((p.fade.w-point.y)/max(1e-3,p.fade.w-p.fade.z),0.0,1.0)*p.cap.a;}
 return vec4f(mix(material.rgb,p.cap.rgb,capMask),material.a);
}`
/** The treatment over a blurred texture (a tint-only edge passes the backdrop itself). */
const composite = `${vertex}
struct P { ${treatmentFields} }
@group(0) @binding(0) var<uniform> p:P;
@group(0) @binding(1) var s:sampler;
@group(0) @binding(2) var base:texture_2d<f32>;
@group(0) @binding(3) var blurred:texture_2d<f32>;
${treat(false)}
@fragment fn fragment(@builtin(position) pos:vec4f)->@location(0) vec4f {
 let texel=vec2i(pos.xy);
 return treat(pos.xy,textureLoad(base,texel,0),textureLoad(blurred,texel,0));
}`
/** The vertical blur and the treatment in one pass. The treatment read the vertical blur from an
 * RGBA8 target, texel for texel; here the blur is computed at the same pixel and rounded to the
 * 8-bit steps that target stored, so the treated pixel is the same. */
const blurComposite = `${vertex}
struct P { axis:vec4f, size:vec4f, ${treatmentFields} }
@group(0) @binding(0) var<uniform> p:P;
@group(0) @binding(1) var s:sampler;
@group(0) @binding(2) var source:texture_2d<f32>;
@group(0) @binding(3) var base:texture_2d<f32>;
${blurAt}
${treat(true)}
@fragment fn fragment(@builtin(position) pos:vec4f)->@location(0) vec4f {
 return treat(pos.xy,textureLoad(base,vec2i(pos.xy),0));
}`
type EdgePipelineName = keyof typeof edgeShaders
const pipelines = new WeakMap<GPUDevice, Partial<Record<EdgePipelineName, GPURenderPipeline>>>()
const edgeShaders = {
  blur: ['scroll-edge-blur', blur],
  composite: ['scroll-edge-composite', composite],
  blurComposite: ['scroll-edge-blur-composite', blurComposite],
} as const
const ALL_EDGE_PIPELINES = Object.keys(edgeShaders) as EdgePipelineName[]
function edgePipelineDescriptor(device: GPUDevice, label: string, code: string) {
  const module = shaderModule(device, { label, code })
  return {
    label,
    layout: 'auto' as const,
    vertex: { module, entryPoint: 'vertex' },
    fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' as const }] },
  }
}
function edgePipeline(device: GPUDevice, name: EdgePipelineName) {
  let entry = pipelines.get(device)
  if (!entry) {
    entry = {}
    pipelines.set(device, entry)
  }
  let pipeline = entry[name]
  if (!pipeline) {
    const [label, code] = edgeShaders[name]
    pipeline = renderPipeline(device, edgePipelineDescriptor(device, label, code))
    entry[name] = pipeline
  }
  return pipeline
}
/** Compiles the requested scroll-edge pipelines asynchronously, as the material kernels are
 * (passes.ts, prewarmKernels): the first scroll edge appears when content first scrolls under a
 * bar, and a pipeline created there compiles on the GPU queue in that frame (measured: a 1.2 s
 * first frame in a WebKit host whose shader cache had not seen the edge shader). */
export async function prewarmScrollEdges(
  device: GPUDevice,
  names: readonly EdgePipelineName[] = ALL_EDGE_PIPELINES,
  collectRealize?: RealizeOp[],
) {
  let entry = pipelines.get(device)
  if (!entry) {
    entry = {}
    pipelines.set(device, entry)
  }
  const missing = names.filter(name => !entry[name])
  if (!missing.length) return
  const realizeOps: RealizeOp[] = collectRealize ?? []
  const failures: string[] = []
  await Promise.all(
    missing.map(async name => {
      const [label, code] = edgeShaders[name]
      try {
        const started = glassNow()
        const pipeline = await device.createRenderPipelineAsync(
          edgePipelineDescriptor(device, label, code),
        )
        if (!collectRealize) glassTiming('prewarm-pipeline', started, label)
        // A scroll edge drawn meanwhile created its own pipeline synchronously: keep that one
        // and skip realizing the discarded duplicate.
        if (!entry[name]) {
          entry[name] = pipeline
          realizeOps.push({
            kind: 'render',
            pipeline,
            label,
            vertices: 3,
            entries: scratch =>
              name === 'blur'
                ? [
                    { binding: 0, resource: { buffer: scratch.edgeUniform } },
                    { binding: 1, resource: scratch.sampler },
                    { binding: 2, resource: scratch.sampledView },
                  ]
                : name === 'composite'
                  ? [
                      { binding: 0, resource: { buffer: scratch.uniform } },
                      { binding: 2, resource: scratch.sampledView },
                      { binding: 3, resource: scratch.sampledView },
                    ]
                  : [
                      { binding: 0, resource: { buffer: scratch.edgeUniform } },
                      { binding: 1, resource: scratch.sampler },
                      { binding: 2, resource: scratch.sampledView },
                      { binding: 3, resource: scratch.sampledView },
                    ],
          })
        }
      } catch (error) {
        failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }),
  )
  if (!collectRealize) await realizePipelines(device, realizeOps)
  if (failures.length)
    throw new Error(`Glass scroll-edge pipelines failed to compile: ${failures.join('; ')}`)
}
type Uniform = (values: Float32Array<ArrayBuffer>) => UniformBinding
/** Apply every overlapping scroll edge to `source` (a surface's composed backdrop,
 * covering viewport rectangle `rect` at `resolution`), using two scratch targets of
 * the same size. `source` holds the treated backdrop afterwards. */
export function encodeScrollEdges(
  encoder: GPUCommandEncoder,
  device: GPUDevice,
  uniform: Uniform,
  sampler: GPUSampler,
  source: Target,
  scratch: readonly [Target, Target],
  rect: readonly [number, number, number, number],
  resolution: number,
  edges: readonly ScrollEdge[],
  scale: readonly [number, number] = [1, 1],
) {
  const [h, v] = scratch,
    size = [source.width, source.height] as const
  const draw = (
    pipeline: GPURenderPipeline,
    output: Target,
    values: number[],
    textures: Target[],
    label: string,
  ) => {
    const group = bindGroup(device, bindGroupLayoutOf(pipeline), [
      uniform(new Float32Array(values)),
      sampler,
      ...textures.map(t => viewOf(t.texture)),
    ])
    encodePass(
      encoder,
      { colorAttachments: [{ view: viewOf(output.texture), loadOp: 'clear', storeOp: 'store' }] },
      pass => {
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.draw(3)
      },
      label,
    )
  }
  for (const edge of edges) {
    const sigmaX = (edge.sigma * resolution) / scale[0]
    const sigmaY = (edge.sigma * resolution) / scale[1]
    const wideX = ((edge.wide?.sigma ?? 0) * resolution) / scale[0]
    const wideY = ((edge.wide?.sigma ?? 0) * resolution) / scale[1]
    const share = edge.wide?.weight ?? 0
    const treatment = [
      rect[0],
      rect[1],
      resolution,
      edge.mask?.length ?? 0,
      edge.rect[0],
      edge.rect[1],
      edge.rect[0] + edge.rect[2],
      edge.rect[1] + edge.rect[3],
      edge.solid,
      edge.strength,
      edge.cap?.solid ?? 0,
      edge.cap?.end ?? 0,
      ...edge.tint,
      ...(edge.cap?.color ?? [0, 0, 0, 0]),
      ...scale,
      edge.saturation ?? 1,
      0,
      ...Array.from({ length: 10 }, (_, index) => {
        const stop = edge.mask?.[index]
        return [stop?.[0] ?? 0, stop?.[1] ?? 0, 0, 0]
      }).flat(),
      ...(edge.zoomClip?.rect ?? [0, 0, 0, 0]),
      edge.zoomClip?.radius ?? 0,
      0,
      0,
      0,
      ...Array.from(
        { length: 8 },
        (_, index) => edge.zoomOcclusions?.[index]?.rect ?? [0, 0, 0, 0],
      ).flat(),
      ...Array.from({ length: 8 }, (_, index) => [
        edge.zoomOcclusions?.[index]?.radius ?? 0,
        0,
        0,
        0,
      ]).flat(),
    ]
    // The treated backdrop is written to scratch, then copied over the source it read.
    let treated: Target
    if (edge.sigma > 0) {
      // A wide part keeps the near part's tap spacing coarse enough for its longer reach.
      const step = (near: number) => Math.max(1, near / (edge.wide ? 4 : 8))
      draw(
        edgePipeline(device, 'blur'),
        h,
        [1, 0, sigmaX, step(sigmaX), size[0], size[1], wideX, share],
        [source],
        'edge-blur',
      )
      draw(
        edgePipeline(device, 'blurComposite'),
        v,
        [0, 1, sigmaY, step(sigmaY), size[0], size[1], wideY, share, ...treatment],
        [h, source],
        'edge-blur-composite',
      )
      treated = v
    } else {
      // A tint-only edge (sigma 0, edgesUnderSurface) treats the source itself.
      draw(edgePipeline(device, 'composite'), h, treatment, [source, source], 'edge-composite')
      treated = h
    }
    encoder.copyTextureToTexture({ texture: treated.texture }, { texture: source.texture }, [
      source.width,
      source.height,
    ])
  }
}

/* The edges composed under one surface. The search field sees the content under it without the
 * search header's blur: native's field passes the row title at a 0.9 pt blur, while the header's
 * 1.5–1.75 pt blur composed under it measured 2.0–2.25 pt (reference field material). Its tint (the
 * field's dark transmission) still applies; the field's own recipe row does the diffusing. */
export function edgesUnderSurface(
  edges: readonly ScrollEdge[],
  materialProfile: 'chrome' | 'searchField' | 'menu',
): readonly ScrollEdge[] {
  if (materialProfile !== 'searchField') return edges
  return edges.map(edge => (edge.search ? { ...edge, sigma: 0 } : edge))
}
