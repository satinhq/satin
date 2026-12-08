// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
  contextMenuReturnSeed,
  contextMenuSeed,
  menuTriggerReturnGeometry,
  readMenuViewportBounds,
} from './menuTriggerGeometry.ts'

const tile = { x: 200, y: 600, width: 160, height: 200 }

it('collapses a dismissed context menu onto the side of its source that faces it', () => {
  // A menu below its source (a List row) keeps the measured seed below the source.
  expect(contextMenuReturnSeed(tile, { y: 820, height: 180 })).toEqual(contextMenuSeed(tile))
  // A menu above its source (a grid tile near the bottom of the screen) collapses onto the
  // source's top edge instead of crossing the preview.
  const above = contextMenuReturnSeed(tile, { y: 380, height: 180 })
  expect(above).toEqual({ ...contextMenuSeed(tile), y: tile.y - 2 - 25 })
  // Without a measured panel it keeps the seed below.
  expect(contextMenuReturnSeed(tile)).toEqual(contextMenuSeed(tile))
})

it('preserves menu return-morph geometry when Duo WebKit reports visualViewport.height === 0', () => {
  vi.stubGlobal('innerWidth', 382)
  vi.stubGlobal('innerHeight', 678)
  const anchor = document.createElement('span')
  const button = document.createElement('button')
  anchor.append(button)
  document.body.append(anchor)
  button.getBoundingClientRect = () => new DOMRect(318, 0, 44, 44)
  try {
    // Raw zero-height visualViewport reproduces the Duo post-fold bug (returns undefined -> fade).
    expect(menuTriggerReturnGeometry(anchor, { x: 0, y: 0, width: 382, height: 0 })).toBeUndefined()
    // readMenuViewportBounds falls back to positive document/window height, preserving the return morph.
    const bounds = readMenuViewportBounds({
      offsetLeft: 0,
      offsetTop: 0,
      width: 382,
      height: 0,
    })
    expect(bounds).toEqual({ x: 0, y: 0, width: 382, height: 678 })
    const geom = menuTriggerReturnGeometry(anchor, bounds)
    expect(geom).toBeDefined()
    expect(geom!.height).toBe(44)
  } finally {
    anchor.remove()
    vi.unstubAllGlobals()
  }
})
