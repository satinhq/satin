import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createLogger, resolveConfig } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import { defineSatinApp } from './definition.ts'
import { iconConversionProblems, iconConversionWarning } from './iconConversion.ts'
import { generateAppIcons } from './icons.ts'
import { satinAppFixtures } from './vite.ts'

const star = 'M512 190 606 400 834 424 662 576 712 800 512 684 312 800 362 576 190 424 418 400Z'
const symbol = (fill = '#fff', extra = '') => `<path d="${star}" fill="${fill}" ${extra}/>`
const dot = '<circle cx="512" cy="530" r="110" fill="#ffb020"/>'
const ring = (width: number) =>
  `<circle cx="512" cy="512" r="290" fill="none" stroke="#fff" stroke-width="${width}"/>`
const gradient = (id: string, x2: number, y2: number, from: string, to: string) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">` +
  `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`
const blur = '<filter id="blur"><feGaussianBlur stdDeviation="50"/></filter>'
const glow = symbol('#fff', 'filter="url(#blur)"')

/** Draws an icon the way an app would supply it: a 512 px PNG. */
function icon({ background = '#1f6feb', defs = '', art = symbol() }) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="512" height="512">' +
    `<defs>${defs}</defs><rect width="1024" height="1024" fill="${background}"/>${art}</svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

const gradientIcon = (x2: number, y2: number, art?: string, defs = '') =>
  icon({
    background: 'url(#background)',
    defs: gradient('background', x2, y2, '#4aa3ff', '#0a3fb0') + defs,
    art,
  })

describe('icon conversion check', () => {
  it('accepts the example in the design guide, built from its SVG source', async () => {
    const guide = await readFile(
      new URL('../../../../skills/satin-design/references/app-icon.md', import.meta.url),
      'utf8',
    )
    const svg = guide.match(/```svg\n([\s\S]*?)```/)![1]!
    const icons = await generateAppIcons(Buffer.from(svg))
    expect([...icons.keys()]).toEqual([180, 192, 512])
    expect(await iconConversionProblems(icons.get(180)!)).toEqual([])
  })

  it.each([
    ['a filled symbol on a solid color', () => icon({})],
    ['a white filled symbol on a top-to-bottom gradient', () => gradientIcon(0, 1)],
    ['several flat colors on a solid background', () => icon({ art: symbol() + dot })],
    [
      'a flat tone close to the background color',
      () => icon({ art: `<circle cx="512" cy="512" r="380" fill="#3179f0"/>${symbol()}${dot}` }),
    ],
    [
      'shading inside the symbol',
      () =>
        icon({
          defs: gradient('shade', 0, 1, '#fff', '#ffb84d'),
          art: symbol('url(#shade)'),
        }),
    ],
    [
      'a flat scene that reaches the edges',
      () =>
        icon({
          art:
            '<path d="M0 400H1024V620H0Z" fill="#fff"/>' +
            `<path d="M0 620H1024V1024H0Z" fill="#ffb020"/>${symbol('#fff3d1')}`,
        }),
    ],
    ['lines about 5% as wide as the icon', () => icon({ art: ring(60) })],
    [
      'an icon that was already cut to a rounded square',
      () =>
        icon({
          background: '#000',
          art: `<rect width="1024" height="1024" rx="230" fill="#1f6feb"/>${symbol()}`,
        }),
    ],
  ])('accepts %s', async (_, draw) => {
    expect(await iconConversionProblems(await draw())).toEqual([])
  })

  it.each([
    ['a diagonal gradient', () => gradientIcon(1, 1), ['changes from side to side']],
    ['a side-to-side gradient', () => gradientIcon(1, 0), ['changes from side to side']],
    [
      'a colored symbol on a gradient',
      () => gradientIcon(0, 1, symbol('#ffb020')),
      ['make the whole symbol plain white'],
    ],
    [
      'a white symbol with a colored part on a gradient',
      () => gradientIcon(0, 1, symbol() + dot),
      ['make the whole symbol plain white'],
    ],
    [
      'an outline on a gradient',
      () => gradientIcon(0, 1, symbol('none', 'stroke="#fff" stroke-width="52"')),
      ['An outlined symbol sits on a gradient'],
    ],
    [
      'a glow over a gradient',
      () => gradientIcon(0, 1, glow + symbol(), blur),
      ['covers part of the background'],
    ],
    [
      'a glow around a multicolored symbol',
      () => icon({ defs: blur, art: glow + symbol() + dot }),
      ['fades into the background'],
    ],
    [
      'a multicolored symbol that fades out at one end',
      () =>
        icon({
          defs: gradient('fade', 0, 1, '#fff', '#1f6feb'),
          art: '<rect x="250" y="250" width="524" height="524" rx="90" fill="url(#fade)"/>',
        }),
      ['fades into the background'],
    ],
    ['lines that are a little too thin', () => icon({ art: ring(44) }), ['thin lines']],
    ['very thin lines', () => icon({ art: ring(24) }), ['thin lines']],
    [
      'small details on a bold symbol',
      () =>
        icon({
          art:
            '<rect x="262" y="262" width="300" height="500" rx="60" fill="#fff"/>' +
            Array.from(
              { length: 8 },
              (_, i) => `<rect x="562" y="${280 + i * 60}" width="220" height="22" fill="#fff"/>`,
            ).join(''),
        }),
      ['thin lines or small details'],
    ],
    [
      'a tiny symbol',
      () => icon({ art: '<circle cx="512" cy="512" r="60" fill="#fff"/>' }),
      ['too small'],
    ],
    ['a blank icon', () => icon({ art: '' }), ['looks blank']],
    ['a symbol that can barely be seen', () => icon({ art: symbol('#2270ec') }), ['looks blank']],
  ])('explains %s, and gives no other reason', async (_, draw, reasons) => {
    const problems = await iconConversionProblems(await draw())
    expect(problems).toHaveLength(reasons.length)
    for (const [index, reason] of reasons.entries()) expect(problems[index]).toContain(reason)
  })

  it('reads dark artwork on transparency as blank, because transparency turns black', async () => {
    const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${symbol('#000')}</svg>`
    const problems = await iconConversionProblems(await sharp(Buffer.from(art)).png().toBuffer())
    expect(problems.join('\n')).toContain('transparent areas turn black')
  })

  it('names the app and file, and ignores a file that is not an image', async () => {
    const warning = await iconConversionWarning('Notes', '/icon-180.png', await gradientIcon(1, 1))
    expect(warning).toContain('Notes: /icon-180.png')
    expect(warning).toContain('does not stop the build')
    expect(await iconConversionWarning('Notes', '/icon-180.png', await icon({}))).toBeUndefined()
    expect(
      await iconConversionWarning('Notes', '/icon-180.png', Buffer.from('not an image')),
    ).toBeUndefined()
  })
})

