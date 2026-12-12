// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { glassProfile } from '../../glass/src/webgpu/profile.ts'
import { boundHorizontalPaint } from '../../glass/src/page/animationChanges.ts'
import { PageAdapter } from '../../glass/src/page/adapter.ts'
import { UnsupportedPaint } from '../../glass/src/page/capture.ts'

const log = vi.hoisted(() => ({ messages: [], captures: 0, rasters: 0, blocker: null, scroll: 0 }))
vi.mock('../../glass/src/page/transport.ts', () => ({
  PageTransport: class {
    async canonical(message) {
      log.messages.push(message)
    }
    async request(message) {
      log.messages.push(message)
    }
    async close() {}
  },
}))
vi.mock('../../glass/src/page/planes.ts', () => ({
  pageWindowsCover: () => true,
  pageWindowsCurrent: () => true,
  pagePaintCovers: () => true,
  pageLayers: () => [{ id: 'root', scroll: { x: 0, y: log.scroll } }],
  capturePagePlanes: async (scope, frames, resolution, revision, previous, velocity, admit) => {
    log.captures++
    admit([])
    if (log.blocker) throw new UnsupportedPaint(log.blocker, 'paint animation')
    log.rasters++
    return { planes: [{ host: scope, document: true }], images: [{ key: 'page', image: {} }] }
  },
}))

async function setup() {
  Object.assign(log, { messages: [], captures: 0, rasters: 0, blocker: null, scroll: 0 })
  const queue = []
  const timers = new Map()
  let token = 0
  vi.spyOn(window, 'setTimeout').mockImplementation((run, delay) => {
    timers.set(++token, { run, at: tick + Math.ceil((delay * 60) / 1000) })
    return token
  })
  vi.spyOn(window, 'clearTimeout').mockImplementation(id => timers.delete(id))
  const animations = []
  const errors = []
  const adapter = new PageAdapter(
    () => {},
    error => errors.push(error),
  )
  adapter.configure({ onError: error => errors.push(error) })
  const lens = document.createElement('div')
  lens.dataset.glassEffect = ''
  const spinner = document.createElement('div')
  document.body.append(lens, spinner)
  let rect = new DOMRect(10, 10, 80, 40)
  lens.getBoundingClientRect = () => rect
  spinner.getBoundingClientRect = () => new DOMRect(800, 600, 20, 20)
  Object.defineProperties(spinner, { offsetWidth: { value: 20 }, offsetHeight: { value: 20 } })
  const descriptor = { id: 'lens', shape: 'circle', material: { interactive: true } }
  const style = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    el =>
      new Proxy(style(el), {
        get(target, prop) {
          if (prop === 'transformBox') return 'border-box'
          if (prop === 'transformOrigin') return '10px 10px'
          if (prop === 'opacity') return '1'
          if (prop === 'mixBlendMode') return 'normal'
          if (
            [
              'transform',
              'perspective',
              'filter',
              'maskImage',
              'boxShadow',
              'textShadow',
              'outlineStyle',
            ].includes(prop)
          )
            return 'none'
          return Reflect.get(target, prop)
        },
      }),
  )
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => queue.push(cb))
  for (const el of [document.documentElement, document.body, lens, spinner])
    el.getAnimations = () => animations.filter(a => a.effect.target === el)
  Object.defineProperty(document, 'getAnimations', { configurable: true, value: () => animations })
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} })
  adapter.register({ id: 'lens', element: lens, descriptor })
  const stop = adapter.start()
  let tick = 0
  async function frame() {
    for (const [id, timer] of timers)
      if (timer.at <= tick) {
        timers.delete(id)
        timer.run()
      }
    const due = queue.splice(0)
    for (const callback of due) callback((tick * 1000) / 60)
    tick++
    for (let i = 0; i < 32; i++) await Promise.resolve()
    if (errors.length) throw errors[0]
    return Number(due.length > 0)
  }
  function reset() {
    log.messages.length = log.captures = log.rasters = 0
  }
  function counts() {
    const scenes = log.messages.filter(m => m.type === 'scene')
    return [scenes.length, scenes.filter(m => m.present).length, log.captures, log.rasters]
  }
  function close() {
    animations.length = 0
    stop()
    for (const callback of queue.splice(0)) callback(0)
    lens.remove()
    spinner.remove()
    for (const el of [document.documentElement, document.body]) delete el.getAnimations
    delete document.getAnimations
    delete document.fonts
    delete navigator.gpu
    delete document.hidden
    vi.restoreAllMocks()
  }
  await frame()
  expect(counts()).toEqual([1, 1, 1, 1])
  reset()
  return {
    adapter,
    lens,
    spinner,
    animations,
    descriptor,
    frame,
    reset,
    counts,
    close,
    move: r => {
      rect = r
    },
  }
}

