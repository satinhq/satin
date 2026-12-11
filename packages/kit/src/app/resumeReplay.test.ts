// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import recorded from './duoSuspend.fixture.json'
import { afterResumeGeometry, endSnapshotPrelude } from './resumeGeometry.ts'
import { installViewportPolicy } from './viewport.ts'

// Replays what an iPhone Duo delivered to an installed app around app-switcher suspensions (see
// the fixture's source): a colour-scheme flip, the still-visible page resized to 466 x 596 with
// WebKit scrolling the document, rotation back, hide, focus and a frame before visibilitychange,
// and a late resize after it.
type Step = (typeof recorded.suspendAndReturn)[number]

let state: {
  inner: number[]
  client: number[]
  visible: boolean
  dark: boolean
  standalone: boolean
  scrollTop: number
}
const schemeListeners = new Set<() => void>()
const resizeObservers = new Set<() => void>()
let frames: FrameRequestCallback[] = []
let scrollWrites: number[] = []

beforeEach(() => {
  vi.useFakeTimers()
  state = {
    inner: [],
    client: [],
    visible: true,
    dark: true,
    standalone: true,
    scrollTop: 0,
  }
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    state.visible ? 'visible' : 'hidden',
  )
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockImplementation(
    () => state.client[0]!,
  )
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockImplementation(
    () => state.client[1]!,
  )
  vi.spyOn(document, 'scrollingElement', 'get').mockReturnValue(document.documentElement)
  vi.spyOn(document.documentElement, 'scrollTop', 'get').mockImplementation(() => state.scrollTop)
  vi.spyOn(document.documentElement, 'scrollLeft', 'get').mockReturnValue(0)
  vi.stubGlobal('scrollTo', (_x: number, y: number) => {
    scrollWrites.push(y)
    state.scrollTop = y
  })
  // Frames run only where the device recorded one.
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizeObservers.add(callback)
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      if (query.includes('standalone')) return state.standalone
      return query.includes('dark') ? state.dark : false
    },
    addEventListener: (_type: string, listener: () => void) => {
      if (query.includes('dark')) schemeListeners.add(listener)
    },
    removeEventListener: (_type: string, listener: () => void) => schemeListeners.delete(listener),
  }))
})

afterEach(() => {
  endSnapshotPrelude()
  schemeListeners.clear()
  resizeObservers.clear()
  frames = []
  scrollWrites = []
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.head.innerHTML = ''
  document.documentElement.removeAttribute('data-satin-viewport-fit')
})

function setWindow(inner: number[], client: number[] = inner) {
  state.inner = inner
  state.client = client
  vi.stubGlobal('innerWidth', inner[0])
  vi.stubGlobal('innerHeight', inner[1])
}

function install(initial: number[]) {
  setWindow(initial)
  const root = document.createElement('div')
  const commits: string[] = []
  const scene = () => ({
    fit: document.documentElement.dataset.satinViewportFit,
    width: root.style.getPropertyValue('--satin-viewport-width'),
    height: root.style.getPropertyValue('--satin-viewport-height'),
  })
  const stop = installViewportPolicy(root, 'adaptive', () =>
    commits.push(`${scene().width}x${scene().height}`),
  )
  return { root, commits, scene, stop }
}

function flipScheme(dark: boolean) {
  state.dark = dark
  for (const listener of [...schemeListeners]) listener()
}

function runFrame() {
  const pending = frames
  frames = []
  for (const callback of pending) callback(performance.now())
}

/** Applies one recorded step: WebKit's state first, then what it dispatched. */
function play(step: Step, previous: Step | undefined, beforeFrame: () => void) {
  setWindow(step.inner, step.client)
  state.visible = step.visible
  let scrolled = false
  // WebKit's own document scroll appears as an increase; decreases in the recording came from the
  // recorded kit's relayout and are left to the kit under test.
  if (step.documentScroll > (previous?.documentScroll ?? 0) && step.documentScroll > state.scrollTop) {
    state.scrollTop = step.documentScroll
    scrolled = true
  }
  if (step.event === 'mq:dark') {
    if (step.dark !== state.dark) flipScheme(step.dark)
  } else if (step.event === 'resize' || step.event === 'orientationchange')
    window.dispatchEvent(new Event(step.event))
  else if (step.event.startsWith('visibility:'))
    document.dispatchEvent(new Event('visibilitychange'))
  else if (step.event === 'focus') window.dispatchEvent(new Event('focus'))
  else if (step.event === 'ro:html') for (const observe of [...resizeObservers]) observe()
  else if (step.event === 'frame') {
    beforeFrame()
    runFrame()
  }
  if (scrolled || step.event === 'window.scroll') window.dispatchEvent(new Event('scroll'))
}

