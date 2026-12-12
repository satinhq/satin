import { pageWork, traceStage, traceStageStart } from '../webgpu/profile.ts'
import { LENS_REACH_POINTS } from '../captureWindow.ts'
import { drawBackgroundLayers, parseGradient, splitTop } from '../webgpu/backgroundLayers.ts'

export type PageRect = Readonly<{ x: number; y: number; width: number; height: number }>
export class UnsupportedPaint extends Error {
  readonly element: Element
  readonly reason: string
  constructor(element: Element, reason: string) {
    super(`${element.tagName.toLowerCase()}${element.id ? '#' + element.id : ''}: ${reason}`)
    this.element = element
    this.reason = reason
  }
}
const intersects = (a: PageRect, b: PageRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const transparent = (color: string) => color === 'transparent' || /rgba\([^)]*, 0\)$/.test(color)

// Unknown ink extents cannot prove that rejected paint misses the optical support.
// A simple blur has a finite raster kernel; four standard deviations conservatively
// enclose its raster outset, including integer kernel rounding. Filtered descendants
// can overflow that box, so their ink extent, other filters and shadows stay unknown.
export function paintInkBounds(element: Element, style: CSSStyleDeclaration): PageRect | undefined {
  const blur = /^blur\(([\d.]+)px\)$/.exec(style.filter)
  if (style.boxShadow !== 'none' || style.textShadow !== 'none' ||
    (style.filter !== 'none' && (!blur || element.childNodes.length > 0)) ||
    (style.backdropFilter && style.backdropFilter !== 'none') ||
    style.outlineStyle === 'auto' ||
    (style.display.split(' ').includes('list-item') && style.listStylePosition === 'outside')) return undefined
  const view = element.ownerDocument.defaultView!
  if ((blur && element.shadowRoot) || ['::before', '::after', '::marker'].some(pseudo => {
    const content = view.getComputedStyle(element, pseudo).content
    return content && content !== 'none' && content !== 'normal'
  })) return undefined
  const rect = element.getBoundingClientRect()
  const outline = style.outlineStyle === 'none' ? 0 : Math.max(0,
    Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset))
  const outset = outline + (blur ? Math.ceil(Number(blur[1]) * 4 + 3) : 0)
  return { x: rect.x - outset, y: rect.y - outset,
    width: rect.width + outset * 2, height: rect.height + outset * 2 }
}

