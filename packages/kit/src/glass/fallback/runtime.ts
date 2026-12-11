import { waitForLoadingFonts } from '@satinhq/glass/internal'
import { PadSearchBarMotion } from '../../search/padSearchBarMotion.ts'
import { getGlassErrors } from '../errors.ts'
import {
  createRenderSpecs,
  type RuntimeOptions,
  type RuntimeGeometry,
  type SurfaceRenderSpec,
  type LensMode,
} from '../renderSpecs.ts'
import { TabMotion, TAB_INTERACTIVE_MOTION } from '../lens/tabMotion.ts'
import type { MinimizeDirection } from '../lens/tabMinimizeMotion.ts'
import { TabBarMinimization, type TabBarMinimizeBehavior } from '../../tabs/tabMinimization.ts'
import { setProgrammaticScrollTop, observeNativeScroll } from '../../scroll/nativeScroll.ts'
import type { RestorePath } from '../lens/tabRestoreMotion.ts'
import type { ScreenId } from '../lens/Scene.tsx'
import { tabHeldGeometry } from '../webgpu/interactionProfiles.ts'
import { WorkerMinimize } from '../webgpu/minimize.ts'
import { FallbackMaterial } from './material.ts'
import { FallbackRegions } from './regions.ts'
import { requestedCssMaterial } from './selection.ts'
import { FallbackCanvasOwnership } from './canvasOwnership.ts'

