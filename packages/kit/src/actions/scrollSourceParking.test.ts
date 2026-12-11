// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { parkScrollSource } from './scrollSourceParking.ts'

/** A row's scroll source that logs its width reads and offset writes. */
function source(log: string[], name: string, width: number) {
  const element = document.createElement('div')
  document.body.append(element)
  Object.defineProperty(element, 'clientWidth', {
    get: () => (log.push(`read ${name}`), width),
  })
  Object.defineProperty(element, 'scrollLeft', {
    get: () => 0,
    set: (value: number) => void log.push(`write ${name} ${value}`),
  })
  return element
}

it('parks every queued source in one pass: all widths read before any offset is written', async () => {
  const log: string[] = []
  const sources = [source(log, 'a', 300), source(log, 'b', 320), source(log, 'c', 0)]
  // As rows' layout effects do, one after another in a commit.
  for (const element of sources) parkScrollSource(element)
  expect(log).toEqual([])
  await Promise.resolve()
  expect(log).toEqual(['read a', 'read b', 'read c', 'write a 600', 'write b 640'])
  for (const element of sources) element.remove()
})

it('skips a source that left the document before the pass', async () => {
  const log: string[] = []
  const gone = source(log, 'gone', 300)
  parkScrollSource(gone)
  gone.remove()
  await Promise.resolve()
  expect(log).toEqual([])
})
