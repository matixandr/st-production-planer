// Shared tooling for performance tests. A test opens the planner in headless Chrome, performs
// an interaction inside `measure()`, and gets back numbers that say what that interaction cost.
//
//   import { open, planLink, measure, report, clickText, wait } from './lib.mjs'
//
// Servers expected to be running already:
//   PROD      http://127.0.0.1:3001  the current production build (out/). Use it for timings.
//   BASELINE  http://127.0.0.1:3002  a copy of the production build from before a round of
//                                    optimisation, to compare against under the same conditions.
//   DEV       http://localhost:3000  the dev server. React runs slower there, but components keep
//                                    their names, so use it to see WHICH components re-render.
//
// Start the two static ones with: node scripts/dev/serve-static.mjs <folder> <port>
//
// Which numbers to trust: this machine may be busy and on battery, so frames per second and
// wall-clock times are noisy. CPU time (cpuMs), counts, React commits and re-render counts are
// stable. Run a test at least three times and compare medians.

import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

export const PROD = process.env.PROD_ORIGIN ?? 'http://127.0.0.1:3001'
export const BASELINE = process.env.BASELINE_ORIGIN ?? 'http://127.0.0.1:3002'
export const DEV = process.env.DEV_ORIGIN ?? 'http://localhost:3000'

/** Ready-made plans of increasing size: [target item, expansion depth]. */
export const PLANS = {
  small: ['gtceu:lv_electric_motor', 2], // about 8 machines
  medium: ['gtceu:electric_blast_furnace', 14], // about 53 machines
  large: ['gtceu:nano_processor_mainframe', 14], // about 131 machines
  huge: ['gtceu:quantum_processor_mainframe', 14], // about 229 machines (236 as an old plan)
  giant: ['gtceu:wetware_processor_mainframe', 14], // about 457 machines (453 as an old plan)
}

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)]
}

function cachedLink(cacheName, size, origin, command) {
  const [item, depth] = Array.isArray(size) ? size : PLANS[size]
  const cacheFile = path.join(ROOT, '.cache', cacheName)
  let cache = {}
  try {
    cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
  } catch {}
  const key = `${item}|${depth}`
  if (!cache[key]) {
    const out = execSync(`${command} ${item} ${depth} http://x`, { cwd: ROOT, encoding: 'utf8' })
    cache[key] = out.trim().split('#p=')[1]
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
    fs.writeFileSync(cacheFile, JSON.stringify(cache))
  }
  return `${origin}/#p=${cache[key]}`
}

/** Link that opens the planner with a ready plan. `size` is a key of PLANS or [item id, depth]. */
export function planLink(size, origin = PROD) {
  return cachedLink('perf-links.json', size, origin, 'npx tsx scripts/dev/make-link.ts')
}

/**
 * The same plan as the planner built it before the first round of optimisation: "Make all" then
 * chose recipes that feed each other in loops nothing can start, which is what made the old solver
 * slow. Use it on BASELINE to reproduce what a large plan used to cost. Needs the old sources:
 *   mkdir -p .cache/head-src && git archive 50a4441 src scripts/dev tsconfig.json | tar -x -C .cache/head-src
 */
export function oldPlanLink(size, origin = BASELINE) {
  return cachedLink(
    'perf-links-old.json',
    size,
    origin,
    'npx tsx --tsconfig .cache/head-src/tsconfig.json .cache/head-src/scripts/dev/make-link.ts',
  )
}

function chromePath() {
  return (
    process.env.CHROME ??
    ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) =>
      fs.existsSync(p),
    )
  )
}

