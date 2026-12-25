import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const wt = 'C:/Users/88/Desktop/web/wt-dsh-icon-visual-1225'
const dir = path.join(wt, 'deliverables/design/w926-fixture')
const req = createRequire(path.join(wt, 'node_modules/.pnpm/playwright-core@1.66.1/node_modules/playwright-core/package.json'))
const pw = req('playwright-core')
const browser = await pw.chromium.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
  args: ['--disable-gpu', '--no-first-run'],
})
for (const stage of ['before', 'after']) {
  for (const [w, h] of [[390, 844], [1280, 900]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })
    const page = await ctx.newPage()
    await page.goto(pathToFileURL(path.join(dir, `${stage}.html`)).href, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts.ready)
    const probe = await page.locator('#probe').textContent()
    const png = path.join(dir, `${stage}-${w}.png`)
    await page.screenshot({ path: png, fullPage: false })
    console.log(`SHOT=${stage}-${w} SIZE=${w}x${h} PROBE:\n${probe}\n---`)
    await ctx.close()
  }
}
await browser.close()
console.log('SHOTS_DONE')
