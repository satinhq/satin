import { readDeviceIdiom } from '../layout/deviceIdiom.ts'
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { GlassBackground } from '../glass/GlassEffect.tsx'
import { SegmentedControl } from '../list-form/ListForm.tsx'
import { readLayoutDirection } from '../navigation/layoutDirection.ts'
import type { SearchScopes } from './searchable.ts'

/** The same controlled scope bar is available under either navigation search placement. */
export function SearchScopesBar({
  scopes,
  presented,
}: {
  scopes: SearchScopes
  presented: boolean
}) {
  const bar = useRef<HTMLDivElement>(null)
  // Resolve inherited direction in layout before mounting either thumb.
  // Child layout effects would otherwise register a mirrored first frame.
  const [rtl, setRTL] = useState<boolean | null>(null)
  useLayoutEffect(() => {
    setRTL(readLayoutDirection(bar.current) === 'rtl')
  }, [presented])
  const phone = readDeviceIdiom() !== 'pad'
  const physical = (i: number) => (rtl ? scopes.options.length - 1 - i : i)
  const index = physical(
    Math.max(
      0,
      scopes.options.findIndex(option => option.id === scopes.selection),
    ),
  )
  return (
    <div
      ref={bar}
      data-satin-search-scopes=""
      data-satin-phone={phone ? '' : undefined}
      inert={!presented}
      style={
        {
          '--satin-search-scope-count': scopes.options.length,
          '--satin-search-scope-index': rtl === null ? undefined : index,
        } as CSSProperties
      }
    >
      {rtl !== null && (
        <>
          <GlassBackground
            shape="capsule"
            selection={{
              index,
              phone,
              count: scopes.options.length,
              // The renderer uses physical indices. App selection follows the option order.
              onSelect: index => scopes.onSelectionChange(scopes.options[physical(index)].id),
            }}
          />
          <SegmentedControl
            label="Search Scope"
            // Put changing geometry on the region host. Its foreground is the unchanged labels,
            // and a descendant style mutation would invalidate their bitmap on every selection.
            style={{ '--satin-segment-index': 'var(--satin-search-scope-index)' } as CSSProperties}
            options={scopes.options}
            value={scopes.selection}
            onChange={scopes.onSelectionChange}
          />
        </>
      )}
    </div>
  )
}