// Runs inside the page before React loads. React reports every commit to this hook, the same
// way it reports to React DevTools; we count commits and which components actually rendered.
function installReactCounter() {
  const perf = (window.__perf = { commits: 0, renders: {}, events: [], longTasks: [] })
  const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]) // function, class, forwardRef, memo, simple memo
  const nameOf = (fiber) => {
    const type = fiber.type
    if (!type) return null
    if (typeof type === 'function') return type.displayName || type.name || null
    const inner = type.render || type.type
    if (typeof inner === 'function') return inner.displayName || inner.name || null
    return type.displayName || null
  }
  const visit = (fiber, previous) => {
    if (COMPONENT_TAGS.has(fiber.tag) && (fiber.flags & 1) !== 0) {
      const name = nameOf(fiber) || 'Anonymous'
      perf.renders[name] = (perf.renders[name] || 0) + 1
    }
    // An unchanged child pointer means React skipped the whole subtree.
    if (!previous || fiber.child !== previous.child) {
      for (let child = fiber.child; child; child = child.sibling) visit(child, child.alternate)
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(),
    supportsFiber: true,
    inject(renderer) {
      const id = this.renderers.size + 1
      this.renderers.set(id, renderer)
      return id
    },
    onCommitFiberRoot(_id, root) {
      perf.commits++
      try {
        visit(root.current, root.current.alternate)
      } catch {}
    },
    onPostCommitFiberRoot() {},
    onCommitFiberUnmount() {},
    checkDCE() {},
  }
  try {
    // How long the page took to respond to each click or key press (input to next paint).
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) perf.events.push({ type: e.name, duration: e.duration, processing: e.processingEnd - e.processingStart })
    }).observe({ type: 'event', durationThreshold: 16, buffered: true })
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) perf.longTasks.push(e.duration)
    }).observe({ type: 'longtask', buffered: true })
  } catch {}
}

/**
 * Opens a page. Returns { browser, page, cdp }. Call `browser.close()` when done.
 * The page is not ready for interaction until `await ready(page)` resolves.
 */
export async function open(url, { width = 1720, height = 980 } = {}) {
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: !process.env.HEADFUL,
    args: ['--hide-scrollbars', '--enable-gpu', '--ignore-gpu-blocklist', `--window-size=${width},${height + 80}`],
  })
  const page = await browser.newPage()
  await page.setViewport({ width, height, deviceScaleFactor: 1 })
  await page.evaluateOnNewDocument(installReactCounter)
  const cdp = await page.createCDPSession()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.errors = errors
  if (url) await page.goto(url, { waitUntil: 'networkidle0', timeout: 120000 })
  return { browser, page, cdp }
}

/** Waits until the graph is on screen (for links that open a plan) and has settled. */
export async function ready(page, settleMs = 1500) {
  // Dispose the handle: a kept handle pins the element (and its whole window) in memory,
  // which looks like a leak in the app when it is one in the test.
  const handle = await page.waitForSelector('.react-flow__node-recipe', { timeout: 120000 })
  await handle?.dispose()
  await wait(settleMs)
}

const TRACKED = [
  'FunctionCall',
  'EventDispatch',
  'UpdateLayoutTree',
  'Layout',
  'PrePaint',
  'Paint',
  'Layerize',
  'Commit',
  'RasterTask',
  'ImageDecodeTask',
  'Decode Image',
  'GPUTask',
  'MinorGC',
  'MajorGC',
  'ParseHTML',
  'EvaluateScript',
  'v8.compile',
]

/**
 * Performs `action` and reports what it cost.
 *
 * Returns {
 *   label,
 *   wallMs      wall-clock duration of the action (noisy),
 *   cpuMs       { 'FunctionCall': 12.3, 'Layout': 4.1, ... } CPU time per kind of browser work.
 *               These events nest (an EventDispatch contains FunctionCalls), so do not add
 *               different kinds together,
 *   counts      how many times each kind of work happened,
 *   scriptMs    time the main thread spent running JavaScript: the union of all script
 *               intervals, so nested calls are counted once,
 *   busyMs      time the main thread was busy with anything (union of its tasks),
 *   renderMs    style + layout + paint + layerize CPU time on the main thread,
 *   longestTaskMs  the longest single stretch the main thread was blocked,
 *   commits     React commits,
 *   renders     { ComponentName: timesRendered } (meaningful names on DEV only),
 *   renderTotal total component renders,
 *   interactions  slowest input-to-paint delays: [{ type, duration, processing }],
 *   domNodes, heapMB  after the action,
 *   topFunctions  (only with { profile: true }) functions with the most self time,
 * }
 */
