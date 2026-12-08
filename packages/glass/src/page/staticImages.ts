import { UnsupportedPaint } from './capture.ts'

const admitted = new WeakMap<HTMLImageElement, { source: string; ready: Promise<void> }>()

// Browsers expose no frame counter for <img>. Admit only byte-verified static formats;
// GIF, AVIF and unknown formats remain CSS until their animation can be ruled out.
function staticImage(bytes: Uint8Array) {
  const tag = (at: number, count: number) => String.fromCharCode(...bytes.subarray(at, at + count))
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (tag(0, 8) === '\x89PNG\r\n\x1a\n') {
    for (let at = 8; at + 12 <= bytes.length;) {
      const size = data.getUint32(at)
      if (size > bytes.length - at - 12) return false
      const type = tag(at + 4, 4)
      if (type === 'acTL') return false
      if (type === 'IEND') return true
      at += size + 12
    }
  }
  if (tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') {
    let image = false
    for (let at = 12; at + 8 <= bytes.length;) {
      const size = data.getUint32(at + 4, true)
      if (size > bytes.length - at - 8) return false
      const type = tag(at, 4)
      if (type === 'ANIM' || type === 'ANMF' || (type === 'VP8X' && bytes[at + 8] & 2)) return false
      if (type === 'VP8 ' || type === 'VP8L') image = true
      at += 8 + size + (size % 2)
    }
    return image
  }
  const xml = new TextDecoder().decode(bytes)
  if (!xml.includes('<svg') || /<!DOCTYPE|<\?xml-stylesheet/i.test(xml)) return false
  const svg = new DOMParser().parseFromString(xml, 'image/svg+xml')
  const tags = new Set([
    'svg',
    'g',
    'defs',
    'pattern',
    'rect',
    'circle',
    'path',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'linearGradient',
    'radialGradient',
    'stop',
    'clipPath',
    'mask',
  ])
  return (
    svg.documentElement.localName === 'svg' &&
    [...svg.querySelectorAll('*')].every(
      element =>
        tags.has(element.localName) &&
        [...element.attributes].every(
          attribute => !/^(on|href$|style$)/i.test(attribute.localName),
        ),
    )
  )
}

/** A transfer that delivers nothing for this long has stalled. One that keeps delivering bytes
 * may take as long as it needs: on a slow phone link a large photo takes seconds. */
export const IMAGE_FETCH_STALL_MS = 1500
/** Why an admission fetch did not finish although the element loaded: the network stalled or
 * failed. Unlike a verdict about the image, a later attempt can succeed. */
export const IMAGE_FETCH_INTERRUPTED = 'image fetch interrupted'

/** Requests for the same URL, while in flight: a page often shows one photograph twice. */
const inflight = new Map<string, Promise<void>>()

/** The response body, aborted only when no bytes arrive for IMAGE_FETCH_STALL_MS. */
async function fetchImage(source: string) {
  const controller = new AbortController()
  let timer = setTimeout(() => controller.abort(), IMAGE_FETCH_STALL_MS)
  const progressed = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), IMAGE_FETCH_STALL_MS)
  }
  try {
    const response = await fetch(source, {
      credentials: 'same-origin',
      headers: { Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8' },
      signal: controller.signal,
    })
    progressed()
    const reader = response.body?.getReader()
    if (!reader) return { response, bytes: new Uint8Array(await response.arrayBuffer()) }
    const chunks: Uint8Array[] = []
    let length = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      progressed()
      chunks.push(value)
      length += value.length
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return { response, bytes }
  } finally {
    clearTimeout(timer)
  }
}

/** Verifies that `source` is a static image whose bytes the page may read. */
async function admitSource(image: HTMLImageElement, source: string, url: URL) {
  const sameOrigin = url.protocol === 'data:' || url.origin === image.ownerDocument.location.origin
  let fetched: Awaited<ReturnType<typeof fetchImage>>
  try {
    fetched = await fetchImage(source)
  } catch {
    // A cross-origin image without CORS can never be read; a same-origin one just loaded, so
    // its server works and a stalled or dropped request is worth another attempt.
    throw new UnsupportedPaint(image, sameOrigin ? IMAGE_FETCH_INTERRUPTED : 'image origin is not readable')
  }
  const { response, bytes } = fetched
  if (!response.ok) throw new UnsupportedPaint(image, 'image origin is not readable')
  // A negotiated response does not prove the bytes decoded by the element.
  const vary = response.headers.get('Vary')
  const crossOrigin = response.type === 'cors' || !sameOrigin
  if ((crossOrigin && vary === null) ||
    vary?.split(',').some(token => /^(accept|cookie|authorization|\*)$/i.test(token.trim())))
    throw new UnsupportedPaint(image, 'image origin is not readable')
  if (!staticImage(bytes))
    throw new UnsupportedPaint(image, 'animated or unverified image format')
}

export async function admitStaticImages(images: readonly HTMLImageElement[]) {
  await Promise.all(images.map(async image => {
    const source = image.currentSrc
    if (!source || !image.complete || !image.naturalWidth) return
    const url = new URL(source, image.ownerDocument.baseURI)
    if (image.crossOrigin === 'use-credentials' && url.origin !== image.ownerDocument.location.origin)
      throw new UnsupportedPaint(image, 'image origin is not readable')
    const key = source + '|' + image.crossOrigin
    const cached = admitted.get(image)
    if (cached?.source === key) return cached.ready
    let ready = inflight.get(key)
    if (!ready) {
      ready = admitSource(image, source, url)
      inflight.set(key, ready)
      const settled = () => {
        if (inflight.get(key) === ready) inflight.delete(key)
      }
      ready.then(settled, settled)
    }
    admitted.set(image, { source: key, ready })
    try {
      await ready
    } catch (error) {
      if (!(error instanceof UnsupportedPaint && error.reason === 'animated or unverified image format') &&
        admitted.get(image)?.ready === ready) admitted.delete(image)
      // The shared request may have been started for another element showing the same URL.
      if (error instanceof UnsupportedPaint && error.element !== image)
        throw new UnsupportedPaint(image, error.reason)
      throw error
    }
  }))
}
