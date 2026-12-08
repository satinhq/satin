// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { tabTouch } from '../../test/tabTouch.ts'
import {
  markProgrammaticScroll,
  observeNativeScroll,
  setProgrammaticScrollTop,
} from '../scroll/nativeScroll.ts'
import {
  nextTabBarMinimization,
  TabBarMinimization,
  type TabBarMinimizeBehavior,
} from './tabMinimization.ts'

it.each([63, 63.333, 64, 70])('uses an inclusive boundary for %s pixels of net travel', offset => {
  expect(nextTabBarMinimization('onScrollDown', false, 'bottom', offset + 300, 300)).toBe(
    offset >= 64 ? 'collapse' : undefined,
  )
})

it.each(['automatic', 'never'] as const)('keeps the %s mode expanded', mode => {
  expect(nextTabBarMinimization(mode, false, 'bottom', 200, 0)).toBeUndefined()
})

/** Most cases pin the scroll rule, which applies only when the app opts in with `onScrollDown`. */
function mount(behavior: TabBarMinimizeBehavior | 'unset' = 'onScrollDown') {
  const scroller = document.createElement('div')
  scroller.dataset.satinScroll = 'list'
  document.body.append(scroller)
  Object.defineProperties(scroller, { scrollHeight: { value: 400 }, clientHeight: { value: 200 } })
  const bar = new TabBarMinimization(behavior === 'unset' ? undefined : behavior)
  bar.bind(scroller)
  const unsubscribe = observeNativeScroll(scroller, snapshot => bar.observe(scroller, snapshot))
  return {
    bar,
    scroller,
    scroll(offset: number, delay = 0) {
      scroller.scrollTop = offset
      const event = new Event('scroll')
      if (delay) Object.defineProperty(event, 'timeStamp', { value: event.timeStamp + delay })
      scroller.dispatchEvent(event)
    },
    dispose() {
      unsubscribe()
      bar.unbind()
      scroller.remove()
    },
  }
}

it('carries a fast flick from lift through momentum and ignores both elastic edges', () => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    scroller.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch' }))
    tabTouch(scroller, 'touchend', 1, 625)
    scroll(61, 51)
    expect(bar.compact).toBe(false)
    scroll(71, 68)
    expect(bar.compact).toBe(true)
    scroll(208)
    scroll(-29)
    scroll(0)
    expect(bar.compact).toBe(true)
    expect(bar.restore()).toBe(true)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it.each([1, 2])('denies authority after a tap with %s px of vertical jitter', dy => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    scroll(30)
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 650 + dy, 195 + (dy - 1))
    tabTouch(scroller, 'touchend', 1, 650 + dy, 195 + (dy - 1))
    if (dy === 2) scroller.scrollTo({ top: 140 })
    scroll(140)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it.each([false, true])('expires after a quiet gap after lift, with earlier momentum: %s', moved => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchend', 1, 626)
    if (moved) scroll(15)
    scroll(15)
    scroll(140, 200)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it('keeps a contact live through scrollend and retires it if the finger lifts without more scroll', () => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 610)
    scroll(40)
    scroller.dispatchEvent(new Event('scrollend'))
    tabTouch(scroller, 'touchend', 1, 610)
    scroll(70)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it('can continue the same drag after a scrollend while the finger is still down', () => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 610)
    scroll(40)
    scroller.dispatchEvent(new Event('scrollend'))
    tabTouch(scroller, 'touchmove', 1, 595)
    scroll(55)
    tabTouch(scroller, 'touchend', 1, 595)
    scroll(70)
    expect(bar.compact).toBe(true)
  } finally {
    dispose()
  }
})

