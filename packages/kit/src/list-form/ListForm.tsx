import type { SystemColorName } from '../public/colors.ts'
import { NavigationPaneContext } from '../navigation/navigationContext.tsx'
import { useSegmentPicker } from './segmentPicker.ts'
import { SensoryButton } from '../haptics/SensoryButton.tsx'
import { StepperButton } from './StepperButton.tsx'
import { SymbolImage, type SymbolName } from '../symbols/Symbol.tsx'
import { Menu } from '../glass/Menu.tsx'
import { observeSeparatorInsets } from './separatorInsets.ts'
import { ListRowContentContext } from './listContext.ts'
import { RowActions } from '../actions/RowActions.tsx'
import {
  ForEach,
  forEachRows,
  ListItemContext,
  ListSelectionContext,
  useEditMode,
  type ForEachProps,
  type ListItemID,
  type ListSelectionModel,
} from './editing.tsx'
import { ListItem, type ForEachItem } from './ListItem.tsx'
import { resetReorderTransforms } from './reorder.ts'
import { RowMotionCommit, RowMotionScope, useRowMotionGroup } from './rowMotionScope.tsx'
import { ROW_ACTIONS, RowMemoContext, rowBody, useRowProps } from './rowMemo.ts'
import type { ActionItem, RowActionsProps } from '../actions/types.ts'
import {
  Children,
  Fragment,
  forwardRef,
  isValidElement,
  useId,
  useEffectEvent,
  useState,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  type ForwardRefExoticComponent,
  type RefAttributes,
  type RefObject,
  type CSSProperties,
  type ReactNode,
} from 'react'
import {
  ListNavigationContext,
  ScrollSurface,
  type ScrollSurfaceProps,
} from '../scroll/ScrollSurface.tsx'
import { Pressable, type PressableProps } from '../press/Pressable.tsx'
import { DisclosureIndicator } from '../settings/DisclosureIndicator.tsx'
import type { Searchable } from '../search/searchable.ts'
import { readDeviceIdiom } from '../layout/deviceIdiom.ts'

export type ListEngineProps = Omit<ScrollSurfaceProps, 'axis'> & {
  style?: CSSProperties
  variant?: 'insetGrouped' | 'plain' | 'grouped' | 'sidebar'
  navigationTitle?: string
  navigationTitleDisplay?: 'large' | 'inline'
  /** A search field in the navigation bar drawer above this List. */
  searchable?: Searchable
  /** Default keeps measured header/footer gaps. Numbers are section gaps in points. */
  listSectionSpacing?: 'default' | 'compact' | number
  /** Controls the scroll surface background, leaving row backgrounds intact. */
  scrollContentBackground?: 'hidden' | 'visible'
  /** Selection state resolved by the public List. */
  selectionBinding?: ListSelectionBinding
}

/** A controlled List selection: one optional row, or a set of rows. */
export type ListSelectionBinding =
  | Readonly<{
      mode: 'single'
      value: ListItemID | null
      onChange: (next: ListItemID | null) => void
    }>
  | Readonly<{
      mode: 'multiple'
      value: ReadonlySet<ListItemID>
      onChange: (next: Set<ListItemID>) => void
    }>

/*
 * The selection the rows see. A tap replaces a single selection and never clears it; a set
 * selection toggles while editing and is replaced outside editing (native reference native reference `native editing fixture`
 * and `native editing fixture` retap probes). Entering edit mode clears what was selected outside it.
 */
function useSelectionModel(binding: ListSelectionBinding | undefined) {
  const [editMode] = useEditMode()
  const latest = useRef(binding)
  latest.current = binding
  const wasEditing = useRef(editMode === 'active')
  useLayoutEffect(() => {
    const entering = editMode === 'active' && !wasEditing.current
    wasEditing.current = editMode === 'active'
    const current = latest.current
    if (!entering || !current) return
    if (current.mode === 'single' && current.value !== null) current.onChange(null)
    if (current.mode === 'multiple' && current.value.size) current.onChange(new Set())
  }, [editMode])
  return useMemo<ListSelectionModel | null>(() => {
    if (!binding) return null
    return {
      mode: binding.mode,
      isSelected: id => (binding.mode === 'single' ? binding.value === id : binding.value.has(id)),
      activate(id, editing) {
        if (binding.mode === 'single') {
          if (binding.value !== id) binding.onChange(id)
          return
        }
        if (!editing) {
          if (binding.value.size !== 1 || !binding.value.has(id)) binding.onChange(new Set([id]))
          return
        }
        const next = new Set(binding.value)
        if (!next.delete(id)) next.add(id)
        binding.onChange(next)
      },
    }
  }, [binding])
}

