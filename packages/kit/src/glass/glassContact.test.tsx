// @vitest-environment happy-dom
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlassInteraction } from '../../../glass/dist/rendererContract.js'

// Label animations are not under test here (happy-dom rejects cancelled animations).
vi.mock('./pressHighlight.ts', () => ({ glassPressHighlight: () => {}, glassPressScale: () => 1 }))
const { GlassBackground, GlassButton, GlassEffect, ToolbarGroup } =
  await import('./GlassEffect.tsx')
const { MaterialEffectContext } = await import('./liquidContext.ts')
const { GlassRegionRegistry } = await import('../../../glass/dist/regionRegistry.js')
const { Glass } = await import('../../../glass/dist/regions.js')
const { Pressable } = await import('../press/Pressable.tsx')
const { horizontalDragBlocksBack } = await import('../navigation/horizontalDrag.ts')
const { InteractiveContact, GLASS_CONTACT_REST } =
  await import('../../../glass/dist/lens/interactiveContact.js')
const { GLASS_CONTACT_PHYSICS } = await import('../../../glass/dist/contactPhysics.js')

const mounted: Array<() => void> = []
afterEach(() => {
  for (const dispose of mounted.splice(0)) dispose()
  vi.unstubAllGlobals()
})

function mount(node: ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const host = document.createElement('div')
  const root = createRoot(host)
  const regions = new GlassRegionRegistry()
  const inputs: GlassInteraction[] = []
  vi.spyOn(regions, 'interact').mockImplementation(input => void inputs.push(input))
  document.body.append(host)
  mounted.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  act(() =>
    root.render(
      <MaterialEffectContext value={{ backend: 'webgpu', regions, ready: true, registerTabs() {} }}>
        {node}
      </MaterialEffectContext>,
    ),
  )
  return { host, inputs }
}

function pointer(type: string, target: Element, clientX: number) {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 3,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        clientX,
        clientY: 20,
      }),
    )
  })
}

const noop = () => {}
const surfaces: Record<string, { node: ReactNode; touch: string; yieldsBack?: boolean }> = {
  'glass Button (icon-only circle)': {
    node: (
      <GlassButton shape="circle" iconOnly aria-label="Add" onPress={noop}>
        +
      </GlassButton>
    ),
    touch: 'button',
    yieldsBack: true,
  },
  'glass Button (capsule label)': {
    node: <GlassButton onPress={noop}>Send</GlassButton>,
    touch: 'button',
    yieldsBack: true,
  },
  'menu trigger': {
    node: (
      <GlassButton aria-haspopup="menu" onPress={noop}>
        More
      </GlassButton>
    ),
    touch: 'button',
  },
  'text field': {
    node: (
      <GlassEffect glass={Glass.regular.interactive()}>
        <textarea aria-label="Message" />
      </GlassEffect>
    ),
    touch: '[data-satin-glass-effect]',
  },
  'toolbar group': {
    node: (
      <ToolbarGroup>
        <Pressable onPress={noop}>Bold</Pressable>
      </ToolbarGroup>
    ),
    touch: 'button',
  },
  'chrome button (back, close, sidebar)': {
    node: (
      <Pressable aria-label="Back" onPress={noop}>
        <span>
          <GlassBackground shape="circle" interactive />
          <span>‹</span>
        </span>
      </Pressable>
    ),
    touch: 'button',
  },
}

it.each(Object.keys(surfaces))(
  '%s: the glass tracks the finger through the drag, past the tap retention',
  name => {
    const { node, touch, yieldsBack } = surfaces[name]!
    const { host, inputs } = mount(node)
    const target = host.querySelector(touch)!
    pointer('pointerdown', target, 10)
    // Far beyond the button's 69 pt tap retention: the tap is cancelled, the glass still follows.
    pointer('pointermove', document.body, 60)
    pointer('pointermove', document.body, 160)
    pointer('pointerup', document.body, 160)
    const phases = inputs.map(input => input.phase)
    expect(phases).toEqual(['pressed', 'dragging', 'dragging', 'releasing'])
    const drags = inputs.filter(input => input.phase === 'dragging')
    expect(drags.map(input => input.contact?.x)).toEqual([60, 160])
    // Native: a drag that starts on a content glass button may become the back swipe
    // (GLASS_BACK_SWIPE, owner decision Oct 13); every other interactive glass owns it.
    expect(horizontalDragBlocksBack(target)).toBe(!yieldsBack)
  },
)

