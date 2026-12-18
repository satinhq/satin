# Designing an app icon

Use this guide when the user asks you to make an icon, or when the app has none.

If the app already has an icon, or the brand has a logo, use that artwork. Don't redesign it. Read
only [What iOS does to the icon](#what-ios-does-to-the-icon), and offer fixes that keep it
recognisable.

## Find the idea

An icon people remember is a picture of what the app is about. A stock interface symbol on a
colored square is not: it could belong to any app.

1. Write one sentence about what a person gets from the app: "I cook dinner from recipes I saved."
2. List ten real things from that world: pot, steam, spoon, apron, stove, recipe card. Prefer
   things you can touch over interface ideas. If the app is about an action, such as sharing a
   cost, ask where else people do it: snapping a twin ice pop in two says "share".
3. Reject stock answers: a checkmark for tasks, a chart for finance, a chat bubble or sparkle for
   AI, the first letter of the name. The obvious subject is fine if you add something of your own.
   A bird suits a birdsong app when its wing is made of sound waves.
4. Sketch three different ideas, not three versions of one. These are good starting points:

| Approach | Example |
| --- | --- |
| One object, seen from the front | A cooking pot with food showing through its glass lid |
| Two ideas in one outline | A map pin that is also a bird, for a birdwatching log |
| Two simple shapes that tell a story | A dark circle sliding over a bright one, for sleep |
| One shape, repeated | Three plates in a stack, each a little smaller, for a dinner club |

5. Draw all three as flat shapes and look at them side by side at 60 pixels. For each one, ask:
   - Can someone say what it is in two words, such as "the pot"?
   - What kind of app would a stranger guess?
   - Has it turned into a common symbol by accident? Arcs become Wi-Fi, bars become a voice memo, a
     circle with a slice becomes a chart, and a roof becomes a smart-home app.

   Choose the one with the best answers, or try more ideas.

Don't copy another app's icon, and don't draw Apple products or Apple's own icons.

## Draw it

Write one SVG with `viewBox="0 0 1024 1024"`. iOS rounds the corners, so fill the whole square.

**Shape**

- Build the object from two to five large, plain shapes: circles, rounded rectangles, simple
  curves. Leave out anything you can remove without losing the idea.
- Make the symbol's longer side about 70 to 80% of the tile, including thin parts such as a handle
  or beak. Center it by eye, so its visual weight sits in the middle.
- Draw it flat, from the front or the side. Avoid perspective, outlines, small parts, words and
  smiling faces. An animal can have one plain eye.
- Use filled shapes. Keep lines and gaps at least 52 units wide. Shapes should clearly touch or be
  clearly apart: a thin or tapering crack between them can stop the icon converting.
- Round the corners, and use the same rounding for similar parts.

**Color**

- Make the background one solid, vivid color. Take it from the subject, and check that it
  isn't the color every app in the category uses.
- Use one main color plus white. Add one or two accent colors only where they carry the idea, and
  check that each one stands out from the background.
- Include one large light shape. It is what people see in the Clear and Dark versions.

**Depth**

Put all the depth inside the symbol. It comes from light and layers:

- Give each large shape a gentle top-to-bottom gradient. On white shapes, let a little of the
  background color show at the bottom, as if the shape were translucent.
- If the idea has overlapping shapes, you can show the back one through the front one: draw a
  blurred copy of the back shape, clipped to the front shape. This looks like frosted glass.
- A front shape may cast a soft shadow on the shape behind it, clipped to that shape.
- Keep a clear color difference along every edge, both between shapes and against the background.

Leave these out. iOS adds its own soft shadow and edge light to an icon that converts, and drawing
them yourself is what stops it converting:

- a shadow or glow around the symbol;
- a gradient, texture or gloss on the background;
- a bright line around the edge of a shape.

This icon for a recipe app uses all of the above:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="pot" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" />
      <stop offset="1" stop-color="#FFD3C8" />
    </linearGradient>
    <linearGradient id="lid" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFF1EC" />
      <stop offset="1" stop-color="#FFC3B4" />
    </linearGradient>
    <filter id="frost" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="20" />
    </filter>
    <clipPath id="inside-lid">
      <path d="M196 496c0-166 136-262 316-262s316 96 316 262a24 24 0 0 1-24 24H220a24 24 0 0 1-24-24Z" />
    </clipPath>
  </defs>

  <rect width="1024" height="1024" fill="#F0442E" />

  <!-- Handles and knob -->
  <rect x="96" y="560" width="832" height="96" rx="48" fill="#FFB3A1" />
  <rect x="436" y="150" width="152" height="120" rx="52" fill="#FFD9CF" />

  <!-- Glass lid, with the food blurred behind it -->
  <g clip-path="url(#inside-lid)">
    <rect x="196" y="234" width="632" height="286" fill="url(#lid)" />
    <circle cx="400" cy="470" r="130" fill="#FFB21F" filter="url(#frost)" />
    <circle cx="610" cy="500" r="150" fill="#5CC24A" filter="url(#frost)" />
  </g>

  <path d="M196 520h632v158a150 150 0 0 1-150 150H346a150 150 0 0 1-150-150Z" fill="url(#pot)" />
</svg>
```

Copy the technique, not the pot or its red background.

## Add it to the app

Save the file as `public/icon.svg` and point `defineApp` at it. The build makes every size:

```ts
icons: { source: '/icon.svg' }
```

A square PNG of at least 512 pixels works too. Convert any text to paths, because the computer that
builds the app may not have the font.

## What iOS does to the icon

People can switch their Home Screen icons to Dark, Clear or Tinted. A web app can supply only one
picture, so iOS makes those versions from it. It tries to separate the symbol from the background:

- When that works, the symbol gets a soft shadow and edge light. Dark puts it on
  black, and Clear puts it on glass.
- When it fails, the whole picture stays. Dark keeps the colored square, and Clear turns it into a
  pale, muddy tile.

These decide the result:

| Works | Usually fails |
| --- | --- |
| A solid background | A diagonal, sideways or round gradient, a texture or a photo |
| A plain white, filled symbol on a top-to-bottom gradient | A colored, shaded or outlined symbol on any gradient |
| Several colors, gradients and shadows inside the symbol, on a solid background | A shadow or glow that fades into the background |
| Bold, filled shapes | Thin lines, small details and tiny symbols |

A dark symbol on a white background separates, but is hard to see in Dark and Clear.

For an existing icon, the smallest fix is usually enough: make the background one solid color and
remove the shadow around the symbol. If the brand needs the original, keep it.

## Check it

1. Run the build. It warns when the icon probably won't separate, and says why. Fix the reason it
   gives and build again. Stop after three tries, or sooner if a fix would spoil the idea or change
   a brand's icon. Keep the best version and tell the user about the warning. The check is an
   estimate: it misses some icons that fail, and it can't tell whether the icon is any good.
2. Look at the icon at 180, 60 and 29 pixels. A temporary HTML file outside `public/`, with three
   `<img>` tags at those widths and `border-radius: 23%`, is enough. The idea must survive at 29.
3. Put it beside the icons people already have. It should look like it belongs, and not be mistaken
   for any of them.
4. If you have an iPhone or the iOS Simulator, add the app to the Home Screen and turn on Dark icons.
   The background should turn black. Then turn on Clear: it should turn to glass.