it('reuses an identical scene and submits changed inputs immediately', async () => {
  const p = await setup()
  try {
    const update = async () => {
      p.adapter.invalidateGeometry()
      await p.frame()
    }
    const before = glassProfile().pageWork
    await update()
    expect(log.messages).toHaveLength(0)
    expect(glassProfile().pageWork).toEqual({ ...before, frames: before.frames + 1 })
    expect(p.counts()).toEqual([0, 0, 0, 0])
    p.move(new DOMRect(11, 10, 80, 40))
    await update()
    p.move(new DOMRect(11, 10, 81, 40))
    await update()
    p.descriptor.material.tint = 'red'
    await update()
    p.descriptor.material.interactive = false
    await update()
    p.adapter.configure({ appearance: 'dark' })
    await p.frame()
    expect(p.counts()[0]).toBe(5)
    const dpr = vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(3)
    await update()
    expect(p.counts()[0]).toBe(6)
    dpr.mockRestore()
    p.adapter.interaction({ regionId: 'lens', pressed: true })
    expect(log.messages.at(-1).type).toBe('interaction')
    log.scroll++
    window.dispatchEvent(new Event('scroll'))
    expect(p.counts()[0]).toBe(7)
    p.adapter.invalidate()
    await p.frame()
    expect(p.counts()).toEqual([8, 8, 1, 1])
    expect(glassProfile().pageWork).toMatchObject({
      scenes: before.scenes + 8,
      presents: before.presents + 8,
      captures: before.captures + 1,
    })
  } finally {
    p.close()
  }
})

it('counts ten seconds of page work at 60 Hz after warmup', async () => {
  const results = {}
  for (const name of [
    'idle',
    'far',
    'under',
    'scroll',
    'stopped',
    'inactive',
    'covered',
    'hidden',
  ]) {
    const p = await setup()
    try {
      if (['far', 'under', 'inactive', 'covered', 'hidden'].includes(name)) {
        p.animations.push({
          playState: 'running',
          effect: {
            target: p.spinner,
            composite: 'replace',
            getKeyframes: () => [
              { computedOffset: 0, transform: 'rotate(0deg)' },
              { computedOffset: 1, transform: 'rotate(360deg)' },
            ],
          },
        })
        if (name === 'under') {
          log.blocker = p.spinner
          p.spinner.getBoundingClientRect = () => new DOMRect(15, 15, 20, 20)
        }
        if (name === 'inactive') p.move(new DOMRect())
        if (name === 'covered') p.lens.style.visibility = 'hidden'
        if (name === 'hidden')
          Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        p.adapter.invalidatePaint()
        await p.frame()
      }
      const scroll = () => {
        log.scroll++
        window.dispatchEvent(new Event('scroll'))
      }
      if (name === 'stopped') scroll()
      p.reset()
      let frames = 0
      for (let i = 0; i < 600; i++) {
        if (name === 'scroll') scroll()
        frames += await p.frame()
      }
      results[name] = [frames, ...p.counts()]
    } finally {
      p.close()
    }
  }
  const idle = [0, 0, 0, 0, 0]
  expect(results).toEqual({
    idle,
    far: idle,
    under: idle,
    scroll: [0, 600, 600, 0, 0],
    stopped: idle,
    inactive: idle,
    covered: [1, 0, 0, 0, 0],
    hidden: idle,
  })
})

