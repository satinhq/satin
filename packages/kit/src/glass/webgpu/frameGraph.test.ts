import { afterEach, expect, it, vi } from 'vitest'
import { FrameGraph } from '../../../../glass/dist/webgpu/frameGraph.js'
import { SourcePixels } from '../../../../glass/dist/webgpu/sourcePixels.js'
import {
  keepSourceBands,
  keepSourceReuse,
  pixelImage,
} from '../../../../glass/dist/webgpu/preparedSourcePixels.js'
import type { LayerDevice } from '../../../../glass/dist/webgpu/layers.js'
afterEach(() => vi.unstubAllGlobals())
function fixture() {
  const callbacks: ((device: GPUDevice | undefined) => void)[] = []
  const device = {
    createTexture: vi.fn(() => ({ destroy: vi.fn() })),
    queue: { copyExternalImageToTexture: vi.fn(), writeTexture: vi.fn() },
  } as unknown as GPUDevice
  const owner = {
    liveDevice: device,
    subscribe: (callback: (device: GPUDevice | undefined) => void) => {
      callbacks.push(callback)
      return () => {}
    },
  } as unknown as LayerDevice
  vi.stubGlobal('GPUTextureUsage', {
    TEXTURE_BINDING: 1,
    RENDER_ATTACHMENT: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
  })
  return {
    graph: FrameGraph.for(owner),
    device,
    change: (next: GPUDevice | undefined) => callbacks.forEach(cb => cb(next)),
  }
}
it('shares immutable uploads and scratch ownership across presenters until the last lease ends', () => {
  const { graph, device } = fixture(),
    first = { width: 8, height: 4, close: vi.fn() } as unknown as ImageBitmap,
    duplicate = { width: 8, height: 4, close: vi.fn() } as unknown as ImageBitmap
  const a = graph.image('capture-1', first),
    b = graph.image('capture-1', duplicate)
  const x = graph.target('source', 8, 4, false, a.key),
    y = graph.target('source', 8, 4, false, b.key)
  graph.upload(a.value, x.value)
  graph.upload(b.value, y.value)
  expect(device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(1)
  expect(graph.report()).toMatchObject({
    gpuBytes: 128,
    retainedBitmapBytes: 128,
    textures: 1,
    images: 1,
  })
  expect(duplicate.close).toHaveBeenCalledTimes(1)
  expect(first.close).not.toHaveBeenCalled()
  a.release()
  x.release()
  expect(graph.report().gpuBytes).toBe(128)
  b.release()
  y.release()
  expect(graph.report()).toMatchObject({ gpuBytes: 0, retainedBitmapBytes: 0 })
  expect(first.close).toHaveBeenCalledTimes(1)
})
it('a lost-generation lease cannot destroy a replacement texture with the same key', () => {
  const { graph, device, change } = fixture(),
    old = graph.target('result', 8, 4)
  change(undefined)
  change(device)
  const replacement = graph.target('result', 8, 4)
  old.release()
  expect(graph.report().gpuBytes).toBe(128)
  expect(replacement.value.texture.destroy).not.toHaveBeenCalled()
  replacement.release()
  expect(graph.report().gpuBytes).toBe(0)
})
it('knows which bitmaps a live lease retains, so borrowers never close shared captures', () => {
  const { graph } = fixture(),
    shared = { width: 8, height: 4, close: vi.fn() } as unknown as ImageBitmap,
    other = { width: 8, height: 4, close: vi.fn() } as unknown as ImageBitmap
  const lease = graph.image('capture-2', shared)
  expect(graph.owns(shared)).toBe(true)
  expect(graph.owns(other)).toBe(false)
  lease.release()
  expect(graph.owns(shared)).toBe(false)
})

it('retains a canonical source through presenter replacement without cloning or closing the shared bitmap', () => {
  const { graph } = fixture()
  const bitmap = { width: 20, height: 10, close: vi.fn() } as unknown as ImageBitmap
  const canonical = graph.image('production:7:front', bitmap)
  const material = graph.image(canonical.key, canonical.value),
    lift = graph.image(canonical.key, canonical.value)
  canonical.release()
  material.release()
  expect(bitmap.close).not.toHaveBeenCalled()
  const replacement = graph.image(lift.key, lift.value)
  lift.release()
  expect(replacement.value).toBe(bitmap)
  expect(bitmap.close).not.toHaveBeenCalled()
  replacement.release()
  expect(bitmap.close).toHaveBeenCalledTimes(1)
})

it('uses staged GPU bytes once and retains the original bitmap for device restoration', async () => {
  const { graph, device, change } = fixture(),
    bitmap = { width: 2, height: 1, close: vi.fn() } as unknown as ImageBitmap
  const worker = {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onmessage: null as Worker['onmessage'],
    onerror: null as Worker['onerror'],
    onmessageerror: null as Worker['onmessageerror'],
  }
  vi.stubGlobal('createImageBitmap', async () => bitmap)
  const preparing = new SourcePixels(() => worker).prepare(bitmap)
  await Promise.resolve()
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
  worker.onmessage!.call(
    worker as unknown as Worker,
    { data: { id: 1, width: 2, height: 1, buffer: bytes.buffer } } as MessageEvent,
  )
  await preparing
  const held = graph.image('ready', bitmap),
    target = graph.target('front', 2, 1, false, held.key)
  graph.upload(bitmap, target.value)
  graph.upload(bitmap, target.value)
  expect(device.queue.writeTexture).toHaveBeenCalledExactlyOnceWith(
    { texture: target.value.texture },
    bytes,
    { bytesPerRow: 8 },
    [2, 1],
  )
  expect(device.queue.copyExternalImageToTexture).not.toHaveBeenCalled()
  change(undefined)
  change(device)
  const restored = graph.target('front', 2, 1, false, held.key)
  graph.upload(bitmap, restored.value)
  expect(device.queue.copyExternalImageToTexture).toHaveBeenCalledExactlyOnceWith(
    { source: bitmap },
    { texture: restored.value.texture, premultipliedAlpha: true, colorSpace: 'srgb' },
    [2, 1],
  )
  expect(bitmap.close).not.toHaveBeenCalled()
  held.release()
  restored.release()
})

it('a texture lease kept across a device loss is never the one a later target hands out', () => {
  // The renderer keeps the glyph texture of ink it may install again (renderer.ts keptImages).
  const { graph, device, change } = fixture()
  const ink = { width: 8, height: 4, close: vi.fn() } as unknown as ImageBitmap
  const image = graph.image('glyph:1', ink)
  const kept = graph.target('glyphs', 8, 4, false, image.key)
  graph.upload(image.value, kept.value)
  change(undefined)
  change(device)
  // The raster that installs the ink again asks for its texture: a new one, uploaded again.
  const fresh = graph.target('glyphs', 8, 4, false, image.key)
  expect(fresh.value.texture).not.toBe(kept.value.texture)
  graph.upload(image.value, fresh.value)
  expect(device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(2)
  expect(device.queue.copyExternalImageToTexture).toHaveBeenLastCalledWith(
    { source: ink },
    { texture: fresh.value.texture, premultipliedAlpha: true, colorSpace: 'srgb' },
    [8, 4],
  )
  // Letting the stale lease go leaves the replacement alone.
  kept.release()
  expect(fresh.value.texture.destroy).not.toHaveBeenCalled()
  expect(graph.report().textures).toBe(1)
  fresh.release()
  image.release()
})
it('initializes uncaptured rows transparently without altering captured band pixels', () => {
  const { graph, device } = fixture()
  const image = pixelImage(2, 10)
  const top = new Uint8Array(2 * 2 * 4).fill(1)
  const bottom = new Uint8Array(2 * 3 * 4).fill(2)
  keepSourceBands(image, [
    { row: 1, rows: 2, bytes: top },
    { row: 7, rows: 3, bytes: bottom },
  ])
  const held = graph.image('banded', image),
    target = graph.target('front', 2, 10, false, held.key)
  graph.upload(image, target.value)
  const uploaded = vi.mocked(device.queue.writeTexture).mock.calls[0]![1]
  const expected = new Uint8Array(2 * 10 * 4)
  expected.set(top, 2 * 4)
  expected.set(bottom, 7 * 2 * 4)
  expect(uploaded).toEqual(expected)
  held.release()
})

it('does not throw when uploading an image with empty bands', () => {
  const { graph, device } = fixture()
  const image = pixelImage(2, 10)
  keepSourceBands(image, [])
  const held = graph.image('empty-bands', image),
    target = graph.target('front', 2, 10, false, held.key)
  expect(() => graph.upload(image, target.value)).not.toThrow()
  expect(device.queue.writeTexture).toHaveBeenCalledOnce()
  held.release()
})

it('a tiled capture copies the rows it shares with the uploaded texture it replaces and writes only the rest', () => {
  const { graph, device } = fixture()
  const encoder = { copyTextureToTexture: vi.fn(), finish: vi.fn(() => 'commands') }
  Object.assign(device, {
    createCommandEncoder: vi.fn(() => encoder),
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
  })
  Object.assign(device.queue, { submit: vi.fn() })
  // The installed window: 8 x 6 rows, uploaded.
  const old = pixelImage(8, 6)
  keepSourceBands(old, [{ row: 0, rows: 6, bytes: new Uint8Array(8 * 6 * 4) }])
  const oldImage = graph.image('plane:1:front', old)
  const oldTexture = graph.target('front', 8, 6, false, 'plane:1:front')
  graph.upload(oldImage.value, oldTexture.value)
  // The moved window keeps rows 2..5 of it as rows 0..3 and holds two new rows.
  const next = pixelImage(8, 6)
  keepSourceBands(next, [
    { row: 0, rows: 4, bytes: new Uint8Array(8 * 4 * 4) },
    { row: 4, rows: 2, bytes: new Uint8Array(8 * 2 * 4) },
  ])
  keepSourceReuse(next, { from: 'plane:1:front', rows: [{ source: 2, row: 0, rows: 4 }] })
  const nextImage = graph.image('plane:2:front', next)
  // The old window leaves the renderer before the new one is first drawn.
  oldImage.release()
  oldTexture.release()
  const nextTexture = graph.target('front', 8, 6, false, 'plane:2:front')
  vi.mocked(device.queue.writeTexture).mockClear()
  graph.upload(nextImage.value, nextTexture.value)
  expect(encoder.copyTextureToTexture).toHaveBeenCalledExactlyOnceWith(
    { texture: oldTexture.value.texture, origin: [0, 2] },
    { texture: nextTexture.value.texture, origin: [0, 0] },
    [8, 4],
  )
  expect(vi.mocked(device.queue.writeTexture).mock.calls.map(call => [call[0], call[3]])).toEqual([
    [{ texture: nextTexture.value.texture, origin: [0, 4] }, [8, 2]],
  ])
  // Once copied, the old texture is released with it.
  expect(oldTexture.value.texture.destroy).toHaveBeenCalled()
})

it('a tiled capture whose older texture is gone writes every row, band by band', () => {
  const { graph, device } = fixture()
  const next = pixelImage(8, 6)
  keepSourceBands(next, [
    { row: 0, rows: 4, bytes: new Uint8Array(8 * 4 * 4) },
    { row: 4, rows: 2, bytes: new Uint8Array(8 * 2 * 4) },
  ])
  keepSourceReuse(next, { from: 'plane:1:front', rows: [{ source: 2, row: 0, rows: 4 }] })
  const image = graph.image('plane:2:front', next)
  const texture = graph.target('front', 8, 6, false, 'plane:2:front')
  graph.upload(image.value, texture.value)
  expect(vi.mocked(device.queue.writeTexture).mock.calls.map(call => [call[0], call[3]])).toEqual([
    [{ texture: texture.value.texture, origin: [0, 0] }, [8, 4]],
    [{ texture: texture.value.texture, origin: [0, 4] }, [8, 2]],
  ])
})

it('a released plane capture texture serves the next capture of its size, which writes it in full', () => {
  const { graph, device } = fixture()
  const first = pixelImage(8, 6)
  keepSourceBands(first, [{ row: 0, rows: 6, bytes: new Uint8Array(8 * 6 * 4) }])
  const firstImage = graph.image('backdrop:plane-1:1:front', first)
  const firstTexture = graph.target('front', 8, 6, false, 'backdrop:plane-1:1:front')
  graph.upload(firstImage.value, firstTexture.value)
  firstImage.release()
  firstTexture.release()
  // Kept, not destroyed: the next capture of that size takes it instead of a new texture.
  expect(firstTexture.value.texture.destroy).not.toHaveBeenCalled()
  const next = pixelImage(8, 6)
  keepSourceBands(next, [{ row: 0, rows: 6, bytes: new Uint8Array(8 * 6 * 4) }])
  const nextImage = graph.image('backdrop:plane-1:2:front', next)
  const nextTexture = graph.target('front', 8, 6, false, 'backdrop:plane-1:2:front')
  expect(nextTexture.value.texture).toBe(firstTexture.value.texture)
  expect(device.createTexture).toHaveBeenCalledTimes(1)
  vi.mocked(device.queue.writeTexture).mockClear()
  graph.upload(nextImage.value, nextTexture.value)
  expect(vi.mocked(device.queue.writeTexture).mock.calls.map(call => call[3])).toEqual([[8, 6]])
})

it('keeps at most two spare capture textures, never other textures, and forgets them when hidden or lost', () => {
  const { graph, device, change } = fixture()
  const release = (key: string, width: number) => {
    const lease = graph.target('front', width, 4, false, key)
    lease.release()
    return lease.value.texture
  }
  const scratch = graph.target('source', 8, 4)
  scratch.release()
  expect(scratch.value.texture.destroy).toHaveBeenCalled()
  const sizes = [
    release('backdrop:a:1:front', 8),
    release('backdrop:a:2:front', 9),
    release('backdrop:a:3:front', 10),
  ]
  // The oldest of three sizes is destroyed; the two newest are kept.
  expect(sizes.map(texture => vi.mocked(texture.destroy).mock.calls.length)).toEqual([1, 0, 0])
  expect(graph.report().gpuBytes).toBe((9 + 10) * 4 * 4)
  graph.dropSpares()
  expect(sizes.map(texture => vi.mocked(texture.destroy).mock.calls.length)).toEqual([1, 1, 1])
  release('backdrop:a:4:front', 8)
  change(undefined)
  change(device)
  expect(graph.report().gpuBytes).toBe(0)
})

it('a spare that last held another plane is written in full by the capture that takes it', () => {
  const { graph, device } = fixture()
  const encoder = { copyTextureToTexture: vi.fn(), finish: vi.fn(() => 'commands') }
  Object.assign(device, {
    createCommandEncoder: vi.fn(() => encoder),
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
  })
  Object.assign(device.queue, { submit: vi.fn() })
  const capture = (key: string, bands: { row: number; rows: number }[]) => {
    const image = pixelImage(8, 6)
    keepSourceBands(
      image,
      bands.map(band => ({ ...band, bytes: new Uint8Array(8 * band.rows * 4) })),
    )
    return { image, key }
  }
  // Plane b's installed capture, uploaded and still held.
  const b1 = capture('backdrop:b:1:front', [{ row: 0, rows: 6 }])
  const b1Image = graph.image(b1.key, b1.image)
  const b1Texture = graph.target('front', 8, 6, false, b1.key)
  graph.upload(b1Image.value, b1Texture.value)
  // Plane a's capture of the same size leaves the renderer: its texture becomes a spare.
  const a1 = capture('backdrop:a:1:front', [{ row: 0, rows: 6 }])
  const a1Image = graph.image(a1.key, a1.image)
  const a1Texture = graph.target('front', 8, 6, false, a1.key)
  graph.upload(a1Image.value, a1Texture.value)
  a1Image.release()
  a1Texture.release()
  // Plane b's window moves: it keeps rows 2..5 of b's own capture and holds two new rows.
  const b2 = capture('backdrop:b:2:front', [
    { row: 0, rows: 4 },
    { row: 4, rows: 2 },
  ])
  keepSourceReuse(b2.image, { from: b1.key, rows: [{ source: 2, row: 0, rows: 4 }] })
  const b2Image = graph.image(b2.key, b2.image)
  const b2Texture = graph.target('front', 8, 6, false, b2.key)
  expect(b2Texture.value.texture).toBe(a1Texture.value.texture)
  vi.mocked(device.queue.writeTexture).mockClear()
  graph.upload(b2Image.value, b2Texture.value)
  // Its kept rows come from b's own texture, never from what the spare held; the copy and the
  // writes together cover every row.
  expect(encoder.copyTextureToTexture).toHaveBeenCalledExactlyOnceWith(
    { texture: b1Texture.value.texture, origin: [0, 2] },
    { texture: b2Texture.value.texture, origin: [0, 0] },
    [8, 4],
  )
  expect(vi.mocked(device.queue.writeTexture).mock.calls.map(call => [call[0], call[3]])).toEqual([
    [{ texture: b2Texture.value.texture, origin: [0, 4] }, [8, 2]],
  ])
})

it('keeps shortened and full mip chains distinct and clamps at the last physical level', () => {
  const { graph, device } = fixture()
  const sheet = graph.target('pyramid', 645, 660, 2)
  const full = graph.target('pyramid', 645, 660, true)
  expect(sheet.value.levels).toBe(2)
  expect(full.value.levels).toBe(10)
  expect(sheet.value.texture).not.toBe(full.value.texture)
  expect(device.createTexture).toHaveBeenCalledWith(expect.objectContaining({ mipLevelCount: 2 }))
  expect(graph.target('pyramid', 1, 1, 2).value.levels).toBe(1)
  expect(graph.target('pyramid', 127, 125, 0).value.levels).toBe(1)
})
