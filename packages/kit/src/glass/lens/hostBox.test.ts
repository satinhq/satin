// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { measureMirrorLayout } from './Scene.tsx'

// The measurer flags the nodes it emits for the scroll host's own box (`hostBox`): a tiled
// capture leaves them out of its tiles or follows the scroll (productionPlanes.ts,
// scrollportBackground). Rows that look like the host must never be flagged.

afterEach(() => document.body.replaceChildren())

it('flags only the nodes of the scroll host itself, not rows that look like it', () => {
  const host = document.createElement('div')
  host.className = 'list'
  host.style.overflowY = 'auto'
  host.style.backgroundColor = 'rgb(255, 255, 255)'
  host.style.backgroundImage = 'linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255))'
  document.body.append(host)
  host.getBoundingClientRect = () => new DOMRect(0, 0, 390, 800)
  Object.defineProperty(host, 'scrollHeight', { value: 10 * 80 })
  for (let index = 0; index < 10; index++) {
    // A row styled like the host (same class, same paint).
    const row = document.createElement('div')
    row.className = 'list'
    row.style.backgroundColor = 'rgb(255, 255, 255)'
    row.style.backgroundImage = 'linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255))'
    row.getBoundingClientRect = () => new DOMRect(0, index * 80 - host.scrollTop, 390, 78)
    host.append(row)
  }
  const layout = measureMirrorLayout(host, 'root', true, 'viewport', { top: 0, bottom: 800 })!
  const flagged = layout.nodes.filter(node => node.hostBox)
  const rows = layout.nodes.filter(node => !node.hostBox)
  expect(flagged.length).toBeGreaterThan(0)
  // The host's box is the scrollport: 390 x 800 at the top.
  for (const node of flagged) expect([node.y, node.height]).toEqual([0, 800])
  expect(rows.length).toBeGreaterThanOrEqual(10)
  expect(new Set(rows.map(node => node.height))).toEqual(new Set([78]))
})
