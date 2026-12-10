# Changelog

Release dates are the day each version was published to npm, in UTC.

## 0.3.2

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
