import { useLayoutEffect, useRef } from 'react'

/** Shared with pull-to-refresh. Its historical cycle remains pending a native motion fit. */
export function ActivityIndicatorSegments({ running }: { running: boolean }) {
  const first = useRef<SVGRectElement>(null)
  useLayoutEffect(() => {
    // Both callers own a dedicated SVG timeline. Keep its phase and the snapshot intact.
    const svg = first.current?.parentElement
    if (!running || !(svg instanceof SVGSVGElement)) return
    const doc = svg.ownerDocument
    const view = doc.defaultView
    let cached = false
    let paused = false
    const update = () => {
      const next = cached || doc.hidden
      if (paused === next) return
      paused = next
      if (paused) svg.pauseAnimations()
      else svg.unpauseAnimations()
    }
    const hide = () => {
      cached = true
      update()
    }
    const show = () => {
      cached = false
      update()
    }
    doc.addEventListener('visibilitychange', update)
    view?.addEventListener('pagehide', hide)
    view?.addEventListener('pageshow', show)
    update()
    return () => {
      doc.removeEventListener('visibilitychange', update)
      view?.removeEventListener('pagehide', hide)
      view?.removeEventListener('pageshow', show)
      if (paused) svg.unpauseAnimations()
    }
  }, [running])
  return Array.from({ length: 8 }, (_, index) => (
    <rect
      key={index}
      ref={index === 0 ? first : undefined}
      x="9"
      y="1"
      width="2"
      height="5"
      rx="1"
      fill="currentColor"
      transform={`rotate(${index * 45} 10 10)`}
      opacity={(index + 1) / 8}
    >
      {running && (
        <animate
          attributeName="opacity"
          values="1;0.15"
          dur="1.5s"
          begin={`${index * 0.1875}s`}
          repeatCount="indefinite"
        />
      )}
    </rect>
  ))
}
