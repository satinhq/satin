// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { setupPrelaunch } from '../app/prelaunch.test-helper.ts'
import { defineApp } from '../public/definition.ts'

const state = vi.hoisted(() => ({
  contentStarted: false,
  contentAborted: false,
  finishContent: () => {},
  updateStarted: false,
  finishUpdate: (_result: 'current' | 'reloading') => {},
}))

vi.mock('../app/launch.ts', () => ({
  prepareOfflineBundle: async () => true,
  prepareLaunchContent: (_root: HTMLElement, signal?: AbortSignal) =>
    new Promise<void>(resolve => {
      state.contentStarted = true
      const done = () => resolve()
      state.finishContent = done
      signal?.addEventListener(
        'abort',
        () => {
          state.contentAborted = true
          done()
        },
        { once: true },
      )
    }),
}))

vi.mock('../app/coldLaunchUpdate.ts', () => ({
  consumeJustUpdated: () => false,
  prepareColdLaunchUpdate: () =>
    new Promise<'current' | 'reloading'>(resolve => {
      state.updateStarted = true
      state.finishUpdate = resolve
    }),
}))

vi.mock('../glass/MaterialEffectRoot.tsx', () => ({
  MaterialEffectRoot: ({
    children,
    onLaunchReady,
  }: {
    children: React.ReactNode
    onLaunchReady?: (ready: boolean) => void
  }) => {
    queueMicrotask(() => onLaunchReady?.(true))
    return children
  },
}))

vi.mock('../app/runtime.ts', async original => ({
  ...(await original<typeof import('../app/runtime.ts')>()),
  getBuiltApp: () => app,
}))

const app = defineApp({
  id: 'launch-parallel-update-test',
  name: 'Parallel update',
  icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png' }],
})

afterEach(() => {
  state.contentStarted = false
  state.contentAborted = false
  state.updateStarted = false
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('starts the release cold update check while launch content is still preparing and aborts content on reload', async () => {
  vi.stubEnv('DEV', false)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  setupPrelaunch(true, false)
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  const { SatinRoot } = await import('./SatinRoot.tsx')
  try {
    await act(async () => {
      root.render(
        <SatinRoot>
          <div>App</div>
        </SatinRoot>,
      )
    })
    expect(state.contentStarted).toBe(true)
    expect(state.updateStarted).toBe(true)
    expect(mount.querySelector('[data-satin-root]')?.getAttribute('data-satin-launch')).toBe(
      'preparing',
    )

    await act(async () => {
      state.finishUpdate('reloading')
      await Promise.resolve()
    })
    expect(state.contentAborted).toBe(true)
    expect(mount.querySelector('[data-satin-root]')?.getAttribute('data-satin-launch')).toBe(
      'preparing',
    )
  } finally {
    await act(async () => root.unmount())
  }
})