export function List({
  children,
  className,
  variant,
  navigationTitle,
  navigationTitleDisplay = 'large',
  searchable,
  listSectionSpacing = 'default',
  scrollContentBackground,
  selectionBinding,
  ...props
}: ListEngineProps) {
  const selection = useSelectionModel(selectionBinding)
  if (
    listSectionSpacing !== 'default' &&
    listSectionSpacing !== 'compact' &&
    (typeof listSectionSpacing !== 'number' ||
      !Number.isFinite(listSectionSpacing) ||
      listSectionSpacing < 0)
  ) {
    throw new Error(
      'listSectionSpacing requires default, compact, or a finite nonnegative point value.',
    )
  }
  const pane = useContext(NavigationPaneContext)
  const resolvedVariant = variant ?? (pane === 'sidebar' ? 'sidebar' : 'insetGrouped')
  // The title and the bar's content inset belong to the screen's primary scroll view
  // (ScrollSurface): a List nested below other content keeps its own frame.
  return (
    <ListNavigationContext
      value={{ title: navigationTitle, display: navigationTitleDisplay, searchable }}
    >
      <ScrollSurface
        {...props}
        style={{
          ...props.style,
          ['--satin-list-section-spacing' as string]:
            typeof listSectionSpacing === 'number' ? `${listSectionSpacing}px` : 'initial',
        }}
        axis="vertical"
        role="list"
        data-satin-list={resolvedVariant}
        data-satin-scroll-content-background={scrollContentBackground}
        data-satin-list-idiom={readDeviceIdiom()}
        data-satin-list-section-spacing={listSectionSpacing === 'compact' ? 'compact' : undefined}
        className={className}
      >
        <ListSelectionContext value={selection}>
          <RowMotionScope>
            <ListItems>{children}</ListItems>
          </RowMotionScope>
        </ListSelectionContext>
      </ScrollSurface>
    </ListNavigationContext>
  )
}

/** A section's rows and its optional header and footer. */
export type SectionProps = {
  style?: CSSProperties
  children: ReactNode
  header?: ReactNode
  footer?: ReactNode
  className?: string
  /** `false` re-renders this section's rows whenever the screen re-renders, as plain React
   * does, instead of keeping rows whose props are equal by content (plain-data props, including
   * those of elements passed as labels and accessories, compared by content). */
  rowMemo?: boolean
}
type SectionRow = { child: ReactNode; key: string; motionID?: ListItemID; item?: ForEachItem }

/** The rows of a list or section: fragments flatten, and each `ForEach` element becomes a row
 * that knows its identity, offset and the `ForEach`'s editing. */
function sectionRows(children: ReactNode, parentKeys: string[] = []): SectionRow[] {
  // Children.map gives every element a reconciliation key, including unkeyed ones.
  // Read authored keys first so positional identity never becomes data identity.
  const authoredKeys: (string | null)[] = []
  const normalized = Children.map(children, child => {
    if (child !== null && child !== undefined && typeof child !== 'boolean') {
      authoredKeys.push(isValidElement(child) ? child.key : null)
    }
    return child
  })
  return (normalized ?? []).flatMap((child, index): SectionRow[] => {
    const keys = [...parentKeys, isValidElement(child) ? String(child.key ?? index) : String(index)]
    if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) {
      return sectionRows(child.props.children, keys)
    }
    if (isValidElement<ForEachProps<unknown>>(child) && child.type === ForEach) {
      const { onDelete, onMove } = child.props
      const group = JSON.stringify(keys)
      return forEachRows(child.props).map(row => ({
        child: row.child,
        key: JSON.stringify([...keys, row.key]),
        motionID: row.id,
        item: { id: row.id, offset: row.offset, editing: { onDelete, onMove }, group },
      }))
    }
    return [{ child, key: JSON.stringify(keys), motionID: authoredKeys[index] ?? undefined }]
  })
}

/** One row's content and its overrides: insets in points, background, separator, swipe actions,
 * context menu and editing opt-outs. */
export type ListRowProps = RowActionsProps & {
  children: ReactNode
  listRowInsets?: number | { top?: number; leading?: number; bottom?: number; trailing?: number }
  listRowBackground?: string
  listRowSeparator?: 'visible' | 'hidden'
  /** No reorder handle in edit mode. Other rows can still move past it. */
  moveDisabled?: boolean
  /** No swipe-to-delete or delete control for this row. */
  deleteDisabled?: boolean
  /** The List selection skips this row. */
  selectionDisabled?: boolean
}