function replay(steps: readonly Step[], observe: (step: Step, beforeFrame: boolean) => void) {
  let previous: Step | undefined
  let at = steps[0]!.t
  for (const step of steps) {
    vi.advanceTimersByTime(step.t - at)
    at = step.t
    play(step, previous, () => observe(step, true))
    observe(step, false)
    previous = step
  }
  vi.advanceTimersByTime(1000)
  runFrame()
}

it('keeps the previous layout through a recorded suspend and commits the settled window once', () => {
  const { scene, commits, stop } = install([867, 669])
  const readers: string[] = []
  const stopReader = afterResumeGeometry('renderer', () => readers.push(scene().width + scene().height))
  try {
    const seen = new Set<string>()
    let hidden = false
    let firstVisibleFrame = true
    replay(recorded.suspendAndReturn, (step, beforeFrame) => {
      seen.add(`${scene().fit} ${scene().width}x${scene().height}`)
      if (!step.visible) hidden = true
      if (hidden && step.visible && beforeFrame && firstVisibleFrame) {
        firstVisibleFrame = false
        // The first visible frame shows the previous, correct layout, unscrolled; nothing
        // provisional has been committed or measured.
        expect(scene()).toEqual({ fit: 'cover', width: '867px', height: '669px' })
        expect(readers).toEqual([])
        expect(state.scrollTop).toBe(0)
      }
    })
    expect(firstVisibleFrame).toBe(false)
    // One commit, at the settled window, then the readers once.
    expect(commits).toEqual(['867pxx587px'])
    expect(readers).toEqual(['867px587px'])
    expect([...seen]).toEqual(['cover 867pxx669px', 'cover 867pxx587px'])
    expect(state.scrollTop).toBe(0)
  } finally {
    stopReader()
    stop()
  }
})

it('commits nothing provisional when a suspension is abandoned two milliseconds in', () => {
  const { scene, commits, stop } = install([867, 587])
  const readers: string[] = []
  const stopReader = afterResumeGeometry('scroll', () => readers.push(scene().width))
  try {
    let returned = false
    const seen = new Set<string>()
    replay(recorded.abandonedSuspend, step => {
      seen.add(`${scene().fit} ${scene().width}x${scene().height}`)
      if (step.event === 'visibility:visible') returned = true
      // From the return on, WebKit's 82 px document scroll never survives an event.
      if (returned) expect(state.scrollTop).toBe(0)
    })
    // The page never took 466 or 951: it kept 867 x 587 and confirmed it once.
    expect([...seen]).toEqual(['cover 867pxx587px'])
    expect(commits).toEqual(['867pxx587px'])
    expect(readers).toEqual(['867px'])
    expect(scrollWrites).toContain(0)
    expect(state.scrollTop).toBe(0)
  } finally {
    stopReader()
    stop()
  }
})

it('does not hold a rotation that follows a real appearance change once the window is quiet', () => {
  const { scene, stop } = install([867, 669])
  try {
    // A person switches to light mode in Control Center: no switcher pictures follow.
    flipScheme(false)
    vi.advanceTimersByTime(200)
    setWindow([669, 867])
    window.dispatchEvent(new Event('resize'))
    expect(scene()).toEqual({ fit: 'cover', width: '669px', height: '867px' })
  } finally {
    stop()
  }
})

it('holds a rotation inside the window only until rotations stop for the idle time', () => {
  const { scene, stop } = install([867, 669])
  try {
    flipScheme(false)
    vi.advanceTimersByTime(100)
    setWindow([669, 867])
    window.dispatchEvent(new Event('resize'))
    expect(scene().width).toBe('867px')
    // Quiet for the idle time: the window ends, the rotation settles over two frames.
    vi.advanceTimersByTime(150)
    runFrame()
    runFrame()
    expect(scene()).toEqual({ fit: 'cover', width: '669px', height: '867px' })
  } finally {
    stop()
  }
})

