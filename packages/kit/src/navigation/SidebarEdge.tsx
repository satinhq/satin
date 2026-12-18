import { useRef, type PointerEvent } from 'react'

/** A narrow leading gutter, outside the row gesture arena. Vertical drags remain scrolls. */
export function SidebarEdge({ rtl, open }: { rtl: boolean; open: () => void }) {
  const origin = useRef<{ id: number; x: number; y: number } | undefined>(undefined)
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    origin.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  return (
    <div
      data-satin-sidebar-edge=""
      aria-hidden="true"
      onPointerDown={begin}
      onLostPointerCapture={() => {
        origin.current = undefined
      }}
      onPointerMove={event => {
        const start = origin.current
        if (!start || start.id !== event.pointerId) return
        const travel = (event.clientX - start.x) * (rtl ? -1 : 1)
        if (Math.abs(event.clientY - start.y) > Math.max(12, travel)) origin.current = undefined
        else if (travel >= 24) {
          origin.current = undefined
          open()
        }
      }}
    />
  )
}
