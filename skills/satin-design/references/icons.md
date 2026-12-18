# Symbols, images and the app icon

## Symbols

Use the framework's symbol catalogue for interface icons: tab items, toolbar buttons, row icons,
empty states. Its symbols match the weight and size of the text beside them and follow the tint.

- `Button symbol="plus"`, tab declarations with `symbol: 'house'`, and `<SymbolImage name="..." />`.
- A tab's selected state picks the `.fill` variant on its own.
- Check names in `node_modules/@satinhq/kit/dist/docs/symbols.md`. An unknown name renders a visible
  question-mark placeholder.
- Use one symbol per idea, consistently: the same symbol for "add" everywhere.
- Prefer outline symbols in toolbars and rows; filled symbols for selected states and small badges.
- `RowIcon` puts a symbol on a colored rounded tile, the way Settings rows do. Use it for lists of
  categories or settings, not for every row.

Don't use emoji as interface icons, and don't mix in another icon set beside the catalogue unless a
brand direction asks for one. If you need a glyph the catalogue lacks, draw an original one and
supply it through `SymbolProvider`.

## Images

Photos and artwork are content: show them edge to edge in grids or at the top of a detail screen,
with rounded corners when they sit inside a list. Use `AsyncImage` for remote images so loading and
failure have their own states.

## The app icon

A brand's own icon always wins. If the app has one, use it.

If it has none, or the user asks for one, follow [app-icon.md](app-icon.md). It covers finding an
idea, drawing it as an SVG with depth, and what iOS does to the icon.

In both cases:

- fill the whole square with the background. iOS rounds the corners, and transparent areas turn
  black;
- give the build one source: `icons: { source: '/icon.svg' }` in `defineApp`, or a square PNG of at
  least 512 pixels;
- prefer a solid background with no shadow or glow around the symbol. iOS builds the Dark, Clear and
  Tinted versions from this one picture, and the build warns when that will probably go wrong.