it('keeps moving, layout and ancestor effects live and rechecks the final paint', async () => {
  for (const [target, property] of [
    ['spinner', 'width'],
    ['spinner', 'transform'],
    ['lens', 'opacity'],
    ['body', 'opacity'],
  ]) {
    const p = await setup()
    try {
      const getKeyframes = vi.fn(() => [{ [property]: 'translateX(-800px)' }])
      p.animations.push({
        playState: 'running',
        effect: { target: p[target] ?? document.body, getKeyframes },
      })
      p.adapter.invalidatePaint()
      await p.frame()
      expect(await p.frame()).toBe(1)
      expect(await p.frame()).toBe(1)
      if (target === 'spinner') expect(getKeyframes).toHaveBeenCalledOnce()
      p.animations.length = 0
      await p.frame()
      window.dispatchEvent(new Event('transitionend'))
      expect(await p.frame()).toBe(1)
      expect(await p.frame()).toBe(0)
    } finally {
      p.close()
    }
  }
})

it('wakes on cancellation while CSS glass is tracking animated paint', async () => {
  const p = await setup()
  try {
    log.blocker = p.spinner
    p.spinner.getBoundingClientRect = () => new DOMRect(10, 10, 20, 20)
    p.animations.push({
      playState: 'running',
      effect: {
        target: p.spinner,
        getKeyframes: () => [{ opacity: 0 }, { opacity: 1 }],
      },
    })
    p.adapter.invalidatePaint()
    await p.frame()
    expect(await p.frame()).toBe(0)
    p.animations.length = 0
    log.blocker = null
    window.dispatchEvent(new Event('animationcancel'))
    expect(await p.frame()).toBe(1)
    expect(p.counts()).toEqual([1, 1, 2, 1])
    for (let i = 0; i < 65; i++) expect(await p.frame()).toBe(0)
  } finally {
    p.close()
  }
})

it('leaves a looping spinner to live CSS without retrying capture', async () => {
  const p = await setup()
  try {
    log.blocker = p.spinner
    p.spinner.getBoundingClientRect = () => new DOMRect(15, 15, 20, 20)
    p.animations.push({
      playState: 'running',
      effect: {
        target: p.spinner,
        composite: 'replace',
        getKeyframes: () => [
          { computedOffset: 0, transform: 'rotate(0deg)' },
          { computedOffset: 1, transform: 'rotate(360deg)' },
        ],
      },
    })
    p.adapter.invalidatePaint()
    await p.frame()
    p.reset()
    let frames = 0
    for (let i = 0; i < 600; i++) {
      // A one second CSS spinner reports each loop.
      if (i % 60 === 59) p.spinner.dispatchEvent(new Event('animationiteration', { bubbles: true }))
      frames += await p.frame()
    }
    expect([frames, ...p.counts()]).toEqual([0, 0, 0, 0, 0])
    // A real change still takes the next frame.
    p.animations.length = 0
    log.blocker = null
    window.dispatchEvent(new Event('animationend'))
    expect(await p.frame()).toBe(1)
    expect(p.counts()).toEqual([1, 1, 1, 1])
  } finally {
    p.close()
  }
})

