/**
 * Runs touch-down preparation after the frame that shows the press.
 *
 * Work a control starts at touch-down to be ready sooner (a Menu preparing its presentation, a
 * Pressable's `prefetch`) used to run in the touch-down task itself, so the press's first frame
 * waited for it. Native shows press feedback in the frame after touch-down and prepares behind
 * it. This runs `work` in a task after the next animation frame has rendered.
 *
 * Returns a cancel function. A release that needs the work before it has run (a quick tap that
 * opens a menu) cancels it and does it at once instead.
 */
export function afterPressFrame(work: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined = requestAnimationFrame(() => {
    frame = undefined
    timer = setTimeout(() => {
      timer = undefined
      work()
    }, 0)
  })
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    clearTimeout(timer)
    frame = timer = undefined
  }
}
