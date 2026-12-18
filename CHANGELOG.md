# Changelog

Release dates are the day each version was published to npm, in UTC.

## 0.6.0

### Added

- The build now warns when iOS probably can't make clean Dark, Clear and Tinted versions of your app icon. The warning says what to change. It never stops the build, and it runs anywhere the build runs.
- The design skill has a guide to making an app icon: how to find an idea, how to draw it as an SVG with depth, and which effects iOS can't convert.
- Set `columns={3}` on `NavigationSplitView` to keep a searchable list beside its detail. When space is tight, swipe in from the leading edge to open the sidebar. Compact windows use a stack. Existing split views keep their two-column layout.

### Changed

- On iPhone Duo with iOS 27.3 or later, Satin can place Back and toolbar icons below the status indicators on the right, folded or unfolded. If the app can't use that area, the controls stay in their usual positions.
- The starter explains how to check an installed update and when to use a separate diagnostic build. Lint messages for private color variables now point to `semanticColor()` and `systemColor()`.

### Fixed

- Progress bars inside list rows now share the existing cell and fill the label width. Navigation links and navigation pickers keep the value and chevron beside a wrapping label.
- With CSS fallback glass, toolbar and menu icons stay visible during a press and follow the drag.
- Releasing Search’s Close button no longer immediately focuses the field again, even after a long press.

## 0.5.2

### Fixed

- Interrupted updates can now resume without downloading every file again. Satin checks each saved file against the new build, allows more time for slow connections and waits until every file is ready before restoring the startup page. Rebuild and redeploy your app to deliver the fix.

## 0.5.1

### Fixed

- If an installed app loses its cached startup page, Satin now restores a verified copy when the server is reachable. You can retry if the connection fails. Rebuild and redeploy the app to deliver the new service worker. If the old error remains while the update installs, close all windows of the app and reopen its Home Screen icon.

## 0.5.0

### Changed

- Restoring a deep navigation stack is faster at compact widths, including narrow iPad windows. Satin builds the root, current screen and back-swipe destination at launch. It builds deeper screens when first needed, so their effects, data fetches and title and toolbar registration run then. Refs into those screens stay null until they mount. A screen first built as the active screen can present a sheet whose binding is already true.

- **Pull to refresh now starts the refresh during the pull, as an iPhone list does.** The `refreshable` action of a `List` or `ScrollView` now runs the moment the finger has pulled far enough (about 290 points past the top on an iPhone 16e), while the finger is still down, instead of when it lifts. Each pull starts at most one refresh. If your refresh does something that assumed the finger had already lifted, such as moving the list, do it when the refresh finishes instead. The list settles into its refreshing gap when the finger lifts.

- The pull-to-refresh indicator has been redrawn and its motion changed. It stays in one place above the large title while the list is pulled under it. Its eight spokes appear one at a time, clockwise from the top, as the pull grows, and are all drawn when the refresh starts. Shortly after, the indicator turns half a revolution, starting from rest and turning faster after a quicker pull, then spins clockwise one spoke every 125 ms, brightest at the head. The turn and the spinning keep going while the page is busy. The indicator disappears as soon as the refresh finishes, before the list closes the gap. Reduce Motion does not change any of this (an iPhone list does not change its pull to refresh with Reduce Motion on either).

### Fixed

- Swiping back to the root of a restored stack now shows the saved scroll position during the gesture.

- In an editable list, tapping a row’s minus button now reveals Delete. Tap Delete to remove that row or drag the row back to close it.

- Long lists with swipe-to-delete open faster. Farther down the list, Satin prepares Delete when you swipe sideways or reveal the action in edit mode. Tapping a row or scrolling vertically does not prepare the Delete tray.

- When you lift your finger after pulling to refresh, the list now eases into the refreshing gap instead of jumping there in a single frame, with Reduce Motion on or off. With Reduce Motion on, the gap now also closes smoothly instead of at once.

## 0.4.0 - 2026-12-13

### Changed

- Segmented pickers now have a 32 pt track and 13 px labels. Larger Text can increase both sizes, but smaller text settings no longer shrink them. The track was 31 pt at the default size. Selected labels use medium weight (500 instead of 600), and long labels end in an ellipsis instead of wrapping. The track and thumb colours have changed slightly in light mode and more visibly in dark mode, the thumb is now a full capsule, and a pressed label no longer darkens. Inside a List, pickers now use their own colours instead of the list control and selection colours.

- Search scopes now appear once you enter text. Set `scopes.showWhenPresented` to `true` to show them as soon as search opens.

- Tapping a segment starts the highlight moving on release, even when the list changes. The labels stay visible as it moves.

- You can drag the selected segment to change a picker. The highlight lifts as you hold it and stretches as it moves.

- Long search scope names stay on one line and end in an ellipsis. VoiceOver still reads the full name.

- Page glass no longer re-reads the whole page on every frame while a loading spinner or similar looping animation runs. Measured in a desktop WebKit build so far.

- Page glass now notices an animation that a script starts, replays or changes while the page is otherwise still.

- Opening a menu or sheet over a list skips a little repeated setup when the rows beneath it have not changed.

