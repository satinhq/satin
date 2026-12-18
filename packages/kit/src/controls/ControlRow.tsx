import { useContext, type ReactNode } from 'react'
import { ListRow } from '../list-form/ListForm.tsx'
import { ListContext, ListRowContentContext } from '../list-form/listContext.ts'

/** Only adopt a cell if the surrounding list has not already provided one. */
export function ControlRow({ children }: { children: ReactNode }) {
  const inList = useContext(ListContext)
  const inRow = useContext(ListRowContentContext)
  return inList && !inRow ? <ListRow>{children}</ListRow> : children
}
