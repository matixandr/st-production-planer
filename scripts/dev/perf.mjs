// Measures how smoothly the graph runs for a given plan: frames per second and slow frames
// while idle, panning, zooming and selecting machines, plus where the browser spends its time.
//   node scripts/dev/perf.mjs <planner link from make-link.ts>
// Set HEADFUL=1 to watch it in a real window (uses the GPU like a normal browser).
import fs from 'node:fs'
import puppeteer from 'puppeteer-core'

const url = process.argv[2]
const chrome =
  process.env.CHROME ??
  ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) =>
    fs.existsSync(p),
  )
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: !process.env.HEADFUL,
  args: ['--hide-scrollbars', '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1720,1060'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1720, height: 980, deviceScaleFactor: 1 })
await page.goto(url, { waitUntil: 'networkidle0' })
await page.waitForSelector('.react-flow__node-recipe', { timeout: 60000 })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
// CSS="..." injects extra styles, to try an idea without touching the code.
if (process.env.CSS) await page.addStyleTag({ content: process.env.CSS })
await wait(2500)

const counts = await page.evaluate(() => ({
  nodes: document.querySelectorAll('.react-flow__node').length,
  edges: document.querySelectorAll('.react-flow__edge').length,
  dom: document.querySelectorAll('*').length,
  animations: document.getAnimations().length,
}))
console.log('on screen:', counts)

// Main-thread work, plus raster and image decoding, which run on other threads but still
// decide whether a frame is ready in time.
const TRACKED = ['UpdateLayoutTree', 'Layout', 'Paint', 'PrePaint', 'Layerize', 'Commit', 'FunctionCall', 'RasterTask', 'ImageDecodeTask', 'Decode Image', 'GPUTask', 'EventDispatch']

// Runs `action` for `ms` milliseconds and reports frames per second, slow frames, and where
// the browser spent its time.
async function measure(label, ms, action) {
  await page.tracing.start({ categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'cc', 'gpu'] })
  await page.evaluate(() => {
    window.__gaps = []
    let last = performance.now()
    window.__run = true
    const loop = (now) => {
      window.__gaps.push(now - last)
      last = now
      if (window.__run) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
  const start = Date.now()
  await action(ms)
  const elapsed = Date.now() - start
  const result = await page.evaluate(() => {
    window.__run = false
    const gaps = window.__gaps.slice(1).sort((a, b) => a - b)
    return {
      frames: gaps.length,
      worst: gaps[gaps.length - 1] ?? 0,
      p95: gaps[Math.floor(gaps.length * 0.95)] ?? 0,
      slow: gaps.filter((g) => g > 34).length,
    }
  })
  const trace = JSON.parse(Buffer.from(await page.tracing.stop()).toString('utf8'))
  const totals = {}
  for (const e of trace.traceEvents) {
    if (e.ph === 'X' && e.dur && TRACKED.includes(e.name)) totals[e.name] = (totals[e.name] ?? 0) + e.dur / 1000
  }
  const work = Object.entries(totals)
    .sort((a, b) => b[1] - a[1])
    .filter(([, v]) => v >= 5)
    .map(([k, v]) => `${k} ${v.toFixed(0)}`)
    .join(', ')
  const fps = (result.frames / (elapsed / 1000)).toFixed(0)
  console.log(
    `${label.padEnd(7)} ${fps.padStart(4)} fps  p95 frame ${result.p95.toFixed(0)} ms  worst ${result.worst.toFixed(0)} ms  frames over 34 ms: ${result.slow}\n          ms spent: ${work || 'nothing'}`,
  )
}

const cx = 1060
const cy = 500

await measure('idle', 2500, wait)

await measure('pan', 3000, async (ms) => {
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  const end = Date.now() + ms
  let t = 0
  while (Date.now() < end) {
    t += 0.15
    await page.mouse.move(cx + Math.cos(t) * 220, cy + Math.sin(t) * 160)
    await wait(8)
  }
  await page.mouse.up()
})

await measure('zoom', 3000, async (ms) => {
  await page.mouse.move(cx, cy)
  const end = Date.now() + ms
  let i = 0
  while (Date.now() < end) {
    await page.mouse.wheel({ deltaY: Math.floor(i / 12) % 2 === 0 ? -60 : 60 })
    i++
    await wait(16)
  }
})

// Selecting a machine is the other thing people do all the time.
await measure('select', 2500, async () => {
  for (let i = 0; i < 6; i++) {
    const nodes = await page.$$('.react-flow__node-recipe')
    const node = nodes[i % Math.max(1, nodes.length)]
    const box = node && (await node.boundingBox())
    if (box) await page.mouse.click(box.x + box.width / 2, box.y + 6)
    await wait(350)
  }
})

await browser.close()