- Page glass skips redrawing an unchanged picture while animations run.

- Scrolling a refreshable list and moving a finger past menus now take less work. Satin also stops tracking finished toolbar and search animations and pauses activity indicators while the app is in the background.

- Updating a single label, image or selection in a long list no longer makes Satin recheck every row.

- Sheets and alerts build only the blur levels they sample, and context previews and backdrops skip unused levels.
- Scroll edges skip blur work where clipping or a transparent mask hides the result.
- Ordinary menus avoid an extra full-size copy of their glass material.
- Sheets reuse their blurred backdrop while only the sheet material changes.
- Glass skips unnecessary texture reads when building blur levels. The shader update requires a one-time cold compile on first launch after updating (about 8 seconds on iPhone 16e).
- Pushing a screen over a long list no longer restyles the whole list behind it: on a 1,000-row list a push reaches its first frame about three times sooner (about 330 ms instead of 1 s in a WebKit benchmark), and shorter lists gain in proportion.

### Fixed

- Pull to refresh works on iPhone again. The pull it required was further than an iPhone list can be pulled, so a refresh never started; it now starts after the same finger travel as a native list (about 290 points on an iPhone 16e), and still refreshes if you ease back before lifting your finger.

- VoiceOver reads the "Server unavailable" and "You’re offline" messages after the screen's content, where they appear, instead of before its title (Safari 17.4 and later).

- Scrolling while the graphics device recovers no longer submits offsets against the lost backdrop.
- Page glass now reads presenter bounds once for scroll coverage and placement.
- A slow first compile of the glass compositor now reports progress while the app opens.
- If the graphics device is lost during a resize, glass waits for the replacement picture before finishing the handoff.
- Pending page glass requests keep their remaining timeout when the app is backgrounded.
- Glass tracks sticky headers after a stylesheet changes their positioning, including on the next scroll.
- Glass remeasures nearby content when an image fails to load and its fallback changes the layout.
- An unrelated animation no longer keeps scheduling glass frames when a page uses CSS glass or reduced transparency, or has no glass effects.
- Leaving the app during WebGPU startup no longer spends the time available to acquire a graphics device.
- Reordering search filters during a drag no longer selects an option that has yet to appear.
- Search filters now show the selected option while glass is starting or unavailable.
- Dragging to another search filter no longer lets a trailing tap switch back to the original filter.
- The search filter highlight returns to the current choice if the app declines a change.
- Dragging a search filter away and back near a boundary now leaves the highlight on the selected filter.

- Tapping a row that has a context menu while the app is still busy (for example right after going back from a long list) no longer prepares that menu in the background. That preparation could hold the tap's screen change, and the next touch, for up to a second.
- Swiping across a segmented Picker no longer takes you back a screen. You can still scroll the list from the picker.
- A segmented Picker starts moving its selection before a slow list update and keeps the option labels above the moving pill.

- Removing an open search drawer clears its layout so a later search starts with the correct title and scope spacing.
- Scroll restoration resumes after a pan even if the list removes the row under your finger.
- After a tap or cancelled pan inside a sheet, scroll views can restore their position and keep following new messages.
- Pulling to refresh again during the previous release keeps the spinner above the content and visible through the new pull.
- When a bottom search field moves to a new toolbar, the new toolbar follows the keyboard.
- Removing a scroll view now releases its keyboard animation and captured layout, even with the keyboard still open.
- Opening another dialog during dismissal keeps focus in the new dialog and restores the original opener when it closes.
- Tapping a notification can now open the intended screen while the app is still starting or returning to the foreground, even if saving the tap fails.
- A notification tap whose route is rejected, or whose saved tap cannot be read, now dispatches a `satin-push-route-error` event on `window` (`detail.reason` is `rejected` or `inbox-unavailable`); before, the only sign was a console warning.
- Alerts, sheets, confirmation dialogs and full-screen covers placed among the rows of a `List` or `Form`, including inside a `ForEach` with `onDelete` or swipe actions, no longer leave a blank row, square the corners of the rows next to them, or change the spacing at the top and bottom of the list.

- The "Server unavailable" and "You’re offline" messages now sit above the tab bar and its accessory, so their text and buttons (Back, Try again) are no longer hidden behind them, and the glass bars no longer show content the message covers. The message moves with the screen you push or pop.

## 0.3.3 - 2026-12-11

### Changed

