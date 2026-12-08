let developmentFallbackNoticeShown = false
export function showDevelopmentFallbackNotice() {
  if (developmentFallbackNoticeShown) return
  developmentFallbackNoticeShown = true
  const notice = document.createElement('div')
  notice.dataset.satinGlassNotice = 'true'
  notice.textContent = 'Glass: fallback material, WebGPU unavailable'
  notice.setAttribute('role', 'status')
  notice.style.cssText =
    'position:fixed;top:calc(var(--satin-inset-top,0px) + 4px);left:50%;transform:translateX(-50%);' +
    'z-index:2147483646;width:max-content;max-width:calc(100% - 24px);text-align:center;' +
    'padding:4px 8px;border-radius:6px;background:#242424;' +
    'color:white;font:11px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;pointer-events:none'
  const root = document.querySelector('[data-satin-root]') ?? document.documentElement
  root.append(notice)
  // This is startup information, not a permanent overlay on navigation titles.
  // Observe the first interaction without cancelling or retargeting its input.
  const dismiss = () => {
    notice.remove()
    document.removeEventListener('pointerdown', dismiss, true)
    document.removeEventListener('keydown', dismiss, true)
  }
  document.addEventListener('pointerdown', dismiss, { capture: true, once: true })
  document.addEventListener('keydown', dismiss, { capture: true, once: true })
  console.info(notice.textContent)
}
