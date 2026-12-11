// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { frameworkStyleDeclarations } from '../../test/domStyles.ts'

// A row's fill (press highlight, selection) takes the card's corners only where there is a card.
// A selected first row in an iPad sidebar once kept the card's top-only corners, so its highlight
// had flat bottom corners where native draws a capsule.
beforeEach(() => {
  const style = document.createElement('style')
  style.textContent = frameworkStyleDeclarations().replaceAll('\n', ' ')
  document.head.append(style)
})
afterEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

/** A section of `count` rows in a List of `listStyle`, optionally inside a split sidebar pane. */
function section(listStyle: string, count: number, pane?: 'sidebar') {
  const list = document.createElement('div')
  list.setAttribute('data-satin-list', listStyle)
  const rows = document.createElement('div')
  rows.setAttribute('data-satin-section-rows', 'true')
  list.append(rows)
  const buttons = Array.from({ length: count }, (_, index) => {
    const item = document.createElement('div')
    item.setAttribute('data-satin-section-item', 'true')
    const row = document.createElement('button')
    row.setAttribute('data-satin-row', 'true')
    if (index === 0) row.setAttribute('aria-current', 'page')
    item.append(row)
    rows.append(item)
    return row
  })
  if (pane) {
    const host = document.createElement('div')
    host.setAttribute('data-satin-pane', pane)
    host.append(list)
    document.body.append(host)
  } else document.body.append(list)
  return buttons
}

/** The four corner radii (top-left, top-right, bottom-right, bottom-left), as declared. */
function corners(row: Element) {
  const radius = getComputedStyle(row).borderRadius.trim()
  if (!radius) return ['0', '0', '0', '0']
  // jsdom keeps var() unresolved, so split the shorthand at top-level spaces only.
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of radius) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ' ' && depth === 0) {
      parts.push(current)
      current = ''
    } else current += char
  }
  parts.push(current)
  const [a, b = a, c = a, d = b] = parts
    .filter(Boolean)
    .map(part => (part === '0px' ? '0' : part))
  return [a!, b!, c!, d!]
}

it('gives a split sidebar row the same rounded fill on all four corners at every position', () => {
  const [first, middle, last] = section('sidebar', 3, 'sidebar')
  const [only] = section('sidebar', 1, 'sidebar')
  const shape = corners(middle!)
  expect(shape.every(corner => corner === shape[0] && corner !== '0')).toBe(true)
  for (const row of [first!, last!, only!]) expect(corners(row)).toEqual(shape)
})

it('keeps the card corners on the first and last rows of an inset grouped section', () => {
  const [first, middle, last] = section('insetGrouped', 3)
  const square = corners(middle!)
  const [topLeft, topRight, bottomRight, bottomLeft] = corners(first!)
  expect(topLeft).not.toBe(square[0])
  expect(topRight).not.toBe(square[1])
  expect([bottomRight, bottomLeft]).toEqual(square.slice(2))
  const [lastTopLeft, lastTopRight, lastBottomRight, lastBottomLeft] = corners(last!)
  expect([lastTopLeft, lastTopRight]).toEqual(square.slice(0, 2))
  expect(lastBottomRight).not.toBe(square[2])
  expect(lastBottomLeft).not.toBe(square[3])
})

it.each(['plain', 'grouped'])('draws %s row fills edge to edge with square corners', listStyle => {
  const rows = [...section(listStyle, 3), ...section(listStyle, 1)]
  for (const row of rows)
    expect(corners(row)).toEqual(['0', '0', '0', '0'])
})

/** The items of `section(...)`: the elements a swipe plate and a List selection fill paint on. */
const items = (rows: readonly Element[]) => rows.map(row => row.parentElement!)

it('gives every split sidebar item, and so its swipe plate, the same capsule', () => {
  const [first, middle, last] = items(section('sidebar', 3, 'sidebar'))
  const [only] = items(section('sidebar', 1, 'sidebar'))
  const shape = corners(middle!)
  expect(shape.every(corner => corner === shape[0] && corner !== '0')).toBe(true)
  for (const item of [first!, last!, only!]) expect(corners(item)).toEqual(shape)
})

it('draws a List selection in a split sidebar as the same capsule at every position', () => {
  const rows = [...section('sidebar', 3, 'sidebar'), ...section('sidebar', 1, 'sidebar')]
  const selected = items(rows)
  for (const item of selected) item.setAttribute('data-satin-selected', 'true')
  const shape = corners(selected[1]!)
  expect(shape.every(corner => corner === shape[0] && corner !== '0')).toBe(true)
  for (const item of selected) expect(corners(item)).toEqual(shape)
  for (const row of rows) expect(corners(row)).toEqual(corners(rows[1]!))
})

it('rounds all four corners of the only row of an inset grouped section', () => {
  const [middle] = section('insetGrouped', 3).slice(1)
  const [only] = section('insetGrouped', 1)
  const shape = corners(only!)
  expect(shape.every(corner => corner === shape[0])).toBe(true)
  expect(shape[0]).not.toBe(corners(middle!)[0])
})

/** Rows placed directly in a List, outside any Section. */
function directRows(listStyle: string, count: number) {
  const list = document.createElement('div')
  list.setAttribute('data-satin-list', listStyle)
  const rows = Array.from({ length: count }, (_, index) => {
    const item = document.createElement('div')
    item.setAttribute('data-satin-section-item', 'true')
    item.setAttribute('data-satin-list-direct-row', 'true')
    if (index === 0) item.setAttribute('data-satin-first-row', 'true')
    if (index === count - 1) item.setAttribute('data-satin-last-row', 'true')
    list.append(item)
    return item
  })
  document.body.append(list)
  return rows
}

// Rows outside a Section take a card's corners as logical radii.
it.each(['plain', 'grouped'])('squares %s rows outside a Section', listStyle => {
  for (const row of [...directRows(listStyle, 3), ...directRows(listStyle, 1)]) {
    const style = getComputedStyle(row)
    for (const corner of ['start-start', 'start-end', 'end-start', 'end-end'])
      expect(style.getPropertyValue(`border-${corner}-radius`) || '0').toMatch(/^0(px)?$/)
  }
})
