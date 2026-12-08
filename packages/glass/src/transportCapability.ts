import './packageIdentity.ts'
let webgpuWorked = false

/** A later adapter outage on a working device is a renderer failure, not missing capability. */
export function markGlassWebGPUCapable() {
  webgpuWorked = true
}

export function glassWebGPUWasCapable() {
  return webgpuWorked
}

export function glassCapabilityUnavailable(failure: { code: string; message: string }) {
  return (
    failure.code === 'gpu-unavailable' ||
    /GlassCapabilityUnavailable:/.test(failure.message) ||
    failure.message.includes('navigator.gpu.requestAdapter returned null')
  )
}
