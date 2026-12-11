import {
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useRef,
  type ComponentType,
  type ReactElement,
} from 'react'

/**
 * Rows that stay put when their content does.
 *
 * Apps usually build rows inline: fresh arrays, objects, elements and closures on every render of
 * the screen. Inside a `List` or `Form` (not in what a row presents: a sheet, a menu, an alert), the
 * kit's row primitives compare a row's new props with its last ones and keep the last render when
 * they are equal (`useRowProps`):
 * - primitives by value;
 * - the row's event callbacks, which the kit names for each primitive (`RowCallbacks`: `onPress`,
 *   `onChange`, `prefetch`, and every `onPress` in its swipe actions and context menu), are equal;
 *   the row calls the latest one, published before any layout effect of the commit runs;
 * - every other function (a render function such as a style's `makeBody`) by identity: the current
 *   render's function is the one called;
 * - plain data by content, including the props of elements passed as labels and accessories: an
 *   object whose prototype is Object.prototype or null, or a dense array, whose own properties are
 *   all enumerable string-keyed data properties (read from their descriptors: a getter never
 *   runs). Keys are compared in enumeration order, which a label can display;
 * - by identity: anything with an accessor, a non-enumerable or symbol key, a hole, another
 *   prototype (a date, a map, a class instance), an own `current` (a ref) or an own `then`
 *   function;
 * - React elements shallowly: same type and key, props compared by these rules, except that
 *   functions inside an element are compared by identity (the kit does not own its callbacks);
 * - a cycle is unequal.
 * Each comparison charges every value it visits (primitives, callbacks and refs too, and an array's
 * length or an object's key count before enumerating it) to one budget per row (ROW_BUDGET): past
 * it, the row is unequal and re-renders, with a warning in development. The budget also bounds the
 * depth of the walk. Contexts still propagate: a row that reads a context re-renders when it
 * changes.
 */

/** Whether rows below keep their last render. `List` and `Form` set it (`rowMemo`, on by default)
 * and a `Section` can override it; elsewhere (a toolbar, a standalone control, what a row
 * presents) it is off. */
export const RowMemoContext = createContext(false)

/** Values a row's comparison, or its copy, may visit. */
export const ROW_BUDGET = 2000

/** Which of a primitive's props are event callbacks the kit may route to the latest closure:
 * `props` by name at the top level, and every `onPress` inside the `actions` props (action lists,
 * their sections and submenus). */
export type RowCallbacks = Readonly<{ props: readonly string[]; actions: readonly string[] }>

/** A row's own swipe actions and context menu. */
export const ROW_ACTIONS: RowCallbacks = { props: [], actions: ['swipeActions', 'contextMenu'] }

/** Where a value sits, which decides whether a function there is an event callback. */
type Place = 'top' | 'actions' | 'element' | 'data'

/** Why a comparison was unequal when it could not compare (diagnostics). */
export type Uncomparable = 'cycle' | 'bounds'

type Budget = { left: number; reason?: Uncomparable }
type Walk = Budget & { ancestors: Set<object>; callbacks: RowCallbacks }

const ownData = (value: object, key: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor : undefined
}

/** `value` when it is a React element, read without running a getter. */
function element(value: object): ReactElement | undefined {
  return ownData(value, '$$typeof') && isValidElement(value) ? value : undefined
}

/** Charges `cost` to the budget; false (and the reason) once it is spent. */
function charge(budget: Budget, cost: number) {
  budget.left -= cost
  if (budget.left >= 0) return true
  budget.reason ??= 'bounds'
  return false
}

type Entries = { array: true; values: unknown[] } | { array: false; entries: [string, unknown][] }

/** The contents of plain data, read from data descriptors; undefined for anything compared by
 * identity (see above), or once the budget is spent. `elementProps`: the object is the props of an
 * element, where React (in development) defines its own non-enumerable `key` and `ref`. */
export function plainEntries(
  value: object,
  budget: Budget,
  elementProps = false,
): Entries | undefined {
  const array = Array.isArray(value)
  // An array's length is charged before anything of it is enumerated.
  if (array && !charge(budget, value.length)) return undefined
  const prototype = Object.getPrototypeOf(value)
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
    return undefined
  const keys = Reflect.ownKeys(value)
  if (!array && !charge(budget, keys.length)) return undefined
  if (array) {
    // Dense, and nothing but its elements and its length.
    if (keys.length !== value.length + 1) return undefined
    const values: unknown[] = []
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index)
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return undefined
      values.push(descriptor.value)
    }
    return { array: true, values }
  }
  const entries: [string, unknown][] = []
  for (const key of keys) {
    if (typeof key === 'symbol') return undefined
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!
    if (elementProps && (key === 'key' || key === 'ref') && !descriptor.enumerable) continue
    if (!('value' in descriptor) || !descriptor.enumerable) return undefined
    if (key === 'current' || (key === 'then' && typeof descriptor.value === 'function'))
      return undefined
    entries.push([key, descriptor.value])
  }
  return { array: false, entries }
}

