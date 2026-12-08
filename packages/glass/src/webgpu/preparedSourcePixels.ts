// One-use staging bytes. The graph still owns the original bitmap for restoration.
export const prepared = new WeakMap<ImageBitmap, Uint8Array<ArrayBuffer>>()

/** Bytes that ARE their image: a capture read back on the page (SourcePixels.prepare with its
 * capture canvas). There is no bitmap behind it, so every upload, a device restore included,
 * writes these bytes; they are dropped when the image is closed. */
const resident = new WeakMap<ImageBitmap, Uint8Array | Uint8ClampedArray>()

/** An image that exists only as pixel bytes, in place of an ImageBitmap snapshot of a capture
 * canvas. `createImageBitmap` of an accelerated canvas made WebKit keep a GPU-process image for
 * that canvas, and releasing or redrawing the canvas later blocked the main thread for about 5 ms
 * per megabyte (213 to 243 ms for the 42 MB capture of a 40-row list, in the middle of the tab
 * bar's selection animation). The frame graph treats it as any other image: sized, leased,
 * closed. Its bytes are staged with `keepSourcePixels`. */
export function pixelImage(width: number, height: number): ImageBitmap {
  const image = {
    width,
    height,
    close() {
      resident.delete(image)
      banded.delete(image)
      reused.delete(image)
    },
  } as ImageBitmap
  return image
}

/** Stage bytes that stay with `image` until it is closed (premultiplied RGBA, rows top first). */
export function keepSourcePixels(image: ImageBitmap, bytes: Uint8Array | Uint8ClampedArray) {
  resident.set(image, bytes)
}

/** Rows of an image read back band by band (a banded plane capture, captureDemand.ts): each
 * band's bytes and its first row (device px). The image's other rows were never drawn. */
export type SourceBand = { row: number; rows: number; bytes: Uint8Array | Uint8ClampedArray }
const banded = new WeakMap<ImageBitmap, readonly SourceBand[]>()

/** Stage the bands of `image` for every upload of it, until it is closed. */
export function keepSourceBands(image: ImageBitmap, bands: readonly SourceBand[]) {
  banded.set(image, bands)
}

export function takeSourceBands(image: ImageBitmap) {
  return banded.get(image)
}

export function takeSourcePixels(image: ImageBitmap) {
  const kept = resident.get(image)
  if (kept) return kept
  const bytes = prepared.get(image)
  prepared.delete(image)
  return bytes
}

/** Non-consuming read of staged pixels (for diagnostics such as `sourceProbe`). */
export function peekSourcePixels(image: ImageBitmap) {
  return resident.get(image) ?? prepared.get(image)
}

/** Whether `bands` continuously cover `[startRow, startRow + rows)` at `pixelWidth`. */
export function bandsCoverRows(
  bands: readonly SourceBand[],
  startRow: number,
  rows: number,
  pixelWidth: number,
) {
  if (rows <= 0 || pixelWidth <= 0) return false
  const rowBytes = pixelWidth * 4
  const sorted = [...bands].sort((a, b) => a.row - b.row)
  let covered = 0
  for (const band of sorted) {
    if (band.bytes.byteLength < band.rows * rowBytes) continue
    const needRow = startRow + covered
    if (band.row > needRow || covered >= rows) break
    if (band.row + band.rows <= needRow) continue
    const srcOffset = needRow - band.row
    covered += Math.min(band.rows - srcOffset, rows - covered)
  }
  return covered >= rows
}

/** Extract `[startRow, startRow + rows)` from `bands` at `pixelWidth`. Shares the backing buffer on
 * an exact band match and stitches across containing/straddling bands otherwise; returns undefined
 * when any requested row is missing. */
export function extractBandRows(
  bands: readonly SourceBand[],
  startRow: number,
  rows: number,
  pixelWidth: number,
): Uint8Array | Uint8ClampedArray | undefined {
  if (rows <= 0 || pixelWidth <= 0) return undefined
  const rowBytes = pixelWidth * 4
  const exact = bands.find(
    band =>
      band.row === startRow && band.rows === rows && band.bytes.byteLength === rows * rowBytes,
  )
  if (exact) return exact.bytes
  const stitched = new Uint8ClampedArray(rows * rowBytes)
  const sorted = [...bands].sort((a, b) => a.row - b.row)
  let covered = 0
  for (const band of sorted) {
    if (band.bytes.byteLength < band.rows * rowBytes) continue
    const needRow = startRow + covered
    if (band.row > needRow || covered >= rows) break
    if (band.row + band.rows <= needRow) continue
    const srcOffset = needRow - band.row
    const take = Math.min(band.rows - srcOffset, rows - covered)
    stitched.set(
      band.bytes.subarray(srcOffset * rowBytes, (srcOffset + take) * rowBytes),
      covered * rowBytes,
    )
    covered += take
  }
  return covered >= rows ? stitched : undefined
}

/** Rows of an image that equal rows of the capture it replaces (a tiled capture that moved or
 * changed in part, captureTiles.ts in Satin): `from` is that capture's source key, and each
 * entry's `source` rows of it are this image's rows from `row`. The image still holds every row's
 * bytes (its bands): the frame graph copies these rows on the GPU when the older texture is
 * still uploaded, and writes only the others. */
export type SourceReuse = {
  from: string
  rows: readonly { readonly source: number; readonly row: number; readonly rows: number }[]
}
const reused = new WeakMap<ImageBitmap, SourceReuse>()

/** Record which rows of `image` an older capture's texture already holds. */
export function keepSourceReuse(image: ImageBitmap, reuse: SourceReuse) {
  reused.set(image, reuse)
}

export function takeSourceReuse(image: ImageBitmap) {
  return reused.get(image)
}
