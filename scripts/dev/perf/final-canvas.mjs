// Moving around the graph, before and after the optimisation, on large plans.
//
//   node scripts/dev/perf/final-canvas.mjs                 (sizes: large giant)
//   node scripts/dev/perf/final-canvas.mjs medium large giant
//   BEFORE_ORIGIN=http://127.0.0.1:3002 AFTER_ORIGIN=http://127.0.0.1:3003 node scripts/dev/perf/final-canvas.mjs
//
// Three conditions, all on the same plan size:
//   before-old  the plan the old app itself built (with recipe loops), on the BEFORE build
//   before-new  the loop-free plan the new app builds, on the BEFORE build (old code)
//   after       the loop-free plan, on the AFTER build
//
// Each run opens a fresh page and performs the same 8 interactions in the same order. Each
// interaction gets one unmeasured warm-up, then one measured pass under lib.mjs measure(). Each
// measured interaction is checked in the page (inspector open, node moved, zoom changed, ...), and a
// check that fails is reported, not hidden. Conditions alternate inside every run, so load from other
// programs on this machine hits all three alike.
//
// Output: markdown tables on stdout, and every raw number in .cache/perf-final/canvas.json
// (override the path with FINAL_OUT; runs per condition with FINAL_RUNS, default 3).
//
// Method notes:
//  - Pan and wheel zoom sample the viewport every 250 ms during the measured window (about 8 CDP
//    reads). That is a small cost, the same for every condition.
//  - Selecting clicks the machine's header and then waits (inside the measured window) until the
//    app shows the selection and the inspector.
//  - Deselect clicks empty canvas (the app deselects on pane click; Escape does not).
//  - Drag moves one machine 200 px left in 20 steps of 10 px, after a warm-up drag 200 px right.
//  - Fit and Zoom in are the canvas buttons (text "Fit", aria-label "Zoom in").

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLANS, measure, median, oldPlanLink, open, pan, planLink, wait, zoom } from './lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const BEFORE = process.env.BEFORE_ORIGIN ?? 'http://127.0.0.1:3002'
const AFTER = process.env.AFTER_ORIGIN ?? 'http://127.0.0.1:3003'
const RUNS = Math.max(1, Number(process.env.FINAL_RUNS ?? 3))
const OUT = process.env.FINAL_OUT ?? path.join(ROOT, '.cache', 'perf-final', 'canvas.json')
const DEFAULT_SIZES = ['large', 'giant']

const CONDITIONS = [
  { key: 'before-old', link: (size) => oldPlanLink(size, BEFORE) },
  { key: 'before-new', link: (size) => planLink(size, BEFORE) },
  { key: 'after', link: (size) => planLink(size, AFTER) },
]

const INTERACTIONS = [
  'pan 2 s',
  'wheel zoom 2 s',
  'select machine A',
  'select machine B (A selected)',
  'deselect (click empty canvas)',
  'drag one machine 200 px',
  'Fit button',
  'Zoom in button',
]

const METRIC_KEYS = ['js', 'render', 'paint', 'raster', 'gpu', 'longest', 'commits', 'renders', 'slowestInput']

const argSizes = process.argv.slice(2).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean)
const sizes = argSizes.length ? argSizes : DEFAULT_SIZES
for (const s of sizes) {
  if (!PLANS[s]) {
    console.error(`Unknown plan size "${s}". Use one of: ${Object.keys(PLANS).join(', ')}`)
    process.exit(2)
  }
}

const firstLine = (e) => String(e?.message ?? e).split('\n')[0]

// ---------- page helpers ----------

/** What the interaction changed, read in the page. `watchId` adds the screen x of one node. */
function snapshot(page, watchId = null) {
  return page.evaluate((watchId) => {
    const vp = document.querySelector('.react-flow__viewport')
    const m = vp?.style.transform.match(/scale\(([^)]+)\)/)
    const watched = watchId ? [...document.querySelectorAll('.react-flow__node-recipe')].find((el) => el.dataset.id === watchId) : null
    return {
      transform: vp?.style.transform ?? '',
      zoom: m ? Number(m[1]) : null,
      zoomState: document.querySelector('[data-zoom]')?.getAttribute('data-zoom') ?? null,
      selected: document.querySelector('.react-flow__node-recipe.selected')?.dataset.id ?? null,
      inspector: !!document.querySelector('aside[aria-label="Machine settings"]'),
      left: watched ? watched.getBoundingClientRect().left : null,
    }
  }, watchId)
}

