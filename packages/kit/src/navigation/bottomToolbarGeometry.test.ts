import { expect, it } from 'vitest'
import { bottomToolbarGeometry, compactPhoneChrome } from './bottomToolbarGeometry.ts'
import { createLayoutClassState } from '../layout/layoutClass.ts'

it('keeps portrait phone buttons above the screen curve when fitted WebKit reports no safe bottom', () => {
  const fitted = bottomToolbarGeometry(true, false, 0)
  const covered = bottomToolbarGeometry(true, false, 34)
  expect(fitted).toEqual(covered)
  expect(fitted).toEqual({ height: 48, gap: 28, inlineInset: 28, contentInset: 86 })
})

// Portrait point sizes of the iPhones Satin runs on, SE through 17 Pro Max.
const IPHONES = [
  [375, 667],
  [375, 812],
  [390, 844],
  [393, 852],
  [402, 874],
  [414, 896],
  [420, 912],
  [428, 926],
  [430, 932],
  [440, 956],
] as const
const chrome = (width: number, height: number) =>
  compactPhoneChrome(
    true,
    { width, height },
    createLayoutClassState({ width, height }).layoutClass.vertical,
  )

it('keeps compact bars on every iPhone in landscape and regular bars in portrait', () => {
  for (const [width, height] of IPHONES) {
    expect(chrome(height, width)).toBe(true)
    expect(chrome(width, height)).toBe(false)
  }
})

it('gives the unfolded iPhone Duo regular bars in landscape, and the folded one compact bars', () => {
  // Unfolded landscape is 951 x 669 pt; folded, the outer display is 466 x 657 pt.
  expect(chrome(951, 669)).toBe(false)
  expect(chrome(669, 951)).toBe(false)
  expect(chrome(657, 466)).toBe(true)
  expect(chrome(466, 657)).toBe(false)
  const unfolded = bottomToolbarGeometry(true, chrome(951, 669), 21)
  expect(unfolded.height).toBe(bottomToolbarGeometry(true, false, 34).height)
})

it('never makes iPad chrome compact', () => {
  for (const [width, height] of [
    [1024, 768],
    [1366, 1024],
    [600, 400],
  ] as const)
    expect(
      compactPhoneChrome(
        false,
        { width, height },
        createLayoutClassState({ width, height }).layoutClass.vertical,
      ),
    ).toBe(false)
})