function listRowStyle({
  listRowInsets,
  listRowBackground,
}: Pick<ListRowProps, 'listRowInsets' | 'listRowBackground'>): CSSProperties {
  const insets =
    typeof listRowInsets === 'number'
      ? {
          top: listRowInsets,
          leading: listRowInsets,
          bottom: listRowInsets,
          trailing: listRowInsets,
        }
      : listRowInsets
  return {
    '--satin-row-inset-top': insets?.top === undefined ? undefined : `${insets.top}px`,
    '--satin-row-inset-leading': insets?.leading === undefined ? undefined : `${insets.leading}px`,
    '--satin-row-inset-bottom': insets?.bottom === undefined ? undefined : `${insets.bottom}px`,
    '--satin-row-inset-trailing':
      insets?.trailing === undefined ? undefined : `${insets.trailing}px`,
    '--satin-row-background': listRowBackground,
    '--satin-settings-separator-trailing':
      insets?.trailing === undefined ? undefined : `${insets.trailing}px`,
    '--satin-row-separator-inset':
      insets?.leading === undefined ? undefined : `${insets.leading}px`,
  } as CSSProperties
}

/**
 * One row with custom content or per-row overrides.
 *
 * A ListRow is always one row. Several children share it side by side, laid out
 * as an HStack would (centred, 8 pt apart, a NavigationLink filling the rest);
 * each separate row needs its own ListRow.
 */
export function ListRow(props: ListRowProps) {
  // Content-equal props keep the last render in a list (rowMemo.ts).
  return <ListRowBody rowProps={useRowProps(props, ROW_ACTIONS)} />
}
const ListRowBody = rowBody<ListRowProps>(function ListRowBody({
  rowProps: { children, listRowSeparator, listRowInsets, listRowBackground },
}) {
  const options = { children, listRowInsets, listRowBackground }
  return (
    <div
      data-satin-list-row-options="true"
      data-satin-row-separator={listRowSeparator}
      data-satin-row-insets={options.listRowInsets === undefined ? undefined : 'explicit'}
      style={listRowStyle(options)}
    >
      <ListRowContentContext value={true}>{children}</ListRowContentContext>
    </div>
  )
})

// React components may render null, portals, or hidden helpers. Keep them mounted,
// but derive row participation from their local output rather than their type.
function hasRowContent(node: Node): boolean {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === Node.TEXT_NODE && child.textContent) return true
    if (!(child instanceof Element)) continue
    // A presentation's <dialog> is shown in the top layer, never inside the row (Sheet, Alert).
    if (
      child.matches(
        'script, style, template, dialog, [hidden], input[type="hidden"], [data-satin-edit-control], [data-satin-swipe-face-tint]',
      )
    )
      continue
    if (getComputedStyle(child).display === 'none') continue
    if (child.hasAttribute('data-satin-list-row-options')) {
      if (hasRowContent(child)) return true
    } else if (child.hasAttribute('data-satin-row-actions')) {
      // An editable row (onDelete, swipe actions) wraps its content in the action host.
      const face = child.querySelector('[data-satin-row-action-content]')
      if (face && hasRowContent(face)) return true
    } else return true
  }
  return false
}

