// Checks the machine inspector: picks a GregTech recipe, raises its tier, toggles supply nodes.
//   node scripts/dev/shoot-machine.mjs <output folder> <planner link from make-link.ts>
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const out = process.argv[2] ?? 'shots'
const url = process.argv[3]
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
  const handle = await page.evaluateHandle((text, selector) => [...document.querySelectorAll(selector)].find((el) => el.textContent.trim() === text) ?? null, text, selector)
  const el = handle.asElement()
  if (!el) throw new Error(`no ${selector} with text "${text}"`)
  await el.click()
}
const panelText = () => page.evaluate(() => document.querySelector('aside[aria-label="Machine settings"]')?.innerText ?? '(no inspector)')

await page.goto(url, { waitUntil: 'networkidle0' })
await page.waitForSelector('.react-flow__node-recipe', { timeout: 60000 })
await shot('m1-plan')

// Select the first node that runs in a GregTech machine (it shows a tier badge).
const picked = await page.evaluate(() => {
  const nodes = [...document.querySelectorAll('.react-flow__node-recipe')]
  const node = nodes.find((n) => n.textContent.includes('Wiremill')) ?? nodes.find((n) => n.textContent.includes('LV'))
  if (!node) return null
  const box = node.getBoundingClientRect()
  return { x: box.x + box.width / 2, y: box.y + 10 * (box.height / node.offsetHeight) }
})
if (!picked) throw new Error('no GregTech node on screen')
await page.mouse.click(picked.x, picked.y)
await shot('m2-inspector')
console.log('--- at recipe tier:\n' + (await panelText()).split('\n').slice(0, 14).join(' | '))
await clickText('HV')
await shot('m3-hv')
console.log('--- at HV:\n' + (await panelText()).split('\n').slice(0, 14).join(' | '))
await page.keyboard.press('Escape')
await page.mouse.click(700, 30)
await clickText('Hide supply nodes')
await settle(600)
await shot('m4-no-supply')

await page.goto(new URL('/credits', url).href, { waitUntil: 'networkidle0' })
await shot('m5-credits')
console.log(problems.length ? `\n${problems.length} console problems:\n${[...new Set(problems)].slice(0, 20).join('\n')}` : '\nno console problems')
await browser.close()