/** Machines whose header is really on top (not under the inspector, the zoom panel or another node), nearest the canvas centre first. */
function visibleMachines(page) {
  return page.evaluate(() => {
    const c = document.querySelector('.react-flow').getBoundingClientRect()
    const cx = (c.left + c.right) / 2
    const cy = (c.top + c.bottom) / 2
    const out = []
    for (const el of document.querySelectorAll('.react-flow__node-recipe')) {
      const b = el.getBoundingClientRect()
      if (b.width < 20) continue
      const x = b.left + b.width * 0.45
      const y = b.top + b.height * 0.12
      if (x < c.left + 10 || x > c.right - 20 || y < c.top + 10 || y > c.bottom - 60) continue
      const hit = document.elementFromPoint(x, y)
      if (!hit || !el.contains(hit)) continue
      out.push({ id: el.dataset.id, x, y, d: Math.hypot(x - cx, y - cy) })
    }
    return out.sort((a, b) => a.d - b.d)
  })
}

/** A point on the empty canvas (pane), nearest the canvas centre. Null when there is none. */
function emptyCentre(page) {
  return page.evaluate(() => {
    const c = document.querySelector('.react-flow').getBoundingClientRect()
    const cx = (c.left + c.right) / 2
    const cy = (c.top + c.bottom) / 2
    const onPane = (x, y) => {
      const hit = document.elementFromPoint(x, y)
      return !!hit && (hit.classList.contains('react-flow__pane') || hit.classList.contains('react-flow__renderer') || hit.classList.contains('react-flow__viewport'))
    }
    let best = null
    for (let y = c.top + 150; y < c.bottom - 150; y += 20) {
      for (let x = c.left + 250; x < c.right - 250; x += 20) {
        if (!onPane(x, y)) continue
        const d = Math.hypot(x - cx, y - cy)
        if (!best || d < best.d) best = { x, y, d }
      }
    }
    return best ? { x: best.x, y: best.y } : null
  })
}

async function requireEmptyCentre(page) {
  const p = await emptyCentre(page)
  if (!p) throw new Error('no empty canvas point')
  return p
}

/** Clicks the first enabled button whose trimmed text equals `text`. */
async function clickByText(page, text) {
  const handle = await page.evaluateHandle((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t && !b.disabled) ?? null, text)
  try {
    const el = handle.asElement()
    if (!el) throw new Error(`no enabled button "${text}"`)
    await el.click()
  } finally {
    await handle.dispose()
  }
}

async function clickSelector(page, selector) {
  const handle = await page.$(selector)
  try {
    if (!handle) throw new Error(`no element ${selector}`)
    await handle.click()
  } finally {
    await handle?.dispose()
  }
}

const clickAt = (page, p) => page.mouse.click(p.x, p.y)

const waitSelected = (page, id) =>
  page.waitForFunction(
    (id) => document.querySelector('.react-flow__node-recipe.selected')?.dataset.id === id && !!document.querySelector('aside[aria-label="Machine settings"]'),
    { timeout: 8000 },
    id,
  )

const waitDeselected = (page) =>
  page.waitForFunction(() => !document.querySelector('.react-flow__node-recipe.selected') && !document.querySelector('aside[aria-label="Machine settings"]'), { timeout: 8000 })

/** Drags from point `p` by `dx` screen pixels in 20 steps. */
async function dragBy(page, p, dx) {
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(p.x + (dx * i) / 20, p.y)
    await wait(16)
  }
  await page.mouse.up()
}

/** Reads `read(page)` every 250 ms while `fn` runs; returns the set of distinct values seen. */
async function sampled(page, read, fn) {
  const seen = new Set()
  let done = false
  const sampler = (async () => {
    while (!done) {
      try {
        seen.add(await read(page))
      } catch {}
      await wait(250)
    }
  })()
  try {
    await fn()
  } finally {
    done = true
    await sampler
  }
  return seen
}

