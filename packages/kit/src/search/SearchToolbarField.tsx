import { useSearchKeyboardMotion } from './useSearchKeyboardMotion.ts'
import { useGlassDarkAppearance } from '../app/appearance.ts'
import { usePadSearchFieldMotion } from './usePadSearchFieldMotion.ts'
import {
  PadSearchPresentationContext,
  PadSearchTabContext,
} from './PadSearchPresentationContext.tsx'
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { readDeviceIdiom } from '../layout/deviceIdiom.ts'
import { createPortal } from 'react-dom'
import { GlassBackground } from '../glass/GlassEffect.tsx'
import { MaterialEffectContext } from '../glass/liquidContext.ts'
import { NavigatorContext, ScreenContext } from '../navigation/navigationContext.tsx'
import { Pressable } from '../press/Pressable.tsx'
import {
  contactTarget,
  MENU_CONTACT_CLICK_WINDOW_MS,
  ownPhysicalContact,
} from '../press/contactReceipt.ts'
import { focusFromFramework } from '../focus/programmaticFocus.ts'
import { SymbolImage } from '../symbols/Symbol.tsx'
import { TextField } from '../text-input/TextField.tsx'
import { SearchSuggestionsPopover } from './SearchSuggestionsPopover.tsx'
import { SearchScopesBar } from './SearchScopesBar.tsx'
import { searchScopesForText, type Searchable } from './searchable.ts'
import { navigationChromeOf, ownBarParts, stackedOver, subscribeNever } from './searchChrome.ts'
import { useSearchPresentation } from './useSearchPresentation.ts'

/** The search presentation that made each hidden back control inert. */
const inertBackOwners = new WeakMap<HTMLElement, object>()

/*
 * A `searchable` field in the bottom toolbar (iOS 27.0 native reference, iPhone 17 Pro Max):
 * - at rest, a 48 pt glass capsule in the bottom bar (28,880 384x48 alone; 324x48 beside a compose
 *   circle), the magnifier 12 pt in and the prompt 40.67 pt in;
 * - presented, the field rides 8 pt above the keyboard (8,551 364x48) with a 48 pt glass close
 *   circle 12 pt after it; the screen's title and bar items, including its other bottom items,
 *   give way, and the content starts at the safe area top.
 *
 * `host` is the screen's bottom toolbar slot, or the element a `DefaultToolbarItem kind="search"`
 * placed among the bottom items. Suggestions stand in for the scroll view's content, as in the
 * drawer. The bottom field shares the compositor keyboard carrier in both directions.
 */