it('the innermost interactive glass owns a touch', () => {
  const { host, inputs } = mount(
    <GlassEffect glass={Glass.regular.interactive()}>
      <GlassButton onPress={noop}>Inner</GlassButton>
    </GlassEffect>,
  )
  pointer('pointerdown', host.querySelector('button')!, 10)
  pointer('pointerup', document.body, 10)
  expect(new Set(inputs.map(input => input.regionId)).size).toBe(1)
})

/** Interactive glass receives contact only through the one primitive (glassContact.ts). */
it('no interactive glass surface relays a press to the renderer outside the contact path', () => {
  const sourceRoot = join(import.meta.dirname, '..')
  const files: string[] = []
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path)
    }
  }
  walk(sourceRoot)
  // Callers of the renderer's interaction input. GlassEffect sends only from its GlassContacts;
  // the menu panel and the Toggle/Slider thumb lenses are their own measured contacts.
  const allowed = new Set([
    'glass/GlassEffect.tsx',
    'glass/menuPresenter.tsx',
    'glass/ControlLens.tsx',
  ])
  const callers = files
    .filter(file => /regions\??\.interact\(/.test(readFileSync(file, 'utf8')))
    .map(file => relative(sourceRoot, file))
  expect(callers.filter(file => !allowed.has(file))).toEqual([])
  const glassEffect = readFileSync(join(sourceRoot, 'glass/GlassEffect.tsx'), 'utf8')
  // The old second path: a press state relayed from the control as a prop.
  expect(glassEffect).not.toMatch(/interactionState|onPressStateChange/)
  // GlassEffect's own contact, GlassBackground's bar button and its segmented thumb.
  expect(glassEffect.match(/new GlassContact\(/g)).toHaveLength(3)
})

/**
 * A touch event stamped at `stampMs` (page clock; 'none' = no stamp) whose handler runs at
 * `nowMs`. Returns both on the epoch clock.
 */
function touchAt(
  type: string,
  target: Element,
  clientX: number,
  stampMs: number | 'none',
  nowMs: number,
) {
  const event = new PointerEvent(type, {
    bubbles: true,
    pointerId: 3,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX,
    clientY: 20,
  })
  Object.defineProperty(event, 'timeStamp', { value: stampMs === 'none' ? 0 : stampMs })
  const now = vi.spyOn(performance, 'now').mockReturnValue(nowMs)
  act(() => void target.dispatchEvent(event))
  now.mockRestore()
  return stampMs === 'none' ? undefined : performance.timeOrigin + stampMs
}
const epochAt = (ms: number) => performance.timeOrigin + ms

/** Feeds a contact's inputs to the renderer's contact model, as the renderer does. */
function rendererContact(inputs: readonly GlassInteraction[], kind: 'button' | 'surface') {
  const contact = new InteractiveContact(GLASS_CONTACT_PHYSICS[kind])
  for (const input of inputs) contact.input(input)
  return contact
}
/** The renderer draws the contact at 60 Hz from the press; 2 s after the release it is idle. */
function expectIdleAfterRelease(inputs: readonly GlassInteraction[]) {
  const released = inputs.at(-1)!
  expect(released.phase).toBe('releasing')
  for (const kind of ['button', 'surface'] as const) {
    const contact = rendererContact(inputs, kind)
    const later = released.epoch + 2000
    for (let at = inputs[0]!.epoch; at < later; at += 1000 / 60) {
      contact.pose(at)
      contact.light.sample('light', at)
    }
    expect(contact.needsFrame(later)).toBe(false)
    expect(contact.pose(later)).toEqual(GLASS_CONTACT_REST)
    expect(contact.light.sample('light', later)?.intensity ?? 0).toBe(0)
  }
}