// Keep participation and boundary metadata on the DOM rows themselves. A mutation can
// change its owning row and the two visible neighbours, including across hidden helpers.
function observeRows(parent: HTMLElement, outer: boolean) {
  const item = 'data-satin-section-item'
  const empty = 'data-satin-empty-row'
  const group = '[data-satin-list-section]'
  const adjacent = (row: Element, side: 'previousElementSibling' | 'nextElementSibling') => {
    let next = row[side]
    while (next?.hasAttribute(empty)) next = next[side]
    return next
  }
  const boundary = (row: Element | null) => !row?.hasAttribute(item) || !!row.querySelector(group)
  const set = (row: Element, name: string, value: string) => {
    // Even an identical setAttribute notifies observers (including inherited symbol weight).
    if (row.getAttribute(name) !== value) row.setAttribute(name, value)
  }
  // The outer list's first and last visible children take its leading and terminal margins,
  // which positional selectors would give an empty presentation row. Only the run of empty
  // rows at each end is walked.
  const edges: { first?: Element | null; last?: Element | null } = {}
  const mark = (side: 'first' | 'last', element: Element | null) => {
    if (edges[side] === element) return
    const name = side === 'first' ? 'data-satin-list-start' : 'data-satin-list-end'
    edges[side]?.removeAttribute(name)
    element?.setAttribute(name, '')
    edges[side] = element
  }
  function markEdges() {
    let first = parent.firstElementChild
    while (first?.hasAttribute(empty)) first = first.nextElementSibling
    let last = parent.lastElementChild
    while (last?.hasAttribute(empty)) last = last.previousElementSibling
    mark('first', first)
    mark('last', last)
  }
  function update(dirty: Set<Element>) {
    const changed = new Set<Element>()
    for (const row of dirty) {
      if (row.hasAttribute(item)) {
        const hidden = !hasRowContent(row)
        row.toggleAttribute(empty, hidden)
        set(row, 'role', hidden || row.querySelector(group) ? 'presentation' : 'listitem')
      }
    }
    // Resolve neighbours only after the whole batch has its final visibility.
    for (const row of dirty) {
      if (!row.hasAttribute(empty)) changed.add(row)
      // Only walk outwards at the edges of a dirty run. Mounting a long run of
      // empty helpers must not walk the same hidden siblings for every helper.
      for (const side of ['previousElementSibling', 'nextElementSibling'] as const) {
        const sibling = row[side]
        if (!sibling || dirty.has(sibling)) continue
        const neighbour = adjacent(row, side)
        if (neighbour) changed.add(neighbour)
      }
    }
    for (const row of changed) {
      const next = adjacent(row, 'nextElementSibling')
      row.toggleAttribute(
        'data-satin-next-header',
        !!next?.querySelector('[data-satin-section-header]'),
      )
      row.toggleAttribute(
        'data-satin-next-empty-state',
        !!next?.querySelector('[data-satin-empty-state]'),
      )
      if (!row.hasAttribute(item)) continue
      row.toggleAttribute('data-satin-first-row', boundary(adjacent(row, 'previousElementSibling')))
      const last = boundary(next)
      set(row, 'data-satin-last-row', String(last))
      row.toggleAttribute('data-satin-row-group-end', !!next && last)
    }
    if (outer) markEdges()
  }
  function apply(records: MutationRecord[]) {
    const dirty = new Set<Element>()
    const add = (node: Node | null) => {
      if (node instanceof Element && node.parentElement === parent) dirty.add(node)
    }
    for (const record of records) {
      if (record.target === parent) {
        for (const node of record.addedNodes) add(node)
        add(record.previousSibling)
        add(record.nextSibling)
        continue
      }
      if (
        record.type === 'attributes' &&
        !record.target.parentElement?.matches(
          '[data-satin-section-item], [data-satin-list-row-options]',
        )
      )
        continue
      let row: Node | null = record.target
      while (row && row.parentElement !== parent) row = row.parentElement
      add(row)
    }
    if (dirty.size) update(dirty)
  }
  update(new Set(parent.children))
  const observer = new MutationObserver(apply)
  observer.observe(parent, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['hidden', 'style', 'class'],
  })
  return { parent, flush: () => apply(observer.takeRecords()), stop: () => observer.disconnect() }
}

function ListItems({ children, section = false }: { children: ReactNode; section?: boolean }) {
  const rows = sectionRows(children)
  const parentRef = useRef<HTMLElement>(null)
  // An empty map must stay registered to animate its first insertion and last removal.
  const { rows: motionGroup, scope } = useRowMotionGroup(true)
  const order = JSON.stringify(rows.map(row => row.key))
  const tracking = useRef<ReturnType<typeof observeRows> | undefined>(undefined)
  useLayoutEffect(
    () => () => {
      tracking.current?.stop()
      tracking.current = undefined
    },
    [],
  )
  useLayoutEffect(() => {
    const parent = parentRef.current
    if (!parent) return
    // Drain React's commit synchronously before row motion samples the new layout.
    // Keep observing across equal-content renders and an initially empty list.
    if (tracking.current?.parent === parent) tracking.current.flush()
    else {
      tracking.current?.stop()
      tracking.current = observeRows(parent, !section)
    }
    if (!parent.querySelector(':scope > [data-satin-reorder-lifted]'))
      resetReorderTransforms(parent)
  }, [children])
  return (
    <RowMotionCommit scope={scope} order={order}>
      {rows.map(({ child, key, motionID, item }, index) => {
        // Keep explicit sections and authored titles as siblings. Opaque components
        // that render sections are unboxed by the same semantic CSS boundary.
        if (!section && isValidElement(child) && (child.type === Section || child.type === 'h1')) {
          return <Fragment key={key}>{child}</Fragment>
        }
        const options =
          isValidElement<ListRowProps>(child) && child.type === ListRow ? child.props : undefined
        const next = rows[index + 1]?.child
        const groupEnds = !section && isValidElement(next) && next.type === Section
        const itemRef = (element: HTMLDivElement | null) => {
          if (element) parentRef.current = element.parentElement
          if (motionID !== undefined) {
            if (element) {
              motionGroup.set(key, {
                identity: JSON.stringify([typeof motionID, motionID]),
                element,
              })
            } else {
              motionGroup.delete(key)
            }
          }
        }
        const attributes = {
          role: 'listitem',
          'data-satin-section-item': 'true',
          'data-satin-list-direct-row': section ? undefined : 'true',
          'data-satin-last-row': index === rows.length - 1 || groupEnds ? 'true' : undefined,
        }
        const style = options ? listRowStyle(options) : undefined
        // Only rows that can edit or carry row actions pay for the editing item.
        if (item || options?.swipeActions || options?.contextMenu)
          return (
            <ListItem
              key={key}
              item={item}
              options={options}
              style={style}
              attributes={attributes}
              itemRef={itemRef}
            >
              {child}
            </ListItem>
          )
        return (
          <div key={key} ref={itemRef} style={style} {...attributes}>
            {child}
          </div>
        )
      })}
    </RowMotionCommit>
  )
}

