// Does scrolling the sidebar cost more when more of the graph is on screen? It should not: the
// graph does not change while the sidebar scrolls.
//   node scripts/dev/perf/probe-sidebar-scroll.mjs [origin] [size]
import { PROD, measure, median, open, planLink, ready, wait } from './lib.mjs'

const origin = process.argv[2] ?? PROD
const size = process.argv[3] ?? 'giant'
const { browser, page, cdp } = await open(planLink(size, origin))
await ready(page)

const scroller = () =>
  page.evaluate(() => {
    const box = [...document.querySelectorAll('aside:not([aria-label]) *')].find((el) => el.scrollHeight > el.clientHeight + 50 && getComputedStyle(el).overflowY !== 'visible')
    if (!box) return null
    const rect = box.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, top: box.scrollTop, max: box.scrollHeight - box.clientHeight }
  })
const onScreen = () =>
  page.evaluate(() => {
    const canvas = document.querySelector('.react-flow').getBoundingClientRect()
    const zoom = Number(document.querySelector('.react-flow__viewport').style.transform.match(/scale\(([\d.]+)\)/)?.[1])
    const nodes = [...document.querySelectorAll('.react-flow__node')].filter((el) => {
      const b = el.getBoundingClientRect()
      return b.right > canvas.left && b.left < canvas.right && b.bottom > canvas.top && b.top < canvas.bottom
    }).length
    return { zoom, nodes }
  })

async function scrollSidebar() {
  const at = await scroller()
  if (!at) throw new Error('sidebar scroll box not found')
  await page.mouse.move(at.x, at.y)
  // Down and up again, 40 wheel events, so every run scrolls the same distance.
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel({ deltaY: i < 20 ? 60 : -60 })
    await wait(30)
  }
}

async function row(label) {
  await scrollSidebar()
  const runs = []
  for (let i = 0; i < 3; i++) runs.push(await measure(page, cdp, label, scrollSidebar))
  const view = await onScreen()
  const mid = (pick) => median(runs.map(pick))
  console.log(
    `${label.padEnd(26)} zoom ${String(view.zoom).padEnd(6)} nodes on screen ${String(view.nodes).padStart(4)} | ` +
      `style+layout+paint ${mid((r) => r.renderMs)} ms (PrePaint ${mid((r) => r.cpuMs.PrePaint ?? 0)}, Paint ${mid((r) => r.cpuMs.Paint ?? 0)}, ` +
      `Layerize ${mid((r) => r.cpuMs.Layerize ?? 0)}, Layout ${mid((r) => r.cpuMs.Layout ?? 0)}, style ${mid((r) => r.cpuMs.UpdateLayoutTree ?? 0)}) | ` +
      `raster ${mid((r) => r.cpuMs.RasterTask ?? 0)} | gpu ${mid((r) => r.cpuMs.GPUTask ?? 0)} | script ${mid((r) => r.scriptMs)} | commits ${mid((r) => r.commits)}`,
  )
}

await row('whole graph on screen')
// Zoom into the middle of the canvas until only a few machines are left on screen.
const canvas = await page.evaluate(() => {
  const b = document.querySelector('.react-flow').getBoundingClientRect()
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
})
await page.mouse.move(canvas.x, canvas.y)
for (let i = 0; i < 60; i++) {
  await page.mouse.wheel({ deltaY: -120 })
  await wait(20)
}
await wait(800)
await row('zoomed in')

if (page.errors.length) console.log('page errors:', page.errors.slice(0, 5))
await browser.close()
