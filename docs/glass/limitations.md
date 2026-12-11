# Glass: known limitations

Satin draws glass by reading the pixels behind it. Browsers refuse to share some pixels with a page, so glass can't show them. This page lists those cases and what to do instead.

## Content glass can't show

| Behind the glass | Why | What to do |
| --- | --- | --- |
| An `<iframe>` from another site, such as a YouTube player or a map embed | The browser never lets a page read another site's pixels. | Keep glass off the frame: put toolbars above or below it. For maps, use a library that draws into your own canvas. |
| An image from another site that isn't served with CORS | Reading it would "taint" the canvas, so the browser blocks it. | Have the server send `Access-Control-Allow-Origin` and set `crossOrigin="anonymous"` on `Image`. Or host the image yourself. |
| Video protected with DRM (FairPlay) | Protected frames are never readable by page code. | Don't overlap the video with glass. Put controls beside it, or hide them while it plays. Video without DRM is not affected. |

Readable pixels also need a supported layout. Glass samples app images and other
readable content inside its scroll surface, but it can miss a fixed background
behind a separate scroller: cards scrolling over a stationary sky image may not
show the sky through the glass. This is a rendering limitation, not a CORS or tint
setting. Moving the image into the scroller changes how it moves, so it isn't a fix.

## Style changes glass can miss

To keep long lists fast, glass remembers where the content behind it sits and reads it again only when something says it moved: a change inside the scrolling area, a class, style or data attribute on one of its parents, a new stylesheet or a change in a sheet's rule count, a new window size, appearance or text size. A few changes give no such signal. After one of them, glass can keep showing the content where it was until the next change in that area, such as a scroll or a row update.

| Change | What to do instead |
| --- | --- |
| Editing a stylesheet in place without adding or removing a rule: `replaceSync` with as many rules as before, or setting a property on an existing rule | Swap the class on the scroller or one of its parents, or add the rule instead of editing it. |
| A sibling selector from outside the scroller (`.panel.open ~ .content .row`) that moves rows when the sibling changes | Put the state on a parent of the scroller, not on a sibling. |
| A media or container query that changes the layout while neither the window nor the scroller changes size (a container query on a panel that resizes inside a fixed-size scroller) | Toggle a class on a parent of the scroller with the same condition. |
| A vertical `writing-mode` set with a `style` attribute rather than a stylesheet | Set the writing mode in a stylesheet rule. |

## Without WebGPU

Satin draws glass with WebGPU, which Safari on iOS 27 provides. If WebGPU is unavailable or fails in a way it can't recover from, a released app switches to a lighter material that blurs and tints the content behind it but doesn't refract. Shapes, motion and controls stay the same.

Development builds don't switch. They report the failure through `onGlassError` and `useGlassErrors`, so you see it while you work.

The live previews in these docs have one more fallback: in a browser without WebGPU they play a recording of the same interaction.

## See also

- [Sheet](../components/sheet.md), which uses glass at its smaller heights.
- [Known issues](../known-issues.md), for glass motion and performance work in progress.