- **Behavior change:** rows in a `List` or `Form` (`NavigationLink`, `Button`, `LabeledContent`, `Toggle` and `ListRow`) no longer re-render when the screen re-renders with props that are equal in content, even if they are new arrays, objects, elements or handlers written inline. Plain-data props, including those of elements passed as labels and accessories, are compared by content, so a new object with the same content counts as unchanged; an element you pass into such a row (a `leading` mark, a label) with equal props is not re-rendered either. A row's handlers (`onPress`, `onChange`, `prefetch` and its swipe and context menu actions) always run from the latest render; any other function, such as a custom style's `makeBody`, counts as a change when it is a new one. The same controls outside a list, and whatever a row presents (a sheet, a menu, an alert), re-render as before. If something inside a row reads a changing value during render without subscribing to it (a module variable, `Date.now()`), it is no longer refreshed by the screen re-rendering: pass the value as a prop, read it from state or context, or turn this off with `rowMemo={false}` on the `List`, `Form` or `Section`.
- A `NavigationLink` row in a list stays highlighted while the screen it opened is shown, as on iOS: a quick tap lights it as the push starts, a held row stays lit through the push, and the highlight fades as you go back.
- When a screen is pushed over a page with a large title, that title disappears as the page starts to move, as on iOS, instead of sliding away with the page. Popping back still slides it in.
- In a back swipe, the page now trails the finger slightly, as on iOS, instead of running up to 70 pt ahead of it.
- Lifting the finger slowly to cancel a back swipe no longer makes the page jump back 20-30 pt: it returns from where it is drawn, as on iOS.
- A back swipe released after the finger paused no longer gets a push from the earlier movement, including the back swipe out of a zoom transition, in browsers without native back-swipe scrolling, and with a pen.
- A back swipe released right after the finger paused no longer dips back 12-20 pt before it completes.
- **Behavior change:** bottom tab bars now place their tabs and size the selected pill by one rule at every screen width, matched to iPhone 16e and to iPhones 402, 420 and 440 pt wide: with four or more items the pill is the bar's width divided by the number of items plus 5 pt (3 pt more for three tabs and a Search tab, and on narrower bars, such as five items on a 390 pt iPhone, wide enough for neighbouring pills to overlap by 20 pt: 84 pt there), and two or three tabs hug their labels with 94 pt pills (wider for long labels). The pill is 53.5 pt tall, the end pills sit 4 pt inside the bar and the tabs are spread evenly between them; icons and labels sit 1 pt higher. Every such bar resolves a tap or drag from where the finger lifts, with a few points of give near the middle between tabs, and lifts the same lens with the same motion. On the 440 pt iPhones a four-tab pill is now 104.5 pt instead of 107.5 pt. iPad and other browsers use the same rule.
- On bottom tab bars, tab icons and labels now sit centred on the selected pill and on their tab's position, as on iPhone, instead of 1 pt to the right.
- On every bottom tab bar, a touch beside the tab buttons, at either end of the bar or between two tabs, selects the nearest tab.
- The arrow, Home and End keys in a tab bar step over disabled tabs instead of moving the selection lens onto them.
- On bottom tab bars the lens that lifts over a held tab is about 1 pt larger, as on iPhone, and after a drag or a press on another tab it comes back to that size instead of standing taller and reaching into the content above the bar.
- On every tab bar, the selected tab's icon and label are a purer, brighter blue, as on iPhone, and in dark mode the lens brightens them further while it is lifted over them (unless the tabs use your own tint colour). The held lens shows a soft white sheen along its edge and a broader rainbow fringe in dark mode, and a lighter edge in light mode.
- On bottom tab bars a dragged lens now trails your finger by about as much as on iPhone, a little more than in 0.3.2, and when it comes to rest after moving it rises about 2 pt for a moment before settling back.
- A back button that appears with a pushed screen no longer shows a slightly larger glass circle that snaps smaller about half a second later.
- In a split layout (iPad, or an unfolded iPhone Duo), the back button takes a tap as soon as it appears, while the pushed screen is still sliding in, as on iOS. Before, taps there were ignored until the push finished. A tap that early first brings the pushed screen to the end of its slide and then goes back; iOS turns it around from where it is.
- Navigating no longer re-renders every open screen and sidebar link; only links whose selection changed re-render. A screen that reads changing values during render without subscribing to them (a module variable, `Date.now()`) is no longer refreshed as a side effect of navigation.
- Lists whose rows have swipe actions or a context menu cost much less to update: re-rendering rows with the same actions does no layout work, and a row's context menu is set up the first time it is touched or opened rather than when the row appears.
- A list no longer re-measures every row's separator when a single row changes, such as a pressed row.
- A WebView sized to its content no longer re-lays out the page or changes its height when an image finishes loading without changing the page's size.
- The scroll indicator now stays visible for 1 second after scrolling stops and then fades out over a quarter second, matching iOS, instead of disappearing after half a second.

### Fixed

