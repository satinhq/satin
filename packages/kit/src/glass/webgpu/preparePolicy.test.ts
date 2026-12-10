// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { SupersededImage } from '../../image/resource.ts'
import { setLagTrace } from './lagTrace.ts'
import { glassProfile } from './profile.ts'
import { PREPARE_POLICY, mergePrepareReason, type PrepareReason } from './preparePolicy.ts'
import { ProductionGlassRuntime } from './production.ts'
import { prepareSources } from './productionPrepare.ts'

afterEach(() => {
  setLagTrace(false)
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('enumerates every PrepareReason in one urgency and policy table', () => {
  const reasons = Object.keys(PREPARE_POLICY) as PrepareReason[]
  expect(reasons.length).toBe(26)

  for (const reason of reasons) {
    expect(['urgent', 'background']).toContain(PREPARE_POLICY[reason].urgency)
  }

  expect(PREPARE_POLICY['attach'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['content-retarget'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['post-navigation-settle'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['host-resize'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['dom-damage'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['large-title-collapse'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['large-title-idle'].urgency).toBe('background')
  expect(PREPARE_POLICY['window-grow'].urgency).toBe('background')
  expect(PREPARE_POLICY['post-minimize'].urgency).toBe('background')
  expect(PREPARE_POLICY['post-pad-search'].urgency).toBe('background')
  expect(PREPARE_POLICY['photo-recovery'].urgency).toBe('background')
  expect(PREPARE_POLICY['coalesced-followup'].urgency).toBe('background')

  // Only the exact callers that previously passed afterMinimize=true bypass minimize motion.
  const bypassMinimize = reasons.filter(reason => PREPARE_POLICY[reason].bypassMinimize).sort()
  expect(bypassMinimize).toEqual([
    'post-minimize',
    'post-pad-search',
    'scroll-to-top',
    'window-recentre',
  ])

  // Only the exact callers that previously passed windowRecentre=true bypass scroll/motion holds.
  const bypassScrollHold = reasons.filter(reason => PREPARE_POLICY[reason].bypassScrollHold).sort()
  expect(bypassScrollHold).toEqual(['coverage-demand', 'scroll-to-top', 'window-recentre'])

  const bypassScrollIdle = reasons.filter(reason => PREPARE_POLICY[reason].bypassScrollIdle).sort()
  expect(bypassScrollIdle).toEqual(['large-title-collapse'])
})

it('mergePrepareReason escalates monotonically from background to urgent', () => {
  expect(mergePrepareReason(undefined, 'window-grow')).toBe('window-grow')
  expect(mergePrepareReason('window-grow', 'dom-damage')).toBe('dom-damage')
  expect(mergePrepareReason('dom-damage', 'window-grow')).toBe('dom-damage')
  expect(mergePrepareReason('window-grow', 'content-retarget')).toBe('content-retarget')
  expect(mergePrepareReason('content-retarget', 'window-grow')).toBe('content-retarget')
  expect(mergePrepareReason('post-minimize', 'dom-damage')).toBe('dom-damage')
  expect(mergePrepareReason('coverage-demand', 'post-minimize')).toBe('coverage-demand')
  expect(mergePrepareReason('post-minimize', 'window-grow')).toBe('post-minimize')
})

it('does not pollute pendingPrepareReason when gated out, and escalates when coalesced', () => {
  vi.useFakeTimers()
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  const prepare = vi.fn().mockResolvedValue(undefined)
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    options: { elements: {} },
    minimizeDom: { active: true },
    lastScrollAt: -Infinity,
    lastContactAt: -Infinity,
    prepare,
    send: vi.fn().mockResolvedValue({ drawn: true }),
  })

  // Blocked by minimizeDom.active: nothing scheduled and pendingPrepareReason stays clear.
  runtime.schedulePrepare('dom-damage')
  expect(frames).toHaveLength(0)
  expect(runtime.pendingPrepareReason).toBeUndefined()

  // Blocked by menuClosing / sceneInMotion: pendingPrepareReason stays clear.
  runtime.minimizeDom = undefined
  const menu = document.createElement('div')
  menu.dataset.satinMenuPanel = 'true'
  menu.dataset.satinMenuPhase = 'closing'
  document.body.append(menu)
  runtime.installAfterMorph = true
  runtime.schedulePrepare('dom-damage')
  expect(frames).toHaveLength(0)
  expect(runtime.pendingPrepareReason).toBeUndefined()
  runtime.installAfterMorph = false
  runtime.schedulePrepare('dom-damage')
  expect(frames).toHaveLength(0)
  expect(runtime.pendingPrepareReason).toBeUndefined()
  menu.remove()

  // post-minimize bypasses minimizeDom.active and commits pendingPrepareReason.
  runtime.minimizeDom = { active: true } as never
  runtime.schedulePrepare('post-minimize')
  expect(frames).toHaveLength(1)
  expect(runtime.pendingPrepareReason).toBe('post-minimize')

  // Urgent reason arriving while frame is already queued escalates pendingPrepareReason.
  runtime.schedulePrepare('window-recentre')
  expect(runtime.pendingPrepareReason).toBe('window-recentre')
  expect(frames).toHaveLength(1)

  frames.shift()!(0)
  expect(prepare).toHaveBeenCalledOnce()
})

it('held-capture scroll retry drops scroll-hold bypass when pendingRecentre is false while preserving urgency', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const sheet = document.createElement('div')
  sheet.innerHTML = '<div data-satin-presentation-content></div>'
  sheet.setAttribute('data-satin-glass-hold', '7')
  document.body.append(sheet)

  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  const prepare = vi.fn().mockResolvedValue(undefined)
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    options: { elements: {} },
    lastScrollAt: -Infinity,
    lastContactAt: -Infinity,
    pendingRecentre: false,
    prepare,
  })

  // 1. coverage-demand (bypassMinimize: false, bypassScrollHold: true): scroll during held frame
  // with pendingRecentre=false retries without bypassScrollHold, so SCROLL_IDLE_MS holds it.
  runtime.schedulePrepare('coverage-demand')
  expect(frames).toHaveLength(1)
  frames.shift()!(0)
  Object.assign(runtime, { lastScrollAt: performance.now() })
  await vi.advanceTimersByTimeAsync(1)
  expect(frames).toHaveLength(0)
  expect(runtime.pendingPrepareReason).toBe('coverage-demand')
  await vi.advanceTimersByTimeAsync(200)
  expect(frames).toHaveLength(1)
  expect(runtime.pendingPrepareReason).toBe('coverage-demand')
  frames.shift()!(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(prepare).toHaveBeenCalledOnce()

  // 2. scroll-to-top (bypassMinimize: true, bypassScrollHold: true): scroll during held frame
  // with pendingRecentre=false drops bypassScrollHold (waits for scroll idle) while keeping
  // bypassMinimize=true (still schedules when minimizeDom is active).
  prepare.mockClear()
  runtime.pendingPrepareReason = undefined
  Object.assign(runtime, { lastScrollAt: -Infinity, minimizeDom: { active: true } })
  runtime.schedulePrepare('scroll-to-top')
  expect(frames).toHaveLength(1)
  frames.shift()!(0)
  Object.assign(runtime, { lastScrollAt: performance.now() })
  await vi.advanceTimersByTimeAsync(1)
  expect(frames).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(200)
  expect(frames).toHaveLength(1)
  expect(runtime.pendingPrepareReason).toBe('scroll-to-top')
})

it('preserves urgent reason when a run aborts without committing, and direct attach overrides stale background', async () => {
  const host = document.createElement('div')
  host.setAttribute('data-satin-covered', 'true')
  document.body.append(host)
  const scheduled: PrepareReason[] = []

  const makeRuntime = (overrides: Record<string, unknown> = {}) => {
    const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
    Object.assign(runtime, {
      attached: true,
      revision: 0,
      navigationRevision: 0,
      navigationActive: false,
      lifecycleHidden: false,
      contentSwitchGeneration: 0,
      contentPlane: 'main',
      serial: Promise.resolve(),
      preparingPlaneHosts: new Set(),
      damageGenerations: new Map(),
      fontGeneration: 0,
      options: {
        appearance: 'light',
        geometry: { width: 390, height: 844, tabBarPlacement: 'bottom' },
        elements: { contentHost: host, scroller: host },
      },
      flushSourceDamage: vi.fn(),
      dropRetained: vi.fn(),
      schedulePrepare: vi.fn((reason: PrepareReason) => {
        scheduled.push(reason)
        runtime.pendingPrepareReason = mergePrepareReason(runtime.pendingPrepareReason, reason)
      }),
      ...overrides,
    })
    return runtime
  }

  // 1. Deferred retarget (covered contentHost) aborts without committing: urgent reason carries forward.
  const coveredRuntime = makeRuntime({ pendingPrepareReason: 'content-retarget' })
  await prepareSources(coveredRuntime)
  expect(coveredRuntime.pendingPrepareReason).toBe('content-retarget')
  clearTimeout(coveredRuntime.coveredRetry)

  // 2. SupersededImage abort during an urgent run carries urgent reason into the follow-up.
  const supersededRuntime = makeRuntime({
    pendingPrepareReason: 'content-retarget',
    flushSourceDamage: () => {
      throw new SupersededImage('https://example.invalid/img.jpg')
    },
  })
  await prepareSources(supersededRuntime)
  expect(scheduled).toEqual(['content-retarget'])
  expect(supersededRuntime.pendingPrepareReason).toBe('content-retarget')

  // 3. Direct attach (`prepareSources(runtime, 'attach')`) overrides a stale background label
  // in both the actual run's `prepare-requested` trace and the carried `pendingPrepareReason`.
  setLagTrace(true)
  const beforeEvents = glassProfile().events.length
  const attachRuntime = makeRuntime({ pendingPrepareReason: 'window-grow' })
  await prepareSources(attachRuntime, 'attach')
  const requestedEvent = glassProfile()
    .events.slice(beforeEvents)
    .find(event => event.stage === 'prepare-requested')
  expect(requestedEvent?.detail).toMatch(/:attach$/)
  expect(attachRuntime.pendingPrepareReason).toBe('attach')
  clearTimeout(attachRuntime.coveredRetry)
})

it('preserves deferred urgent urgency across scroll-idle timer re-arms and immediate runs', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  const prepare = vi.fn().mockResolvedValue(undefined)
  const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
  Object.assign(runtime, {
    attached: true,
    options: { elements: {} },
    lastScrollAt: performance.now(),
    lastContactAt: -Infinity,
    prepare,
  })

  // 1. Urgent host-resize arrives during momentum scroll and is deferred into scrollIdle.
  runtime.schedulePrepare('host-resize')
  expect(frames).toHaveLength(0)
  expect(runtime.pendingPrepareReason).toBeUndefined()

  // Routine DOM damage re-arms the scroll-idle timer: urgency must not downgrade to background.
  await vi.advanceTimersByTimeAsync(40)
  Object.assign(runtime, { lastScrollAt: performance.now() })
  runtime.schedulePrepare('dom-damage')
  expect(frames).toHaveLength(0)

  await vi.advanceTimersByTimeAsync(200)
  expect(frames).toHaveLength(1)
  expect(runtime.pendingPrepareReason).toBe('host-resize')
  frames.shift()!(0)
  expect(prepare).toHaveBeenCalledOnce()

  // 2. Urgent reason sitting in scrollIdle is also carried when an immediate run clears the timer.
  prepare.mockClear()
  runtime.pendingPrepareReason = undefined
  let viewportChanged = false
  Object.defineProperty(runtime, 'sourceViewportChanged', {
    get: () => viewportChanged,
    configurable: true,
  })
  Object.assign(runtime, { lastScrollAt: performance.now() })
  runtime.schedulePrepare('appearance-change')
  expect(frames).toHaveLength(0)

  viewportChanged = true
  runtime.schedulePrepare('dom-damage')
  expect(runtime.pendingPrepareReason).toBe('appearance-change')
  expect(prepare).toHaveBeenCalledOnce()
})

it('treats visibility-resume, font-loaded, and covered-retry as urgent and preserves carried urgency', async () => {
  expect(PREPARE_POLICY['visibility-resume'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['font-loaded'].urgency).toBe('urgent')
  expect(PREPARE_POLICY['covered-retry'].urgency).toBe('urgent')
  setLagTrace(true)
  const host = document.createElement('div')
  document.body.append(host)

  const makeRuntime = (overrides: Record<string, unknown> = {}) => {
    const runtime = Object.create(ProductionGlassRuntime.prototype) as ProductionGlassRuntime
    Object.assign(runtime, {
      attached: true,
      revision: 0,
      navigationRevision: 0,
      navigationActive: false,
      lifecycleHidden: false,
      contentSwitchGeneration: 0,
      contentPlane: 'main',
      serial: Promise.resolve(),
      preparingPlaneHosts: new Set(),
      damageGenerations: new Map(),
      fontGeneration: 0,
      options: {
        appearance: 'light',
        geometry: { width: 390, height: 844, tabBarPlacement: 'bottom' },
        elements: { contentHost: host, scroller: host },
      },
      flushSourceDamage: vi.fn(),
      dropRetained: vi.fn(),
      schedulePrepare: vi.fn(),
      ...overrides,
    })
    return runtime
  }

  // 1. Plain visibility-resume is urgent and carries forward if cut off before committing.
  const plainRuntime = makeRuntime({ lifecycleHidden: true })
  const plainBefore = glassProfile().events.length
  await prepareSources(plainRuntime, 'visibility-resume')
  const plainReq = glassProfile()
    .events.slice(plainBefore)
    .find(event => event.stage === 'prepare-requested')
  expect(plainReq?.detail).toMatch(/:visibility-resume$/)
  expect(plainRuntime.pendingPrepareReason).toBe('visibility-resume')

  // 2. A background run cut off by backgrounding does not persist into pendingPrepareReason.
  const bgRuntime = makeRuntime({ lifecycleHidden: true })
  await prepareSources(bgRuntime, 'window-grow')
  expect(bgRuntime.pendingPrepareReason).toBeUndefined()

  // 3. Urgent run cut off by backgrounding keeps its urgent reason on next visibility-resume.
  const interruptedRuntime = makeRuntime({
    lifecycleHidden: true,
    pendingPrepareReason: 'content-retarget',
  })
  await prepareSources(interruptedRuntime)
  expect(interruptedRuntime.pendingPrepareReason).toBe('content-retarget')

  const resumeBefore = glassProfile().events.length
  await prepareSources(interruptedRuntime, 'visibility-resume')
  const resumeReq = glassProfile()
    .events.slice(resumeBefore)
    .find(event => event.stage === 'prepare-requested')
  expect(resumeReq?.detail).toMatch(/:content-retarget$/)
})
