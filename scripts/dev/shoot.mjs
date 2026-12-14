// Drives the running dev server through a typical session and saves screenshots.
//   node scripts/dev/shoot.mjs <output folder> [item to search for]
// Needs Chrome; set CHROME to its path if it is not in the default location.
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const out = process.argv[2] ?? 'shots'
const query = process.argv[3] ?? 'lv machine hull'
const origin = process.env.ORIGIN ?? 'http://localhost:3000'
const chrome =
  process.env.CHROME ??
  ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) =>
    fs.existsSync(p),
  )
fs.mkdirSync(out, { recursive: true })

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--hide-scrollbars'] })
const page = await browser.newPage()
await page.setViewport({ width: Number(process.env.WIDTH ?? 1720), height: Number(process.env.HEIGHT ?? 980), deviceScaleFactor: 1 })
const problems = []
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warn') problems.push(`[${m.type()}] ${m.text()}`)
})
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`))

const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms))
const shot = async (name) => {
  await settle()
  await page.screenshot({ path: path.join(out, `${name}.png`) })
  console.log('saved', name)
}
const clickText = async (text, selector = 'button') => {
  const handle = await page.evaluateHandle(
    (text, selector) => [...document.querySelectorAll(selector)].find((el) => el.textContent.trim() === text) ?? null,
    text,
    selector,
  )
  const el = handle.asElement()
  if (!el) throw new Error(`no ${selector} with text "${text}"`)
  await el.click()
}

await page.goto(origin, { waitUntil: 'networkidle0' })
await page.evaluate(() => localStorage.clear())
await page.reload({ waitUntil: 'networkidle0' })
await page.waitForFunction(() => document.body.textContent.includes('What do you want to build?'), { timeout: 60000 })
await shot('1-empty')

await clickText('Pick an item')
await page.waitForSelector('input[aria-label="Search items"]')
await shot('2-picker-all')
await page.type('input[aria-label="Search items"]', query, { delay: 15 })
await shot('3-picker-search')
await page.keyboard.press('Enter')
await page.waitForSelector('.react-flow__node')
await shot('4-first-node')

for (let i = 0; i < 2; i++) {
  try {
    await clickText('Make all')
    await settle(900)
  } catch {
    break
  }
}
await page.keyboard.press('Escape')
await page.mouse.click(900, 40)
await shot('5-expanded')

const node = await page.$('.react-flow__node-recipe')
if (node) {
  const box = await node.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + 14)
  await shot('6-inspector')
  try {
    await clickText('Change recipe')
    await shot('7-recipes')
    await page.keyboard.press('Escape')
  } catch (e) {
    problems.push(`[script] ${e.message}`)
  }
}

// Hover a slot to see the tooltip.
const slot = await page.$('.react-flow__node-recipe .mc-slot[data-interactive="true"]')
if (slot) {
  const box = await slot.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await shot('8-tooltip')
}

console.log(problems.length ? `\n${problems.length} console problems:\n${[...new Set(problems)].slice(0, 20).join('\n')}` : '\nno console problems')
await browser.close()