- Switching tabs no longer leaves the previous screen up for seconds when artwork on the new tab is slow to load or its server is unreachable: the tab appears within a fraction of a second, its glass shows the artwork's placeholder and updates when the artwork arrives or fails.
- List labels and accessories now update when the order of fields they display changes.
- Going back while a screen is still opening now clears the highlight on the row you tapped.
- Swipe actions work in both directions when rows of different widths come back into view together.
- A short slide onto another menu item now selects it even when the menu finishes opening after the hold.
- When you open a screen or go back after scrolling far down a list, the glass now shows the content beneath it.
- Touching the screen while a page is being pushed or popped (another tap, a press on a row, a finger left on the glass) no longer makes glass fail with a navigation error ("region registrations did not stabilize"). A navigation that another one replaces is dropped quietly, and one whose glass keeps changing under the touch still starts, drawing the change in the next frame.
- In an iPad sidebar, the highlight of the selected row is now rounded on all four corners, as on iPadOS. Before, the first row of a section had flat bottom corners and the last row had flat top corners.
- In plain and grouped lists, the pressed highlight of the first and last rows now has square corners and runs edge to edge, as on iOS, instead of having rounded corners.
- In grouped lists, rows placed directly in the list, outside a section, now have square corners like the rest of the list.
- In an iPad sidebar, a row you swipe keeps the same rounded shape as its highlight, also when it is the first or last row of a section.
- When iOS resizes an installed app for its app-switcher pictures, the app no longer re-lays itself out for them: it keeps its layout and applies the window it returns to. A document that WebKit scrolled during those pictures is put back at the top, so an iPhone Duo app reopened after an abandoned swipe to the switcher no longer comes back with its navigation bars above the screen. This does not change the shorter window iOS can return on iPhone Duo after the switcher, which still shows as a black band at the top.
- In every list style, a row placed directly in the list, outside any `Section`, now ends its group with the same gap as a section: `listSectionSpacing` applies, and the gap before a titled section is the shorter one, instead of a fixed 35 pt.
- **Behavior change:** a plain `List` no longer puts a 35 pt gap between its sections (or between a section and rows placed directly in the list); as on iOS the rows run on without a gap, and a titled section's header sits 62 pt from the row above to the row below. A plain list with several sections becomes noticeably shorter. Grouped lists leave 37 pt between groups and 60 pt over a header, 2 pt more than inset grouped, as on iOS.
- Opening a conversation whose bottom accessory (such as a composer) gets its height a moment late, from a late font, image or lazily rendered content, no longer animates the transcript as if a message had arrived.
- With `maintainVisibleContentPosition`, a row being read that is hidden or not laid out yet no longer makes the view jump when content above it changes.
- A lone symbol button in a bottom toolbar, such as a checkmark after a `ToolbarSpacer`, is a circle again next to a group of buttons. A group's capsule is now as tall as the bar: 44 pt in an iPhone's landscape bar, where it was 48 pt.
- An unfolded iPhone Duo in landscape gets the regular 48 pt bottom toolbar that goes with its split layout, instead of the shorter iPhone landscape bar. iPhones whose landscape screen is of compact height (every other iPhone, and the folded Duo) keep the shorter bar.
- At launch, the app's cover stays up while the glass for a heavy first screen is still being prepared (up to the existing 15 s limit), so the first screen shows the real glass instead of the fallback material followed by the glass popping in. A renderer that stops making progress still falls back after 2.5 s.
- If the app ever shows the fallback material and the glass then comes back, the two cross-fade over 0.2 s instead of switching in one frame (instantly with Reduce Motion).
- A glass button that appears after the app has opened, such as a toolbar shown once its data loads, fades its glass in over 0.2 s instead of showing its symbol without glass for a moment and then popping in. Its symbol is always shown. With Reduce Motion the glass appears at once.
- In a split layout, hiding or showing the sidebar slides it out or in over about 0.4 s, as on iPad, with the detail column's leading edge following it, instead of switching in one frame. Toggling again mid-slide turns it around. With Reduce Motion it switches at once.
- With a hardware keyboard, pressing Enter or Space on a button inside another `Pressable`, or in a popover or sheet that a `Pressable` opened, no longer also activates that `Pressable`. VoiceOver and Switch Control still activate a `Pressable` when they press its content.
- The glow under your finger in an open menu now starts from the moment you touched, even when the page was busy, instead of from when the page got around to handling the touch.
- Without WebGPU, a menu opened from a glass button, by a tap or a hold, no longer starts its opening animation from a shape larger than the button.
- Glass around a `Toggle` or `Slider` now presses for a touch the control doesn't take (a slider's track, a toggle row's label) even when the app's own touch handler stops the event in between. While a menu is open, touching a `Toggle` or `Slider` outside it only closes the menu, without moving the control.
- After holding a menu or context menu open, lifting your finger without moving no longer chooses the item that appeared under it, and that item is no longer highlighted. The menu stays open, as on iPhone; slide onto an item to highlight and choose it. Resting a still finger on a submenu item that appeared under it no longer opens the submenu; slide onto it first.
- In a right-to-left page, a split view now lays out as on iPad: the sidebar on the right, the detail column on the left, the navigation bar's buttons and the sidebar and back symbols mirrored, and the sidebar sliding out to the right. Left-to-right layouts are unchanged, and navigation stacks outside a split view keep their left-to-right bars for now.

## 0.3.2 - 2026-12-10

### Changed