export function captureDemand(frames: readonly PageRect[]) {
  const reach = LENS_REACH_POINTS
  return frames.map(frame => ({
    x: Math.floor(frame.x - reach),
    y: Math.floor(frame.y - reach),
    width: Math.ceil(frame.width + 2 * reach),
    height: Math.ceil(frame.height + 2 * reach),
  }))
}
// A sole photo filling a positioned in-flow parent has no sibling ordering ambiguity.
function positionedPhoto(element: Element, style: CSSStyleDeclaration) {
  const parent = element.parentElement
  if (element.tagName !== 'IMG' || !parent || style.zIndex !== 'auto') return false
  const parentStyle = element.ownerDocument.defaultView!.getComputedStyle(parent)
  if (parentStyle.position !== 'relative') return false
  if (['top', 'right', 'bottom', 'left'].some(edge => style.getPropertyValue(edge) !== '0px'))
    return false
  return [...parent.childNodes].every(node =>
    node === element ||
    (node.nodeType === 3 && !node.textContent?.trim()),
  )
}
function unsupported(element: Element, style: CSSStyleDeclaration, paints = true) {
  const getComputedStyle = element.ownerDocument.defaultView!.getComputedStyle.bind(
    element.ownerDocument.defaultView,
  )

  const reject = (reason: string) => {
    throw new UnsupportedPaint(element, reason)
  }
  if (style.transform !== 'none' || style.perspective !== 'none') reject('transform')
  if (Number(style.opacity) !== 1) reject('opacity')
  if (style.filter !== 'none' || (style.backdropFilter && style.backdropFilter !== 'none'))
    reject('filter')
  if (style.mixBlendMode !== 'normal' || style.backgroundBlendMode !== 'normal') reject('blend')
  if (style.maskImage !== 'none' || style.clipPath !== 'none') reject('mask or clip-path')
  if (paints && (style.boxShadow !== 'none' || style.textShadow !== 'none')) reject('shadow')
  if (style.zIndex !== 'auto' || style.order !== '0') reject('stacking or order')
  if (
    paints &&
    ['Top', 'Right', 'Bottom', 'Left'].some(
      side =>
        Number.parseFloat(style.getPropertyValue('border-' + side.toLowerCase() + '-width')) > 0,
    )
  )
    reject('border')
  if (style.animationName !== 'none' || element.getAnimations().some(animation => animation.playState !== 'idle'))
    reject('paint animation')
  if (style.textDecorationLine !== 'none') reject('text decoration')
  if (style.textTransform !== 'none') reject('text transform')
  if (style.position === 'fixed' || style.position === 'sticky' ||
    (style.position === 'absolute' && !positionedPhoto(element, style)))
    reject('positioned source paint order')
  if (
    style.position === 'relative' &&
    ['top', 'right', 'bottom', 'left'].some(
      property =>
        style.getPropertyValue(property) !== 'auto' &&
        Number.parseFloat(style.getPropertyValue(property)) !== 0,
    )
  )
    reject('positioned source paint order')
  if (style.cssFloat !== 'none') reject('float paint order')
  if (style.contentVisibility !== 'visible') reject('content-visibility')
  if (style.display.split(' ').includes('list-item')) reject('list marker')
  if (paints && style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0)
    reject('outline')
  if (paints && style.backgroundAttachment.split(',').some(value => value.trim() !== 'scroll'))
    reject('background-attachment')
  if (paints && style.backgroundClip.split(',').some(value => value.trim() !== 'border-box'))
    reject('background-clip')
  if (element.scrollWidth > element.clientWidth && /auto|scroll|hidden/.test(style.overflowX))
    reject('horizontal scrolling')
  for (const pseudo of paints ? ['::before', '::after', '::marker'] : []) {
    const content = getComputedStyle(element, pseudo).content
    if (content && content !== 'none' && content !== 'normal')
      reject('pseudo-element')
  }
  if (element.shadowRoot) reject('shadow DOM')
  if (['SVG', 'CANVAS', 'VIDEO', 'IFRAME'].includes(element.tagName.toUpperCase()))
    reject('unrecorded media')
  if (paints && style.backgroundImage !== 'none') {
    for (const layer of splitTop(style.backgroundImage, ',')) {
      try {
        if (!parseGradient(layer)) reject('background image')
      } catch {
        reject('background image')
      }
    }
  }
}

function roundedPath(
  context: CanvasRenderingContext2D,
  rect: PageRect,
  style: CSSStyleDeclaration,
) {
  const radius = (value: string) => {
    const parts = value.split(/\s+/)
    const length = (part: string, extent: number) =>
      Number.parseFloat(part) * (part.endsWith('%') ? extent / 100 : 1)
    return { x: length(parts[0], rect.width), y: length(parts[1] ?? parts[0], rect.height) }
  }
  context.beginPath()
  context.roundRect(rect.x, rect.y, rect.width, rect.height, [
    radius(style.borderTopLeftRadius),
    radius(style.borderTopRightRadius),
    radius(style.borderBottomRightRadius),
    radius(style.borderBottomLeftRadius),
  ])
}

/** The pixel grid of a capture: its top-left corner and size in presented viewport coordinates,
 * and its size in device pixels. A strip of it keeps x, width and columns, and starts whole pixel
 * rows further down (`row / resolution`). */