/** The place of property `key` of a value at `place`. */
const placeOf = (place: Place, key: string, callbacks: RowCallbacks): Place =>
  place === 'top' ? (callbacks.actions.includes(key) ? 'actions' : 'data') : place
const isCallback = (place: Place, key: string | undefined, callbacks: RowCallbacks) =>
  key !== undefined &&
  ((place === 'top' && callbacks.props.includes(key)) || (place === 'actions' && key === 'onPress'))

/** Whether `a` and `b`, found at `key` of a value at `parent`, are equal. */
function equal(a: unknown, b: unknown, parent: Place, key: string | undefined, walk: Walk): boolean {
  // Every value visited counts, primitives too.
  if (!charge(walk, 1)) return false
  if (typeof a === 'function' && typeof b === 'function' && isCallback(parent, key, walk.callbacks))
    return true
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  const left = element(a)
  const right = element(b)
  if (left || right) {
    if (!left || !right) return false
    // Read as data, like everything else: a getter never runs.
    const read = (from: object, part: string) => ownData(from, part)?.value as unknown
    const props = read(left, 'props')
    const otherProps = read(right, 'props')
    if (
      read(left, 'type') !== read(right, 'type') ||
      read(left, 'key') !== read(right, 'key') ||
      typeof props !== 'object' ||
      typeof otherProps !== 'object' ||
      props === null ||
      otherProps === null
    )
      return false
    return equalEntries(props, otherProps, 'element', walk, true)
  }
  const place = key === undefined ? parent : placeOf(parent, key, walk.callbacks)
  return equalEntries(a, b, place, walk)
}

function equalEntries(a: object, b: object, place: Place, walk: Walk, elementProps = false) {
  const left = plainEntries(a, walk, elementProps)
  const right = left && plainEntries(b, walk, elementProps)
  if (!left || !right || left.array !== right.array) return false
  if (walk.ancestors.has(a) || walk.ancestors.has(b)) {
    walk.reason ??= 'cycle'
    return false
  }
  walk.ancestors.add(a)
  walk.ancestors.add(b)
  try {
    if (left.array && right.array)
      return (
        left.values.length === right.values.length &&
        left.values.every((value, index) => equal(value, right.values[index], place, undefined, walk))
      )
    if (left.array || right.array || left.entries.length !== right.entries.length) return false
    // Object.keys/values expose this order to a row's children. Compare the existing
    // entries in place so the common equal case needs no key lookup table.
    for (let index = 0; index < left.entries.length; index++) {
      const [key, value] = left.entries[index]!
      const [otherKey, other] = right.entries[index]!
      if (key !== otherKey) return false
      // A ref is identity: attaching it is the point.
      if (key === 'ref' ? value !== other : !equal(value, other, place, key, walk)) return false
    }
    return true
  } finally {
    walk.ancestors.delete(a)
    walk.ancestors.delete(b)
  }
}

/** A comparison's state: its budget and, after it, why it could not compare. */
export const rowWalk = (callbacks: RowCallbacks): Walk => ({
  left: ROW_BUDGET,
  ancestors: new Set(),
  callbacks,
})

/** Whether a row's props are equal by the rules above. */
export const rowPropsEqual = (a: object, b: object, walk: Walk) =>
  equalEntries(a, b, 'top', walk, true)

/** The value at `path`, read through data properties only. */
export function readPath(value: unknown, path: readonly (string | number)[]) {
  let current = value
  for (const step of path) {
    if (current === null || typeof current !== 'object') return undefined
    const descriptor = ownData(current, String(step))
    if (!descriptor) return undefined
    current = descriptor.value
  }
  return current
}

type Route = Budget & {
  ancestors: WeakSet<object>
  callbacks: RowCallbacks
  read: (path: readonly (string | number)[]) => unknown
}

/** `value` with its event callbacks routed to the latest value, or undefined when routing it would
 * visit more than ROW_BUDGET values: then it must be used as it is and never kept across renders,
 * or its callbacks go stale. Only the plain objects and arrays on the path to a named callback are
 * copied (keeping their prototype); everything else is passed on as it is. */
export function routedToLatest<T>(
  value: T,
  callbacks: RowCallbacks,
  read: (path: readonly (string | number)[]) => unknown,
): T | undefined {
  const route: Route = { left: ROW_BUDGET, ancestors: new WeakSet(), callbacks, read }
  const routed = routeValue(value, 'top', [], route)
  return route.left < 0 ? undefined : (routed as T)
}

