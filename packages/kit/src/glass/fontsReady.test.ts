import { expect, it } from 'vitest'
import { waitForLoadingFonts } from '@satinhq/glass/internal'

it('does not wait for a pending fonts.ready when no face is loading', async () => {
  // WebKit holds document.fonts.ready until the load event even with no face loading.
  const doc = {
    fonts: {
      status: 'loaded',
      ready: new Promise(() => {}),
      [Symbol.iterator]: () => [][Symbol.iterator](),
    },
  } as unknown as Document
  await expect(waitForLoadingFonts(doc)).resolves.toBeUndefined()
})

it('waits for a face that visible text starts loading at layout', async () => {
  let finishFace!: () => void
  const face = {
    status: 'unloaded' as FontFaceLoadStatus,
    loaded: new Promise<void>(resolve => (finishFace = resolve)),
  }
  const doc = {
    fonts: {
      status: 'loaded',
      ready: new Promise(() => {}),
      [Symbol.iterator]: () => [face][Symbol.iterator](),
    },
    // Layout needs the face for visible text, which starts its load.
    documentElement: {
      getBoundingClientRect: () => {
        face.status = 'loading'
      },
    },
  } as unknown as Document
  let settled = false
  const waiting = waitForLoadingFonts(doc).then(() => (settled = true))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(settled).toBe(false)
  face.status = 'loaded'
  finishFace()
  await waiting
  expect(settled).toBe(true)
})

it('brings layout up to date again after each face, so a face it reveals is waited for too', async () => {
  const face = (status: FontFaceLoadStatus) => {
    let finish!: () => void
    const loaded = new Promise<void>(resolve => (finish = resolve))
    const entry = { status, loaded, finish: () => ((entry.status = 'loaded'), finish()) }
    return entry
  }
  const regular = face('loading')
  // Bold text appears only once the regular face has laid out (or a stylesheet arrived meanwhile).
  const bold = face('unloaded')
  let flushes = 0
  const doc = {
    fonts: {
      status: 'loading',
      ready: new Promise(() => {}),
      [Symbol.iterator]: () => [regular, bold][Symbol.iterator](),
    },
    documentElement: {
      getBoundingClientRect: () => {
        flushes++
        if (regular.status === 'loaded' && bold.status === 'unloaded') bold.status = 'loading'
      },
    },
  } as unknown as Document
  let settled = false
  const waiting = waitForLoadingFonts(doc).then(() => (settled = true))
  regular.finish()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(flushes).toBe(2)
  expect(settled).toBe(false)
  bold.finish()
  await waiting
  expect(flushes).toBe(3)
})