- **Behavior change:** `--satin-large-title-collapsed` now switches between `0` and `1` instead of following scroll position, so an app fading its own element with it will see a jump (except on screens with a search field, where it still follows the scroll).
- On scrolling screens with a large navigation title (except screens with a search field), the large title stays fully visible until the content below it reaches the navigation bar, then fades out as the inline title and top-edge blur fade in; the top-edge blur on those large-title pages now starts about 50 pt later (when content reaches the bar) and fades smoothly on both large-title and inline-title screens, appearing instantly under Reduce Motion.
- Pressing, holding or dragging on the bottom tab bar makes the bar grow slightly and brighten. A tinted bar keeps its tint.
- Tapping another tab now makes the whole tab bar flash brighter for a moment, more than holding does, and the brightening fades out more slowly after you let go. In light mode the bar now brightens by about the same small amount over photos and dark content as over white, as on iPhone.
- While you hold or drag on the bottom tab bar, the selection lifts into a lens that follows your finger and rises a little when your finger moves above the bar. The tab under the lens is selected when you lift your finger.
- Tapping the tab that is already selected briefly lifts its lens and sets it back down.
- On four-tab bottom tab bars on 390 pt-wide iPhones, such as iPhone 16e, the selected pill is the right size and lines up with its tab, and the lens keeps up with a drag more closely. Other screen widths, tab counts and bars with a separate search button keep their current layout and motion.
- On those same four-tab bars on 390 pt-wide iPhones, a drag or tap released near the edge between two tabs stays with the selected tab unless your finger is a few points past the middle. Once a drag gets going, the lens flattens for a moment and then rises back to its held height. When the lens comes to rest under your finger after moving, at the end of a drag or when you press another tab, it stands taller than when you hold the tab that is already selected. Tapping another tab lifts a lower lens that settles as it arrives, where before a taller lens hung on after it arrived. Switching tabs with the keyboard or from code looks as it did.
- A held or dragged tab bar lens now bends what is behind it as on iPhone: the content around its edge is shown across a band about 8 pt wide instead of being squeezed into a thin line, the bar's own edge shows inside the lens at its normal width, and the tab's icon and label sit in the middle of the lens, staying whole while you drag.
- In light mode, a held tab bar lens has a thin grey outline and a soft shadow under it, so it stands out from the white bar. A quick tap's lens shows almost none of either.
- While a list scrolls under a minimized bottom tab bar, its glass takes less GPU time (about a fifth less in a song list with a mini player): the bar no longer redraws the empty space between its buttons, where the accessory sits. The bar looks the same.
- The edge of the tab bar lens now splits what is behind it into a rainbow, strongest where the bar's own edge shows through the lens's corners. Its outline is darker at the rounded ends, keeps the same strength over photos as over plain backgrounds, and now also shows in dark mode. Other glass and the search scope thumb look as they did.
- In dark mode, a held tab bar lens shows what is behind it with more contrast: brighter over light photos and darker over black, as on iPhone. A quick tap looks as it did.
- Scrolling back up on a large-title screen now clears the top-edge blur and starts bringing the large title back at the same point as iOS, instead of a few points late (more so the faster you scrolled), and the blur clears at once there instead of fading.
- On the way back up, the large title fades in a little more gently and the inline title fades out over about half a second instead of a third, matching iOS.

### Fixed

- Only one tab is highlighted while you drag across the bottom tab bar. The tab you started on no longer stays coloured.
- Releasing a drag on a disabled tab returns the selection to the current tab.
- When an app keeps the current tab, or switches to a different tab than the one you tapped or dragged to, the tab bar's selection pill now moves to the tab the app chose. Before, it could stay on the tab you let go on.
- Turning Reduce Motion on or off while an app is open takes effect on the tab bar right away, without relaunching.
- In an installed app on iPhone, scrolling a list under the navigation bar or back to the top no longer pauses for a frame or two while the colour behind the status bar updates.

## 0.3.1 - 2026-12-09

### Changed

- **Behavior change:** with nested `Pressable`s, a tap on the inner one runs only its `onPress`; the outer one no longer runs as well.
- **Behavior change:** content a `Pressable` renders through a portal, such as a popover or sheet, is no longer part of it. A tap or click there doesn't press or activate the `Pressable`.
- **Behavior change:** a tap's `onPress` runs as the finger lifts, before any `pointerup` handler, including an ancestor's capture-phase handler. Stopping the propagation of `pointerup` no longer holds the action back.
- **Behavior change:** a press now ends without running `onPress`, and `onPressStateChange` reports `idle`, when the window loses focus, the page is hidden, or the finger lifts without a `pointerup` event. Losing pointer capture no longer ends a press.
- **Behavior change:** `onPointerMove`, `onPointerCancel` and `onLostPointerCapture` handlers that reach a `Pressable` from JavaScript now run. Its types still leave them out.
- **Behavior change:** a pen press made with a button other than the tip, such as a barrel button or the eraser, no longer presses a `Pressable`.
- List rows highlight in the first frame after 175 ms from when the finger lands, timed from the touch itself. A tap lifted before then doesn't light the row or fade it out, even when the browser reports the lift late.
- Pressed glass controls stop redrawing about 0.4 s sooner, once their release motion has come to rest.
- Glass refreshes that a page change did not cause, such as restoring a minimized tab bar or decoding off-screen images, now wait for a tap instead of running all at once, so a tap that lands during a tab-bar restore highlights sooner. Page changes still update the glass immediately.
- Large light glass cards (over 80 pt) match native brightness over mid-tone photography and backgrounds while keeping dark detail and white highlights crisp.
- Medium glass cards (92–160 pt) transition smoothly in blur as they grow instead of shifting abruptly past 92 pt, staying closer to native clarity near their edges.
- Every dark glass bar, button and card blurs what is behind it slightly differently, so small bright lights and white text behind it look smoother. Dark search fields are unchanged.