/** Material replacement only: semantic controls and measured motion keep their existing owners. */
export class FallbackGlassRuntime {
  private canvases = new FallbackCanvasOwnership()
  private regions: FallbackRegions
  private dock: FallbackMaterial
  private thumb: FallbackMaterial
  private padSearch?: PadSearchBarMotion
  private minimize = new TabBarMinimization()
  private minimizeDom: WorkerMinimize
  private tab = new TabMotion(TAB_INTERACTIVE_MOTION)
  private unsubscribeAppearance?: () => void
  private tabFrame = 0
  private tabPressed = false
  private unsubscribeNativeScroll?: () => void
  private disposed = false
  private options: RuntimeOptions
  /** What this runtime draws: the CSS blur material, or the measuring-only flat one. */
  readonly renderer: 'fallback' | 'flat' = requestedCssMaterial() === 'flat' ? 'flat' : 'fallback'
  private constructor(options: RuntimeOptions) {
    this.options = options
    Object.assign(globalThis, {
      __SATIN_GLASS_RENDERER__: { backend: 'fallback', errors: getGlassErrors },
    })
    const band = options.elements.band
    const shell = band.canvas.closest('[data-satin-liquid]')
    this.canvases.update([
      band.canvas,
      band.rimCanvas,
      ...(shell?.querySelectorAll<HTMLCanvasElement>(
        'canvas[data-satin-webgpu],canvas[data-satin-glass-lift]',
      ) ?? []),
    ])
    const sampled = this.renderer === 'fallback'
    this.regions = new FallbackRegions(options.regions, options.appearance, sampled)
    this.dock = new FallbackMaterial(options.elements.chrome.dock, { sampled })
    this.thumb = new FallbackMaterial(options.elements.chrome.dock, { sampled })
    this.dock.element.style.zIndex = '-2'
    this.thumb.element.style.zIndex = '-1'
    this.minimizeDom = new WorkerMinimize(
      options,
      path => this.restoreMinimizingTabBar(path),
      {
        begin: x => this.tabPointerDown(x, this.options.geometry.tabBarSelectedIndex ?? 0),
        move: x => this.tabPointerMove(x),
        end: cancelled => this.tabPointerUp(cancelled),
      },
      track => this.playMinimizeTrack(track),
    )
    this.bindScroll()
    this.unsubscribeAppearance = options.subscribeAppearance?.(() =>
      this.commitAppearance(options.currentAppearance?.() ?? options.appearance),
    )
    this.updateGeometry({})
  }
  static async create(options: RuntimeOptions) {
    const runtime = new FallbackGlassRuntime(options)
    await waitForLoadingFonts()
    // Let committed CSS material reach a rendering opportunity before releasing the launch cover.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    if (!runtime.disposed) {
      options.onSourceReady?.(options.elements.contentHost)
      options.onPresented?.(true)
    }
    return runtime
  }
  private bindScroll() {
    const host = this.options.elements.scroller
    this.minimize.bind(host)
    this.unsubscribeNativeScroll = observeNativeScroll(host, snapshot => {
      const direction = this.minimize.observe(host, snapshot, this.options.geometry.tabBarPlacement)
      if (direction) this.minimizeTrack(direction)
    })
  }
  private unbindScroll() {
    this.unsubscribeNativeScroll?.()
    this.unsubscribeNativeScroll = undefined
    this.minimize.unbind()
  }
  private dockSpec() {
    const spec = createRenderSpecs(this.options.geometry, this.options.appearance).find(
      spec => spec.id === 'dock',
    )!
    // Chrome's DOM host already owns the viewport placement.
    return { ...spec, opacity: 1, frameX: 0, frameY: 0 }
  }
  private minimizeTrack(direction: MinimizeDirection, path: RestorePath = 'tap') {
    const track = this.minimizeDom.start(direction, this.dockSpec(), path)
    this.playMinimizeTrack(track)
  }
  private playMinimizeTrack(track: { specs: SurfaceRenderSpec[]; duration: number; at: number }) {
    void this.dock.play(track.specs, track.duration, track.at, this.options.appearance)
    void this.thumb.play(
      track.specs.map(spec => this.thumbSpec(spec)),
      track.duration,
      track.at,
      this.options.appearance,
    )
  }
  restoreMinimizingTabBar(path: RestorePath = 'tap') {
    if (!this.minimize.restore()) return false
    this.minimizeTrack('restore', path)
    return true
  }
  setTabBarMinimizeBehavior(behavior: TabBarMinimizeBehavior | undefined) {
    const direction = this.minimize.setBehavior(behavior)
    if (direction) this.minimizeTrack(direction)
  }
  private thumbSpec(spec: SurfaceRenderSpec): SurfaceRenderSpec {
    const capsule = spec.tabSelection?.capsule ?? spec.shape.first
    return {
      ...spec,
      opacity: spec.tabSelection?.materialMix ?? 0,
      shape: { ...spec.shape, first: capsule, members: undefined, second: undefined },
      variant: 'clear',
      tint: [1, 1, 1, this.options.appearance === 'dark' ? 0.12 : 0.32],
    }
  }
  private paintTabs() {
    const spec = this.minimizeDom.current(this.dockSpec())
    this.dock.element.hidden = this.options.geometry.tabBarSelectedIndex === undefined
    this.thumb.element.hidden = this.dock.element.hidden
    this.dock.paint(spec, this.options.appearance)
    const selection =
      !this.minimizeDom.inkTransformed && spec.tabSelection
        ? { ...spec, tabSelection: { ...spec.tabSelection, capsule: this.tab.capsule() } }
        : spec
    this.thumb.paint(this.thumbSpec(selection), this.options.appearance)
  }
  updateGeometry(next: Partial<RuntimeGeometry>) {
    const previousOpacity = this.options.geometry.tabBarOpacity
    const previousPlacement = this.options.geometry.tabBarPlacement
    this.options = { ...this.options, geometry: { ...this.options.geometry, ...next } }
    const geometry = this.options.geometry
    if (
      previousPlacement === 'top' &&
      geometry.tabBarOpacity !== undefined &&
      previousOpacity !== geometry.tabBarOpacity
    ) {
      ;(this.padSearch ??= new PadSearchBarMotion()).start(
        this.options.elements.chrome.dock,
        1 - geometry.tabBarOpacity,
        this.dockSpec(),
      )
    }
    this.tab.configure(
      geometry.tabBarCentres,
      geometry.tabBarPillWidth,
      geometry.tabBarPillHeight,
      geometry.dockWidth,
      {
        selected: geometry.tabBarSelectedIndex ?? 0,
        centerY: geometry.tabBarPillCenterY,
        parameters: TAB_INTERACTIVE_MOTION,
        heldGeometry: tabHeldGeometry(
          geometry.tabBarPillWidth,
          geometry.tabBarPillHeight,
          geometry.dockWidth,
          geometry.tabBarPlacement,
          geometry.tabBarPhone,
        ),
        widths: geometry.tabBarPillWidths,
      },
    )
    this.minimizeDom.update(this.options)
    if (previousPlacement !== geometry.tabBarPlacement) {
      const direction = this.minimize.setPlacement(geometry.tabBarPlacement ?? 'bottom')
      if (direction) this.minimizeTrack(direction)
    }
    if (!this.minimizeDom.active) this.paintTabs()
  }
  setTabSelection(index: number | undefined) {
    this.updateGeometry({ tabBarSelectedIndex: index })
  }
  private sampleTab(now = performance.now()) {
    this.tab.sample(now, matchMedia('(prefers-reduced-motion: reduce)').matches)
  }
  private scheduleTab() {
    if (this.tabFrame || this.disposed) return
    this.tabFrame = requestAnimationFrame(now => {
      this.tabFrame = 0
      this.sampleTab(now)
      // Sample only the live model. Precomputing a track would advance its position and
      // velocity into the future before the next pointer event could interrupt it.
      if (!this.minimizeDom.inkTransformed) {
        const base = this.dockSpec()
        this.thumb.paint(
          this.thumbSpec({
            ...base,
            tabSelection: { ...base.tabSelection!, capsule: this.tab.capsule() },
          }),
          this.options.appearance,
        )
      }
      if (this.tab.needsFrame) this.scheduleTab()
    })
  }
  private commitTab(index: number) {
    const changed = this.options.geometry.tabBarSelectedIndex !== index
    this.options = {
      ...this.options,
      geometry: { ...this.options.geometry, tabBarSelectedIndex: index },
    }
    this.options.onTabActivated?.(index)
    if (changed) this.options.onTabSelected?.(index)
  }
  selectTabAnimated(index: number) {
    // A disabled tab is never selected (TabView refuses it), so the lens does not travel there.
    const button = this.options.elements?.chrome?.dock?.querySelector?.<HTMLButtonElement>(
      `[data-tab-index="${index}"]`,
    )
    if (button?.disabled) return
    this.sampleTab()
    this.tab.select(index, performance.now())
    this.commitTab(index)
    this.scheduleTab()
  }
  tabPointerDown(x: number, index: number, y?: number) {
    if (this.tabPressed) return false
    this.sampleTab()
    this.tabPressed = this.tab.down(x, index, performance.now(), y)
    this.scheduleTab()
    return this.tabPressed
  }
  tabPointerMove(x: number, y?: number) {
    if (!this.tabPressed) return
    this.sampleTab()
    this.tab.move(x, y)
    this.scheduleTab()
  }
  tabPointerUp(cancelled = false) {
    if (!this.tabPressed) return
    this.sampleTab()
    this.tabPressed = false
    const committed = this.options.geometry.tabBarSelectedIndex ?? 0
    // A release that would land on a disabled tab is a cancelled one, as on the production
    // renderer: the lens returns to the selected tab and nothing is committed.
    const target = cancelled ? committed : this.tab.releaseTarget()
    const disabled =
      target !== undefined &&
      Boolean(
        this.options.elements?.chrome?.dock?.querySelector?.<HTMLButtonElement>(
          `[data-tab-index="${target}"]`,
        )?.disabled,
      )
    const selected = this.tab.up(performance.now(), cancelled || disabled, committed)
    if (!cancelled && !disabled && selected !== undefined) this.commitTab(selected)
    this.scheduleTab()
  }
  retargetContent(scroller: HTMLDivElement, contentHost: HTMLDivElement) {
    if (
      scroller === this.options.elements.scroller &&
      contentHost === this.options.elements.contentHost
    )
      return
    this.unbindScroll()
    this.options = {
      ...this.options,
      elements: { ...this.options.elements, scroller, contentHost },
    }
    this.bindScroll()
    this.options.onSourceReady?.(contentHost)
  }
  setContentHost(host: HTMLDivElement) {
    this.retargetContent(host, host)
  }
  setAppearance(appearance: 'light' | 'dark') {
    this.options = { ...this.options, appearance }
    this.regions.setAppearance(appearance)
    this.paintTabs()
  }
  commitAppearance(appearance: 'light' | 'dark') {
    this.setAppearance(appearance)
  }
  setScroll(offset: number) {
    setProgrammaticScrollTop(this.options.elements.scroller, offset)
  }
  setScreen(_screen: ScreenId) {}
  setGlassEnabled(enabled: boolean) {
    if (!enabled) throw Error('Fallback glass cannot be disabled')
  }
  setLensMode(_mode: LensMode) {}
  setDragProgress(_progress: number) {
    throw Error('Use production navigation gestures')
  }
  startLiquidMotion(_repeats?: number, _speed?: number) {
    throw Error('Use production glass regions')
  }
  regionDiagnostics() {
    return undefined
  }
  resetMetrics() {}
  exportFrameTrace() {
    return { backend: 'fallback', events: [], errors: getGlassErrors() }
  }
  benchmarkRestingMaterials(): Record<string, unknown> {
    throw Error('CSS material needs Web Inspector profiling')
  }
  exportDiagnosticBuffers(): never {
    throw Error('CSS material has no GPU diagnostic buffers')
  }
  detach(owner?: RuntimeOptions) {
    this.dispose(owner)
  }
  dispose(_owner?: RuntimeOptions) {
    this.padSearch?.dispose()
    if (this.disposed) return
    this.disposed = true
    this.unbindScroll()
    cancelAnimationFrame(this.tabFrame)
    this.unsubscribeAppearance?.()
    this.minimizeDom.dispose()
    this.regions.dispose()
    this.canvases.dispose()
    this.dock.dispose()
    this.thumb.dispose()
  }
}
