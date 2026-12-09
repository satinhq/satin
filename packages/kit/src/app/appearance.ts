import { useSyncExternalStore } from 'react'
import { installAppearanceStore, type PreferredColorScheme } from './appearanceStore.ts'

const store = () => installAppearanceStore()
export const readDarkAppearance = () => store().getSnapshot().dark
export const subscribeAppearance = (listener: () => void) => store().subscribe(listener)
export function useDarkAppearance() {
  return useSyncExternalStore(subscribeAppearance, readDarkAppearance, () => false)
}
/** The appearance glass draws (see `AppearanceSnapshot.glassDark`). Script-resolved ink and tints
 * on glass read it here; CSS-styled glass ink keys on `<html data-satin-glass-appearance>`. */
export const readGlassDarkAppearance = () => store().getSnapshot().glassDark
const gpuGlassOwners = new Set<string>()
/** Called by each glass owner with whether it presents GPU glass. Glass appearance changes are
 * delayed while any owner presents GPU glass; CSS glass alone follows the page at once. */
export function deferGlassAppearance(owner: string, gpu: boolean) {
  if (gpu) gpuGlassOwners.add(owner)
  else gpuGlassOwners.delete(owner)
  store().setGlassDeferred(gpuGlassOwners.size > 0)
}
export function useGlassDarkAppearance() {
  return useSyncExternalStore(subscribeAppearance, readGlassDarkAppearance, () => false)
}

/** Returns a short log of appearance changes and lifecycle events, for diagnosing appearance
 * after a resume. */
export const readAppearanceDiagnostics = () => store().getDiagnostics()

/** Forces the whole app into `light` or `dark`. `system` or null follows the system again. The
 * override lasts until the page reloads, so store the user's choice with `useAppStorage` and
 * apply it at launch. */
export function preferredColorScheme(scheme: PreferredColorScheme) {
  store().setPreferredColorScheme(scheme)
}
export type { PreferredColorScheme }
