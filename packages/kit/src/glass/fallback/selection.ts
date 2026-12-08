import { strictGlassRequested } from '../failurePolicy.ts'

/**
 * The CSS material explicitly requested for the initial renderer, from `?glass=` or
 * `<html data-satin-glass>` (the query wins when present). `fallback` is the shipped CSS blur
 * material. `flat` is a measuring setting, never a shipping material: the same fallback runtime and
 * motion with nothing sampled behind the material (no backdrop filter). Strict glass wins over both.
 * Release error recovery is owned separately by MaterialEffectRoot.
 */
export function requestedCssMaterial(): 'fallback' | 'flat' | null {
  if (typeof document === 'undefined' || strictGlassRequested()) return null
  const value =
    new URLSearchParams(window.location.search).get('glass') ??
    document.documentElement.dataset.satinGlass
  return value === 'fallback' || value === 'flat' ? value : null
}

export function fallbackGlassRequested() {
  return requestedCssMaterial() !== null
}
