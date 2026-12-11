import { createContext, useContext, useSyncExternalStore } from 'react'
import type { ScreenEntry } from './types.ts'

export type SplitSelection = Readonly<{
  mode: 'stack' | 'split'
  /** Internal one-shot launch ownership, consumed by Sidebar. */
  claimInitialSelection?: () => boolean
  entry: ScreenEntry | undefined
  identity: string | undefined
}>

/** The split view's selection as a store. Its snapshot keeps its identity until the mode, the
 * selected entry or its identity changes, so a navigation re-renders only the readers whose
 * selected value changed (each sidebar link subscribes to its own selected state). */
export type SplitSelectionStore = Readonly<{
  getSnapshot(): SplitSelection
  subscribe(listener: () => void): () => void
}>

export function createSplitSelectionStore(initial: SplitSelection) {
  let snapshot = initial
  let published = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Called while the host renders, so readers rendering in the same pass see the new value. */
    update(next: SplitSelection) {
      if (
        next.mode !== snapshot.mode ||
        next.entry !== snapshot.entry ||
        next.identity !== snapshot.identity ||
        next.claimInitialSelection !== snapshot.claimInitialSelection
      )
        snapshot = next
    },
    /** Called after the host commits: readers that did not render in that pass catch up. */
    publish() {
      if (published === snapshot) return
      published = snapshot
      for (const listener of [...listeners]) listener()
    },
  }
}

export const SplitContext = createContext<SplitSelectionStore | undefined>(undefined)

const subscribeNever = () => () => {}
const noSelection = () => undefined

/** The split selection, or `undefined` outside a navigator host. */
export function useOptionalSplitSelection(): SplitSelection | undefined {
  const store = useContext(SplitContext)
  return useSyncExternalStore(
    store?.subscribe ?? subscribeNever,
    store?.getSnapshot ?? noSelection,
    store?.getSnapshot ?? noSelection,
  )
}

/** Subscribes to one value derived from the split selection; the reader re-renders only when
 * that value changes. */
export function useSplitSelected(select: (selection: SplitSelection) => boolean, enabled: boolean) {
  const store = useContext(SplitContext)
  const read = () => (enabled && store ? select(store.getSnapshot()) : false)
  return useSyncExternalStore(enabled && store ? store.subscribe : subscribeNever, read, read)
}

/** Returns the split view's mode and the entry shown in its detail column. It throws outside a
 * split view. */
export function useSplitSelection(): SplitSelection {
  const selection = useOptionalSplitSelection()
  if (!selection) throw new Error('useSplitSelection must be called inside NavigatorHost.')
  return selection
}
