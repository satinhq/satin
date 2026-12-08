import {
  glassWebGPUWasCapable,
} from '@satinhq/glass/internal'
export {
  markGlassWebGPUCapable,
} from '@satinhq/glass/internal'
/** Explicit strict glass always wins, even over an explicit fallback request. */
export function strictGlassRequested() {
  if (import.meta.env.SATIN_STRICT_GLASS === true || import.meta.env.SATIN_STRICT_GLASS === '1')
    return true
  if (typeof document === 'undefined') return false
  const query = new URLSearchParams(window.location.search).get('glass')
  const attribute = document.documentElement.dataset.satinGlass
  return (
    query === 'strict' ||
    attribute === 'strict' ||
    query === 'webgpu' ||
    (query === null && attribute === 'webgpu')
  )
}

/** Release apps recover broadly. Development only tolerates missing startup capability. */
export function automaticGlassFallbackAllowed(failure?: { code: string; message: string }) {
  if (typeof document === 'undefined' || strictGlassRequested()) return false
  if (import.meta.env.MODE === 'test') return false
  if (import.meta.env.DEV === false) return true
  return (
    import.meta.env.DEV === true &&
    !glassWebGPUWasCapable() &&
    (failure?.code === 'gpu-unavailable' ||
      (failure?.code === 'adapter-unavailable' &&
        failure.message.includes('navigator.gpu.requestAdapter returned null')))
  )
}
