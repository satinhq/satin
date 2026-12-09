import { describe, expect, it } from 'vitest'
import {
  TOUCH_TIME_WINDOW_MS,
  beginPressSession,
  decideClock,
  sessionTime,
  stepPressSession,
  type PressInput,
  type PressSessionState,
  type PressTransition,
} from './pressSession.ts'
import { createRegionClock } from './regionClock.ts'
import { SECOND_FINGER_RULE, decideSecondFinger } from './secondFinger.ts'

// A 40×40 px target at (100, 100), the finger landing in its middle.
const bounds = { left: 100, top: 100, right: 140, bottom: 140 }
const center = { x: 120, y: 120 }

function begin(options: { retention?: number; stamp?: number; now?: number } = {}) {
  return beginPressSession({
    pointerId: 1,
    point: center,
    bounds,
    retention: options.retention ?? 69,
    stamp: options.stamp ?? 1000,
    now: options.now ?? 1010,
  })
}

/** Runs inputs through the session, collecting every transition. */
function run(state: PressSessionState, inputs: readonly PressInput[]) {
  const transitions: PressTransition[] = []
  for (const input of inputs) {
    const step = stepPressSession(state, input)
    state = step.state
    transitions.push(...step.transitions)
  }
  return { state, transitions }
}

const move = (x: number, y: number, stamp: number, now = stamp + 5): PressInput => ({
  type: 'move',
  point: { x, y },
  source: 'pointer',
  stamp,
  now,
})
const up = (x: number, y: number, stamp: number, now = stamp + 5): PressInput => ({
  type: 'up',
  point: { x, y },
  source: 'pointer',
  stamp,
  now,
})

describe('clock', () => {
  it('runs on the touch’s own time when the touch-down’s stamp is recent', () => {
    expect(decideClock(1000, 1000)).toBe('touch')
    expect(decideClock(1000, 1000 + TOUCH_TIME_WINDOW_MS)).toBe('touch')
  })

  it('runs on handler time when the touch-down’s stamp is missing, in the future or stale', () => {
    expect(decideClock(undefined, 1000)).toBe('handler')
    expect(decideClock(1001, 1000)).toBe('handler')
    expect(decideClock(1000, 1001 + TOUCH_TIME_WINDOW_MS)).toBe('handler')
  })

  it('never mixes clocks: a handler-time session ignores later good stamps', () => {
    const { state } = begin({ stamp: 800, now: 1000 })
    expect(state.clock).toBe('handler')
    expect(state.downAt).toBe(1000)
    const next = stepPressSession(state, move(121, 120, 1005, 1020))
    expect(next.state.at).toBe(1020)
  })

  it('stamps each input with its own time, never earlier than the previous input', () => {
    const { state } = begin()
    expect(state.downAt).toBe(1000)
    const { transitions } = run(state, [
      move(121, 120, 1016),
      move(122, 120, 1012),
      up(122, 120, 1040),
    ])
    expect(transitions.map(t => t.at)).toEqual([1016, 1016, 1040])
  })

  it('falls back to handler time for an input whose stamp lies in the future', () => {
    expect(sessionTime('touch', 2000, 1500, 1000)).toBe(1500)
    expect(sessionTime('touch', undefined, 1500, 1000)).toBe(1500)
  })
})

