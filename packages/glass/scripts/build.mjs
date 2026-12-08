import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir, rm, copyFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('..', import.meta.url))
await rm(new URL('../dist', import.meta.url), { recursive: true, force: true })
const result = spawnSync('tsc', ['-p', 'tsconfig.build.json', '--pretty', 'false'], {
  cwd: root,
  stdio: 'inherit',
})
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)
async function rewrite(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    if (entry.isDirectory()) await rewrite(url)
    else if (entry.name.endsWith('.d.ts') || entry.name.endsWith('.js')) {
      const source = await readFile(url, 'utf8')
      const rewritten = source.replace(/(['"])(\.\.?\/[^'"]+)\.tsx?\1/g, '$1$2.js$1')
      await writeFile(url, entry.name.endsWith('.js')
        ? rewritten.replace(/(from\s+['"][^'"]+\.json['"])(?!\s+with\s*\{)/g, '$1 with { type: "json" }')
        : rewritten)
    }
  }
}
await rewrite(new URL('../dist/', import.meta.url))
// Report the packed version without importing the package manifest in the browser.
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const identityPath = new URL('../dist/packageIdentity.js', import.meta.url)
const identity = await readFile(identityPath, 'utf8')
const sourceVersion = "const version = 'source';"
assert.ok(identity.includes(sourceVersion), 'Glass identity version marker missing from build')
await writeFile(
  identityPath,
  identity.replace(sourceVersion, `const version = ${JSON.stringify(version)};`),
)
await copyFile(
  new URL('../src/styles.css', import.meta.url),
  new URL('../dist/styles.css', import.meta.url),
)

// Keep runtime assets beside their importing modules, independently of tsc's JSON behavior.
async function copyAssets(source, destination) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const input = new URL(entry.name + (entry.isDirectory() ? '/' : ''), source)
    const output = new URL(entry.name + (entry.isDirectory() ? '/' : ''), destination)
    if (entry.isDirectory()) {
      await mkdir(output, { recursive: true })
      await copyAssets(input, output)
    } else if (!/\.[cm]?tsx?$/.test(entry.name)) {
      await copyFile(input, output)
    }
  }
}
await copyAssets(new URL('../src/', import.meta.url), new URL('../dist/', import.meta.url))