const readTransform = (page) => page.evaluate(() => document.querySelector('.react-flow__viewport')?.style.transform ?? '')
const readZoom = (page) =>
  page.evaluate(() => {
    const m = document.querySelector('.react-flow__viewport')?.style.transform.match(/scale\(([^)]+)\)/)
    return m ? Number(m[1]).toFixed(4) : null
  })

/** Machine nodes whose box overlaps the canvas, so the painting cost of what a user can see is counted. */
const onScreenCount = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('.react-flow').getBoundingClientRect()
    let n = 0
    for (const el of document.querySelectorAll('.react-flow__node-recipe')) {
      const b = el.getBoundingClientRect()
      if (b.right > c.left && b.left < c.right && b.bottom > c.top && b.top < c.bottom) n++
    }
    return n
  })

/**
 * Sets the same view in every build before measuring: Fit, then wheel-zoom around the middle of the
 * graph until the zoom is 50% (within 5 points). The builds differ in how far they zoom out, so
 * "fit" alone leaves them with different amounts on screen. Unmeasured.
 */
async function setView(page, target = 0.5) {
  await clickByText(page, 'Fit')
  await wait(400)
  const centre = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.react-flow__node')].map((el) => el.getBoundingClientRect())
    if (boxes.length === 0) return null
    const left = Math.min(...boxes.map((b) => b.left))
    const right = Math.max(...boxes.map((b) => b.right))
    const top = Math.min(...boxes.map((b) => b.top))
    const bottom = Math.max(...boxes.map((b) => b.bottom))
    return { x: (left + right) / 2, y: (top + bottom) / 2 }
  })
  await page.mouse.move(centre?.x ?? 700, centre?.y ?? 500)
  for (let i = 0; i < 400; i++) {
    const z = (await snapshot(page)).zoom
    if (z === null || Math.abs(z - target) < 0.05) break
    await page.mouse.wheel({ deltaY: z < target ? -60 : 60 })
    await wait(16)
  }
  await wait(300)
}

/** Opens the link and waits for the graph. Retries the whole page once, since the local server sometimes refuses a connection. */
async function openGraph(url) {
  let lastError
  for (let attempt = 1; attempt <= 2; attempt++) {
    let opened = null
    try {
      opened = await open(null)
      await opened.page.goto(url, { waitUntil: 'networkidle0', timeout: 120000 })
      await opened.page.waitForFunction(() => document.querySelector('.react-flow__node-recipe'), { timeout: 90000 })
      await wait(1500)
      return opened
    } catch (e) {
      lastError = e
      if (opened) await opened.browser.close().catch(() => {})
      await wait(3000)
    }
  }
  throw lastError
}

// ---------- one measured interaction ----------

/**
 * spec.warm   unmeasured preparation, also the warm-up of the interaction itself
 * spec.prep   unmeasured; finds the targets, returns data for act (so no lookups run inside the window)
 * spec.act   the measured interaction; its return value goes to verdict as `observed`
 * spec.verdict(pre, post, observed) => { ok, detail } : did it really happen?
 */
async function timedStep(ctx, name, spec) {
  const step = { name, ok: false, detail: '' }
  ctx.steps.push(step)
  let phase = 'warm-up'
  try {
    const { page, cdp } = ctx
    await spec.warm()
    await wait(300)
    phase = 'prep'
    const data = spec.prep ? await spec.prep() : null
    const watch = spec.watch ? spec.watch() : null
    const pre = await snapshot(page, watch)
    let observed = null
    let actError = null
    phase = 'measured action'
    step.measure = await measure(page, cdp, `${ctx.label} | ${name}`, async () => {
      try {
        observed = await spec.act(data)
      } catch (e) {
        actError = firstLine(e)
      }
    })
    phase = 'read-back'
    const post = await snapshot(page, watch)
    step.pre = pre
    step.post = post
    if (actError) {
      step.detail = `action error: ${actError}`
    } else {
      const v = spec.verdict(pre, post, observed)
      step.ok = v.ok
      step.detail = v.detail
    }
  } catch (e) {
    step.detail = `error during ${phase}: ${firstLine(e)}`
  }
  return step
}

