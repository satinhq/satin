import { glassFailureCode } from './webgpu/errorCode.ts'
import { ProductionGlassRuntime } from './webgpu/production.ts'
import type { FallbackGlassRuntime } from './fallback/runtime.ts'
import type { RuntimeOptions } from './renderSpecs.ts'
import {
  completeGlassFallbackRecovery,
  reportGlassError,
  glassFallbackRequired,
  subscribeGlassFallback,
  watchGlassTransportRecovery,
} from './errors.ts'
import { GLASS_READINESS_BUDGET_MS, VisibleDeadline } from './visibleDeadline.ts'
import { recordGraphicsEvent } from '../graphicsProbe.ts'
import { deferGlassAppearance } from '../app/appearance.ts'

type Runtime = ProductionGlassRuntime | FallbackGlassRuntime
let ownerSequence = 0
/** The owner whose renderer `<html data-satin-glass-renderer>` reports. */
let announcer: string | undefined

/** One live material owner. Replacement preparation never owns visible material or input. */
export class GlassMaterialRuntime {
  private active!: Runtime
  private activeOptions!: RuntimeOptions
  private fallback = false
  private disposed = false
  private demoting = false
  private fallbackReady?: Promise<void>
  private generation = 0
  private revision = 0
  private token = String(++ownerSequence)
  private unsubscribe = () => {}
  private stopRecovery = () => {}
  private cancelRecovery = () => {}
  private options: RuntimeOptions
  private constructor(options: RuntimeOptions) {
    this.options = {
      ...options,
      onMaterialReplacement: async error => {
        if (this.disposed || !glassFallbackRequired()) throw error
        await this.installFallback()
        if (this.disposed || !this.fallback) throw error
      },
    }
  }
  static async create(options: RuntimeOptions, backend: 'fallback' | 'webgpu') {
    const owner = new GlassMaterialRuntime(options)
    await owner.start(backend)
    return new Proxy({} as Runtime, {
      get: (_target, key) => {
        if (key === 'dispose' || key === 'detach') return () => owner.dispose()
        const value = Reflect.get(owner.active, key)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => owner.invoke(key, args)
      },
    })
  }
  private async start(backend: 'fallback' | 'webgpu') {
    this.activeOptions = this.options
    if (backend === 'fallback') await this.installFallback()
    else {
      try {
        this.active = await ProductionGlassRuntime.create(this.options)
        this.announce()
      } catch (error) {
        if (!glassFallbackRequired())
          reportGlassError(
            glassFailureCode('production glass startup', error),
            error,
            'production glass startup',
          )
        if (!glassFallbackRequired()) throw error
        await this.installFallback()
      }
    }
    this.unsubscribe = subscribeGlassFallback(() => {
      if (glassFallbackRequired() && !this.fallback && !this.demoting) void this.installFallback()
    })
    if (glassFallbackRequired() && !this.fallback) await this.installFallback()
  }
  /** `<html data-satin-glass-renderer>`: the renderer this owner runs now, never the request. */
  private announce() {
    announcer = this.token
    document.documentElement.dataset.satinGlassRenderer = this.fallback
      ? (this.active as FallbackGlassRuntime).renderer
      : 'webgpu'
    deferGlassAppearance(this.token, !this.fallback)
  }
  private mask() {
    document.documentElement.dataset.satinMaterialRecovery = this.token
  }
  private unmask() {
    if (document.documentElement.dataset.satinMaterialRecovery === this.token)
      delete document.documentElement.dataset.satinMaterialRecovery
    if (document.documentElement.dataset.satinMaterialRecoveryShow === this.token)
      delete document.documentElement.dataset.satinMaterialRecoveryShow
  }
  private installFallback(): Promise<void> {
    if (this.fallback) return Promise.resolve()
    if (!this.fallbackReady)
      this.fallbackReady = this.replaceWithFallback().finally(() => {
        this.fallbackReady = undefined
      })
    return this.fallbackReady
  }
  private async replaceWithFallback() {
    this.demoting = true
    this.generation++
    this.stopRecovery()
    const previous = this.active
    const previousOptions = this.activeOptions
    const options = this.options
    const { FallbackGlassRuntime } = await import('./fallback/runtime.ts')
    if (this.disposed) return
    // Keep retained GPU pixels until CSS can be attached in this same update.
    previous?.dispose(previousOptions)
    this.mask()
    const material = await FallbackGlassRuntime.create(options)
    if (this.disposed) {
      material.dispose()
      return
    }
    this.active = material
    this.activeOptions = options
    this.fallback = true
    this.demoting = false
    this.announce()
    if (glassFallbackRequired())
      this.stopRecovery = watchGlassTransportRecovery(() => this.recover())
  }
  private async recover() {
    if (this.disposed || !this.fallback) return false
    const generation = ++this.generation
    const revision = this.revision
    const current = () =>
      !this.disposed &&
      this.fallback &&
      this.generation === generation &&
      this.revision === revision &&
      this.options.elements.contentHost.isConnected &&
      document.visibilityState === 'visible'
    let candidate: ProductionGlassRuntime | undefined
    let promoted = false
    // A candidate that fails or is disposed after its first frame cannot be promoted, even
    // though `presented` has already settled. It ends any cross-fade at once.
    let abandoned = false
    let abandon = () => {}
    const fail = (error: unknown) => {
      abandoned = true
      abandon()
      reject(error)
    }
    let accept!: () => void
    let reject!: (error: unknown) => void
    const presented = new Promise<void>((resolve, fail) => {
      accept = resolve
      reject = fail
    })
    // Attach the rejection handler before creation can synchronously report an error.
    const deadline = new VisibleDeadline(GLASS_READINESS_BUDGET_MS, () =>
      reject(Error('Glass recovery presentation timed out')),
    )
    const options: RuntimeOptions = {
      ...this.options,
      recovery: true,
      onPresented: ready => {
        if (promoted) this.options.onPresented?.(ready)
        else if (ready) accept()
      },
      onSourceReady: source => {
        if (promoted) this.options.onSourceReady?.(source)
      },
      onPresentationError: (error, rebuilding) => {
        if (promoted) this.options.onPresentationError?.(error, rebuilding)
        else if (!rebuilding) fail(error)
      },
      onTabActivated: index => (promoted ? this.options.onTabActivated?.(index) : undefined),
      onTabSelected: index => {
        if (promoted) this.options.onTabSelected?.(index)
      },
    }
    recordGraphicsEvent('glass-recovery', {
      phase: 'attempt',
      host: this.options.elements.contentHost.dataset.satinScreen,
    })
    this.cancelRecovery = () => fail(Error('Glass recovery owner disposed'))
    deadline.start()
    const creation = ProductionGlassRuntime.create(options).then(runtime => {
      candidate = runtime
      if (!current()) runtime.dispose(options)
      return runtime
    })
    try {
      // create() resolving, adapter acquisition, and CSS presentation cannot satisfy this receipt.
      await Promise.all([creation, presented])
      if (!current()) return false
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      if (!current() || !candidate || abandoned) return false
      // Give the submitted GPU layers one rendering opportunity while CSS is
      // still mounted. The following update retires CSS without an uncovered frame.
      // The two cross-fade meanwhile (styles.css): the CSS retires once it has faded out.
      document.documentElement.dataset.satinMaterialRecoveryShow = this.token
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const fade = recoveryFadeMs()
      if (fade > 0 && current() && !abandoned) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, fade)
          abandon = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        if (!abandoned) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      }
      if (!current() || !candidate || abandoned) {
        if (document.documentElement.dataset.satinMaterialRecoveryShow === this.token)
          delete document.documentElement.dataset.satinMaterialRecoveryShow
        return false
      }
      const material = this.active
      this.active = candidate
      this.activeOptions = options
      promoted = true
      this.fallback = false
      this.announce()
      this.stopRecovery()
      // The prior update submitted this host's GPU frame. Expose it and retire CSS
      // synchronously in this rendering update; React never replaces this owner.
      material.dispose()
      candidate.activateRecovery()
      this.unmask()
      completeGlassFallbackRecovery()
      recordGraphicsEvent('glass-recovery', {
        phase: 'presented',
        host: options.elements.contentHost.dataset.satinScreen,
      })
      return true
    } catch {
      recordGraphicsEvent('glass-recovery', { phase: 'failed' })
      return false
    } finally {
      deadline.cancel()
      if (!promoted) {
        this.generation++
        candidate?.dispose(options)
      }
    }
  }
  private invoke(key: PropertyKey, args: unknown[]) {
    const prior = this.options
    if (key === 'updateGeometry')
      this.options = { ...prior, geometry: { ...prior.geometry, ...(args[0] as object) } }
    else if (key === 'setTabSelection')
      this.options = {
        ...prior,
        geometry: { ...prior.geometry, tabBarSelectedIndex: args[0] as number | undefined },
      }
    else if (key === 'commitAppearance' || key === 'setAppearance')
      this.options = { ...prior, appearance: args[0] as RuntimeOptions['appearance'] }
    else if (key === 'retargetContent' || key === 'setContentHost')
      this.options = {
        ...prior,
        elements: {
          ...prior.elements,
          scroller: args[0] as HTMLDivElement,
          contentHost: (args[1] ?? args[0]) as HTMLDivElement,
        },
      }
    if (
      this.options !== prior &&
      (JSON.stringify(prior.geometry) !== JSON.stringify(this.options.geometry) ||
        prior.appearance !== this.options.appearance ||
        prior.elements.contentHost !== this.options.elements.contentHost ||
        prior.elements.scroller !== this.options.elements.scroller)
    )
      this.revision++
    if (['tabPointerDown', 'selectTabAnimated', 'setScroll'].includes(String(key))) this.revision++
    return Reflect.get(this.active, key).apply(this.active, args)
  }
  private dispose() {
    this.disposed = true
    this.generation++
    this.unsubscribe()
    this.stopRecovery()
    this.cancelRecovery()
    this.active?.dispose(this.activeOptions)
    this.unmask()
    if (announcer === this.token) delete document.documentElement.dataset.satinGlassRenderer
    deferGlassAppearance(this.token, false)
  }
}

/** How long the material glass and the fallback material cross-fade, in ms (0 under Reduce
 * Motion). */
export const MATERIAL_RECOVERY_FADE_MS = 200
function recoveryFadeMs() {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? 0
    : MATERIAL_RECOVERY_FADE_MS
}