it('never holds longer than the cap, however many rotations keep coming', () => {
  const { scene, stop } = install([867, 669])
  try {
    flipScheme(false)
    // Rotations every 100 ms, ending rotated.
    for (let at = 0; at < 600; at += 100) {
      setWindow(at % 200 ? [669, 867] : [867, 669])
      window.dispatchEvent(new Event('resize'))
      vi.advanceTimersByTime(100)
    }
    // The window closed at 600 ms however busy it was; the settle limit then commits.
    expect(scene().width).toBe('867px')
    vi.advanceTimersByTime(130)
    expect(scene()).toEqual({ fit: 'cover', width: '669px', height: '867px' })
  } finally {
    stop()
  }
})

it('never holds outside an installed iOS app', () => {
  state.standalone = false
  const { scene, stop } = install([867, 669])
  try {
    flipScheme(false)
    setWindow([669, 867])
    window.dispatchEvent(new Event('resize'))
    expect(scene().width).toBe('669px')
  } finally {
    stop()
  }
})

it('ends the window with its last owner', () => {
  const first = install([867, 669])
  const second = install([867, 669])
  flipScheme(false)
  setWindow([669, 867])
  window.dispatchEvent(new Event('resize'))
  first.stop()
  // StrictMode-style reinstall: one owner remains, the window still holds.
  expect(second.scene().width).toBe('867px')
  second.stop()
  const third = install([669, 867])
  try {
    setWindow([867, 669])
    window.dispatchEvent(new Event('resize'))
    expect(third.scene().width).toBe('867px')
  } finally {
    third.stop()
  }
})

for (const [name, focus] of [
  [
    'a field',
    () => {
      const field = document.createElement('input')
      document.body.append(field)
      field.focus()
      return () => field.remove()
    },
  ],
  [
    'editable content',
    () => {
      const editable = document.createElement('div')
      editable.contentEditable = 'true'
      editable.tabIndex = 0
      document.body.append(editable)
      vi.spyOn(document, 'activeElement', 'get').mockReturnValue(editable)
      vi.spyOn(editable, 'isContentEditable', 'get').mockReturnValue(true)
      return () => editable.remove()
    },
  ],
  [
    'a field in a shadow root',
    () => {
      const host = document.createElement('div')
      const shadow = host.attachShadow({ mode: 'open' })
      const field = document.createElement('input')
      shadow.append(field)
      document.body.append(host)
      vi.spyOn(document, 'activeElement', 'get').mockReturnValue(host)
      Object.defineProperty(shadow, 'activeElement', { configurable: true, get: () => field })
      return () => host.remove()
    },
  ],
  [
    'a frame',
    () => {
      const frame = document.createElement('iframe')
      document.body.append(frame)
      vi.spyOn(document, 'activeElement', 'get').mockReturnValue(frame)
      return () => frame.remove()
    },
  ],
] as const) {
  it(`leaves a document scroll to keyboard avoidance while ${name} is focused`, () => {
    const { stop } = install([867, 587])
    const remove = focus()
    try {
      state.scrollTop = 120
      window.dispatchEvent(new Event('scroll'))
      expect(state.scrollTop).toBe(120)
    } finally {
      remove()
      stop()
    }
  })
}

it('leaves a document scroll alone while the keyboard is on screen, then resets it', () => {
  const { root, stop } = install([867, 587])
  try {
    root.dataset.satinKeyboard = 'visible'
    state.scrollTop = 120
    window.dispatchEvent(new Event('scroll'))
    expect(state.scrollTop).toBe(120)
    root.dataset.satinKeyboard = 'hidden'
    window.dispatchEvent(new Event('scroll'))
    expect(state.scrollTop).toBe(0)
  } finally {
    stop()
  }
})

it('runs readers once for a return reported by resume, pageshow and two visibility events', () => {
  const { scene, stop } = install([867, 669])
  const readers: string[] = []
  const stopReader = afterResumeGeometry('scroll', () => readers.push(scene().width))
  try {
    state.visible = false
    document.dispatchEvent(new Event('visibilitychange'))
    setWindow([466, 657])
    window.dispatchEvent(new Event('resize'))
    state.visible = true
    document.dispatchEvent(new Event('resume'))
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    runFrame()
    runFrame()
    expect(readers).toEqual(['466px'])
    document.dispatchEvent(new Event('visibilitychange'))
    runFrame()
    runFrame()
    expect(readers).toEqual(['466px'])
  } finally {
    stopReader()
    stop()
  }
})