describe('icon conversion warning in a build', () => {
  let root: string | undefined
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
    root = undefined
  })

  /** Resolves a Vite config with two app definitions that share one icon, and returns warnings. */
  async function iconWarnings(
    command: 'build' | 'serve',
    files: Record<string, Buffer>,
    icons: Pick<Parameters<typeof defineSatinApp>[0], 'icons' | 'iconSource'>,
  ) {
    root = await mkdtemp(join(tmpdir(), 'satin-icon-'))
    await mkdir(join(root, 'public'))
    for (const [name, bytes] of Object.entries(files))
      await writeFile(join(root, 'public', name), bytes)
    const app = defineSatinApp({
      id: '/sub/',
      name: 'Notes',
      shortName: 'Notes',
      description: 'Notes',
      scope: '/sub/',
      startRoute: '/sub/',
      appearance: { background: '#ffffff', darkLaunch: 'match-light' },
      orientations: { supported: ['portrait', 'landscape'], fallback: 'none' },
      connectivity: 'local',
      capabilities: [],
      updateActivation: 'cold-launch',
      appShell: { additionalPrecache: [] },
      ...icons,
    })
    const warnings: string[] = []
    const customLogger = { ...createLogger('silent'), warn: (text: string) => warnings.push(text) }
    await resolveConfig(
      {
        root,
        base: '/sub/',
        configFile: false,
        customLogger,
        plugins: [
          satinAppFixtures([
            { app, query: { fixture: 'other' } },
            { app, query: {} },
          ]),
        ],
      },
      command,
    )
    return warnings.filter(text => text.includes('[Satin app icon]'))
  }

  const png = (size: number) =>
    ({ src: `/sub/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png' }) as const

  it('warns once for a supplied icon that two definitions share', async () => {
    const files = { 'icon-180.png': await gradientIcon(1, 1) }
    const warnings = await iconWarnings('build', files, { icons: [png(180)] })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('Notes: /sub/icon-180.png')
  })

  it('checks the icon made from one source image', async () => {
    const files = { 'source.png': await gradientIcon(1, 1) }
    const icons = { icons: [png(180), png(512)], iconSource: '/sub/source.png' }
    expect(await iconWarnings('build', files, icons)).toHaveLength(1)
  })

  it('stays quiet for a good icon and in the dev server', async () => {
    const good = { 'icon-180.png': await icon({}) }
    expect(await iconWarnings('build', good, { icons: [png(180)] })).toEqual([])
    await rm(root!, { recursive: true, force: true })
    const bad = { 'icon-180.png': await gradientIcon(1, 1) }
    expect(await iconWarnings('serve', bad, { icons: [png(180)] })).toEqual([])
  })
})