it('one contact carries the touch’s own times, in order, and the renderer lets it go', () => {
  const { host, inputs } = mount(<GlassButton onPress={noop}>Send</GlassButton>)
  const button = host.querySelector('button')!
  // The down waited 40 ms. A small move (stamped 1100) and the lift (stamped 1120) both waited
  // behind one main-thread block (a menu's preparation) and ran at 1130 and 1131.
  const down = touchAt('pointerdown', button, 10, 1000, 1040)
  const move = touchAt('pointermove', document.body, 13, 1100, 1130)
  const up = touchAt('pointerup', document.body, 13, 1120, 1131)
  expect(inputs.map(input => input.phase)).toEqual(['pressed', 'dragging', 'releasing'])
  expect(inputs.map(input => input.epoch)).toEqual([down, move, up])
  expectIdleAfterRelease(inputs)
})

it('a stale touch-down puts the whole contact on handler time', () => {
  const { host, inputs } = mount(<GlassButton onPress={noop}>Send</GlassButton>)
  const button = host.querySelector('button')!
  // A tap during a 150 ms block: the down is 150 ms old when handled (not trusted), the lift
  // 91 ms old. Both take the time they were handled, so the release is not older than the press.
  touchAt('pointerdown', button, 10, 0.5, 150)
  touchAt('pointerup', document.body, 10, 60, 151)
  expect(inputs.map(input => input.epoch)).toEqual([epochAt(150), epochAt(151)])
  expectIdleAfterRelease(inputs)
})

it('a missing touch time puts the contact on handler time; no input is older than the last', () => {
  const { host, inputs } = mount(<GlassButton onPress={noop}>Send</GlassButton>)
  const button = host.querySelector('button')!
  touchAt('pointerdown', button, 10, 'none', 500)
  touchAt('pointerup', document.body, 10, 'none', 560)
  expect(inputs.map(input => input.epoch)).toEqual([epochAt(500), epochAt(560)])
  // The next press's own time (555) lies before the last input this glass sent (560).
  touchAt('pointerdown', button, 10, 555, 600)
  touchAt('pointerup', document.body, 10, 640, 650)
  expect(inputs.slice(2).map(input => input.epoch)).toEqual([epochAt(560), epochAt(640)])
  expectIdleAfterRelease(inputs)
})

it('drag off and back: the glass follows the finger and keeps its press until the lift', () => {
  const { host, inputs } = mount(<GlassButton onPress={noop}>Send</GlassButton>)
  const button = host.querySelector('button')!
  touchAt('pointerdown', button, 10, 1000, 1004)
  touchAt('pointermove', document.body, 400, 1100, 1104)
  touchAt('pointermove', document.body, 12, 1300, 1304)
  touchAt('pointerup', document.body, 12, 1400, 1404)
  // GLASS_DRAG_OFF is 'hold': leaving and re-entering retention sends nothing of its own.
  expect(inputs.map(input => input.phase)).toEqual(['pressed', 'dragging', 'dragging', 'releasing'])
})

it('a clear sends the glass to rest at once (window blur)', () => {
  const { host, inputs } = mount(<GlassButton onPress={noop}>Send</GlassButton>)
  touchAt('pointerdown', host.querySelector('button')!, 10, 1000, 1004)
  act(() => void window.dispatchEvent(new Event('blur')))
  expect(inputs.map(input => input.phase)).toEqual(['pressed', 'rest'])
})

it('a toolbar group member pressed after a late-handled release is not dropped (region clock)', () => {
  const { host, inputs } = mount(
    <ToolbarGroup>
      <Pressable onPress={noop}>Bold</Pressable>
      <Pressable onPress={noop}>Italic</Pressable>
    </ToolbarGroup>,
  )
  const [bold, italic] = host.querySelectorAll('button')
  // The first tap's down was 150 ms old (handler time): its lift is stamped when handled, 1131.
  touchAt('pointerdown', bold!, 10, 900, 1050)
  touchAt('pointerup', document.body, 10, 1110, 1131)
  // The next finger lands on Italic at 1120 by its own time, before that stamp.
  touchAt('pointerdown', italic!, 40, 1120, 1135)
  touchAt('pointerup', document.body, 40, 1200, 1204)
  expect(new Set(inputs.map(input => input.regionId)).size).toBe(1)
  expect(inputs.map(input => input.phase)).toEqual(['pressed', 'releasing', 'pressed', 'releasing'])
  // The press goes out at the region's last time, 11 ms after its own, instead of being older
  // than the release the renderer has already seen.
  expect(inputs.map(input => input.epoch)).toEqual([
    epochAt(1050),
    epochAt(1131),
    epochAt(1131),
    epochAt(1200),
  ])
})

