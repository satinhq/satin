# Satin Glass limitations

## Scrolling behind stationary glass

In Safari, the refracted image inside stationary glass can trail the scrolling
page by about one frame. The difference is easiest to see on stripes, text and
other sharp edges. At 60 Hz, one frame is about 16.7 ms: a page moving 15 pixels
per frame can be about 15 pixels ahead of the image inside the glass.

A desktop Safari 27 measurement used independent window capture at 60 Hz and a
known image behind a fixed glass element. At wheel deltas of 3, 8, 15 and 30 CSS
pixels, the measured lag ranged from zero to approximately that delta. The
renderer submitted each observed scroll update without waiting for another
animation frame. Browser-owned smooth scrolling also showed up to one frame of
lag in the measured runs. This is a known v1 limitation, not a guarantee that
all pages or machines stay within one frame under load. Chromium 151 also showed occasional one-frame wheel lag,
with a median of zero at each measured delta.

Satin Glass uses the scroll offset the browser exposes. It does not predict
future scrolling or move the sampled image ahead of that offset. Browser CSS
material remains an author-selectable alternative through `GlassProvider`
with `mode="css"`; it blurs and tints the background without GPU refraction.

These measurements concern ordinary desktop pages. They do not establish
installed mobile-app fidelity or performance.

## Paint admission and provider lifetime

Only recorded paint is admitted to GPU rendering. Admission includes the held
capture window, so unsupported artwork below the viewport can select CSS before
it scrolls into view. Other glass rejects only when its painted box can intersect
a lens's optical support within that window. Cards scrolling together keep their
relative separation; fixed-versus-scrolling glass requires a sweep. The whole provider shares that decision.
Horizontal scrollers and rounded scrolling clips use CSS in v1. So do source
outlines, list markers, floats, nonstandard background attachment or clipping,
content visibility, and unsupported positioned paint order. Italic text and
four-corner rounded backgrounds are recorded. A sole absolute inset-zero photo in
an in-flow positioned box is supported; ambiguous sibling ordering is not.

The document canvas must have a recorded opaque solid background. Gradients on
html/body are explicitly unsupported; put supported gradients on ordinary elements. Ancestor
paint that the capture does not record is rejected. A restricted scope must
contain the entire sampled area; pixels outside it are never supplied with an
invented colour. Cross-origin images without readable pixels select CSS with an
unsupported-paint reason, including in strict mode. This expected origin limit
is distinct from a renderer failure.

A jump beyond the captured window temporarily selects pending CSS while a new
capture is prepared, then returns to GPU. This is expected motion in strict
mode too. Ordinary supported scrolling within the window retains GPU material.
Unmount stops new work, drains queued rendering, releases images and textures,
unconfigures canvases, and destroys the provider's GPU device.

The provider belongs to its first effect's document. Effects in different
documents need different providers. React 19 object and callback refs are
preserved, including callback cleanup. A nested provider throws in development.
In production it passes its children through to the existing provider and
ignores its own options, so it cannot allocate a second renderer or change the
outer provider's policy. Unbundled browsers without a development environment
marker use this production behaviour.

Pending images schedule fresh capture when loading and decoding finish, including
images inserted after document load. Capture coverage includes visible presenters'
full extent plus optical reach. Presenters larger than the bounded capture use CSS
with a reason instead of sampling uncovered pixels. Teardown stops producers and
waits for submitted GPU work before releasing textures, contexts and the device.
