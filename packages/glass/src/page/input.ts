import type { GlassInteraction } from '../rendererContract.ts'

/** Observe native input without owning activation, focus, pointer capture or scroll arbitration. */
export function observeGlassInput(
  element: HTMLElement,
  regionId: string,
  send: (interaction: GlassInteraction) => void,
) {
  const document = element.ownerDocument
  const window = document.defaultView!
  let pointer: number | undefined
  let keyboard = false
  const emit = (phase: GlassInteraction['phase'], event?: PointerEvent) => {
    const rect = element.getBoundingClientRect()
    send({
      regionId,
      phase,
      epoch: performance.timeOrigin + performance.now(),
      contact: event ? { x: event.clientX - rect.x, y: event.clientY - rect.y } : undefined,
    })
  }
  const disabled = (target: EventTarget | null) =>
    !!target && (target as Node).nodeType === 1 &&
    !!(target as Element).closest(':disabled, [aria-disabled="true"], input, textarea, [contenteditable="true"]')
  const down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || disabled(event.target)) return
    pointer = event.pointerId
    emit('pressed', event)
  }
  const move = (event: PointerEvent) => {
    if (event.pointerId === pointer) emit('dragging', event)
  }
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return
    pointer = undefined
    emit('releasing', event)
  }
  const cancel = () => {
    if (pointer === undefined && !keyboard) return
    pointer = undefined
    keyboard = false
    emit('rest')
  }
  const keydown = (event: KeyboardEvent) => {
    if (event.repeat || disabled(event.target) || ![' ', 'Enter'].includes(event.key)) return
    keyboard = true
    emit('pressed')
  }
  const keyup = (event: KeyboardEvent) => {
    if (!keyboard || ![' ', 'Enter'].includes(event.key)) return
    keyboard = false
    emit('releasing')
  }
  // Observation only: none of these listeners cancels the event, so none may hold a pan back.
  element.addEventListener('pointerdown', down, { passive: true })
  element.addEventListener('keydown', keydown)
  element.addEventListener('keyup', keyup)
  element.addEventListener('focusout', cancel)
  window.addEventListener('pointermove', move, { passive: true })
  window.addEventListener('pointerup', up, { passive: true })
  window.addEventListener('pointercancel', cancel, { passive: true })
  window.addEventListener('blur', cancel)
  window.addEventListener('scroll', cancel, true)
  document.addEventListener('visibilitychange', cancel)
  return () => {
    cancel()
    element.removeEventListener('pointerdown', down)
    element.removeEventListener('keydown', keydown)
    element.removeEventListener('keyup', keyup)
    element.removeEventListener('focusout', cancel)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('blur', cancel)
    window.removeEventListener('scroll', cancel, true)
    document.removeEventListener('visibilitychange', cancel)
  }
}