/** The eight interactions, in order, on one open page. */
async function interactions(ctx) {
  const { page } = ctx
  let dragId = null

  // 1. Pan: drag the empty canvas in a circle for 2 s.
  let start = null
  await timedStep(ctx, INTERACTIONS[0], {
    warm: async () => {
      start = await requireEmptyCentre(page)
      await pan(page, 800, start.x, start.y)
    },
    prep: () => requireEmptyCentre(page),
    act: (p) => sampled(page, readTransform, () => pan(page, 2000, p.x, p.y)),
    verdict: (pre, post, seen) => ({ ok: seen.size > 1, detail: `${seen.size} distinct viewport positions during the pan` }),
  })

  // 2. Wheel zoom in and out for 2 s.
  await timedStep(ctx, INTERACTIONS[1], {
    warm: async () => {
      start = await requireEmptyCentre(page)
      await zoom(page, 800, start.x, start.y)
    },
    prep: () => requireEmptyCentre(page),
    act: (p) => sampled(page, readZoom, () => zoom(page, 2000, p.x, p.y)),
    verdict: (pre, post, seen) => {
      const values = [...seen].filter((v) => v !== null).map(Number)
      const lo = values.length ? Math.min(...values) : null
      const hi = values.length ? Math.max(...values) : null
      return { ok: values.length > 1 && hi > lo, detail: `zoom sampled from ${lo} to ${hi}` }
    },
  })

  // Details (headers, slots, inspector) are only drawn zoomed in; bring the view back before selecting.
  await setView(page)

  // 3. Select machine A (nothing selected). Warm-up selects and deselects another machine first.
  await timedStep(ctx, INTERACTIONS[2], {
    warm: async () => {
      await setView(page)
      const v = await visibleMachines(page)
      if (v.length < 2) throw new Error(`only ${v.length} machines visible`)
      await clickAt(page, v[v.length - 1])
      await waitSelected(page, v[v.length - 1].id)
      await wait(200)
      await clickAt(page, await requireEmptyCentre(page))
      await waitDeselected(page)
    },
    prep: async () => {
      const v = await visibleMachines(page)
      if (v.length === 0) throw new Error('no machine visible')
      return v[0]
    },
    act: async (a) => {
      await clickAt(page, a)
      await waitSelected(page, a.id)
      return a.id
    },
    verdict: (pre, post, id) => ({ ok: post.selected === id && post.inspector, detail: `selected ${post.selected}, inspector open ${post.inspector}` }),
  })

  // 4. Select machine B while A is selected. Warm-up first selects a third machine.
  await timedStep(ctx, INTERACTIONS[3], {
    warm: async () => {
      const v = await visibleMachines(page)
      const current = (await snapshot(page)).selected
      const others = v.filter((m) => m.id !== current)
      if (others.length < 1) throw new Error('no other machine visible')
      const third = others[Math.min(1, others.length - 1)]
      await clickAt(page, third)
      await waitSelected(page, third.id)
    },
    prep: async () => {
      const current = (await snapshot(page)).selected
      const others = (await visibleMachines(page)).filter((m) => m.id !== current)
      if (others.length === 0) throw new Error('no other machine visible')
      return others[0]
    },
    act: async (b) => {
      await clickAt(page, b)
      await waitSelected(page, b.id)
      return b.id
    },
    verdict: (pre, post, id) => ({ ok: post.selected === id && post.inspector && pre.selected !== id, detail: `from ${pre.selected} to ${post.selected}` }),
  })

  // 5. Deselect by clicking empty canvas. Warm-up selects a machine first.
  await timedStep(ctx, INTERACTIONS[4], {
    warm: async () => {
      const current = (await snapshot(page)).selected
      const others = (await visibleMachines(page)).filter((m) => m.id !== current)
      if (others.length === 0) throw new Error('no machine to select for warm-up')
      await clickAt(page, others[0])
      await waitSelected(page, others[0].id)
    },
    prep: () => requireEmptyCentre(page),
    act: async (p) => {
      await clickAt(page, p)
      await waitDeselected(page)
    },
    verdict: (pre, post) => ({ ok: post.selected === null && !post.inspector, detail: `selected ${pre.selected} -> ${post.selected}, inspector ${post.inspector}` }),
  })

  // 6. Drag one machine 200 px towards the middle of the canvas (in 20 steps). The warm-up drags it
  // 200 px the other way first, so the machine ends up where it started and stays on screen.
  let dragStep = -200
  await timedStep(ctx, INTERACTIONS[5], {
    warm: async () => {
      const v = await visibleMachines(page)
      if (v.length === 0) throw new Error('no machine visible to drag')
      dragId = v[0].id
      const canvas = await page.evaluate(() => {
        const c = document.querySelector('.react-flow').getBoundingClientRect()
        return (c.left + c.right) / 2
      })
      dragStep = v[0].x > canvas ? -200 : 200
      await dragBy(page, v[0], -dragStep)
    },
    watch: () => dragId,
    prep: async () => {
      // The header point of this machine, if it lies inside the canvas. Not required to be the topmost
      // element there: nodes overlap more in some layouts, and the movement check decides if it worked.
      const h = await page.evaluate((id) => {
        const c = document.querySelector('.react-flow').getBoundingClientRect()
        const el = [...document.querySelectorAll('.react-flow__node-recipe')].find((e) => e.dataset.id === id)
        if (!el) return null
        const b = el.getBoundingClientRect()
        const x = b.left + b.width * 0.45
        const y = b.top + b.height * 0.12
        return x > c.left + 10 && x < c.right - 20 && y > c.top + 10 && y < c.bottom - 60 ? { x, y } : null
      }, dragId)
      if (!h) throw new Error('dragged machine is not on screen')
      return h
    },
    act: (h) => dragBy(page, h, dragStep),
    verdict: (pre, post) => {
      const dx = post.left !== null && pre.left !== null ? Math.round(post.left - pre.left) : null
      return { ok: dx !== null && Math.abs(dx - dragStep) < 40, detail: `moved ${dx} px on screen (expected ${dragStep})` }
    },
  })

  // 7. Fit button. Warm-up pans away first, so Fit has something to do.
  await timedStep(ctx, INTERACTIONS[6], {
    warm: async () => {
      const s = await requireEmptyCentre(page)
      await pan(page, 600, s.x, s.y)
    },
    act: () => clickByText(page, 'Fit'),
    verdict: (pre, post) => ({ ok: pre.transform !== post.transform, detail: `zoom ${pre.zoom?.toFixed(3)} -> ${post.zoom?.toFixed(3)}` }),
  })

  // 8. Zoom in button. Warm-up zooms out first, so the measured press is a x2 step.
  await timedStep(ctx, INTERACTIONS[7], {
    warm: async () => {
      await clickSelector(page, '[aria-label="Zoom out"]')
    },
    act: () => clickSelector(page, '[aria-label="Zoom in"]'),
    verdict: (pre, post) => ({ ok: pre.zoom !== null && post.zoom !== null && post.zoom > pre.zoom * 1.5, detail: `zoom ${pre.zoom?.toFixed(3)} -> ${post.zoom?.toFixed(3)}` }),
  })
}

