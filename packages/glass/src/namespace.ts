import './packageIdentity.ts'
import { useState } from 'react'
const namespaceBrand: unique symbol = Symbol('satin.namespace')

/** A scope for matched-geometry ids. Two views match only if they share an id and a namespace. */
export type NamespaceID = Readonly<{ [namespaceBrand]: true }>

/** Returns a namespace that stays the same for the life of the component. Pass it to
 * `MatchedGeometryEffect` and `MatchedTransitionSource`. */
export function useNamespace(): NamespaceID {
  const [namespace] = useState<NamespaceID>(defineNamespace)
  return namespace
}

/**
 * A namespace declared once at module scope, for views that share no parent component: a
 * `MatchedTransitionSource` in one route and the screen it zooms into in another. Inside one
 * component, use `useNamespace()`.
 * @example
 * export const albumZoom = defineNamespace()
 * @experimental Shared by the zoom navigation transition.
 */
export function defineNamespace(): NamespaceID {
  return Object.freeze({ [namespaceBrand]: true as const })
}
