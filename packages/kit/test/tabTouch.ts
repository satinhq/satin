export function tabTouch(
  target: HTMLElement,
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  identifier: number,
  clientY: number,
  clientX = 195,
  otherIdentifier?: number,
) {
  const touch: Touch = {
    identifier,
    target,
    clientX,
    clientY,
    pageX: clientX,
    pageY: clientY,
    screenX: clientX,
    screenY: clientY,
    radiusX: 1,
    radiusY: 1,
    rotationAngle: 0,
    force: 1,
  }
  target.dispatchEvent(
    new TouchEvent(type, {
      bubbles: true,
      touches:
        type === 'touchend' || type === 'touchcancel'
          ? []
          : otherIdentifier === undefined
            ? [touch]
            : [{ ...touch, identifier: otherIdentifier }, touch],
      changedTouches: [touch],
    }),
  )
}