it('submits scroll immediately and wakes only when distant ink comes into reach', async () => {
  const p = await setup()
  try {
    p.animations.push({
      playState: 'running',
      effect: { target: p.spinner, getKeyframes: () => [{ opacity: 0 }, { opacity: 1 }] },
    })
    p.adapter.invalidatePaint()
    await p.frame()
    p.reset()
    const scroll = () => {
      log.scroll++
      window.dispatchEvent(new Event('scroll'))
    }
    window.dispatchEvent(new Event('animationiteration'))
    expect(await p.frame()).toBe(0)
    scroll()
    expect(p.counts()).toEqual([1, 1, 0, 0])
    expect(await p.frame()).toBe(0)
    p.spinner.getBoundingClientRect = () => new DOMRect(20, 40, 20, 20)
    scroll()
    expect(p.counts()).toEqual([2, 2, 0, 0])
    expect(await p.frame()).toBe(1)
  } finally {
    p.close()
  }
})

// WebKit returns a computed 'none' at zero for a CSS to-only transform.
// scripts/perf/page-spinner.mjs runs that CSS in WebKit, including the real
// position, changing paint snapshot and the screen's earlier admission failure.
it('sleeps through CSS iterations even if capture rejected another node first', async () => {
  const p = await setup()
  try {
    log.blocker = document.body
    p.animations.push({
      playState: 'running',
      effect: {
        target: p.spinner,
        composite: 'replace',
        getKeyframes: () => [
          { computedOffset: 0, transform: 'none' },
          { computedOffset: 1, transform: 'rotate(360deg)' },
        ],
      },
    })
    for (const position of [800, 15]) {
      p.spinner.getBoundingClientRect = () => new DOMRect(position, position, 20, 20)
      p.adapter.invalidate()
      await p.frame()
      expect(p.counts()).toEqual([0, 0, 1, 0])
      p.reset()
      window.dispatchEvent(new Event('animationiteration'))
      for (let i = 0; i < 65; i++) expect(await p.frame()).toBe(0)
      expect(p.counts()).toEqual([0, 0, 0, 0])
    }
  } finally {
    p.close()
  }
})

it.each([
  [{ rotate: 'none' }, { rotate: '1turn' }],
  [{ scale: '0.1' }, { scale: '120%' }],
  [{ translate: '-100% 0px' }, { translate: '100% 0px' }],
  [{ transform: 'none' }, { transform: 'rotate(6.28rad)' }],
  [{ transform: 'none' }, { transform: 'translate3d(10px, 0px, 0px) rotateZ(1turn) scale(1.1)' }],
  [{ transform: 'translateX(-100%)' }, { transform: 'translateX(100%)' }],
  [{ opacity: 0.2 }, { opacity: 1 }],
  [{ backgroundPosition: '0% 0%' }, { backgroundPosition: '100% 0%' }],
  [
    { backgroundPositionX: '0%', backgroundPositionY: '0%' },
    { backgroundPositionX: '100%', backgroundPositionY: '0px' },
  ],
])('bounds a distant sweep from %j to %j and checks it again on scroll', async (from, to) => {
  const p = await setup()
  try {
    p.animations.push({
      playState: 'running',
      effect: {
        target: p.spinner,
        composite: 'replace',
        getKeyframes: () => [
          { computedOffset: 0, ...from },
          { computedOffset: 1, ...to },
        ],
      },
    })
    p.adapter.invalidate()
    await p.frame()
    p.reset()
    expect(await p.frame()).toBe(0)
    window.dispatchEvent(new Event('animationiteration'))
    expect(await p.frame()).toBe(0)
    expect(p.counts()).toEqual([0, 0, 0, 0])
    p.spinner.getBoundingClientRect = () => new DOMRect(15, 15, 20, 20)
    log.blocker = p.spinner
    window.dispatchEvent(new Event('scroll'))
    expect(await p.frame()).toBe(1)
    expect(p.counts()[2]).toBe(1)
    expect(await p.frame()).toBe(0)
  } finally {
    p.close()
  }
})