/** A group of rows in a `List` or `Form`, with an optional header and footer. */
export function Section({ rowMemo, ...props }: SectionProps) {
  const inherited = useContext(RowMemoContext)
  // Always here, so turning rowMemo on or off never remounts the section's rows.
  return (
    <RowMemoContext value={rowMemo ?? inherited}>
      <SectionBody {...props} />
    </RowMemoContext>
  )
}
function SectionBody({
  children,
  header,
  footer,
  className,
  style,
}: Omit<SectionProps, 'rowMemo'>) {
  const headerId = useId()
  const rowsRef = useRef<HTMLDivElement>(null)
  const { rows: boundaryMotion } = useRowMotionGroup(Boolean(header || footer))
  const boundaryRef = (kind: 'header' | 'footer') => (element: HTMLDivElement | null) => {
    if (element) boundaryMotion.set(kind, { identity: JSON.stringify([kind, headerId]), element })
    else boundaryMotion.delete(kind)
  }
  useLayoutEffect(() => {
    if (rowsRef.current) return observeSeparatorInsets(rowsRef.current)
  }, [])
  return (
    <section
      style={style}
      className={className}
      data-satin-list-section="true"
      role="group"
      aria-labelledby={header ? headerId : undefined}
    >
      {header && (
        <div
          ref={boundaryRef('header')}
          id={headerId}
          role="heading"
          aria-level={2}
          data-satin-section-header="true"
        >
          {header}
          {/* The scroll edge material, drawn while a plain list pins this header (styles.css). */}
          <div aria-hidden="true" data-satin-edge-material="" />
        </div>
      )}
      <div ref={rowsRef} data-satin-section-rows="true">
        <ListItems section>{children}</ListItems>
      </div>
      {footer && (
        <div ref={boundaryRef('footer')} data-satin-section-footer="true">
          {footer}
        </div>
      )}
    </section>
  )
}

export type RowProps = RowActionsProps &
  Pick<PressableProps, 'prefetch'> & {
    buttonProps?: Omit<PressableProps, 'children' | 'onPress'>
    label: ReactNode
    leading?: ReactNode
    trailing?: ReactNode
    onPress?: () => void
    disabled?: boolean
    destructive?: boolean
    className?: string
    value?: ReactNode
    valueLayout?: 'navigation' | 'wrapping'
    accessibilityLabel?: string
  }
export const Row: ForwardRefExoticComponent<RowProps & RefAttributes<HTMLButtonElement>> =
  forwardRef<HTMLButtonElement, RowProps>(function Row(
    {
      swipeActions,
      contextMenu,
      buttonProps,
      prefetch,
      label,
      leading,
      trailing,
      onPress,
      disabled = false,
      destructive = false,
      className,
      value,
      valueLayout = 'wrapping',
      accessibilityLabel,
    },
    ref,
  ) {
    // While its List edits with a selection, the row's own action gives way to selecting it.
    const item = useContext(ListItemContext)
    const labels = (
      <>
        <span data-satin-row-label="true">
          {typeof label === 'string' || typeof label === 'number' ? (
            <span data-satin-row-text="true">{label}</span>
          ) : (
            label
          )}
        </span>
        <span data-satin-row-trailing="true">
          {value != null && (
            <span data-satin-row-value="true">
              <span data-satin-row-text="true">{value}</span>
            </span>
          )}
          {trailing}
        </span>
      </>
    )
    const content = (
      <ListRowContentContext value={true}>
        <span data-satin-row-leading="true">{leading}</span>
        {value == null ? labels : <span data-satin-row-value-content={valueLayout}>{labels}</span>}
      </ListRowContentContext>
    )
    const shared = {
      className,
      'data-satin-row': 'true',
      'data-satin-row-disabled': disabled ? 'true' : undefined,
      'data-satin-row-destructive': destructive ? 'true' : undefined,
    } as const
    const row = onPress ? (
      <Pressable
        {...(buttonProps as PressableProps)}
        iconOnly={false}
        {...shared}
        ref={ref}
        feedback="row"
        disabled={disabled}
        prefetch={item?.pressSelects ? undefined : (prefetch ?? buttonProps?.prefetch)}
        onPress={item?.pressSelects ? item.select : onPress}
        aria-label={accessibilityLabel}
      >
        {content}
      </Pressable>
    ) : (
      <div {...shared} aria-label={accessibilityLabel}>
        {content}
      </div>
    )
    return swipeActions || contextMenu ? (
      <RowActions swipeActions={swipeActions} contextMenu={contextMenu} disabled={disabled}>
        {row}
      </RowActions>
    ) : (
      row
    )
  })