export async function measure(page, cdp, label, action, { profile = false, settleMs = 400 } = {}) {
  // Not there yet on a blank page; a navigation inside `action` creates a fresh one anyway.
  await page.evaluate(() => {
    if (!window.__perf) return
    window.__perf.commits = 0
    window.__perf.renders = {}
    window.__perf.events = []
    window.__perf.longTasks = []
  })
  if (profile) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 250 })
    await cdp.send('Profiler.start')
  }
  await page.tracing.start({ categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'toplevel', 'v8', 'cc', 'gpu'] })
  const started = Date.now()
  await action()
  const wallMs = Date.now() - started
  await wait(settleMs)
  const trace = JSON.parse(Buffer.from(await page.tracing.stop()).toString('utf8'))
  let topFunctions
  if (profile) {
    const { profile: cpu } = await cdp.send('Profiler.stop')
    topFunctions = summariseProfile(cpu)
  }

  const cpuMs = {}
  const counts = {}
  const mainThreads = new Set()
  for (const e of trace.traceEvents) {
    if (e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain') mainThreads.add(`${e.pid}:${e.tid}`)
  }
  let longestTaskMs = 0
  const scriptSpans = []
  const taskSpans = []
  for (const e of trace.traceEvents) {
    if (e.ph !== 'X') continue
    const onMain = mainThreads.has(`${e.pid}:${e.tid}`)
    if (onMain && SCRIPT_EVENTS.has(e.name)) scriptSpans.push([e.ts, e.ts + (e.dur ?? 0)])
    if (onMain && (e.name === 'RunTask' || e.name === 'ThreadControllerImpl::RunTask')) taskSpans.push([e.ts, e.ts + (e.dur ?? 0)])
    if (TRACKED.includes(e.name)) {
      // tdur is CPU time on that thread; it does not grow when another process hogs the machine.
      cpuMs[e.name] = (cpuMs[e.name] ?? 0) + (e.tdur ?? e.dur ?? 0) / 1000
      counts[e.name] = (counts[e.name] ?? 0) + 1
    }
    if ((e.name === 'RunTask' || e.name === 'ThreadControllerImpl::RunTask') && mainThreads.has(`${e.pid}:${e.tid}`)) {
      longestTaskMs = Math.max(longestTaskMs, (e.tdur ?? e.dur ?? 0) / 1000)
    }
  }
  for (const k of Object.keys(cpuMs)) cpuMs[k] = Math.round(cpuMs[k] * 10) / 10

  const inPage = await page.evaluate(() => ({
    commits: window.__perf?.commits ?? 0,
    renders: window.__perf?.renders ?? {},
    events: window.__perf?.events ?? [],
    longTasks: window.__perf?.longTasks ?? [],
    domNodes: document.querySelectorAll('*').length,
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
  }))
  const renderTotal = Object.values(inPage.renders).reduce((a, b) => a + b, 0)
  return {
    label,
    wallMs,
    cpuMs,
    counts,
    scriptMs: unionMs(scriptSpans),
    busyMs: unionMs(taskSpans),
    renderMs: Math.round(((cpuMs.UpdateLayoutTree ?? 0) + (cpuMs.Layout ?? 0) + (cpuMs.PrePaint ?? 0) + (cpuMs.Paint ?? 0) + (cpuMs.Layerize ?? 0)) * 10) / 10,
    longestTaskMs: Math.round(longestTaskMs * 10) / 10,
    commits: inPage.commits,
    renders: inPage.renders,
    renderTotal,
    interactions: inPage.events.sort((a, b) => b.duration - a.duration).slice(0, 5),
    longTasks: inPage.longTasks.map((d) => Math.round(d)),
    domNodes: inPage.domNodes,
    heapMB: inPage.heapMB,
    topFunctions,
  }
}

const SCRIPT_EVENTS = new Set(['FunctionCall', 'EvaluateScript', 'EventDispatch', 'TimerFire', 'FireAnimationFrame', 'RunMicrotasks', 'v8.callFunction'])

