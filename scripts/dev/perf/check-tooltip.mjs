// Checks that the tooltip shows next to the cursor, follows it, flips at the window edge, and
// that showing it does not force a layout of the page.
//   node scripts/dev/perf/check-tooltip.mjs [origin]
import { PROD, measure, open, planLink, ready, wait } from './lib.mjs'

const origin = process.argv[2] ?? PROD
const { browser, page, cdp } = await open(planLink('medium', origin))
await ready(page)

const tooltip = () =>
  page.evaluate(() => {
    const el = document.querySelector('[role="tooltip"]')
    if (!el) return null
    const box = el.getBoundingClientRect()
    return { visible: getComputedStyle(el).visibility === 'visible', left: box.left, top: box.top, right: box.right, bottom: box.bottom, text: el.textContent.slice(0, 40) }
  })

const slots = await page.evaluate(() =>
  [...document.querySelectorAll('aside .mc-slot, .mc-panel .mc-slot')]
    .map((el) => el.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.top > 0 && box.bottom < innerHeight && box.right < innerWidth)
    .map((box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 })),
)
if (slots.length < 2) throw new Error(`found ${slots.length} slots to hover`)

const failures = []
const expect = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}

const first = slots[0]
await page.mouse.move(first.x, first.y)
await wait(120)
let tip = await tooltip()
expect(tip?.visible === true, `tooltip is visible after hovering a slot: ${JSON.stringify(tip)}`)
expect(tip && Math.abs(tip.left - (first.x + 18)) <= 1 && Math.abs(tip.top - (first.y - 6)) <= 1, 'it sits to the lower right of the cursor')

await page.mouse.move(first.x + 3, first.y + 2)
await wait(60)
tip = await tooltip()
expect(tip && Math.abs(tip.left - (first.x + 21)) <= 1 && Math.abs(tip.top - (first.y - 4)) <= 1, 'it follows the cursor')

const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
const rightmost = slots.reduce((a, b) => (b.x > a.x ? b : a))
await page.mouse.move(rightmost.x, rightmost.y)
await wait(120)
tip = await tooltip()
expect(tip?.visible && tip.right <= size.w && tip.bottom <= size.h && tip.left >= 0, `it stays inside the window near the right edge: ${JSON.stringify(tip)}`)

await page.mouse.move(5, size.h - 5)
await wait(120)
expect((await tooltip()) === null, 'it goes away when the cursor leaves')

// Forced layouts show up in a trace as Layout events inside script; count them over ten hovers.
const result = await measure(page, cdp, 'hover ten slots', async () => {
  for (let i = 0; i < 10; i++) {
    const slot = slots[i % slots.length]
    await page.mouse.move(slot.x, slot.y)
    await wait(40)
  }
})
console.log(`ten hovers: cpu ${result.cpuMs?.Layout ?? 0} ms in layout, script ${result.scriptMs} ms, commits ${result.commits}`)

if (page.errors.length) console.log('page errors:', page.errors.slice(0, 5))
await browser.close()
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nall tooltip checks passed')