### Fixed

- The first launch after an update that changes the glass no longer risks falling back to plain blur. That launch has to compile the glass from scratch, about 8 s on an iPhone 16e, and the wait for it could give up just before it finished.
- Tapping the content of an open swipe-action row closes the row without running the row's action, with touch, mouse or Pencil.
- Tapping outside an open menu closes the menu without pressing or activating what is underneath.
- A press that a scroll, swipe, menu or navigation takes over ends at once, on the glass and the control together, and doesn't run its action.
- Dark glass cards and controls no longer show coarse banding crawling across them when striped or high-contrast content scrolls underneath.
- Glass controls grouped inside a `GlassEffectContainer` now each use their own size for blur and rim refraction instead of copying the first member's size, resize smoothly without a sudden blur jump, and pressing a button inside a `GlassEffectContainer` no longer blurs it if it expands past 64 pt.
- Glass no longer shows the wrong appearance for a moment when you return to the app, for example light glass in Dark Mode. When glass is drawn on the GPU, which is the usual case, it now switches between light and dark about 0.75 s after the rest of the screen when the system appearance changes while the app is open. Labels, icons and colours on the glass switch together with it. Glass that falls back to CSS drawing switches immediately, with the rest of the screen.
- After you fold or unfold an iPhone, a bottom search field returns to the bottom of the screen when the keyboard goes away. It no longer stays where the keyboard was.
- A bottom search field now moves down with the keyboard when you open a row while searching. It no longer leaves a copy of its glass over the next screen.
- While search hides the navigation bar, its hidden back button can't be tapped or focused.
- An app that comes back with a different window size no longer keeps the keyboard height from before, which could draw the app shifted down by the top safe area.

## 0.3.0 - 2026-12-08

### Added

- `TabView` takes `tabBarMinimizeBehavior`: `'automatic'` (the default), `'onScrollDown'` or `'never'`. `'automatic'` uses the platform's default: the bar stays expanded. With `'onScrollDown'`, the bottom tab bar shrinks to the selected tab after 64 pt of downward travel in one touch scroll, counted from where the finger started and through the fling; a new touch starts the count again. It stays compact at the top and bottom of the list and after going Back. Tap the compact tab to show the full bar again. Changing the value while the bar is minimized brings the full bar back.
- Glass is published as its own package, `@satinhq/glass`, at the same version as `@satinhq/kit`. Installing the kit installs it; apps keep importing from `@satinhq/kit`.

### Changed

- **Behavior change:** the bottom tab bar no longer minimizes while content scrolls unless the app asks for it. `<TabView tabBarMinimizeBehavior="onScrollDown" />` is the closest to 0.2.0; an app that passes `content: TabView` to `runApp` passes `content: () => <TabView tabBarMinimizeBehavior="onScrollDown" />` instead. It follows the rule above, so scrolling back to the top no longer brings the full bar back; tap the compact tab.
- Glass buttons and toolbar controls highlight the moment a finger touches them, and a quick tap lets go smoothly.
- Bright detail behind light glass bars and buttons shows through more clearly.
- Large glass cards blur what is behind them, more as they grow, and bend the content at their rim less deeply. Dark large cards no longer show a faint copy of the content behind them.
- Large glass cards (200 pt and larger) stay clearer near their outer edges and ease into full blur toward the center instead of blurring uniformly across the whole card.
- Resting tab bars and menus no longer show a colored fringe, highlights on dark bars are tighter, and bar controls bend their rim in proportion to their size in both appearances.
- The launch cover lifts only once the first glass frame is drawn with the visible artwork in it. Glass is prepared behind the launch cover instead of the first time a menu, sheet or tab switch needs it.
- Switching tabs no longer holds up the tab bar: the selection moves while the new tab loads.
- Scrolling under glass does less work on each frame.
- A sheet that fills the screen has square corners.
- A sheet opened from a menu item starts while the menu closes instead of waiting for it.

### Fixed

- Rotating or resizing keeps what you are typing in a sheet or the search field: focus, selection and scroll position stay, and typing continues. A rotating sheet stays inside the new window from its first frame, and the app's layout matches the turned screen.
- After a rotation or resize, glass shows its material until the new layout is drawn, instead of briefly showing the old layout.
- During a push, a pop or the back swipe, each screen's title keeps its own large or inline state instead of following the other screen.
- A horizontal scroll view, or one without saved positions, keeps its place after going Back instead of jumping to the start when something inside it changes.
- A menu's button keeps its symbol while the menu closes. Menu rows take taps as soon as they appear, a one-row menu keeps its rounded ends as it closes, and closing a menu while it is still opening no longer swells it first.
- The tab bar, its accessory and its glass share one width at every iPhone width. Minimizing or restoring the tab bar no longer stalls a scroll in progress.
- On iPad, a short bottom tab bar shows each icon beside its label and centers the selection instead of clipping the labels.
- Glass no longer reports an image that is still loading as a failed decode.
- Cloudflare Web Analytics, when your host adds it, no longer counts as a launch failure if its script fails to load.