// ---------- runs ----------

async function runOnce(size, cond, run) {
  const rec = { size, condition: cond.key, run: run + 1, status: 'error', error: null, setupMs: null, machines: null, zoomAtStart: null, errors: [], events: [], steps: [] }
  let opened = null
  try {
    const url = cond.link(size)
    const t0 = Date.now()
    opened = await openGraph(url)
    rec.setupMs = Date.now() - t0
    const { page, browser } = opened
    // Crashes and disconnects are not page errors, so record them separately with their time.
    const since = Date.now()
    const event = (what) => rec.events.push({ at: Date.now() - since, what })
    page.on('error', (e) => event(`page crashed: ${firstLine(e)}`))
    page.on('close', () => event('page closed'))
    browser.on('disconnected', () => event('browser disconnected'))
    rec.machines = await page.evaluate(() => document.querySelectorAll('.react-flow__node-recipe').length)
    await setView(page)
    rec.zoomAtStart = (await snapshot(page)).zoom
    rec.onScreen = await onScreenCount(page)
    await interactions({ page, cdp: opened.cdp, label: `${size} / ${cond.key} / run ${run + 1}`, steps: rec.steps })
    rec.status = rec.steps.length === INTERACTIONS.length && rec.steps.every((s) => s.ok) ? 'ok' : 'partial'
  } catch (e) {
    rec.error = firstLine(e)
  } finally {
    if (opened) {
      rec.errors = opened.page.errors.slice(0, 30)
      await opened.browser.close().catch(() => {})
    }
  }
  if (rec.error) rec.status = 'error'
  return rec
}