describe('phase and retention', () => {
  it('starts pressed at the touch-down', () => {
    const { state, transitions } = begin()
    expect(state.phase).toBe('pressed')
    expect(transitions).toEqual([{ type: 'press', at: 1000, point: center }])
  })

  it('deactivates past the retention region and reactivates on return', () => {
    const { state, transitions } = run(begin().state, [
      move(140 + 69, 120, 1016), // on the edge: still pressed
      move(140 + 70, 120, 1033), // past it
      move(150, 120, 1050), // back inside
    ])
    expect(transitions.map(t => t.type)).toEqual([
      'move',
      'deactivate',
      'move',
      'reactivate',
      'move',
    ])
    expect(state.phase).toBe('pressed')
  })

  it('activates on a lift inside the retention region, not outside it', () => {
    const inside = run(begin().state, [up(150, 150, 1060)])
    expect(inside.state.phase).toBe('released')
    expect(inside.transitions.at(-1)).toMatchObject({ type: 'end', cause: 'up', fire: true })

    const outside = run(begin().state, [move(300, 120, 1030), up(300, 120, 1060)])
    expect(outside.state.phase).toBe('cancelled')
    expect(outside.transitions.at(-1)).toMatchObject({ type: 'end', cause: 'up', fire: false })
  })

  it('decides the lift by its own position, even with no move before it', () => {
    const { transitions } = run(begin().state, [up(300, 120, 1060)])
    expect(transitions).toEqual([
      { type: 'end', at: 1060, point: { x: 300, y: 120 }, cause: 'up', fire: false },
    ])
  })

  it('uses the target’s own retention (a row keeps none)', () => {
    const { state } = run(begin({ retention: 0 }).state, [move(141, 120, 1016)])
    expect(state.phase).toBe('deactivated')
  })

  it('follows the target when its bounds change', () => {
    const moved = { left: 300, top: 100, right: 340, bottom: 140 }
    const { state } = run(begin({ retention: 0 }).state, [
      { type: 'bounds', bounds: moved },
      move(320, 120, 1016),
    ])
    expect(state.phase).toBe('pressed')
  })

  it('ends without activating on a browser cancel', () => {
    const { state, transitions } = run(begin().state, [
      { type: 'cancel', source: 'pointer', stamp: 1030, now: 1035 },
    ])
    expect(state.phase).toBe('cancelled')
    expect(transitions).toEqual([
      { type: 'end', at: 1030, point: undefined, cause: 'cancel', fire: false },
    ])
  })

  it.each(['hidden', 'blur', 'detached', 'disabled', 'superseded', 'stalled'] as const)(
    'clears at once, without activating, when %s',
    reason => {
      const { state, transitions } = run(begin().state, [
        move(121, 120, 1016),
        { type: 'clear', reason, now: 1035 },
        up(121, 120, 1040),
      ])
      expect(state.phase).toBe('cancelled')
      expect(state.end).toBe('clear')
      expect(transitions.at(-1)).toEqual({
        type: 'end',
        at: 1035,
        point: undefined,
        cause: 'clear',
        reason,
        fire: false,
      })
    },
  )

  it('clears a handed-off session too (a hidden page ends the back swipe’s contact)', () => {
    const { transitions } = run(begin().state, [
      { type: 'claim', owner: 'back-swipe', handoff: { touchIdentifier: 7 }, now: 1030 },
      { type: 'clear', reason: 'hidden', now: 1100 },
    ])
    expect(transitions.at(-1)).toMatchObject({ cause: 'clear', reason: 'hidden' })
  })

  it('is final once ended', () => {
    const { state, transitions } = run(begin().state, [
      up(120, 120, 1040),
      move(121, 120, 1050),
      up(120, 120, 1060),
    ])
    expect(transitions).toHaveLength(1)
    expect(state.at).toBe(1040)
  })
})

describe('claims', () => {
  it('a claim keeps the contact but the press no longer activates', () => {
    const { state, transitions } = run(begin().state, [
      { type: 'claim', owner: 'scroll', now: 1030 },
      move(120, 140, 1040),
      up(120, 140, 1060),
    ])
    expect(transitions.map(t => t.type)).toEqual(['claim', 'move', 'end'])
    expect(transitions.at(-1)).toMatchObject({ cause: 'up', fire: false })
    expect(state.claim).toEqual({ owner: 'scroll', at: 1030, handoff: undefined })
  })

  it('the first claim owns the touch', () => {
    const { state, transitions } = run(begin().state, [
      { type: 'claim', owner: 'menu-hold', now: 1030 },
      { type: 'claim', owner: 'scroll', now: 1040 },
    ])
    expect(transitions).toHaveLength(1)
    expect(state.claim?.owner).toBe('menu-hold')
  })

  it('a hand-off follows the touch stream and ignores the cancelled pointer stream', () => {
    const handoff = { touchIdentifier: 7 }
    const { state, transitions } = run(begin().state, [
      { type: 'claim', owner: 'back-swipe', handoff, now: 1030 },
      { type: 'cancel', source: 'pointer', stamp: 1031, now: 1032 },
      move(200, 120, 1040),
      { type: 'move', point: { x: 220, y: 120 }, source: 'touch', stamp: 1050, now: 1052 },
      { type: 'up', point: { x: 240, y: 120 }, source: 'touch', stamp: 1070, now: 1072 },
    ])
    expect(transitions.map(t => t.type)).toEqual(['claim', 'deactivate', 'move', 'end'])
    expect(transitions.at(-1)).toMatchObject({ at: 1070, cause: 'up', fire: false })
    expect(state.phase).toBe('cancelled')
  })

  it('a hand-off ends when its gesture retires the touch', () => {
    const { transitions } = run(begin().state, [
      { type: 'claim', owner: 'back-swipe', handoff: { touchIdentifier: 7 }, now: 1030 },
      { type: 'retire', now: 1200 },
    ])
    expect(transitions.at(-1)).toEqual({
      type: 'end',
      at: 1200,
      point: undefined,
      cause: 'gesture',
      fire: false,
    })
  })

  it('retirement means nothing without a hand-off', () => {
    const { transitions } = run(begin().state, [{ type: 'retire', now: 1200 }])
    expect(transitions).toEqual([])
  })
})

