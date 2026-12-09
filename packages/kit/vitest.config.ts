import { globSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

// DOM fixtures share browser prototypes and queues inside a worker. Restrict
// worker reuse to Node tests without module mocks or process-wide fixtures.
// Reused workers retain evaluated modules between files.
const customEnvironment = /\/\/\s*@vitest-environment\s+(?!node\b)\S+/
const workerMocks =
  /\bvi\.(?:mock|doMock|unmock|doUnmock|resetModules|stubGlobal|stubEnv|useFakeTimers)\s*\(/
const processState = /\b(?:globalThis|global)\b|\bprocess\.(?:env|chdir)\b/
const isolatedFiles = globSync(configDefaults.include, {
  cwd: import.meta.dirname,
  exclude: name => name === 'node_modules' || name === '.git',
})
  .filter(file => {
    const source = readFileSync(resolve(import.meta.dirname, file), 'utf8')
    return customEnvironment.test(source) || workerMocks.test(source) || processState.test(source)
  })
  .map(file => file.replaceAll(sep, '/'))

export default defineConfig({
  plugins: [
    {
      name: 'legacy-glass-diagnostic-regression',
      enforce: 'pre',
      transform(source, id) {
        if (!id.endsWith('/glass/MaterialEffectRoot.tsx')) return
        // Model the boolean literal emitted by old consumer builds. Vitest turns
        // custom import.meta.env defines into strings, which misses the old === true branch.
        return source.replaceAll('import.meta.env.SATIN_DIAGNOSTIC_GLASS_OFF', 'true')
      },
    },
  ],
  test: {
    server: { deps: { inline: [/@satinhq\/glass/] } },
    // Node 25 enables its own Web Storage global, which shadows the DOM test
    // environment's localStorage. Turn it off so tests see the DOM's storage.
    execArgv: ['--no-experimental-webstorage'],
    projects: [
      { extends: true, test: { name: 'isolated', include: isolatedFiles } },
      {
        extends: true,
        test: {
          name: 'shared',
          isolate: false,
          exclude: [...configDefaults.exclude, ...isolatedFiles],
        },
      },
    ],
  },
})