it.each([
  [{ translate: 'none' }, { translate: '-800px -600px' }],
  [{ transform: 'none' }, { transform: 'rotate(1turn) translateX(1100px)' }],
  [{ transform: 'none' }, { transform: 'scale(150) translateY(-10px)' }],
  [{ transform: 'rotate(0deg)' }, { transform: 'scale(1.1)' }],
  [{ transform: 'none' }, { transform: 'perspective(200px)' }],
  [{ transform: 'none' }, { transform: 'translateX(var(--travel))' }],
  [{ transform: 'none', easing: 'cubic-bezier(0, 2, 1, 3)' }, { transform: 'translateY(1px)' }],
  [{ opacity: 0.5 }, { transform: 'rotate(360deg)' }],
  [{ scale: 1 }, { scale: 2, composite: 'add' }],
])('keeps possible entry or uncertain motion live from %j to %j', async (from, to) => {
  const p = await setup()
  try {
    p.animations.push({
      playState: 'running',
      effect: {
        target: p.spinner,
        composite: 'replace',
        getKeyframes: () => [
          { computedOffset: 0, ...from },
          { computedOffset: 1, ...to },
        ],
      },
    })
    p.adapter.invalidate()
    await p.frame()
    expect(await p.frame()).toBe(1)
    expect(await p.frame()).toBe(1)
  } finally {
    p.close()
  }
})

it('follows moving type when its overhang enters GPU glass demand, then sleeps outside it', async () => {
  const p = await setup()
  try {
    const label = document.createElement('span')
    label.textContent = 'Important'
    label.getAnimations = () => p.animations
    p.spinner.append(label)
    const motion = {
      playState: 'running',
      effect: {
        target: label,
        composite: 'replace',
        getKeyframes: () => [
          { computedOffset: 0, transform: 'scale(1)' },
          { computedOffset: 1, transform: 'scale(1.025)' },
        ],
      },
    }
    p.animations.push(motion)
    boundHorizontalPaint(motion, p.spinner, 32)
    // The bar itself misses the 128 pt reach below the glass at y=50.
    // Its declared ink extends up to y=168, inside the sampled window.
    p.spinner.getBoundingClientRect = () => new DOMRect(16, 200, 358, 32)
    p.adapter.invalidate()
    await p.frame()
    expect(await p.frame()).toBe(1)
    p.spinner.getBoundingClientRect = () => new DOMRect(16, 380, 358, 32)
    await p.frame()
    expect(await p.frame()).toBe(0)
  } finally {
    p.close()
  }
})

it('wakes for scripted animation, replaces a cached sweep and restores native methods', async () => {
  class Effect {
    constructor(target) {
      this.target = target
      this.composite = 'replace'
      this.end = 'rotate(1turn)'
    }
    getKeyframes() {
      return [
        { computedOffset: 0, transform: 'none' },
        { computedOffset: 1, transform: this.end },
      ]
    }
    setKeyframes(end) {
      this.end = end
    }
  }
  class Player extends EventTarget {
    constructor(target) {
      super()
      this.effect = new Effect(target)
      this.playState = 'running'
    }
    play() {
      this.playState = 'running'
    }
  }
  const play = Player.prototype.play
  const set = Effect.prototype.setKeyframes
  vi.stubGlobal('Animation', Player)
  vi.stubGlobal('KeyframeEffect', Effect)
  const p = await setup()
  try {
    const player = new Player(p.spinner)
    p.animations.push(player)
    player.play()
    expect(await p.frame()).toBe(1)
    expect(await p.frame()).toBe(0)
    player.effect.setKeyframes('translate(-800px, -600px)')
    expect(await p.frame()).toBe(1)
    expect(await p.frame()).toBe(1)
    player.effect.setKeyframes('rotate(360deg)')
    expect(await p.frame()).toBe(1)
    expect(await p.frame()).toBe(0)
  } finally {
    p.close()
    vi.unstubAllGlobals()
  }
  expect(Player.prototype.play).toBe(play)
  expect(Effect.prototype.setKeyframes).toBe(set)
})