function routeValue(
  value: unknown,
  place: Place,
  path: readonly (string | number)[],
  route: Route,
): unknown {
  if (!charge(route, 1)) return value
  // Only the props and the row's actions can hold a named callback.
  if (place === 'element' || place === 'data') return value
  if (value === null || typeof value !== 'object' || element(value) || route.ancestors.has(value))
    return value
  const contents = plainEntries(value, route, place === 'top')
  if (!contents) return value
  route.ancestors.add(value)
  let changed = false
  const next = (entry: unknown, at: string | number, child: Place) => {
    const routed = routeValue(entry, child, [...path, at], route)
    if (routed !== entry) changed = true
    return routed
  }
  let copy: object | undefined
  if (contents.array) {
    const values: unknown[] = []
    for (let index = 0; index < contents.values.length && route.left >= 0; index++)
      values.push(next(contents.values[index], index, place))
    copy = values
  } else {
    const entries: [string, unknown][] = []
    for (const [key, entry] of contents.entries) {
      if (route.left < 0) break
      if (typeof entry === 'function' && isCallback(place, key, route.callbacks)) {
        charge(route, 1)
        const at = [...path, key]
        changed = true
        entries.push([
          key,
          (...args: unknown[]) =>
            (route.read(at) as ((...args: unknown[]) => unknown) | undefined)?.(...args),
        ])
      } else if (key === 'ref') {
        charge(route, 1)
        entries.push([key, entry])
      } else entries.push([key, next(entry, key, placeOf(place, key, route.callbacks))])
    }
    // Same prototype; every key a data property (an own `__proto__` stays one).
    copy = Object.create(Object.getPrototypeOf(value) as object | null) as object
    for (const [key, entry] of entries)
      Object.defineProperty(copy, key, {
        value: entry,
        writable: true,
        enumerable: true,
        configurable: true,
      })
  }
  route.ancestors.delete(value)
  return changed ? copy : value
}

const noop = () => {}

/** In development, a function that warns once per component; nothing at all in production. */
export const useWarnOnce: () => (message: string) => void = import.meta.env.DEV
  ? function useWarnOnce() {
      const warned = useRef(false)
      return useCallback((message: string) => {
        if (warned.current) return
        warned.current = true
        console.warn(message)
      }, [])
    }
  : () => noop

/** Warns (development only) once a row could not be compared. */
const useRowWarning: (reason: Uncomparable | undefined) => void = import.meta.env.DEV
  ? function useRowWarning(reason) {
      const warn = useWarnOnce()
      useEffect(() => {
        if (reason)
          warn(
            `Satin: a row's props could not be compared (${reason === 'cycle' ? 'they contain a cycle' : 'they are too large'}), so it re-renders whenever its screen does.`,
          )
      }, [reason, warn])
    }
  : noop

type Kept<P> = { props: P; routed: P }

/**
 * A row primitive's props, kept from its last committed render when its new props are equal by the
 * rules above, with its event callbacks routed to the latest ones. Pass the result to a body made
 * with `rowBody`: the same object skips the body's render. Off (`RowMemoContext`), the props come
 * back as they are, a new object on every render, so the body renders every time.
 */
export function useRowProps<P extends object>(props: P, callbacks: RowCallbacks): P {
  const enabled = useContext(RowMemoContext)
  const latest = useRef(props)
  const kept = useRef<Kept<P>>(undefined)
  let result = props
  let keep: Kept<P> | undefined
  let reason: Uncomparable | undefined
  if (enabled) {
    const previous = kept.current
    const walk = rowWalk(callbacks)
    if (previous && rowPropsEqual(previous.props, props, walk)) {
      keep = previous
      result = previous.routed
    } else {
      const routed = routedToLatest(props, callbacks, path => readPath(latest.current, path))
      // Props too large to route are used as they are, and not kept.
      keep = routed && { props, routed }
      result = routed ?? props
      reason = walk.reason ?? (routed ? undefined : 'bounds')
    }
  }
  // Published once the render commits, before any layout effect of the commit runs: a descendant
  // that activates the row from its own layout effect calls this render's callbacks.
  useInsertionEffect(() => {
    latest.current = props
    kept.current = keep
  })
  useRowWarning(reason)
  return result
}

/** A row body that renders only when `useRowProps` hands it another props object or ref. */
export const rowBody = <P extends object, R = undefined>(
  Body: ComponentType<{ rowProps: P; forwardedRef?: R }>,
) =>
  memo(
    Body,
    (previous, next) =>
      previous.rowProps === next.rowProps && previous.forwardedRef === next.forwardedRef,
  )
