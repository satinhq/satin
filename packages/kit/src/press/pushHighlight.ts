import { createContext } from 'react'

/**
 * Set around a list row whose press pushes a screen onto the stack that shows the row (a
 * `NavigationLink` row, not one in a sidebar). Its highlight then stays on through the push and
 * while the pushed screen covers it, and fades as the pop uncovers it, as a native list's selected
 * row does. Its `onPress` returns `true` when it pushed.
 */
export const PushHighlightContext = createContext(false)