## 0.2.0 - 2026-11-27

### Added

- A file store for photos, video and documents. `defineFileStore` keeps files in the browser's origin private file system (OPFS), with streaming writes, backup and restore, and reads that stay valid while a file is replaced. `useFiles`, `useFileInfo` and `useFileURL` observe the store from React. It requires OPFS; without Web Locks, only one window can use a store at a time.
- Scroll views keep your place. They remember the first visible row and its offset, and return to it after resume, resize and cold launch.
- Sheets show the scroll indicator, and a finger held on a scroll view keeps the indicator visible until it lifts.
- A Satin Glass playground at [satin.build/glass](https://satin.build/glass/): a lens over artwork, a glass menu, glass shapes that join and separate, and a tab bar that minimizes over a scrolling feed.

### Fixed

- Menus no longer fail with "Unsupported glass presenter layer reassignment" when a glass canvas moves to another layer, for example a menu opened right after switching a segment.
- Replacing a glass surface no longer leaves a gap, a stale frame or hidden glass, including when the replacement never draws.
- A photo under glass that loads late waits for its pixels instead of failing. If it never paints, the glass shows its material and reports a fallback once.
- When an installed app can't launch, release builds show a plain sentence and a Retry button. Stages, URLs and raw errors appear only in development builds.
- Opening a conversation no longer replays a 96 pt jump when the first layout arrives.

## 0.1.2 - 2026-10-25

### Fixed

- Apps draw every edge after rotation. On iPhone Duo, rotating or folding no longer leaves a black area over the Home indicator or shifts the app, and full-screen apps on iPad no longer leave a band at the bottom edge.
- The page itself can't scroll or bounce. App stylesheets that size or scroll `html`, `body` or `#root`, content outside the app root, and the keyboard's offset no longer move the page or trigger pull-to-refresh.
- Glass no longer fails with "undefined is not an object (evaluating 'e[0].container.spacing')" when a toolbar button leaves its group during navigation.

## 0.1.1 - 2026-10-24

### Changed

- Toolbar glass morphs between bars as one surface. When a screen's bottom bar changes (for example a search field and compose button becoming a group of actions and a checkmark), each capsule changes shape while its content cross-fades inside it. Separated buttons split from and merge into groups, and symbols shared by both bars stay sharp.
- Sidebars in a split view show the current destination. `NavigationLink` rows highlight the destination shown in the detail column and keep it highlighted while you navigate deeper; a controlled `List` selection uses the same appearance.

### Fixed

- A slow app script no longer shows "Unable to Open App" during launch. The error appears only after a real load failure, or after the script has been pending for 60 seconds of visible time.
- Glass always renders a material. When WebGPU glass can't start or is lost, every surface uses the CSS material, including popover pointers, and navigation waits for it instead of cancelling. Registering more glass elements than the renderer supports falls back instead of failing.
- Glass no longer fails with "undefined is not an object (evaluating 'n.texture')" when a material changes appearance without changing size, and recovers instead of repeating the error.
- Closing sheets and scrolling right after a pop drop fewer frames, and dragging across a toolbar menu no longer recaptures the menu on every frame.

## 0.1.0 - 2026-10-20

The first release without a beta suffix. The framework is unchanged from the last beta (beta.7). Install commands now use `@latest`, for example `npm create satin@latest my-app`, and the packages publish to the `latest` tag.

## 0.1.0-beta.7 - 2026-10-20

- Generated install and unsupported pages use hashable stylesheet rules for their illustrations. Strict CSP deployments no longer need to allow inline style attributes on those pages.
- Same-origin `WebView` links open a separate browser context with scripts disabled. Only HTTP and HTTPS destinations without credentials are allowed. Set `allowsLinkOpening={false}` to remove destinations and withhold popup permissions. `onOpenURL` still requires trusted scripted content on WebKit.
- `npx create-satin@latest upgrade` pins Satin packages, refreshes untouched guidance and tooling files, preserves app code and modified files, and prints the intervening release notes. Use `--dry-run` to preview changes.

### Fixed

- Performed swipe actions keep their label, symbol and tint until the row closes.
- A launch that completes readiness after a temporary worker stall clears the launch error and stays open when late worker progress arrives.
- A leading-edge swipe over a `WebView` can navigate back. The framework reserves a 20 pt strip where embedded content does not receive taps.
- A short conversation follows the newest message when it first becomes long enough to scroll.
- A service-worker lookup timeout reports that the lookup did not finish.

## 0.1.0-beta.6 - 2026-10-19

### Added

- Search mode with `useIsSearching()` and `useDismissSearch()`. Searchable lists keep their browsing content until the app chooses to render recents or results. The bottom search field follows the keyboard and returns on Cancel.
- `prefetch(signal)` on `NavigationLink`, `Button` and `Pressable`, shared request resources through `defineResource` and `useResource`, and `AsyncImage.prefetch`. A press that becomes a scroll or swipe cancels its speculative interest.
- `TabView.trailingAction` places a Button or Menu beside the tab bar.
- `WebView sizing="content"`, default width fitting, and `onOpenURL` for same-origin documents. In this release, sandboxed scripts-off documents cannot invoke that callback on WebKit and have no native link-opening path.

### Fixed

- Long-list swipe actions follow the finger without rows popping in during flings. Regrabbing a settling row continues the swipe in its existing direction.
- Tapping an embedded page dismisses an open menu and consumes that tap. Plain lists paint the status strip with the screen's background. Filling row stacks position trailing content at the trailing edge.
- Sheet content stays mounted during dismissal. Submenus close without a lingering edge or displaced chevron. Toolbar `iconOnly` buttons hide their title.
- Glass remains usable during graphics recovery and when WebGPU is unavailable. Simulator development can use the CSS fallback. Light search fields no longer show stripe artifacts.
- Background checks pause while hidden, launch monitoring no longer polls continuously, and conversations following the bottom restore to the newest messages after resume or relaunch.
- Hosting under Vite's `base` derives matching app, install, icon and probe paths. CSP output covers every generated page and includes runtime style hashes. Install and unsupported illustrations still require inline style attributes in beta.6; the fix is listed in a later release above.

### Starter and migration

- The starter includes the lint preset at the same exact version as the framework, runs `oxlint --deny-warnings` and `satin-lint`, and separates entry points from screens. Build warnings for the plugin configuration and default renderer chunk budget are corrected.
- Removed unused glass code and its bundled notice. Deployment, subpath hosting, CSP and email recipes are updated.
- **Behavior change:** apps that previously relied on an empty searchable field replacing their list must explicitly render their search content from a child that reads `useIsSearching()`.

## 0.1.0-beta.5 - 2026-10-18

- Tab destinations accept numeric and dot badges.
- Keyboard-attached safe-area content follows keyboard transitions more consistently and clips correctly. Scroll insertion motion and text-input handling receive fixes.
- Expanded guides cover remote data, deployment and web handoff. Shared `defineResource` / `useResource` loaders and press prefetch arrive in beta.6, not this release.

## 0.1.0-beta.4 - 2026-10-17

- `satinApp()` automatically includes the framework stylesheet. Existing explicit stylesheet imports remain supported. Added setup guidance for Tailwind.
- The launch screen, download progress and connection errors render through a self-contained inline runtime before app code loads. Builds emit `satin-csp.json` with script and style hashes for deployment headers.
- iPad search expands into a field with an in-field clear button and anchored suggestions. Tab transitions adapt to that search presentation.
- Improved swipe contact tracking and full-swipe cancellation. Updated glass highlights, edge lighting and shadows.

## 0.1.0-beta.3 - 2026-10-17

- Reorganized the repository and published documentation around Satin's public package names. App imports remain `@satinhq/kit`; the repository directory changes do not require changing imports.
- Expanded agent instructions, API examples and layout, input, list and form guidance shipped with the starter. The public API declarations remain compatible with beta.2.

## 0.1.0-beta.2 - 2026-10-16

- First Home Screen launch shows download progress. Transient server reachability failures show an install retry screen; configuration errors continue to fail explicitly.
- Glass recovers after backgrounding, and the fallback tab bar updates correctly during transitions.
- Public package names and imports remain compatible with beta.1.

## 0.1.0-beta.1 - 2026-10-16

- Improved deployment validation, installation checks and launch monitoring.
- Improved graphics recovery and fallback handling when WebGPU is unavailable.
- Selected tabs use the app's tint instead of always using system blue.

## 0.1.0-beta.0 - 2026-10-16

The first public beta targets installed iPhone and iPad apps on iOS 27. APIs may change before 1.0.

- `@satinhq/kit` provides the framework, `@satinhq/lint` the fidelity lint preset, `@satinhq/push` the server-side push sender, and `create-satin` the Vite + React starter. App APIs come from `@satinhq/kit`, build integration from `@satinhq/kit/vite`, and experimental APIs from `@satinhq/kit/unstable`. At beta.0, apps import `@satinhq/kit/styles.css` explicitly.
- Navigation stacks with edge back swipe, state-preserving tabs, toolbars, search and iPad split views.
- Lists, forms, sections, rows, swipe actions, context menus, controls, text input and compact date picking.
- Sheets, alerts, confirmation dialogs and full-screen covers. Images, symbols, scrolling, lazy layouts, safe-area insets and zoomable content.
- WebGPU glass with a CSS fallback for released apps where WebGPU is unavailable.
- Local collections, backup and restore, scene and app storage, push notifications, badges and tap routing.
- Installation pages, icons, launch screens, offline app shell, deployment checks and updates applied at relaunch. Embedded web pages, URL handoff and web authentication.
- An Acknowledgements screen for open-source notices, enabled by default.

See [Known issues](https://github.com/satinhq/satin/blob/main/docs/known-issues.md) for platform limits and current limitations.