export function SearchToolbarField({
  configuration,
  scroller,
  host,
  navigation = false,
  drawer = false,
}: {
  configuration: Searchable
  scroller: RefObject<HTMLDivElement | null>
  host: HTMLElement
  navigation?: boolean
  drawer?: boolean
}) {
  const darkAppearance = useGlassDarkAppearance()
  const scopes = searchScopesForText(configuration)
  const tabSearch = useContext(PadSearchPresentationContext)
  const searchTab = useContext(PadSearchTabContext)
  const setSearchOwner = tabSearch?.setOwner
  const liquid = useContext(MaterialEffectContext)
  const navigator = useContext(NavigatorContext)
  const screenKey = useContext(ScreenContext)?.key
  const stacked = useSyncExternalStore(navigator?.subscribe ?? subscribeNever, () =>
    stackedOver(navigator, screenKey, scroller.current),
  )
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const pad = navigation && readDeviceIdiom() === 'pad'
  const search = useSearchPresentation(configuration, inputRef, pad)
  const { presented } = search
  const ownsItem = !host.hasAttribute('data-satin-search-toolbar-host')
  const [item] = useState(() => host.ownerDocument.createElement('div'))
  const [attachedHost, setAttachedHost] = useState<HTMLElement>()
  const movingItem = useRef(false)
  useLayoutEffect(() => {
    if (!ownsItem) return
    item.setAttribute('data-satin-toolbar-item', 'search')
    if (pad) item.setAttribute('data-satin-search-pad-item', 'true')
    else item.removeAttribute('data-satin-search-pad-item')
    if (pad && presented) item.setAttribute('data-satin-search-expanded', 'true')
    else item.removeAttribute('data-satin-search-expanded')
    if (item.parentElement === host) return

    // The portal keeps one container. Older WebKit can blur during a DOM move.
    const input = inputRef.current
    const focused = input && input.ownerDocument.activeElement === input
    const selection = focused
      ? ([input.selectionStart, input.selectionEnd, input.selectionDirection ?? undefined] as const)
      : undefined
    movingItem.current = true
    try {
      if (item.isConnected && host.isConnected && typeof host.moveBefore === 'function')
        host.moveBefore(item, null)
      else host.append(item)
      if (focused && input.ownerDocument.activeElement !== input) {
        focusFromFramework(input, { preventScroll: true })
        if (selection) input.setSelectionRange(...selection)
      }
      setAttachedHost(host)
    } finally {
      movingItem.current = false
    }
  }, [host, item, ownsItem, pad, presented])
  useLayoutEffect(() => () => item.remove(), [item, ownsItem])
  useSearchKeyboardMotion(host, !navigation, presented)
  usePadSearchFieldMotion(rowRef, pad && !drawer, presented, searchTab !== null, liquid?.regions)
  useLayoutEffect(() => {
    if (!pad || !searchTab || !setSearchOwner || !presented || stacked) return
    setSearchOwner(searchTab)
    return () => setSearchOwner(null)
  }, [pad, searchTab, setSearchOwner, presented, stacked])

  // The shared bar this screen draws into. It is re-read after every render, so a bar that mounts
  // again while search is open gets the presented state below.
  const [header, setHeader] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const element = scroller.current
    const next = (element && navigationChromeOf(element).header) || null
    if (next !== header) setHeader(next)
  })
  // The bar's title and items give way while search is presented; its back control too, unless a
  // screen is stacked over this one (as the drawer, SearchDrawer.tsx).
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || (navigation && !drawer)) return
    element.toggleAttribute('data-satin-search-presented', presented)
    const parts = ownBarParts(header, screenKey)
    for (const part of parts) part.toggleAttribute('data-satin-search-presented', presented)
    const hidesBar = presented && !stacked
    // The bar stays live because it holds the field, but its hidden back control must not take a
    // tap or focus. Its visibility state is left alone: the back glass and title layout key on it.
    // Two screens can share the bar around a push or pop: only the one that made it inert clears it.
    const back = header?.querySelector<HTMLElement>('[data-satin-navigation-back-button]')
    const owner = {}
    if (header) {
      if (hidesBar) header.setAttribute('data-satin-search-presented', 'toolbar')
      else header.removeAttribute('data-satin-search-presented')
    }
    if (back && hidesBar) {
      back.inert = true
      inertBackOwners.set(back, owner)
    }
    return () => {
      element.removeAttribute('data-satin-search-presented')
      for (const part of parts) part.removeAttribute('data-satin-search-presented')
      header?.removeAttribute('data-satin-search-presented')
      if (back && inertBackOwners.get(back) === owner) {
        back.inert = false
        inertBackOwners.delete(back)
      }
    }
  }, [presented, scroller, screenKey, stacked, navigation, drawer, header])

  const prompt = configuration.prompt ?? 'Search'
  const row = (
    <div
      ref={rowRef}
      role="search"
      data-satin-search-toolbar=""
      data-satin-search-navigation={navigation || undefined}
      data-satin-search-pad={pad || undefined}
      data-satin-search-toolbar-presented={presented || undefined}
    >
      <div data-satin-search-toolbar-field="">
        <GlassBackground
          shape="capsule"
          recipe={darkAppearance ? undefined : 'searchField'}
          toolbarMaterial={!presented && !navigation && (!ownsItem || attachedHost === host)}
        />
        <SymbolImage
          name="magnifyingglass"
          weight="medium"
          data-satin-search-toolbar-magnifier=""
        />
        <TextField
          ref={inputRef}
          label={prompt}
          labelVisibility="hidden"
          variant="plain"
          placeholder={prompt}
          kind="search"
          submitLabel="search"
          value={configuration.text}
          onChange={search.change}
          onFocus={search.present}
          onBlur={
            pad
              ? () => {
                  if (!movingItem.current) search.resign()
                }
              : undefined
          }
          onSubmit={search.submit}
          onKeyDown={event => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
            event.preventDefault()
            search.dismiss()
          }}
        />
        {configuration.text && (
          <Pressable
            iconOnly
            aria-label="Clear text"
            data-satin-search-toolbar-clear=""
            onPress={() => {
              if (pad && searchTab) {
                search.dismiss()
                return
              }
              search.change('')
              if (inputRef.current) focusFromFramework(inputRef.current)
            }}
          >
            <SymbolImage name="xmark.circle.fill" />
          </Pressable>
        )}
      </div>
      {presented && !pad && (
        <Pressable
          iconOnly
          aria-label="Close"
          data-satin-search-toolbar-close=""
          data-satin-glass-press="true"
          onPress={() => {
            // The touch ends here: WebKit's synthesized mouse events must not refocus the field
            // that moves under the finger (as the drawer's close button).
            ownPhysicalContact(contactTarget(), closeContactOwner, MENU_CONTACT_CLICK_WINDOW_MS, {
              suppressTouchEnd: true,
            })
            search.dismiss()
          }}
        >
          <GlassBackground shape="circle" interactive />
          <SymbolImage name="xmark" weight="medium" />
        </Pressable>
      )}
    </div>
  )
  const suggestions = search.suggestions.map(suggestion => (
    <Pressable
      key={suggestion.id}
      role="listitem"
      feedback="row"
      data-satin-search-suggestion=""
      onPress={() => search.complete(suggestion)}
    >
      {suggestion.label ?? suggestion.text}
    </Pressable>
  ))
  return (
    <>
      {createPortal(row, ownsItem ? item : host)}
      {navigation && (!pad || drawer) && scopes && presented && (
        <div data-satin-search-navigation-scopes="" data-satin-search-presented="">
          <SearchScopesBar scopes={scopes} presented={presented} />
        </div>
      )}
      {/* Mounted only while shown: the content's first-child geometry rules stay intact. */}
      {search.suggestions.length > 0 &&
        (pad ? (
          <SearchSuggestionsPopover anchor={rowRef}>{suggestions}</SearchSuggestionsPopover>
        ) : (
          <div data-satin-search-suggestions="" role="list" aria-label="Suggestions">
            {suggestions}
          </div>
        ))}
    </>
  )
}

const closeContactOwner = {}