/** The symbol and its tile colour: a system colour name or any CSS colour. */
export type RowIconProps = {
  symbol: SymbolName
  color: SystemColorName | (string & {})
}
const tileColors: Record<string, string> = {
  blue: 'var(--satin-system-blue, #0088ff)',
  green: 'var(--satin-system-green, #34c759)',
  red: 'var(--satin-system-red, #ff383c)',
  orange: '#ff9500',
  purple: '#af52de',
  gray: '#8e8e93',
}
/** A Settings-style icon: a white symbol on a rounded colour tile, for a row's leading edge. */
export function RowIcon({ symbol, color }: RowIconProps) {
  return (
    <span
      role="presentation"
      data-satin-row-icon="true"
      style={{ backgroundColor: tileColors[color] ?? color }}
    >
      <SymbolImage name={symbol} style={{ fontSize: 21.7 }} />
    </span>
  )
}
export function NavigationRow(props: Omit<RowProps, 'trailing'> & { trailing?: ReactNode }) {
  return (
    <Row {...props} valueLayout="navigation" trailing={props.trailing ?? <DisclosureIndicator />} />
  )
}
export function ValueRow(props: Omit<RowProps, 'onPress'> & { value: ReactNode }) {
  return <Row {...props} />
}
export function ButtonRow({
  children,
  role,
  onPress,
  disabled,
  ...actions
}: RowActionsProps & {
  children: ReactNode
  role?: 'destructive'
  onPress: () => void
  disabled?: boolean
}) {
  return (
    <Row
      {...actions}
      className="satin-list-button"
      label={children}
      onPress={onPress}
      disabled={disabled}
      destructive={role === 'destructive'}
    />
  )
}

export { Toggle, ToggleRow, type ToggleProps } from './Toggle.tsx'
export { Slider, SliderRow, type SliderProps } from './Slider.tsx'

/** One option of a `Picker`. */
export type Choice = {
  id: string
  label: string
  /** The option's icon by symbol name. */
  symbol?: SymbolName
  /** The option's icon as a React node, for an icon that is not a symbol. */
  icon?: ReactNode
  /** The icon's colour. An option with a colour and no icon shows a
   * filled circle in that colour, the usual way to offer a colour. */
  color?: string
  /** The option shows dimmed and can't be chosen. */
  disabled?: boolean
}
function isDecorated(choice: Choice) {
  return choice.symbol !== undefined || choice.icon !== undefined || choice.color !== undefined
}
function choiceGlyph(choice: Choice): ReactNode {
  if (choice.icon !== undefined && choice.symbol === undefined) return choice.icon
  return <SymbolImage name={choice.symbol ?? 'circle.fill'} />
}
/** The option's icon in a list row, in its own colour. Lists draw a Label's icon in colour. */
function ChoiceIcon({ choice, colored }: { choice: Choice; colored: boolean }) {
  if (!isDecorated(choice)) return null
  return (
    <span
      data-satin-picker-choice-icon="true"
      aria-hidden="true"
      style={colored && choice.color ? { color: choice.color } : undefined}
    >
      {choiceGlyph(choice)}
    </span>
  )
}
/* The option as an entry in the open menu. Menus draw every icon in the label colour, so the
 * option's colour is not passed on (iOS 27 native reference: a red `house` draws black in the menu). */
function choiceMenuIcon(choice: Choice): Pick<ActionItem, 'symbol' | 'icon'> {
  if (!isDecorated(choice)) return {}
  if (choice.symbol !== undefined) return { symbol: choice.symbol }
  if (choice.icon !== undefined) return { icon: choice.icon }
  return { symbol: 'circle.fill' }
}

/**
 * Returns the function every Picker style calls to choose an option. It commits only what the
 * Picker offers now: a menu entry or a pushed options list can outlive a render, so the press
 * is checked against the latest options and disabled state, and ignored once the Picker is gone.
 */
function useChooseOption(state: {
  options: readonly Choice[]
  disabled?: boolean
  onChange: (id: string) => void
}) {
  const latest = useRef<typeof state | null>(state)
  assertUniqueChoiceIds(state.options)
  useLayoutEffect(() => {
    latest.current = state
    return () => {
      latest.current = null
    }
  }, [state])
  return (id: string) => {
    const current = latest.current
    if (!current || current.disabled) return
    const option = current.options.find(choice => choice.id === id)
    if (option && !option.disabled) current.onChange(id)
  }
}
function assertUniqueChoiceIds(options: readonly Choice[]) {
  const ids = new Set<string>()
  for (const option of options) {
    if (ids.has(option.id)) throw new Error(`Picker option id "${option.id}" is duplicated.`)
    ids.add(option.id)
  }
}