export type CaptureArea = Readonly<{
  x: number
  y: number
  width: number
  height: number
  columns: number
  rows: number
}>
export function captureArea(demand: readonly PageRect[], resolution: number): CaptureArea {
  const x = Math.min(...demand.map(rect => rect.x))
  const y = Math.min(...demand.map(rect => rect.y))
  const width =
    Math.ceil((Math.max(...demand.map(rect => rect.x + rect.width)) - x) * resolution) / resolution
  const height =
    Math.ceil((Math.max(...demand.map(rect => rect.y + rect.height)) - y) * resolution) / resolution
  return {
    x,
    y,
    width,
    height,
    columns: Math.ceil(width * resolution),
    rows: Math.ceil(height * resolution),
  }
}

/** Capture only the union of actual sampled support, in presented viewport coordinates.
 * Every descendant uses its presented rect, including document/overflow scroll and sticky.
 * Canvas allocation is bounded by visible effects plus the renderer's optical reach. */
export function capturePage(
  scope: HTMLElement,
  frames: readonly PageRect[],
  resolution: number,
  options: {
    demand?: readonly PageRect[]
    plane?: HTMLElement
    excluded?: ReadonlySet<Element>
    transparent?: boolean
    /** Rasterize exactly this part of the capture (a strip of `captureArea(demand)`), at the
     * same pixel grid. Only paint that touches it is measured for text and drawn. */
    area?: CaptureArea
  } = {},
) {
  const sampledImages: HTMLImageElement[] = []
  const started = traceStageStart()
  const document = scope.ownerDocument
  const getComputedStyle = document.defaultView!.getComputedStyle.bind(document.defaultView)
  const demand = options.demand ?? captureDemand(frames)
  const { x, y, width, height, columns, rows } = options.area ?? captureArea(demand, resolution)
  const canvas = document.createElement('canvas')
  canvas.width = columns
  canvas.height = rows
  const context = canvas.getContext('2d')!
  // Admission reads only need a colour or image-origin probe, not the full raster.
  // Keep those reads on a tiny CPU canvas so they never flush the capture's GPU work.
  const probe = document.createElement('canvas')
  probe.width = probe.height = 1
  const probeContext = probe.getContext('2d', { willReadFrequently: true })!
  context.scale(resolution, resolution)
  context.translate(-x, -y)
  // The document canvas propagates the body's background only when the root is transparent.
  // Accept a solid opaque canvas, never invent a colour for unrecorded ancestor paint.
  const rootStyle = getComputedStyle(document.documentElement)
  const bodyStyle = getComputedStyle(document.body)
  if (rootStyle.backgroundImage !== 'none' || bodyStyle.backgroundImage !== 'none')
    throw new UnsupportedPaint(scope, 'document canvas background image is unsupported')
  const canvasStyle = transparent(rootStyle.backgroundColor) ? bodyStyle : rootStyle
  /** The document canvas's colour (RGBA bytes): what the browser paints beyond the content,
   * such as the area a rubber-band overscroll uncovers. */
  let canvasColor: number[] | undefined
  if (!options.transparent) {
    if (transparent(canvasStyle.backgroundColor) || canvasStyle.backgroundImage !== 'none')
      throw new UnsupportedPaint(scope, 'unrecorded document canvas')
    context.fillStyle = canvasStyle.backgroundColor
    context.fillRect(x, y, width, height)
    probeContext.fillStyle = canvasStyle.backgroundColor
    probeContext.fillRect(0, 0, 1, 1)
    canvasColor = [...probeContext.getImageData(0, 0, 1, 1).data]
    if (canvasColor[3] !== 255) throw new UnsupportedPaint(scope, 'translucent document canvas')
  }
  const active = (rect: PageRect) =>
    intersects(rect, { x, y, width, height }) && demand.some(part => intersects(part, rect))
  // Relevant ancestor effects can alter every sampled descendant even outside their own box.
  for (let parent = scope.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    unsupported(parent, style)
    const canvasAncestor = parent === document.documentElement || parent === document.body
    if (
      style.backgroundImage !== 'none' ||
      (!canvasAncestor && !transparent(style.backgroundColor))
    )
      throw new UnsupportedPaint(parent, 'unrecorded ancestor paint')
  }
  if (!options.transparent && scope !== document.body && scope !== document.documentElement) {
    const bounds = scope.getBoundingClientRect()
    if (
      demand.some(
        part =>
          part.x < bounds.left ||
          part.y < bounds.top ||
          part.x + part.width > bounds.right ||
          part.y + part.height > bounds.bottom,
      )
    )
      throw new UnsupportedPaint(scope, 'capture demand outside scope')
  }
  type PaintNode = {
    element: Element
    style: CSSStyleDeclaration
    rect: DOMRect
    touches: boolean
    children: PaintNode[]
  }
  const clipped = (rect: PageRect, clip: PageRect): PageRect => {
    const left = Math.max(rect.x, clip.x)
    const top = Math.max(rect.y, clip.y)
    return {
      x: left,
      y: top,
      width: Math.max(0, Math.min(rect.x + rect.width, clip.x + clip.width) - left),
      height: Math.max(0, Math.min(rect.y + rect.height, clip.y + clip.height) - top),
    }
  }
  function measure(element: Element, clip: PageRect): PaintNode | undefined {
    if (element !== scope && options.excluded?.has(element)) return
    if (element.matches('[data-glass-effect], [data-glass-container], [data-glass-owned]')) return
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return
    const rect = element.getBoundingClientRect()
    const ink = paintInkBounds(element, style)
    const visible = ink ? clipped(ink, clip) : clip
    const touches = visible.width > 0 && visible.height > 0 && active(visible)
    const childClip = clipped(
      {
        x: element === options.plane || style.overflowX === 'visible' ? clip.x : rect.x,
        y: element === options.plane || style.overflowY === 'visible' ? clip.y : rect.y,
        width:
          element === options.plane || style.overflowX === 'visible'
            ? clip.width
            : element.clientWidth,
        height:
          element === options.plane || style.overflowY === 'visible'
            ? clip.height
            : element.clientHeight,
      },
      clip,
    )
    const children = [...element.children].flatMap(child => {
      const measured = measure(child, childClip)
      return measured ? [measured] : []
    })
    if (!touches && !children.length) return
    unsupported(element, style, touches)
    if (touches && style.position === 'relative' && element.parentElement) {
      for (const sibling of element.parentElement.children) {
        if (sibling === element || sibling.matches('[data-glass-effect], [data-glass-container]'))
          continue
        if (intersects(rect, sibling.getBoundingClientRect()))
          throw new UnsupportedPaint(element, 'overlapping positioned paint order')
      }
    }
    return { element, style, rect, touches, children }
  }
  function paint(node: PaintNode) {
    const { element, style, rect, touches, children } = node
    context.save()
    if (touches) {
      context.save()
      roundedPath(context, rect, style)
      context.clip()
      context.fillStyle = style.backgroundColor
      context.fillRect(rect.x, rect.y, rect.width, rect.height)
      if (style.backgroundImage !== 'none') {
        context.save()
        context.translate(rect.x, rect.y)
        drawBackgroundLayers(
          context,
          {
            image: style.backgroundImage,
            size: style.backgroundSize,
            position: style.backgroundPosition,
            repeat: style.backgroundRepeat,
          },
          rect.width,
          rect.height,
          0,
          error => {
            throw new UnsupportedPaint(element, error.message)
          },
          'always',
        )
        context.restore()
      }
      if (element.tagName === 'IMG' && (element as HTMLImageElement).currentSrc) {
        const image = element as HTMLImageElement
        if (image.complete && !image.naturalWidth)
          throw new UnsupportedPaint(element, 'image failed to load')
        if (!image.complete)
          throw new UnsupportedPaint(element, 'image pending')
        if (
          style.objectFit !== 'fill' &&
          style.objectFit !== 'cover' &&
          style.objectFit !== 'contain'
        )
          throw new UnsupportedPaint(element, 'object-fit')
        if (style.objectPosition !== '50% 50%')
          throw new UnsupportedPaint(element, 'object-position')
        context.save()
        context.beginPath()
        context.rect(rect.x, rect.y, rect.width, rect.height)
        context.clip()
        let drawWidth = rect.width
        let drawHeight = rect.height
        if (style.objectFit !== 'fill') {
          const scale = (style.objectFit === 'cover' ? Math.max : Math.min)(
            rect.width / image.naturalWidth,
            rect.height / image.naturalHeight,
          )
          drawWidth = image.naturalWidth * scale
          drawHeight = image.naturalHeight * scale
        }
        sampledImages.push(image)
        context.drawImage(
          image,
          rect.x + (rect.width - drawWidth) / 2,
          rect.y + (rect.height - drawHeight) / 2,
          drawWidth,
          drawHeight,
        )
        try {
          probeContext.drawImage(image, 0, 0, 1, 1)
          probeContext.getImageData(0, 0, 1, 1)
        } catch (error) {
          if ((error as Error).name === 'SecurityError')
            throw new UnsupportedPaint(element, 'image origin is not readable')
          throw error
        }
        context.restore()
      }
      context.restore()
      context.save()
      if (style.overflowX !== 'visible' && style.overflowY !== 'visible') {
        roundedPath(context, rect, style)
        context.clip()
      }
      const textNodes = [...element.childNodes].filter(
        node => node.nodeType === 3 && node.textContent?.trim(),
      )
      if (textNodes.length && element.children.length)
        throw new UnsupportedPaint(element, 'mixed inline text')
      if (textNodes.length) {
        if (style.writingMode !== 'horizontal-tb' || style.direction !== 'ltr')
          throw new UnsupportedPaint(element, 'text direction')
        context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        context.fillStyle = style.color
        context.textBaseline = 'alphabetic'
        context.letterSpacing = style.letterSpacing
        for (const node of textNodes) {
          const range = document.createRange()
          const text = node.textContent!
          // Group adjacent characters by their presented line, then let Canvas shape each line.
          let line = ''
          let bounds: DOMRect | undefined
          const drawLine = () => {
            if (!bounds || !line.trim()) return
            const metrics = context.measureText(line)
            const emHeight = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent
            context.fillText(
              line,
              bounds.x,
              bounds.y + (bounds.height - emHeight) / 2 + metrics.fontBoundingBoxAscent,
            )
          }
          for (let index = 0; index < text.length; index++) {
            range.setStart(node, index)
            range.setEnd(node, index + 1)
            const glyph = range.getBoundingClientRect()
            if (!glyph.width) continue
            if (bounds && Math.abs(glyph.y - bounds.y) > 0.5) {
              drawLine()
              line = ''
              bounds = undefined
            }
            bounds ??= glyph
            line += text[index]
          }
          drawLine()
        }
      }
      context.restore()
    }
    if (
      element !== options.plane &&
      (style.overflowX !== 'visible' || style.overflowY !== 'visible')
    ) {
      context.beginPath()
      context.rect(
        style.overflowX === 'visible' ? x : rect.x,
        style.overflowY === 'visible' ? y : rect.y,
        style.overflowX === 'visible' ? width : element.clientWidth,
        style.overflowY === 'visible' ? height : element.clientHeight,
      )
      context.clip()
      if (style.overflowX !== 'visible' && style.overflowY !== 'visible') {
        roundedPath(context, rect, style)
        context.clip()
      }
    }
    for (const child of children) paint(child)
    context.restore()
  }
  try {
    const measured = measure(scope, { x, y, width, height })
    if (measured) paint(measured)
    pageWork.rasters++
    traceStage('page-capture-raster', started, () => `${canvas.width}x${canvas.height}`)
    return { canvas, sampledImages, origin: { x, y }, width, height, resolution, canvasColor }
  } catch (error) {
    canvas.width = canvas.height = 0
    throw error
  }
}