// ---------- summary ----------

const round = (x) => Math.round(x * 10) / 10

function metricsOf(m) {
  return {
    js: m.scriptMs,
    render: m.renderMs,
    paint: m.cpuMs.Paint ?? 0,
    raster: m.cpuMs.RasterTask ?? 0,
    gpu: m.cpuMs.GPUTask ?? 0,
    longest: m.longestTaskMs,
    commits: m.commits,
    renders: m.renderTotal,
    slowestInput: Math.round(m.interactions[0]?.duration ?? 0),
  }
}

function stat(values) {
  if (values.length === 0) return null
  return { median: round(median(values)), min: round(Math.min(...values)), max: round(Math.max(...values)), n: values.length }
}

function summarise(runsData) {
  const out = []
  for (const size of sizes) {
    for (const interaction of INTERACTIONS) {
      for (const cond of CONDITIONS) {
        const recs = runsData.filter((r) => r.size === size && r.condition === cond.key)
        const steps = recs.map((r) => r.steps.find((s) => s.name === interaction) ?? null)
        const good = steps.filter((s) => s && s.ok && s.measure)
        const metrics = {}
        const perRun = good.map((s) => metricsOf(s.measure))
        for (const k of METRIC_KEYS) metrics[k] = stat(perRun.map((m) => m[k]))
        const failures = recs.map((r, i) => (steps[i] ? (steps[i].ok ? null : steps[i].detail) : `run ${r.run} produced no step${r.error ? `: ${r.error}` : ''}`)).filter(Boolean)
        out.push({ size, interaction, condition: cond.key, runsAttempted: recs.length, okRuns: good.length, failures, metrics })
      }
    }
  }
  return out
}

const fmt = (s) => (s ? `${s.median} (${s.min}–${s.max})` : '—')
const medOf = (summary, size, interaction, condition, key) => summary.find((s) => s.size === size && s.interaction === interaction && s.condition === condition)?.metrics[key]?.median ?? null
const pct = (after, base) => (after === null || base === null || base === 0 ? 'n/a' : `${after / base >= 1 ? '+' : ''}${Math.round((after / base - 1) * 100)}%`)