export type PickerRowProps = {
  style?: CSSProperties
  label: string
  value: string
  onChange: (id: string) => void
  options: readonly Choice[]
  presentation?: 'menu' | 'navigation'
  onNavigate?: () => void
  disabled?: boolean
  leading?: ReactNode
}
function PickerMenuIndicator() {
  return <SymbolImage name="chevron.up.chevron.down" data-satin-picker-indicator="true" />
}
export function PickerRow({
  label,
  value,
  onChange,
  options,
  presentation = 'menu',
  onNavigate,
  disabled = false,
  leading,
  style,
}: PickerRowProps) {
  const choose = useChooseOption({ options, disabled, onChange })
  const selected = options.find(option => option.id === value)
  const navigate = presentation === 'navigation'
  if (navigate && !onNavigate)
    throw new Error('PickerRow navigation presentation requires onNavigate.')
  const PickerContent = navigate ? NavigationRow : Row
  const valueLabel = pickerSelection(options, value) ?? value
  // A selected Label shows as its icon and title in the accent colour (iOS 27 native reference menu rest).
  const decoratedValue = !navigate && selected !== undefined && isDecorated(selected)
  return (
    <div style={style} data-satin-picker="true" data-satin-picker-mode={presentation}>
      <PickerContent
        label={label}
        leading={leading}
        value={
          navigate ? (
            valueLabel
          ) : (
            <Menu
              label={label}
              disabled={disabled}
              actions={options.map(option => ({
                id: option.id,
                label: option.label,
                ...choiceMenuIcon(option),
                checked: option.id === value,
                disabled: disabled || option.disabled,
                onPress: () => choose(option.id),
              }))}
              trigger={props => (
                <Pressable
                  {...props}
                  disabled={disabled}
                  aria-label={`${label}, ${valueLabel}`}
                  data-satin-picker-trigger="true"
                  data-satin-picker-decorated={decoratedValue ? 'true' : undefined}
                >
                  {decoratedValue && <ChoiceIcon choice={selected} colored={false} />}
                  <span>{valueLabel}</span>
                  <PickerMenuIndicator />
                </Pressable>
              )}
            />
          )
        }
        disabled={disabled}
        onPress={navigate ? onNavigate : undefined}
        accessibilityLabel={navigate ? `${label}, ${valueLabel}` : undefined}
      />
    </div>
  )
}

export function PickerOptions({
  label,
  value,
  onChange,
  options,
  disabled,
  style,
  labelPlacement = 'row',
}: {
  style?: CSSProperties
  label: string
  value: string
  onChange: (id: string) => void
  options: readonly Choice[]
  disabled?: boolean
  /* An inline Picker's label is the first row of its card (iOS 27 native reference inline Picker in a
   * Section). A pushed options list carries the label as its navigation title instead. */
  labelPlacement?: 'row' | 'navigationTitle'
}) {
  const choose = useChooseOption({ options, disabled, onChange })
  return (
    <Section style={style}>
      {labelPlacement === 'row' && <Row label={label} disabled={disabled} />}
      {options.map(option => (
        <Row
          disabled={disabled || option.disabled}
          key={option.id}
          label={option.label}
          leading={<ChoiceIcon choice={option} colored />}
          className={
            isDecorated(option)
              ? 'satin-picker-choice satin-picker-choice-decorated'
              : 'satin-picker-choice'
          }
          trailing={option.id === value ? <SymbolImage name="checkmark" /> : undefined}
          onPress={() => choose(option.id)}
          accessibilityLabel={`${option.label}${option.id === value ? ', selected' : ''}`}
        />
      ))}
    </Section>
  )
}

import { clampStepper, pickerSelection } from './state.ts'
export type StepperProps = {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  label: string
  onEditingChange?: (editing: boolean) => void
}
export function StepperControl({
  value,
  onChange,
  min = -Infinity,
  max = Infinity,
  step = 1,
  disabled = false,
  label,
  onEditingChange,
}: StepperProps) {
  if (Number.isNaN(min) || Number.isNaN(max) || min > max) {
    throw new Error('StepperControl bounds must be ordered numbers.')
  }
  if (!Number.isFinite(value)) {
    throw new Error('StepperControl value must be finite.')
  }
  if (!Number.isFinite(step) || step <= 0) {
    throw new Error('StepperControl step must be finite and greater than zero.')
  }
  return (
    <span
      data-satin-row-intrinsic="true"
      data-satin-stepper="true"
      data-satin-stepper-disabled={disabled ? 'true' : undefined}
      role="group"
      aria-label={`${label}, ${value}`}
    >
      <StepperButton
        onEditingChange={onEditingChange}
        label={`Decrease ${label}, ${value}`}
        disabled={disabled || value <= min}
        onStep={() => onChange(clampStepper(value, min, max, -step))}
      >
        <SymbolImage name="minus" weight="medium" />
      </StepperButton>
      <StepperButton
        onEditingChange={onEditingChange}
        label={`Increase ${label}, ${value}`}
        disabled={disabled || value >= max}
        onStep={() => onChange(clampStepper(value, min, max, step))}
      >
        <SymbolImage name="plus" weight="semibold" />
      </StepperButton>
    </span>
  )
}
export function StepperRow(props: StepperProps) {
  return (
    <Row
      className="satin-stepper-row"
      label={props.label}
      trailing={<StepperControl {...props} />}
    />
  )
}