describe('claim order (first claim wins)', () => {
  it('scroll, then the back swipe: the back swipe changes nothing; the pointer stream still ends it', () => {
    const { state, transitions } = run(begin().state, [
      { type: 'claim', owner: 'scroll', now: 1030 },
      { type: 'claim', owner: 'back-swipe', handoff: { touchIdentifier: 7 }, now: 1060 },
      { type: 'move', point: { x: 200, y: 120 }, source: 'touch', stamp: 1070, now: 1072 },
      { type: 'cancel', source: 'pointer', stamp: 1080, now: 1082 },
    ])
    expect(state.claim?.owner).toBe('scroll')
    expect(transitions.map(t => t.type)).toEqual(['claim', 'end'])
    expect(transitions.at(-1)).toMatchObject({ cause: 'cancel', fire: false })
  })

  it('a menu hold, then a scroll: the scroll changes nothing', () => {
    const { state, transitions } = run(begin().state, [
      { type: 'claim', owner: 'menu-hold', now: 1120 },
      { type: 'claim', owner: 'scroll', now: 1200 },
      up(120, 300, 1300),
    ])
    expect(state.claim?.owner).toBe('menu-hold')
    expect(transitions.map(t => t.type)).toEqual(['claim', 'end'])
    expect(transitions.at(-1)).toMatchObject({ fire: false })
  })

  it('a thumb’s drag, then a scroll: the scroll changes nothing and the thumb keeps the finger', () => {
    const { state, transitions } = run(begin().state, [
      move(130, 120, 1016),
      { type: 'claim', owner: 'thumb', now: 1020 },
      { type: 'claim', owner: 'scroll', now: 1040 },
      move(160, 122, 1050),
    ])
    expect(state.claim?.owner).toBe('thumb')
    expect(transitions.map(t => t.type)).toEqual(['move', 'claim', 'move'])
  })

  it('a scroll before the thumb’s drag is recognized owns the touch', () => {
    const { state } = run(begin().state, [
      { type: 'claim', owner: 'scroll', now: 1030 },
      { type: 'claim', owner: 'thumb', now: 1040 },
    ])
    expect(state.claim?.owner).toBe('scroll')
  })

  it('a navigation starting under the finger claims the touch, unless the back swipe already has it', () => {
    const navigated = run(begin().state, [
      { type: 'claim', owner: 'navigation', now: 1100 },
      up(120, 120, 1200),
    ])
    expect(navigated.state.claim?.owner).toBe('navigation')
    expect(navigated.transitions.at(-1)).toMatchObject({ cause: 'up', fire: false })

    const swiped = run(begin().state, [
      { type: 'claim', owner: 'back-swipe', handoff: { touchIdentifier: 7 }, now: 1030 },
      { type: 'claim', owner: 'navigation', now: 1040 },
    ])
    expect(swiped.state.claim?.owner).toBe('back-swipe')
  })
})

describe('region clock', () => {
  it('orders one region’s inputs across touches (a toolbar group’s members)', () => {
    const clock = createRegionClock()
    // Member A's touch ran on handler time: its release is stamped late.
    expect(clock.stamp('group', 1000)).toBe(1000)
    expect(clock.stamp('group', 1090)).toBe(1090)
    // Member B's press on its own time is older than A's release; it still goes out after it.
    expect(clock.stamp('group', 1060)).toBe(1090)
    // Other regions keep their own times.
    expect(clock.stamp('other', 1060)).toBe(1060)
    clock.forget('group')
    expect(clock.stamp('group', 1060)).toBe(1060)
  })
})

describe('second finger', () => {
  it('keeps today’s behaviour until native evidence decides: only the first finger presses', () => {
    expect(SECOND_FINGER_RULE).toEqual({ 'same-region': 'ignore', elsewhere: 'ignore' })
    expect(decideSecondFinger('same-region')).toBe('ignore')
    expect(decideSecondFinger('elsewhere')).toBe('ignore')
  })

  it('is one replaceable table', () => {
    expect(
      decideSecondFinger('same-region', { 'same-region': 'take-over', elsewhere: 'own-session' }),
    ).toBe('take-over')
  })
})
