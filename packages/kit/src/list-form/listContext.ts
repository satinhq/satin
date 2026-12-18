import { createContext } from 'react'

/** Shared by controls that adopt native row presentation inside a List or Form. */
export const ListContext = createContext(false)

/** An enclosing row already owns the cell and insets for its label and accessories. */
export const ListRowContentContext = createContext(false)
