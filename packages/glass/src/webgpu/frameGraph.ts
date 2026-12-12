import {
  takeSourceBands,
  takeSourcePixels,
  takeSourceReuse,
  type SourceBand,
  type SourceReuse,
} from './preparedSourcePixels.ts'
import { glassTimed } from './profile.ts'
import type { LayerDevice } from './layers.ts'
import type { Target } from './passes.ts'

type Lease<T> = { value: T; key: string; release(): void }
export type VirtualReplay = {
  render(device: GPUDevice, target: Target): void
  release(): void
}
type VirtualImage = {
  key: string
  width: number
  height: number
  target: Lease<Target>
  replay?: VirtualReplay
}
type Entry<T> = { value: T; references: number; bytes: number; generation: number }
/** Spare plane capture textures kept at most (FrameGraph.spares). */
const SPARE_CAPTURES = 2

/** A plane capture's texture (`backdrop:<plane>:<revision>:front`, Satin's production planes):
 * written in full by its upload, so a released one can serve the next capture of its size. */
const isPlaneCapture = (role: string, levels: number, sourceKey?: string) =>
  role === 'front' && levels === 1 && !!sourceKey?.startsWith('backdrop:')

/** Whether `bands` hold every row of an image `height` rows tall, in order and without gaps. */
const coversEveryRow = (bands: readonly SourceBand[], height: number) =>
  height > 0 &&
  bands.length > 0 &&
  bands.every(
    (band, index) => band.row === (index ? bands[index - 1].row + bands[index - 1].rows : 0),
  ) &&
  bands.at(-1)!.row + bands.at(-1)!.rows === height
const graphs = new WeakMap<LayerDevice, FrameGraph>()
const textureBytes = (width: number, height: number, levels: number) =>
  Array.from(
    { length: levels },
    (_, i) => Math.max(1, width >> i) * Math.max(1, height >> i) * 4,
  ).reduce((a, b) => a + b, 0)

/** One device graph, independent of presentation canvases. Immutable source keys
 * share uploads; ordered submissions reuse scratch targets and completed passes.
 * A source key identifies content, never a canvas or a mutable DOM element. */
