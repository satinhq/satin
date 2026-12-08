import {
  createContext,
  useContext,
  useMemo,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  type Ref,
} from 'react'
import { Glass, resolveGlass } from '../public/glassValue.ts'
import { glassNamespaceKey } from '../namespaceKey.ts'
import type { NamespaceID } from '../namespace.ts'
import type { GlassShape as InternalShape } from '../regions.ts'
import { observeGlassInput } from './input.ts'
import { PageAdapter } from './adapter.ts'
import { fallbackStyle } from './fallbackStyle.ts'
import type { GlassProviderProps, GlassStatus } from './types.ts'

const ProviderContext = createContext<
  | { adapter: PageAdapter; status: GlassStatus; appearance?: GlassProviderProps['appearance'] }
  | undefined
>(undefined)
const ContainerContext = createContext<
  { id: string; spacing: number; element: RefObject<HTMLDivElement | null> } | undefined
>(undefined)
export type { GlassProviderProps, GlassStatus } from './types.ts'
export type GlassShape =
  'capsule' | 'circle' | Readonly<{ kind: 'roundedRectangle'; cornerRadius: number }>
export type GlassEffectProps = HTMLAttributes<HTMLDivElement> & {
  ref?: Ref<HTMLDivElement>
  glass?: Glass
  shape?: GlassShape
  in?: NamespaceID
  glassEffectID?: string
  glassEffectUnion?: string
  glassEffectTransition?: 'matchedGeometry' | 'materialize' | 'identity'
}

/** Owns glass rendering for an ordinary page without adding a DOM wrapper. */
export function GlassProvider({ children, ...options }: GlassProviderProps) {
  const parent = useContext(ProviderContext)
  if (parent) {
    const development =
      (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV ??
      (typeof process !== 'undefined' && process.env.NODE_ENV !== 'production')
    if (development) throw new Error('Nested GlassProvider is not supported')
    return <>{children}</>
  }
  return <OwnedProvider {...options}>{children}</OwnedProvider>
}

function OwnedProvider({ children, ...options }: GlassProviderProps) {
  const [status, setStatus] = useState<GlassStatus>({ material: 'pending' })
  const [failure, setFailure] = useState<Error>()
  const [adapter] = useState(() => new PageAdapter(setStatus, setFailure))
  useEffect(() => {
    adapter.configure(options)
  }, [
    adapter,
    options.scope,
    options.appearance,
    options.mode,
    options.onError,
    options.onStatusChange,
  ])
  useEffect(() => adapter.start(), [adapter])
  if (failure) throw failure
  return (
    <ProviderContext value={{ adapter, status, appearance: options.appearance }}>
      {children}
    </ProviderContext>
  )
}

/** A local material behind DOM-owned content. */
export function GlassEffect({
  glass = Glass.regular,
  shape = 'capsule',
  in: namespace,
  glassEffectID,
  glassEffectUnion,
  glassEffectTransition,
  style,
  ref: authorRef,
  children,
  ...props
}: GlassEffectProps) {
  const provider = useContext(ProviderContext)
  const container = useContext(ContainerContext)
  const element = useRef<HTMLDivElement>(null)
  const ref = useComposedRef(element, authorRef)
  const id = useId()
  const material = resolveGlass(glass).material
  const namespaceKey = namespace ? glassNamespaceKey(namespace) : undefined
  if (!provider) throw new Error('GlassEffect requires GlassProvider')
  if ((glassEffectID !== undefined || glassEffectUnion !== undefined) && !namespaceKey)
    throw new Error('glassEffectID and glassEffectUnion require a namespace')
  if (glassEffectUnion !== undefined && !container)
    throw new Error('glassEffectUnion requires GlassEffectContainer')
  if (
    typeof shape === 'object' &&
    ('bottomCornerRadius' in shape ||
      !Number.isFinite(shape.cornerRadius) ||
      shape.cornerRadius < 0)
  )
    throw new TypeError('Invalid GlassEffect corner radius')
  const descriptor = JSON.stringify([
    material,
    shape,
    namespaceKey,
    glassEffectID,
    glassEffectUnion,
    glassEffectTransition,
    container?.id,
    container?.spacing,
  ])
  // Parent container refs are attached after child layout effects. Register after the full commit.
  useEffect(() => {
    if (!element.current) return
    const unregister = provider.adapter.register({
      id,
      element: element.current,
      container: container?.element.current
        ? { id: container.id, element: container.element.current }
        : undefined,
      descriptor: {
        id,
        material,
        shape: shape as InternalShape,
        namespace: namespaceKey,
        union: glassEffectUnion,
        transition: glassEffectTransition,
        container: container ? { id: container.id, spacing: container.spacing } : undefined,
        morph:
          glassEffectID === undefined ? undefined : { id: glassEffectID, namespace: namespaceKey! },
      },
    })
    const stopInput = material.interactive
      ? observeGlassInput(element.current, id, provider.adapter.interaction)
      : undefined
    const observer = new element.current.ownerDocument.defaultView!.ResizeObserver(
      provider.adapter.invalidateGeometry,
    )
    observer.observe(element.current)
    return () => {
      stopInput?.()
      observer.disconnect()
      unregister()
    }
  }, [provider.adapter, id, descriptor])
  const radius = typeof shape === 'object' ? shape.cornerRadius : 9999
  const systemDark = useSystemDark()
  const appearance =
    provider.appearance === 'dark' || provider.appearance === 'light'
      ? provider.appearance
      : systemDark
        ? 'dark'
        : 'light'
  const fallback = fallbackStyle(material, appearance, provider.status.material === 'opaque')
  return (
    <div
      {...props}
      ref={ref}
      data-glass-effect=""
      data-glass-material={provider.status.material}
      style={{ position: 'relative', isolation: 'isolate', borderRadius: radius, ...style }}
    >
      <span
        data-glass-owned=""
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 'inherit',
          pointerEvents: 'none',
          zIndex: -1,
          colorScheme:
            provider.appearance === 'dark'
              ? 'dark'
              : provider.appearance === 'light'
                ? 'light'
                : 'light dark',
          visibility: provider.status.material === 'gpu' ? 'hidden' : 'visible',
          ...fallback,
          WebkitBackdropFilter: fallback.backdropFilter,
        }}
      />
      {children}
    </div>
  )
}