export function SegmentedControl({
  value,
  onChange,
  options,
  disabled = false,
  label = 'Options',
  style: cssStyle,
}: {
  style?: CSSProperties
  value: string
  onChange: (id: string) => void
  options: readonly Choice[]
  disabled?: boolean
  label?: string
}) {
  const choose = useChooseOption({ options, disabled, onChange })
  return (
    <SegmentedButtons
      value={value}
      options={options}
      disabled={disabled}
      label={label}
      style={cssStyle}
      onChange={choose}
    />
  )
}

type SegmentProps = Parameters<typeof SegmentedControl>[0]

// Only the Picker owns this pill. Search scopes have their own glass selection.
export function SegmentedPicker(props: SegmentProps) {
  const { value, disabled, options } = props
  const choose = useChooseOption(props)
  const [preview, setPreview] = useState<{ from: string; to: string } | null>(null)
  const previewIndex =
    preview && preview.from === value && !disabled
      ? options.findIndex(option => option.id === preview.to && !option.disabled)
      : -1
  const { host, pill, lens } = useSegmentPicker({
    index: previewIndex >= 0 ? previewIndex : options.findIndex(option => option.id === value),
    count: options.length,
    disabled: !!disabled,
    select: index => setPreview({ from: value, to: options[index].id }),
  })
  const notify = useEffectEvent(choose)
  useLayoutEffect(() => {
    if (!preview) return
    if (previewIndex < 0) {
      setPreview(null)
      return
    }
    // Let the browser submit the transform transition before app work can block paint.
    // Retire the preview in the same React batch as the controlled update. A declined
    // change then animates back even when the parent never renders.
    // The compositor can acknowledge the transition a frame late. Its timeline,
    // unlike a bounding rect, tells us when travel has begun without reading layout.
    let extraFrames = 4
    const afterPaint = () => {
      const motion = pill.current?.getAnimations?.()[0]
      // Bound the wait for an active compositor timeline. A Mail list
      // update on the 16e blocked page frames for about 120 ms.
      if (
        motion &&
        extraFrames > 0 &&
        (motion.pending || (motion.playState === 'running' && Number(motion.currentTime) < 80))
      ) {
        extraFrames--
        frame = requestAnimationFrame(afterPaint)
        return
      }
      setPreview(null)
      notify(preview.to)
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(afterPaint)
    })
    return () => cancelAnimationFrame(frame)
  }, [preview, previewIndex, pill])
  return (
    <SegmentedButtons
      {...props}
      pickerHost={host}
      indicator={
        <>
          <span ref={pill} data-satin-segmented-selection="true" role="presentation" />
          <span ref={lens} data-satin-segment-rim="" aria-hidden="true" />
        </>
      }
      previewIndex={previewIndex}
      onChange={to => setPreview({ from: value, to })}
    />
  )
}

function SegmentedButtons({
  value,
  options,
  disabled = false,
  label = 'Options',
  style: cssStyle,
  pickerHost,
  indicator,
  previewIndex = -1,
  onChange,
}: SegmentProps & {
  pickerHost?: RefObject<HTMLDivElement | null>
  indicator?: ReactNode
  previewIndex?: number
}) {
  const selectionIndex = options.findIndex(option => option.id === value)
  if (selectionIndex < 0) {
    throw new Error(`SegmentedControl value "${value}" is not present in options.`)
  }
  const style = {
    '--satin-segment-count': options.length,
    '--satin-segment-index': previewIndex >= 0 ? previewIndex : selectionIndex,
    ...cssStyle,
  } as CSSProperties
  return (
    <div
      data-satin-segmented="true"
      ref={pickerHost}
      data-satin-horizontal-drag={indicator && !disabled ? 'both' : undefined}
      data-satin-segmented-disabled={disabled ? 'true' : undefined}
      role="group"
      aria-label={label}
      style={style}
    >
      {indicator ?? <span data-satin-segmented-selection="true" role="presentation" />}
      {options.map(option => (
        <SensoryButton
          sensoryFeedback={value === option.id ? false : 'selection'}
          key={option.id}
          aria-pressed={value === option.id}
          disabled={disabled || option.disabled}
          data-satin-segment-disabled={option.disabled ? 'true' : undefined}
          onPress={() => onChange(option.id)}
        >
          <span>{option.label}</span>
        </SensoryButton>
      ))}
    </div>
  )
}
