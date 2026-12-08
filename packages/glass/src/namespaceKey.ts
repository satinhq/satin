import './packageIdentity.ts'
import type { NamespaceID } from './namespace.ts'
// Renderer keys stay strings; public identity follows the shared namespace value.
const namespaceKeys = new WeakMap<NamespaceID, string>()
let nextNamespaceKey = 0
export function glassNamespaceKey(namespace: NamespaceID): string {
  let key = namespaceKeys.get(namespace)
  if (key === undefined) {
    key = `public-glass-${++nextNamespaceKey}`
    namespaceKeys.set(namespace, key)
  }
  return key
}
