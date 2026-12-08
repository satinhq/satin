import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'

test('a second evaluated package fails before splitting material or policy identity', async () => {
  await import('../dist/packageIdentity.js')
  await assert.rejects(
    import('../dist/packageIdentity.js?second-copy'),
    /Duplicate @satinhq\/glass/,
  )
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const source = await readFile(new URL('../dist/packageIdentity.js', import.meta.url), 'utf8')
  const versionDeclaration = `const version = ${JSON.stringify(version)};`
  assert.ok(source.includes(versionDeclaration))
  const otherVersion = source.replace(versionDeclaration, "const version = '0.0.0-duplicate';")
  await assert.rejects(
    import('data:text/javascript,' + encodeURIComponent(otherVersion)),
    error =>
      error.message.includes(`Duplicate @satinhq/glass: ${version} at `) &&
      error.message.includes('0.0.0-duplicate at '),
  )
})

test('the published graph includes every relative import and native JSON attributes', async () => {
  let imports = 0
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
      if (entry.isDirectory()) await visit(url)
      else if (entry.name.endsWith('.js')) {
        const source = await readFile(url, 'utf8')
        for (const match of source.matchAll(/(?:from\s*|import\s*|new URL\()(['"])(\.[^'"]+)\1/g)) {
          await readFile(new URL(match[2], url))
          imports++
          if (match[2].endsWith('.json')) {
            assert.match(source.slice(match.index + match[0].length), /^ with \{ type: "json" \}/)
          }
        }
      }
    }
  }
  await visit(new URL('../dist/', import.meta.url))
  assert.ok(imports > 100)
})

test('root import and first render do not access browser globals; nested providers fail', async () => {
  const { createElement } = await import('react')
  const { renderToString } = await import('../../kit/node_modules/react-dom/server.node.js')
  for (const name of ['window', 'document']) Object.defineProperty(globalThis, name, {
    configurable: true, get() { throw new Error('Unexpected browser access: ' + name) },
  })
  try {
    const { GlassProvider, GlassEffect } = await import('../dist/index.js')
    const html = renderToString(createElement(GlassProvider, null, createElement(GlassEffect, null, 'SSR content')))
    assert.ok(html.includes('SSR content'))
    assert.throws(() => renderToString(createElement(GlassProvider, null,
      createElement(GlassProvider, null, 'nested'))), /Nested GlassProvider/)
  } finally {
    delete globalThis.window
    delete globalThis.document
  }
})