function markdownTables(summary) {
  const lines = []
  lines.push('### Table 1: median (min–max) over the runs, per interaction and build')
  lines.push('')
  lines.push('| Plan | Interaction | Build | JS ms | Style+layout+paint ms | Paint ms | Raster ms | GPU ms | Longest block ms | React commits | Component renders | Checks |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const s of summary) {
    const checks = s.okRuns === s.runsAttempted && s.failures.length === 0 ? `${s.okRuns}/${s.runsAttempted} ok` : `${s.okRuns}/${s.runsAttempted} ok; ${s.failures.slice(0, 2).map((f) => f.slice(0, 90)).join('; ')}`
    lines.push(
      `| ${s.size} | ${s.interaction} | ${s.condition} | ${fmt(s.metrics.js)} | ${fmt(s.metrics.render)} | ${fmt(s.metrics.paint)} | ${fmt(s.metrics.raster)} | ${fmt(s.metrics.gpu)} | ${fmt(s.metrics.longest)} | ${fmt(s.metrics.commits)} | ${fmt(s.metrics.renders)} | ${checks} |`,
    )
  }
  lines.push('')
  lines.push('### Table 2: medians, before-old → before-new → after')
  lines.push('')
  lines.push('| Plan | Interaction | JS ms | Style+layout+paint ms | Longest block ms | Component renders |')
  lines.push('|---|---|---|---|---|---|')
  const arrow = (size, interaction, key) => {
    const v = CONDITIONS.map((c) => medOf(summary, size, interaction, c.key, key))
    return v.map((x) => (x === null ? '—' : x)).join(' → ')
  }
  for (const size of sizes) {
    for (const interaction of INTERACTIONS) {
      lines.push(`| ${size} | ${interaction} | ${arrow(size, interaction, 'js')} | ${arrow(size, interaction, 'render')} | ${arrow(size, interaction, 'longest')} | ${arrow(size, interaction, 'renders')} |`)
    }
  }
  lines.push('')
  lines.push('### Table 3: after vs before, from the medians (negative = after is lower)')
  lines.push('')
  lines.push('| Plan | Interaction | JS vs old | JS vs new | Style+layout+paint vs old | vs new | Longest block vs old | vs new | Renders vs old | vs new |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|')
  for (const size of sizes) {
    for (const interaction of INTERACTIONS) {
      const cells = []
      for (const key of ['js', 'render', 'longest', 'renders']) {
        const after = medOf(summary, size, interaction, 'after', key)
        cells.push(pct(after, medOf(summary, size, interaction, 'before-old', key)))
        cells.push(pct(after, medOf(summary, size, interaction, 'before-new', key)))
      }
      lines.push(`| ${size} | ${interaction} | ${cells.join(' | ')} |`)
    }
  }
  return lines.join('\n')
}

function errorCounts(runsData) {
  const counts = new Map()
  for (const r of runsData) for (const e of r.errors) counts.set(e.slice(0, 160), (counts.get(e.slice(0, 160)) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
}

function save(doc) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 2))
}

// ---------- main ----------

const runsData = []
const started = new Date().toISOString()
console.log(`Final canvas test. Sizes: ${sizes.join(', ')}. Runs per condition: ${RUNS}. BEFORE=${BEFORE} AFTER=${AFTER}`)

for (const size of sizes) {
  for (let run = 0; run < RUNS; run++) {
    for (const cond of CONDITIONS) {
      const t0 = Date.now()
      const rec = await runOnce(size, cond, run)
      runsData.push(rec)
      const bad = rec.steps.filter((s) => !s.ok).map((s) => `${s.name}: ${s.detail}`)
      console.log(
        `${size} / ${cond.key} / run ${run + 1}: ${rec.status}${rec.error ? ` (${rec.error})` : ''}, setup ${rec.setupMs ?? '—'} ms, machines ${rec.machines ?? '—'}, ` +
          `on screen ${rec.onScreen ?? '—'} of ${rec.machines ?? '—'} at zoom ${rec.zoomAtStart?.toFixed?.(3) ?? '—'}, ` +
          `steps ${rec.steps.filter((s) => s.ok).length}/${INTERACTIONS.length} ok, took ${Math.round((Date.now() - t0) / 1000)} s` +
          (bad.length ? `\n  not ok: ${bad.join(' | ')}` : ''),
      )
      save({ started, finished: null, complete: false, origins: { BEFORE, AFTER }, runs: RUNS, sizes, plans: Object.fromEntries(sizes.map((s) => [s, PLANS[s]])), interactions: INTERACTIONS, runsData })
    }
  }
}

const summary = summarise(runsData)
const tables = markdownTables(summary)
const errors = errorCounts(runsData)
save({ started, finished: new Date().toISOString(), complete: true, origins: { BEFORE, AFTER }, runs: RUNS, sizes, plans: Object.fromEntries(sizes.map((s) => [s, PLANS[s]])), interactions: INTERACTIONS, summary, runsData, pageErrors: errors })

console.log('')
console.log(tables)
console.log('')
console.log('### Page errors (message, number of runs it appeared in)')
if (errors.length === 0) console.log('none')
for (const [msg, n] of errors.slice(0, 15)) console.log(`- ${n} × ${msg}`)
console.log('')
console.log(`Raw numbers: ${OUT}`)