it('the page hidden sends the glass to rest at once', () => {
  const { host, inputs } = mount(<GlassButton onPress={noop}>Send</GlassButton>)
  touchAt('pointerdown', host.querySelector('button')!, 10, 1000, 1004)
  const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
  hidden.mockRestore()
  expect(inputs.map(input => input.phase)).toEqual(['pressed', 'rest'])
})

it('a chrome button disabled after the last move: the lift puts the glass at rest, no spring', () => {
  const { host, inputs } = mount(surfaces['chrome button (back, close, sidebar)']!.node)
  const button = host.querySelector('button')!
  touchAt('pointerdown', button, 10, 1000, 1004)
  touchAt('pointermove', document.body, 12, 1050, 1054)
  // The session's observer hears aria-disabled a microtask later; the synchronous lift comes first,
  // and its own check sees it.
  button.setAttribute('aria-disabled', 'true')
  touchAt('pointerup', document.body, 12, 1100, 1104)
  expect(inputs.map(input => input.phase)).toEqual(['pressed', 'dragging', 'rest'])
})

it('a finger on a glass a pen holds takes the glass; the pen’s touch goes on without it', async () => {
  const { GlassContact } = await import('./glassContact.ts')
  const { pressSessionFor } = await import('../press/session/registry.ts')
  const phases: string[] = []
  const contact = new GlassContact({ send: phase => void phases.push(phase) })
  const target = document.createElement('button')
  document.body.append(target)
  const down = (pointerId: number, pointerType: string) => {
    const event = new PointerEvent('pointerdown', {
      pointerId,
      pointerType,
      isPrimary: true,
      button: 0,
    })
    contact.down(event, target)
    return event
  }
  const pen = down(2, 'pen')
  // A finger is another pointer type: its down does not supersede the pen's session, so the
  // view lets the pen's touch go itself (rest) before it takes the finger's.
  const finger = down(3, 'touch')
  expect(phases).toEqual(['pressed', 'rest', 'pressed'])
  expect(pressSessionFor(pen)?.state().end).toBeUndefined()
  const move = (pointerId: number, pointerType: string) =>
    act(() => {
      document.dispatchEvent(
        new PointerEvent('pointermove', { pointerId, pointerType, isPrimary: true, clientX: 30 }),
      )
    })
  move(2, 'pen')
  expect(phases).toEqual(['pressed', 'rest', 'pressed'])
  move(3, 'touch')
  expect(phases.at(-1)).toBe('dragging')
  expect(pressSessionFor(finger)?.state().end).toBeUndefined()
  contact.end('rest')
  target.remove()
})

it('a view that ends its own contact leaves the touch’s session to the touch', async () => {
  const { GlassContact } = await import('./glassContact.ts')
  const { pressSessionFor } = await import('../press/session/registry.ts')
  const sent: Array<[string, string | undefined]> = []
  const contact = new GlassContact({ send: (phase, _p, _e, end) => void sent.push([phase, end]) })
  const target = document.createElement('button')
  document.body.append(target)
  const event = new PointerEvent('pointerdown', {
    pointerId: 6,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
  })
  contact.down(event, target)
  // A Toggle that gives its touch up to a vertical scroll ends its view; the touch goes on.
  contact.end('rest')
  expect(sent).toEqual([
    ['pressed', undefined],
    ['rest', 'clear'],
  ])
  const session = pressSessionFor(event)
  expect(session?.state().end).toBeUndefined()
  act(() => {
    document.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 6, pointerType: 'touch', isPrimary: true }),
    )
  })
  expect(session?.state().end).toBe('up')
  target.remove()
})