/** Total length covered by a set of [start, end] spans in microseconds, in ms. Overlaps count once. */
function unionMs(spans) {
  spans.sort((a, b) => a[0] - b[0])
  let total = 0
  let end = -Infinity
  for (const [from, to] of spans) {
    if (to <= end) continue
    total += to - Math.max(from, end)
    end = to
  }
  return Math.round(total / 100) / 10
}

function summariseProfile(cpu) {
  const byId = new Map(cpu.nodes.map((n) => [n.id, n]))
  const self = new Map()
  const deltas = cpu.timeDeltas ?? []
  cpu.samples?.forEach((id, i) => {
    const node = byId.get(id)
    if (!node) return
    const f = node.callFrame
    if (f.functionName === '(idle)' || f.functionName === '(program)' || f.functionName === '(garbage collector)') return
    const file = f.url ? f.url.split('/').pop().split('?')[0] : ''
    const key = `${f.functionName || '(anonymous)'} ${file}:${f.lineNumber + 1}`
    self.set(key, (self.get(key) ?? 0) + (deltas[i] ?? 0) / 1000)
  })
  return [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([fn, ms]) => ({ fn, selfMs: Math.round(ms * 10) / 10 }))
}

/** Prints measurements as a compact table, plus the most re-rendered components. */
export function report(results) {
  for (const r of [].concat(results)) {
    const renders = Object.entries(r.renders)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name, n]) => `${name} x${n}`)
      .join(', ')
    const slowest = r.interactions[0]
    console.log(
      `${r.label}\n` +
        `  script ${r.scriptMs} ms | style+layout+paint ${r.renderMs} ms | main thread busy ${r.busyMs} ms | longest task ${r.longestTaskMs} ms\n` +
        `  react: ${r.commits} commits, ${r.renderTotal} component renders${renders ? ` (${renders})` : ''}\n` +
        `  slowest input-to-paint: ${slowest ? `${Math.round(slowest.duration)} ms (${slowest.type})` : 'none over 16 ms'} | dom ${r.domNodes} nodes | heap ${r.heapMB} MB` +
        (r.topFunctions ? `\n  hottest functions: ${r.topFunctions.slice(0, 8).map((f) => `${f.fn} ${f.selfMs}ms`).join(' | ')}` : ''),
    )
  }
}

/** Clicks the first element matching `selector` whose trimmed text equals `text`. */
export async function clickText(page, text, selector = 'button') {
  const handle = await page.evaluateHandle((text, selector) => [...document.querySelectorAll(selector)].find((el) => el.textContent.trim() === text) ?? null, text, selector)
  const el = handle.asElement()
  try {
    if (!el) throw new Error(`no ${selector} with text "${text}"`)
    await el.click()
  } finally {
    await handle.dispose()
  }
}

/** Clicks the header of the n-th machine node currently inside the viewport. Returns false if none. */
export async function clickMachine(page, n = 0) {
  const point = await page.evaluate((n) => {
    // Inside the canvas itself, wherever the sidebar sits (left on wide screens, on top on narrow ones).
    const canvas = document.querySelector('.react-flow').getBoundingClientRect()
    const visible = [...document.querySelectorAll('.react-flow__node-recipe')].filter((el) => {
      const b = el.getBoundingClientRect()
      return b.left > canvas.left + 10 && b.right < canvas.right - 20 && b.top > canvas.top + 10 && b.bottom < canvas.bottom - 60
    })
    const el = visible[n % Math.max(1, visible.length)]
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { x: b.left + b.width / 2, y: b.top + Math.min(8, b.height / 4) }
  }, n)
  if (!point) return false
  await page.mouse.click(point.x, point.y)
  return true
}

/** Drags the empty canvas around in a circle for `ms` milliseconds. */
export async function pan(page, ms = 2000, cx = 1060, cy = 500) {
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
}

/** Zooms in and out with the mouse wheel for `ms` milliseconds. */
export async function zoom(page, ms = 2000, cx = 1060, cy = 500) {
  await page.mouse.move(cx, cy)
  const end = Date.now() + ms
  let i = 0
  while (Date.now() < end) {
    await page.mouse.wheel({ deltaY: Math.floor(i / 12) % 2 === 0 ? -60 : 60 })
    i++
    await wait(16)
  }
}