/** Keeps matching identities and unions in one persistent material presenter. */
export function GlassEffectContainer({
  spacing = 20,
  ref: authorRef,
  children,
  style,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  ref?: Ref<HTMLDivElement>
  spacing?: number
  children?: ReactNode
}) {
  const id = useId()
  const element = useRef<HTMLDivElement>(null)
  const ref = useComposedRef(element, authorRef)
  if (!Number.isFinite(spacing) || spacing < 0)
    throw new TypeError('GlassEffectContainer spacing must be nonnegative')
  return (
    <ContainerContext value={{ id, spacing, element }}>
      <div
        {...props}
        ref={ref}
        data-glass-container=""
        style={{ position: 'relative', isolation: 'isolate', ...style }}
      >
        {children}
      </div>
    </ContainerContext>
  )
}

const darkScheme = '(prefers-color-scheme: dark)'
function subscribeToScheme(changed: () => void) {
  const query = matchMedia(darkScheme)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}
/** Whether the system appearance is dark; the CSS material follows it as the GPU glass does. */
function useSystemDark() {
  return useSyncExternalStore(
    subscribeToScheme,
    () => matchMedia(darkScheme).matches,
    () => false,
  )
}

/** React 19 callback refs may return cleanup instead of accepting a later null. */
function useComposedRef(local: RefObject<HTMLDivElement | null>, author?: Ref<HTMLDivElement>) {
  return useMemo(
    () => (node: HTMLDivElement | null) => {
      local.current = node
      const cleanup = typeof author === 'function' ? author(node) : undefined
      if (author && typeof author !== 'function') author.current = node
      return () => {
        local.current = null
        if (typeof cleanup === 'function') cleanup()
        else if (typeof author === 'function') author(null)
        else if (author) author.current = null
      }
    },
    [local, author],
  )
}