it.each(['touchend', 'touchcancel'] as const)('handles %s on the detached start target', type => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    const row = document.createElement('div')
    scroller.append(row)
    tabTouch(row, 'touchstart', 1, 650)
    tabTouch(row, 'touchmove', 1, 630)
    scroll(10)
    row.remove()
    tabTouch(row, type, 1, 630)
    scroll(80)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it.each(['two fingers', 'outside second finger', 'nested scroller'] as const)(
  'abandons the previous drag for a new contact on %s',
  source => {
    const { bar, scroller, scroll, dispose } = mount()
    try {
      const nested = document.createElement('div')
      nested.dataset.satinScroll = 'shelf'
      scroller.append(nested)
      tabTouch(scroller, 'touchstart', 1, 650)
      tabTouch(scroller, 'touchmove', 1, 620)
      scroll(30)
      tabTouch(scroller, 'touchend', 1, 620)
      if (source === 'nested scroller') tabTouch(nested, 'touchstart', 2, 650)
      else {
        const target = source === 'two fingers' ? scroller : document.body
        tabTouch(target, 'touchstart', 2, 650, 195, 3)
      }
      scroll(70)
      expect(bar.compact).toBe(false)
    } finally {
      dispose()
    }
  },
)

it('stays expanded after restoring the bar during momentum', () => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchend', 1, 626)
    scroll(80)
    expect(bar.compact).toBe(true)
    expect(bar.restore()).toBe(true)
    scroll(140)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it('retires authority for taps, settled scrolling and framework scroll writes', () => {
  const { bar, scroller, scroll, dispose } = mount()
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchend', 1, 650)
    scroll(100)
    expect(bar.compact).toBe(false)

    tabTouch(scroller, 'touchstart', 2, 650)
    tabTouch(scroller, 'touchmove', 2, 620)
    scroll(130)
    tabTouch(scroller, 'touchend', 2, 620)
    scroller.dispatchEvent(new Event('scrollend'))
    scroll(200)
    expect(bar.compact).toBe(false)

    tabTouch(scroller, 'touchend', 2, 560)
    markProgrammaticScroll(scroller)
    scroll(0)
    tabTouch(scroller, 'touchstart', 3, 650)
    tabTouch(scroller, 'touchmove', 3, 620)
    scroll(30)
    setProgrammaticScrollTop(scroller, 200)
    scroll(200)
    tabTouch(scroller, 'touchend', 3, 620)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it('clamps bounce to the range and preserves compact state on scroller rebind', () => {
  const { bar, scroller, scroll, dispose } = mount()
  const incoming = document.createElement('div')
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 720)
    scroll(-80)
    scroll(0)
    expect(bar.compact).toBe(false)

    tabTouch(scroller, 'touchend', 1, 720)
    markProgrammaticScroll(scroller)
    scroll(170)
    tabTouch(scroller, 'touchstart', 2, 650)
    tabTouch(scroller, 'touchmove', 2, 560)
    scroll(260)
    expect(bar.compact).toBe(false)

    tabTouch(scroller, 'touchend', 2, 560)
    markProgrammaticScroll(scroller)
    scroll(0)
    tabTouch(scroller, 'touchstart', 3, 650)
    tabTouch(scroller, 'touchmove', 3, 560)
    scroll(64)
    expect(bar.compact).toBe(true)
    bar.bind(incoming)
    expect(bar.compact).toBe(true)
    expect(bar.setPlacement('top')).toBe('restore')
  } finally {
    dispose()
  }
})

function dragDown(scroller: HTMLElement, scroll: (offset: number) => void, id = 1) {
  tabTouch(scroller, 'touchstart', id, 650)
  tabTouch(scroller, 'touchmove', id, 560)
  scroll(100)
  tabTouch(scroller, 'touchend', id, 560)
}

it('does not minimize by default, like a native tab bar that has not asked to', () => {
  expect(new TabBarMinimization().behavior).toBe('automatic')
  const { bar, scroller, scroll, dispose } = mount('unset')
  try {
    dragDown(scroller, scroll)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it.each(['automatic', 'never'] as const)('never minimizes with %s', behavior => {
  const { bar, scroller, scroll, dispose } = mount(behavior)
  try {
    dragDown(scroller, scroll)
    expect(bar.compact).toBe(false)
  } finally {
    dispose()
  }
})

it('minimizes with onScrollDown after 64 px of net travel in one touch scroll', () => {
  const { bar, scroller, scroll, dispose } = mount('onScrollDown')
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 600)
    scroll(63)
    expect(bar.compact).toBe(false)
    scroll(64)
    expect(bar.compact).toBe(true)
  } finally {
    dispose()
  }
})

it.each(['automatic', 'never', undefined] as const)(
  'restores a minimized bar when the option changes to %s at runtime',
  behavior => {
    const { bar, scroller, scroll, dispose } = mount('onScrollDown')
    try {
      dragDown(scroller, scroll)
      expect(bar.compact).toBe(true)
      expect(bar.setBehavior(behavior)).toBe('restore')
      expect(bar.compact).toBe(false)
      scroll(0)
      dragDown(scroller, scroll, 2)
      expect(bar.compact).toBe(false)
    } finally {
      dispose()
    }
  },
)

it('leaves an expanded bar alone when the option changes, and minimizes again once opted in', () => {
  const { bar, scroller, scroll, dispose } = mount('never')
  try {
    expect(bar.setBehavior('automatic')).toBeUndefined()
    expect(bar.setBehavior('onScrollDown')).toBeUndefined()
    expect(bar.compact).toBe(false)
    dragDown(scroller, scroll)
    expect(bar.compact).toBe(true)
    // Re-sending the current option is not a change and does not restore.
    expect(bar.setBehavior('onScrollDown')).toBeUndefined()
    expect(bar.compact).toBe(true)
  } finally {
    dispose()
  }
})

it('does not let a drag that began before an option change collapse the bar after it', () => {
  const { bar, scroller, scroll, dispose } = mount('onScrollDown')
  try {
    tabTouch(scroller, 'touchstart', 1, 650)
    tabTouch(scroller, 'touchmove', 1, 600)
    scroll(40)
    // Off and back on while the finger stays down: the running drag lost its authority.
    bar.setBehavior('never')
    bar.setBehavior('onScrollDown')
    scroll(120)
    expect(bar.compact).toBe(false)
    tabTouch(scroller, 'touchend', 1, 560)
    // The next touch scroll is counted from its own start and minimizes as usual.
    tabTouch(scroller, 'touchstart', 2, 650)
    tabTouch(scroller, 'touchmove', 2, 560)
    scroll(190)
    expect(bar.compact).toBe(true)
  } finally {
    dispose()
  }
})
