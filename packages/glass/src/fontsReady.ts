/**
 * Waits for the font faces the page is loading now, and for nothing else.
 *
 * WebKit keeps `document.fonts.ready` pending until the document's load event even when no face
 * is loading (measured on iPhone), so glass preparation and the launch cover would wait on
 * unrelated images. A face starts loading when layout first needs it, so layout is brought up to
 * date before the faces are read, and again after each wait: a face that finishes can reveal text
 * that needs another, and a stylesheet that arrived meanwhile can add one. A face that starts
 * later still (text mounted afterwards) is picked up by the renderer's `loadingdone`
 * invalidation and, at launch, by the first screen's later scans (`loadingFaces`).
 *
 * Limits:
 * - It looks at most four times. A chain of faces longer than that resolves with the rest still
 *   loading.
 * - `loadingdone` damages the source for the next capture. A glass submission already in flight
 *   is not invalidated, so it can publish with the fallback font for one capture (the DOM text
 *   also uses the fallback until the face loads).
 * - Adding a `FontFace` that has already loaded through `document.fonts.add()` fires no
 *   `loadingdone` (CSS Font Loading spec; not checked on iPhone), so glass recaptures only on the
 *   next other change.
 */
export async function waitForLoadingFonts(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): Promise<void> {
  const fonts = doc?.fonts
  if (!fonts) return
  if (typeof fonts[Symbol.iterator] !== 'function') {
    // Without enumerable faces, idle and loading cannot be told apart.
    if (fonts.status !== 'loaded') await fonts.ready
    return
  }
  for (let pass = 0; pass < 4; pass++) {
    const loading = loadingFaces(doc)
    if (!loading.length) return
    await Promise.allSettled(loading.map(face => face.loaded))
  }
}

/** The faces loading once layout is up to date. */
export function loadingFaces(doc: Document): FontFace[] {
  const fonts = doc.fonts
  if (!fonts || typeof fonts[Symbol.iterator] !== 'function') return []
  doc.documentElement?.getBoundingClientRect()
  return [...fonts].filter(face => face.status === 'loading')
}
