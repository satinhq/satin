// Development check only. Run with node packages/kit/scripts/segmented-picker.browser.mjs.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const entry = root + 'mailbox.tsx'
const fixture = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { List, Picker, Section } from './src/index.ts'
const options = ['Important', 'Other', 'All'].map(id => ({id, label: id}))
function Mailbox() {
  const [value, set] = useState('Important')
  window.select = set
  return <List id="mail" listStyle="plain" style={{height: 500}}>
    <Section>
      <Picker label="Filter" pickerStyle="segmented" options={options} selection={value}
        onSelectionChange={id => {
          const pill = document.querySelector('[aria-label=Filter] [role=presentation]')
          window.atChange = pill.getBoundingClientRect().x
          window.changes.push(id)
          if (window.decline) return
          const end = performance.now() + 200
          while (performance.now() < end) {}
          set(id)
        }} />
      <div style={{height: 1200}}>{value}</div>
    </Section>
  </List>
}
window.changes = []
createRoot(document.body).render(<Mailbox />)
`
const result = await build({
  root,
  resolve: {
    alias: {
      '@satinhq/glass/internal': root + '../glass/src/internal.ts',
      '@satinhq/glass': root + '../glass/src/index.ts',
    },
  },
  configFile: false,
  logLevel: 'error',
  plugins: [
    {
      name: 'mailbox',
      resolveId: id => (id === entry ? entry : null),
      load: id => (id === entry ? fixture : null),
    },
  ],
  build: { write: false, lib: { entry, formats: ['iife'], name: 'Mailbox' } },
  define: { 'process.env.NODE_ENV': '"production"' },
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 400, height: 600 }, hasTouch: true })
  page.on('pageerror', error => console.error(error))
  await page.setContent('<!doctype html><body style="margin:0"></body>')
  await page.addStyleTag({ content: await readFile(root + 'src/styles.css', 'utf8') })
  await page.addScriptTag({ content: (result[0] ?? result).output[0].code })
  page.setDefaultTimeout(4000)
  const group = page.getByRole('group', { name: 'Filter' })
  const pill = group.locator('[role=presentation]')
  const button = name => group.getByRole('button', { name })
  const x = async locator => (await locator.boundingBox()).x
  const start = await x(pill)
  const end = (await x(button('All'))) + 2
  const settled = async name => {
    await page.waitForFunction(
      name => document.querySelector('[aria-pressed=true]')?.textContent === name,
      name,
    )
    await pill.evaluate(async el => {
      await Promise.all(el.getAnimations().map(a => a.finished))
    })
    assert.ok(Math.abs((await x(pill)) - (await x(button(name))) - 2) < 1)
  }
  await button('All').tap()
  await settled('All')
  const atChange = await page.evaluate(() => window.atChange)
  assert.ok(atChange > start && atChange < end, JSON.stringify({ start, atChange, end }))
  await page.evaluate(() => {
    window.decline = true
    window.atChange = null
  })
  await button('Important').click()
  await page.waitForFunction(() => window.atChange !== null)
  await settled('All')
  // Two clicks before paint must not queue an obsolete callback.
  await group.evaluate(el => {
    window.decline = false
    const buttons = el.querySelectorAll('[role=button]')
    buttons[0].click()
    buttons[1].click()
  })
  await settled('Other')
  assert.deepEqual(await page.evaluate(() => window.changes), ['All', 'Important', 'Other'])
  // An external update while the preview is awaiting paint supersedes the tap.
  await button('All').evaluate(el => {
    el.click()
    window.select('Important')
  })
  await settled('Important')
  await page.evaluate(
    () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  assert.equal(await page.evaluate(() => window.changes.length), 3)
  // Freeze an app-driven transition over the destination and check the label's paint order.
  await pill.evaluate(async el => {
    window.select('All')
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const animation = el.getAnimations()[0]
    animation.pause()
    animation.currentTime = 300
  })
  assert.ok((await x(pill)) > end - 60 && (await x(pill)) < end)
  const image = await button('All').screenshot()
  const ink = await page.evaluate(async data => {
    const label = new Image()
    label.src = 'data:image/png;base64,' + data
    await label.decode()
    const canvas = document.createElement('canvas')
    canvas.width = label.width
    canvas.height = label.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(label, 0, 0)
    // Inspect the text area, away from the track, border and pill edges.
    const pixels = ctx.getImageData(label.width / 2 - 12, label.height / 2 - 8, 24, 16).data
    return pixels.filter((channel, i) => i % 4 === 0 && channel < 100).length
  }, image.toString('base64'))
  assert.ok(ink > 0, 'All must remain visible over the moving pill')
  await page.evaluate(() => window.select('Important'))
  await settled('Important')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => {
    window.decline = false
  })
  await button('Other').tap()
  await settled('Other')
  assert.equal(await pill.evaluate(el => getComputedStyle(el).transitionDuration), '0s')
  const { x: left, y, width, height } = await group.boundingBox()
  const session = await page.context().newCDPSession(page)
  const touch = (type, dy) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: left + width / 2, y: y + height / 2 - dy }],
    })
  await touch('touchStart', 0)
  for (const dy of [10, 20, 30, 40, 50]) await touch('touchMove', dy)
  await touch('touchEnd')
  await page.waitForFunction(({ el, y }) => el.getBoundingClientRect().y < y - 5, {
    el: await group.elementHandle(),
    y,
  })
  console.log('Segmented picker passed', { start, atChange, end })
} finally {
  await browser.close()
}
