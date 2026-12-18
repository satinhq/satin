import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { VStack } from '../src/content/content.tsx'
import { ProgressView } from '../src/controls/ProgressView.tsx'
import { List, NavigationRow, Section } from '../src/list-form/ListForm.tsx'

// happy-dom exposes the specified width but cannot lay out the track.
// Use Playwright's installed browser or the system Chrome on Ubuntu and macOS.
const executablePath =
  process.env.CHROMIUM_EXECUTABLE_PATH ??
  [
    chromium.executablePath(),
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(path => existsSync(path))

it.skipIf(!executablePath)(
  'fills a grouped navigation label even with a short title and caption',
  async () => {
    const markup = renderToStaticMarkup(
      <List id="accounts">
        <Section header="Usage">
          <NavigationRow
            label={
              <VStack alignment="leading" spacing={8}>
                Account
                <ProgressView value={0.42} aria-label="42% used" />
                Weekly
              </VStack>
            }
          />
        </Section>
      </List>,
    )
    const browser = await chromium.launch({ executablePath })
    try {
      const page = await browser.newPage()
      await page.setContent(`<!doctype html><body data-satin-document="true">${markup}</body>`)
      await page.addStyleTag({ path: fileURLToPath(new URL('../src/styles.css', import.meta.url)) })
      const label = page.locator('[data-satin-list="insetGrouped"] [data-satin-row-label]')
      let previousWidth = 0
      for (const width of [375, 430]) {
        await page.setViewportSize({ width, height: 840 })
        const box = await label.boundingBox()
        const track = await label.locator('[data-satin-progress-track]').boundingBox()
        expect(track!.width).toBeGreaterThan(previousWidth)
        previousWidth = track!.width
        expect(box!.width).toBeGreaterThan(width / 2)
        expect(track!.x).toBeCloseTo(box!.x, 0)
        expect(track!.width).toBeCloseTo(box!.width, 0)
        expect(track!.height).toBe(4)
      }
    } finally {
      await browser.close()
    }
  },
  15000,
)