export class FrameGraph {
  static for(owner: LayerDevice) {
    let graph = graphs.get(owner)
    if (!graph) {
      graph = new FrameGraph(owner)
      graphs.set(owner, graph)
    }
    return graph
  }
  private device?: GPUDevice
  private generation = 0
  private serial = 0
  private textures = new Map<string, Entry<Target>>()
  private images = new Map<string, Entry<ImageBitmap>>()
  private virtualImages = new Map<string, VirtualImage>()
  private uploaded = new WeakSet<GPUTexture>()
  private results = new WeakMap<GPUTexture, string>()
  /** Where a failed upload is reported (the renderer's glass error channel). */
  private owner: Partial<Pick<LayerDevice, 'reportError'>>
  private constructor(owner: LayerDevice) {
    this.owner = owner
    this.device = owner.liveDevice
    owner.subscribe(device => {
      this.device = device
      if (!device) {
        this.generation++
        this.textures.clear()
        this.spares.clear()
        this.uploaded = new WeakSet()
        this.results = new WeakMap()
        this.published.clear()
        this.publishedKey = new WeakMap()
      } else {
        // Rebuild before raster subscribers resume. Atlas sources retain immutable
        // CPU images, so no old-generation GPU texture participates in replay.
        // A recipe can only retain an existing image. Nested atlas dependencies
        // therefore precede their consumers in this insertion-ordered map.
        for (const image of this.virtualImages.values()) {
          if (!image.replay) throw Error('Retained navigation atlas has no reconstruction recipe')
          image.target.release()
          image.target = this.target('front', image.width, image.height, false, image.key)
          image.replay.render(device, image.target.value)
          this.markUploaded(image.target.value)
        }
      }
    })
  }
  image(key: string | undefined, image: ImageBitmap): Lease<ImageBitmap> {
    key = key ?? `private-image-${++this.serial}`
    let entry = this.images.get(key)
    if (entry) {
      if (entry.value.width !== image.width || entry.value.height !== image.height) {
        image.close()
        throw Error('Immutable glass source key changed dimensions: ' + key)
      }
      if (image !== entry.value) image.close()
    } else {
      entry = { value: image, references: 0, bytes: image.width * image.height * 4, generation: 0 }
      this.images.set(key, entry)
      this.pinReused(image)
    }
    entry.references++
    const held = entry,
      identity = key
    let released = false
    return {
      value: entry.value,
      key,
      release: () => {
        if (released) return
        released = true
        if (--held.references === 0) {
          this.unpinReused(held.value)
          held.value.close()
          this.images.delete(identity)
        }
      },
    }
  }
  /** An image lease for GPU-composed content (the navigation atlas): its texture is written by
   * copies on the queue, never uploaded from a bitmap. `markUploaded` on its target first. */
  virtual(key: string, width: number, height: number, replay?: VirtualReplay): Lease<ImageBitmap> {
    const existing = this.images.get(key)
    if (existing) {
      replay?.release()
      return this.image(key, existing.value)
    }
    // A virtual image has no CPU pixels to upload again. Its retained image
    // leases must therefore keep the composed texture alive through suspension,
    // even after the navigation slot advances to a different atlas.
    let target: Lease<Target>
    try {
      target = this.target('front', width, height, false, key)
    } catch (error) {
      replay?.release()
      throw error
    }
    const virtual = { key, width, height, target, replay }
    this.virtualImages.set(key, virtual)
    const graph = this
    const stub = {
      width,
      height,
      close() {
        virtual.target.release()
        virtual.replay?.release()
        graph.virtualImages.delete(key)
      },
    } as unknown as ImageBitmap
    return this.image(key, stub)
  }
  reconstructVirtual(key: string) {
    const image = this.virtualImages.get(key)
    if (!image?.replay || !this.device)
      throw Error('Navigation atlas reconstruction is unavailable')
    image.replay.render(this.device, image.target.value)
    this.markUploaded(image.target.value)
  }
  markUploaded(target: Target) {
    this.uploaded.add(target.texture)
  }
  /** Whether a bitmap is retained by a live image lease (shared sources are never closed by a borrower). */
  owns(image: ImageBitmap) {
    for (const entry of this.images.values()) if (entry.value === image) return true
    return false
  }
  retain(key: string): Lease<ImageBitmap> {
    const entry = this.images.get(key)
    if (!entry) throw Error('Missing retained glass image: ' + key)
    return this.image(key, entry.value)
  }
  target(
    role: string,
    width: number,
    height: number,
    mip: boolean | number = false,
    sourceKey?: string,
  ): Lease<Target> {
    width = Math.max(1, Math.round(width))
    height = Math.max(1, Math.round(height))
    // A numeric request limits the chain to the prefix the consumer samples.
    const full = 1 + Math.floor(Math.log2(Math.max(width, height)))
    const levels = typeof mip === 'number' ? Math.min(full, Math.max(1, mip)) : mip ? full : 1
    const key = JSON.stringify([role, width, height, levels, sourceKey ?? 'scratch'])
    let entry = this.textures.get(key)
    // A new plane capture takes a spare texture of its size when there is one (spares).
    const spare =
      !entry && isPlaneCapture(role, levels, sourceKey) ? this.takeSpare(width, height) : undefined
    if (spare) {
      entry = {
        value: { texture: spare, width, height, levels },
        references: 0,
        bytes: textureBytes(width, height, levels),
        generation: this.generation,
      }
      this.textures.set(key, entry)
    }
    if (!entry) {
      if (!this.device) throw Error('Frame graph has no live device')
      const texture = this.device.createTexture({
        label: role,
        size: [width, height],
        format: 'rgba8unorm',
        mipLevelCount: levels,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.COPY_SRC |
          GPUTextureUsage.COPY_DST |
          (levels > 1 ? GPUTextureUsage.STORAGE_BINDING : 0),
      })
      entry = {
        value: { texture, width, height, levels },
        references: 0,
        bytes: textureBytes(width, height, levels),
        generation: this.generation,
      }
      this.textures.set(key, entry)
    }
    entry.references++
    const held = entry
    let released = false
    return {
      key,
      value: held.value,
      release: () => {
        if (released) return
        released = true
        if (held.generation !== this.generation) return
        if (--held.references === 0) {
          this.retire(held.value, isPlaneCapture(role, levels, sourceKey))
          this.textures.delete(key)
        }
      },
    }
  }
  /** The uploaded texture of the capture an image replaces in part (SourceReuse), held from the
   * image's arrival until its own upload, so the rows they share are copied on the GPU instead of
   * written again. Without it (released, another device) the image writes every row. */
  private reusedFrom = new WeakMap<ImageBitmap, { entry: Entry<Target>; key: string }>()
  private pinReused(image: ImageBitmap) {
    const reuse = takeSourceReuse(image)
    if (!reuse || !this.device) return
    for (const [key, entry] of this.textures) {
      const [role, , , levels, sourceKey] = JSON.parse(key) as [
        string,
        number,
        number,
        number,
        string,
      ]
      if (role !== 'front' || levels !== 1 || sourceKey !== reuse.from) continue
      if (entry.value.width !== image.width || !this.uploaded.has(entry.value.texture)) continue
      entry.references++
      this.reusedFrom.set(image, { entry, key })
      return
    }
  }
  private unpinReused(image: ImageBitmap) {
    const pinned = this.reusedFrom.get(image)
    if (!pinned) return
    this.reusedFrom.delete(image)
    if (pinned.entry.generation !== this.generation) return
    if (--pinned.entry.references === 0) {
      const [role, , , levels, sourceKey] = JSON.parse(pinned.key) as [
        string,
        number,
        number,
        number,
        string,
      ]
      this.retire(pinned.entry.value, isPlaneCapture(role, levels, sourceKey))
      this.textures.delete(pinned.key)
    }
  }
  /** Upload a tiled capture that shares rows with the texture it replaces: those rows are copied on
   * the GPU (one copy per run), the others written from the image's bands. False when the image
   * shares nothing with an uploaded texture; the caller then writes every row. */
  private uploadReused(image: ImageBitmap, texture: GPUTexture, device: GPUDevice) {
    const pinned = this.reusedFrom.get(image)
    const reuse = takeSourceReuse(image)
    const bands = takeSourceBands(image)
    if (!pinned || !reuse || !bands || pinned.entry.generation !== this.generation) return false
    const from = pinned.entry.value
    device.pushErrorScope?.('validation')
    try {
      this.writeReused(image, texture, device, from, reuse, bands)
    } finally {
      this.settleUpload(device, texture)
    }
    this.unpinReused(image)
    return true
  }
  private writeReused(
    image: ImageBitmap,
    texture: GPUTexture,
    device: GPUDevice,
    from: Target,
    reuse: SourceReuse,
    bands: readonly SourceBand[],
  ) {
    const encoder = device.createCommandEncoder({ label: 'capture-tiles-kept' })
    for (const { source, row, rows } of reuse.rows) {
      if (source < 0 || source + rows > from.height || row < 0 || row + rows > image.height)
        throw Error(
          `Glass capture rows ${source}..${source + rows} -> ${row} do not fit ` +
            `${from.width}x${from.height} -> ${image.width}x${image.height}`,
        )
      encoder.copyTextureToTexture(
        { texture: from.texture, origin: [0, source] },
        { texture, origin: [0, row] },
        [image.width, rows],
      )
    }
    device.queue.submit([encoder.finish()])
    const kept = (band: { row: number; rows: number }) =>
      reuse.rows.some(run => band.row >= run.row && band.row + band.rows <= run.row + run.rows)
    for (const band of bands) {
      if (kept(band)) continue
      if (band.bytes.byteLength !== image.width * band.rows * 4)
        throw Error(
          `Glass source bytes (${band.bytes.byteLength}) are not rows ${band.row}..` +
            `${band.row + band.rows} of a ${image.width}x${image.height} image`,
        )
      device.queue.writeTexture(
        { texture, origin: [0, band.row] },
        band.bytes,
        { bytesPerRow: image.width * 4 },
        [image.width, band.rows],
      )
    }
  }
  /** Released plane capture textures, at most SPARE_CAPTURES (the newest), kept for the next
   * capture of their size. Every capture is a new key: without spares each one created a new
   * texture (a 38 MB one for a full window, 28 to 93 in one fling), and once in a fast fling the
   * GPU process held one submission for 130 to 160 ms (glass-s3 report: with spares, no such wait).
   * A spare is written in full before it is read: by one whole upload, or by the kept rows' copy
   * and the other tiles' writes, which together cover every row. */
  private spares = new Map<string, Target>()
  private takeSpare(width: number, height: number) {
    const key = `${width}x${height}`
    const spare = this.spares.get(key)
    if (!spare) return undefined
    this.spares.delete(key)
    this.uploaded.delete(spare.texture)
    this.results.delete(spare.texture)
    this.rejected.delete(spare.texture)
    return spare.texture
  }
  private retire(target: Target, capture: boolean) {
    const key = `${target.width}x${target.height}`
    if (!capture || this.spares.has(key)) {
      target.texture.destroy()
      return
    }
    this.spares.set(key, target)
    // Sizes change (a growing thread, an entry window): only the newest spares are kept.
    for (const [oldest, spare] of this.spares) {
      if (this.spares.size <= SPARE_CAPTURES) break
      spare.texture.destroy()
      this.spares.delete(oldest)
    }
  }
  /** Release the spare capture textures (a hidden page, a lost device). */
  dropSpares() {
    for (const spare of this.spares.values()) spare.texture.destroy()
    this.spares.clear()
  }
  /** Textures whose upload the device rejected: written once more when next needed, then left. */
  private rejected = new WeakSet<GPUTexture>()
  /** Close the validation scope an upload opened: a write the device rejects is reported when the
   * scope resolves, after the call; the texture is then not uploaded, and the next draw writes it
   * again (once). */
  private settleUpload(device: GPUDevice, texture: GPUTexture) {
    void device.popErrorScope?.().then(
      error => {
        if (!error) return
        this.owner.reportError?.('source upload', `${error.constructor.name}: ${error.message}`)
        if (this.rejected.has(texture)) return
        this.rejected.add(texture)
        this.uploaded.delete(texture)
      },
      () => {},
    )
  }
  upload(image: ImageBitmap, target: Target) {
    if (this.uploaded.has(target.texture)) return
    if (!this.device) throw Error('Frame graph upload has no device')
    const device = this.device
    const texture = target.texture
    let reused = false
    glassTimed(
      'gpu-upload',
      () => {
        reused = this.uploadReused(image, texture, device)
        if (reused) return
        // Banded captures retain sparse readback; the upload initializes their transparent gaps.
        const bands = takeSourceBands(image)
        const bytes = bands ? undefined : takeSourcePixels(image)
        if (!bands && !bytes) {
          device.queue.copyExternalImageToTexture(
            { source: image },
            { texture, premultipliedAlpha: true, colorSpace: 'srgb' },
            [image.width, image.height],
          )
          return
        }
        // Tightly packed rows. `writeTexture` takes any stride of at least a row's bytes (WebGPU,
        // "validating linear texture data"); the multiple of 256 that sourcePixels.worker.ts and
        // raster.ts pad to is a requirement of buffer copies only. The bytes must be exactly the
        // image: any other length would be read at a stride that is not its rows'.
        const writes = bands ?? [{ row: 0, rows: image.height, bytes: bytes! }]
        for (const { row, rows, bytes: written } of writes)
          if (written.byteLength !== image.width * rows * 4 || row < 0 || row + rows > image.height)
            throw Error(
              bands
                ? `Glass source bytes (${written.byteLength}) are not rows ${row}..${row + rows} ` +
                    `of a ${image.width}x${image.height} image`
                : `Glass source bytes (${written.byteLength}) are not a ${image.width}x${image.height} image`,
            )
        device.pushErrorScope?.('validation')
        try {
          // A tiled capture's bands hold every row (captureTiles.ts in Satin): each is written as
          // it is, without first gathering 38 MB into one buffer.
          if (bands && coversEveryRow(bands, image.height)) {
            for (const { row, rows, bytes: written } of bands)
              device.queue.writeTexture(
                { texture, origin: [0, row] },
                written,
                { bytesPerRow: image.width * 4 },
                [image.width, rows],
              )
            return
          }
          // A partial first write makes WebKit clear the fresh texture before uploading.
          // Initialize it in one write instead, retaining band-only raster and readback work.
          // Gaps remain transparent and are still rejected by the coverage contract.
          const upload = bands ? new Uint8Array(image.width * image.height * 4) : bytes!
          if (bands) {
            for (const { row, bytes: written } of bands) upload.set(written, row * image.width * 4)
          }
          device.queue.writeTexture({ texture }, upload, { bytesPerRow: image.width * 4 }, [
            image.width,
            image.height,
          ])
        } finally {
          this.settleUpload(device, texture)
        }
      },
      () => {
        const reuse = takeSourceReuse(image)
        const keptRows = reuse ? reuse.rows.reduce((sum, run) => sum + run.rows, 0) : 0
        return JSON.stringify({
          width: image.width,
          height: image.height,
          bytes: image.width * (image.height - (reused ? keptRows : 0)) * 4,
          keptRows: reused ? keptRows : 0,
        })
      },
    )
    this.uploaded.add(texture)
  }
  matches(target: Target, key: string) {
    return this.results.get(target.texture) === key
  }
  // Published results: a surface's finished result, readable by another surface that
  // needs the identical intermediate (a lift overlay above the same bar) this frame.
  private published = new Map<string, Target>()
  private publishedKey = new WeakMap<GPUTexture, string>()
  publish(key: string, target: Target) {
    this.unpublish(target)
    this.published.set(key, target)
    this.publishedKey.set(target.texture, key)
  }
  unpublish(target: Target) {
    const key = this.publishedKey.get(target.texture)
    if (key !== undefined && this.published.get(key) === target) this.published.delete(key)
    this.publishedKey.delete(target.texture)
  }
  publishedResult(key: string) {
    this.publishedReadAt = performance.now()
    return this.published.get(key)
  }
  /** When a lift overlay last looked for a published result (performance.now()). */
  private publishedReadAt = -Infinity
  /** Whether a lift overlay looked for a published result within the last `ms`: while it does, a
   * bar keeps the intermediates such an overlay reuses whole (rasterMaterial.ts). */
  publishedReadWithin(ms: number) {
    return performance.now() - this.publishedReadAt < ms
  }
  mark(target: Target, key: string) {
    this.results.set(target.texture, key)
  }
  report() {
    return {
      gpuBytes:
        [...this.textures.values()].reduce((n, e) => n + e.bytes, 0) +
        [...this.spares.values()].reduce((n, spare) => n + spare.width * spare.height * 4, 0),
      retainedBitmapBytes: [...this.images.values()].reduce((n, e) => n + e.bytes, 0),
      textures: this.textures.size,
      images: this.images.size,
      generation: this.generation,
    }
  }
}
export type GraphLease<T> = Lease<T>

/** Tiny 4x4 scratch textures allocated via FrameGraph for GPU pipeline realization warmup
 * (pipelineWarmup.ts), keeping FrameGraph as the single texture-allocation owner. */
export function warmupTextures(device: GPUDevice) {
  const sampled = device.createTexture({
    label: 'prewarm-sampled',
    size: [4, 4],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  })
  const storage = device.createTexture({
    label: 'prewarm-storage',
    size: [4, 4],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.STORAGE_BINDING,
  })
  const target = device.createTexture({
    label: 'prewarm-target',
    size: [4, 4],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  })
  return {
    sampledView: sampled.createView(),
    storageView: storage.createView(),
    targetView: target.createView(),
  }
}
