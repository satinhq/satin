// Serialized into an HTML response by the build plugin. Nothing from the app,
// including its startup script, CSS or cached images, is available here.
function recoverInstalledApp() {
  const status = document.querySelector('p')!
  const retry = document.querySelector('button')!
  const workers = navigator.serviceWorker
  let running = false
  let reconnected = false
  let retried = false
  let retryTimer: number | undefined
  const marker = 'satin:restored:' + location.pathname

  function showRetry(message = 'Couldn’t restore the app. Check your connection and try again.') {
    running = false
    status.textContent = message
    retry.hidden = false
  }

  async function restore(manual = false) {
    if (running) return
    window.clearTimeout(retryTimer)
    running = true
    reconnected = false
    retry.hidden = true
    status.textContent = 'Restoring app…'
    const channel = new MessageChannel()
    const abort = new AbortController()
    const deadline = setTimeout(() => abort.abort(), 120_000)
    const timedOut = new Promise<never>((_, reject) =>
      abort.signal.addEventListener('abort', () => reject(new Error('Timed out')), { once: true }),
    )
    try {
      const registration = await Promise.race([workers.getRegistration(), timedOut])
      if (!registration) throw new Error('Missing registration')
      // A deployment may have replaced every URL our old worker knows.
      // Prefer a completed successor, even if the network has since gone away.
      if (!registration.waiting && !registration.installing) {
        await Promise.race([registration.update().catch(() => undefined), timedOut])
      }
      const installing = registration.installing
      if (installing) {
        await Promise.race([
          new Promise<void>(resolve => {
            const inspect = () => {
              if (installing.state !== 'installing') resolve()
            }
            installing.addEventListener('statechange', inspect, { signal: abort.signal })
            inspect()
          }),
          timedOut,
        ])
      }
      const waiting = registration.waiting
      const target = waiting ?? registration.active
      if (!target) throw new Error('Missing worker')
      const controlled = new Promise<void>(resolve => {
        const inspect = () => {
          if (workers.controller === target && target.state === 'activated') resolve()
        }
        workers.addEventListener('controllerchange', inspect, { signal: abort.signal })
        target.addEventListener('statechange', inspect, { signal: abort.signal })
        inspect()
      })
      const reply = new Promise<string>(resolve => {
        channel.port1.onmessage = event => resolve(event.data)
      })
      target.postMessage({ type: 'SATIN_RESTORE_BUNDLE', activate: !!waiting }, [channel.port2])
      const result = await Promise.race([reply, timedOut])
      if (result === 'busy') return showRetry('Close other windows of this app and try again.')
      if (result === 'offline') {
        showRetry()
        // Connections can return mid-download, or without an online event.
        // Allow one more attempt without polling an unreachable deployment.
        if (reconnected || !retried) {
          retried = true
          retryTimer = window.setTimeout(() => void restore(), reconnected ? 0 : 3000)
        }
        return
      }
      if (result !== 'ready') throw new Error('Repair failed')
      await Promise.race([controlled, timedOut])
      // Only reload after readback and takeover. Bound repeated cache loss,
      // including a store that reports success but loses writes immediately.
      try {
        sessionStorage.setItem(marker, String(Date.now()))
      } catch {
        // Storage is optional. A manual attempt can still finish.
        if (!manual) return showRetry('App restored. Tap Retry to open it.')
      }
      location.reload()
    } catch {
      showRetry()
    } finally {
      clearTimeout(deadline)
      channel.port1.close()
      abort.abort()
    }
  }
  retry.onclick = () => void restore(true)
  window.addEventListener('online', () => {
    if (running) reconnected = true
    else void restore()
  })
  try {
    const last = Number(sessionStorage.getItem(marker))
    if (Date.now() - last < 30_000) return showRetry()
  } catch {
    // A missing session store must not block bundle repair.
  }
  void restore()
}

export function recoveryDocument() {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Restore app</title>
<style>
:root{color-scheme:light dark;font: -apple-system-body;font-family:system-ui,sans-serif}
html,body{height:100%;margin:0}body{display:grid;place-items:center;text-align:center}
main{max-width:19rem;padding:24px}p{line-height:1.4}
button{border:0;border-radius:24px;min-height:44px;padding:0 24px;background:LinkText;color:Canvas;font:inherit;font-weight:600}
</style></head><body><main><p role="status">Restoring app…</p><button hidden>Retry</button></main>
<script>(${recoverInstalledApp.toString()})()</script></body></html>`
}
