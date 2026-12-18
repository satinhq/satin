# List

A scrollable collection of rows.

```tsx
import { List } from '@satinhq/kit'
```

## Example

Read the three books. Each title and author occupy one row.

<!-- example: list open -->

```tsx
import { LabeledContent, List, Screen, Section } from '@satinhq/kit'

function Example() {
  return (
    <Screen>
      <List id="example">
        <Section>
          <LabeledContent label="Middlemarch" value="George Eliot" />
          <LabeledContent label="Persuasion" value="Jane Austen" />
          <LabeledContent label="The Left Hand of Darkness" value="Ursula K. Le Guin" />
        </Section>
      </List>
    </Screen>
  )
}
```

## Group related rows

Put rows in a `Section`. Use `header` and `footer` for text that describes the group.

A `ProgressView` directly in a list or section gets a row. Inside a
`NavigationLink` label, it shares the link's cell. Put the title, bar and
caption in a leading-aligned `VStack` to give the bar the label's width.

A `NavigationLink` value or a `Picker` selection with `pickerStyle="navigationLink"`
stays beside the label with the disclosure indicator.
Long labels can wrap in the remaining width. Use `LabeledContent` for a
value that should move below the label when space is tight.

## Choose a list style

The default is `insetGrouped`. Set `listStyle` to `plain`, `grouped` or `sidebar` when the list needs a different row layout.

## Restore the scroll position

Give each list a stable `id`. Satin uses it to identify that scroll region when you return to a screen.

## Rows that stay put

A screen usually builds its rows inline, with new arrays, objects, elements and functions on every render. Rows in a `List` or `Form` compare their new props with their last ones and skip re-rendering when nothing changed:

- Plain data is compared by content, including the props of elements you pass as labels and accessories. A new object with the same content counts as unchanged.
- A row's handlers (`onPress`, `onChange`, `prefetch` and its swipe and context menu actions) always run from the latest render.
- Any other function, such as a custom style's `makeBody`, counts as a change when it is a new one.

What a row presents (a sheet, a menu, an alert) is not affected. If something in a row depends on an object's identity rather than its content, or reads a changing value without subscribing to it, set `rowMemo={false}` on the `List`, `Form` or `Section`: its rows then re-render whenever the screen does.

## API

| Prop | Type | Description |
| --- | --- | --- |
| `id` | `string` | A stable name for scroll restoration. |
| `listStyle` | `ListStyle` | Inset grouped by default. |
| `selection` | `ID \| ReadonlySet<ID>` | `List(selection:)` | Optional controlled selection for ForEach rows. |
| `searchable` | `Searchable` | Search configuration owned by the list. |
| `rowMemo` | `boolean` | `false` re-renders every row whenever the screen re-renders. On by default. |

Related: [Quick start](../learn/quick-start.md), [List](../components/list.md), [Screen](../components/screen.md).
