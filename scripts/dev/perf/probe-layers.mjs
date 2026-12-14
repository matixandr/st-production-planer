// How many compositor layers does a plan make, how big are they, and why do they exist?
//   node scripts/dev/perf/probe-layers.mjs [origin] [size]
import { PROD, open, planLink, ready, wait } from './lib.mjs'

const origin = process.argv[2] ?? PROD
const size = process.argv[3] ?? 'giant'
const { browser, page, cdp } = await open(planLink(size, origin))
await ready(page)

let latest = []
cdp.on('LayerTree.layerTreeDidChange', (e) => {
  if (e.layers) latest = e.layers
})
await cdp.send('LayerTree.enable')

async function describe(label) {
  await wait(1000)
  const drawing = latest.filter((l) => l.drawsContent)
  const reasons = {}
  for (const layer of drawing) {
    const { compositingReasons } = await cdp.send('LayerTree.compositingReasons', { layerId: layer.layerId }).catch(() => ({ compositingReasons: ['?'] }))
    const key = compositingReasons.join(' + ') || '(none given)'
    reasons[key] = (reasons[key] ?? 0) + 1
  }
  const megapixels = drawing.reduce((sum, l) => sum + l.width * l.height, 0) / 1e6
  const biggest = [...drawing].sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 5).map((l) => `${l.width}x${l.height}`)
  const zoom = await page.evaluate(() => document.querySelector('.react-flow__viewport').style.transform)
  console.log(`${label}: ${latest.length} layers, ${drawing.length} draw content, ${megapixels.toFixed(1)} megapixels, biggest ${biggest.join(', ')}  [${zoom}]`)
  for (const [reason, n] of Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`    ${String(n).padStart(4)}  ${reason}`)
}

await describe('fit')
const canvas = await page.evaluate(() => {
  const b = document.querySelector('.react-flow').getBoundingClientRect()
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
})
await page.mouse.move(canvas.x, canvas.y)
for (let i = 0; i < 60; i++) {
  await page.mouse.wheel({ deltaY: -120 })
  await wait(20)
}
await describe('zoomed in')
await browser.close()
