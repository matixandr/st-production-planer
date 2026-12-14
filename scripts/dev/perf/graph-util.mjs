// Helpers for paint-lib.mjs, built on lib.mjs.
//
//   import { openPlan, timed, summarise, printSummary, saveSummary, ... } from './graph-util.mjs'
//
// Environment:
//   PERF_RUNS=3          runs per scenario (at least 3 for production numbers)
//   PERF_OUT=<dir>       where the JSON summaries go (default: the OS temp folder)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEV, PROD, measure, median, open, planLink, ready, wait } from './lib.mjs'

export const RUNS = Math.max(1, Number(process.env.PERF_RUNS ?? 3))
export const OUT_DIR = process.env.PERF_OUT ?? path.join(os.tmpdir(), 'st-planner-perf')

/** Opens a ready-made plan in a fresh browser ('prod' or 'dev'). Call browser.close() when done. */
export async function openPlan(size, origin = 'prod') {
  // The local static server sometimes refuses a connection while others are loading pages; retry.
  const url = planLink(size, origin === 'dev' ? DEV : PROD)
  let opened
  for (let attempt = 1; ; attempt++) {
    try {
      // Open without navigating, so media emulation is in place before the first load.
      opened = await open(null)
      if (process.env.PERF_REDUCED_MOTION === '1') {
        // Turns off the belt and progress animations (see the reduced-motion rules in globals.css).
        await opened.page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
      }
      await opened.page.goto(url, { waitUntil: 'networkidle0', timeout: 120000 })
      await ready(opened.page)
      break
    } catch (error) {
      if (opened) await opened.browser.close().catch(() => {})
      opened = undefined
      if (attempt >= 3) throw error
      console.log(`  open failed (${error.message.split('\n')[0]}), retry ${attempt}`)
      await wait(3000)
    }
  }
  const { browser, page, cdp } = opened
  // PERF_EXTRA_CSS injects a stylesheet after load: used for A/B tests of one rule at a time.
  if (process.env.PERF_EXTRA_CSS) await page.addStyleTag({ content: process.env.PERF_EXTRA_CSS })
  // One warm-up pass over the canvas so lazy icon sheets and first-use code are not billed to run 1.
  await wait(600)
  return { browser, page, cdp }
}

/**
 * Machines whose header point is really on top (not under the inspector, the zoom panel or another
 * node) and inside the window. Returns [{ id, x, y }] in screen pixels.
 */
export function visibleMachines(page) {
  return page.evaluate(() => {
    const out = []
    for (const el of document.querySelectorAll('.react-flow__node-recipe')) {
      const b = el.getBoundingClientRect()
      if (b.width < 20) continue
      const x = b.left + b.width * 0.45
      const y = b.top + b.height * 0.12
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue
      const hit = document.elementFromPoint(x, y)
      if (!hit || !el.contains(hit)) continue
      out.push({ id: el.dataset.id, x, y })
    }
    return out
  })
}

/** A point on empty canvas (the React Flow pane), not on a node, edge, panel or inspector. */
export function emptyPoint(page) {
  return page.evaluate(() => {
    for (let y = 120; y < innerHeight - 120; y += 30) {
      for (let x = 470; x < innerWidth - 480; x += 30) {
        // Only the pane, renderer or viewport itself: edge labels and rate badges also sit inside the pane.
        const hit = document.elementFromPoint(x, y)
        if (!hit) continue
        if (hit.classList.contains('react-flow__pane') || hit.classList.contains('react-flow__renderer') || hit.classList.contains('react-flow__viewport')) return { x, y }
      }
    }
    return null
  })
}

export const selectedId = (page) => page.evaluate(() => document.querySelector('.react-flow__node-recipe.selected')?.dataset.id ?? null)
export const inspectorOpen = (page) => page.evaluate(() => !!document.querySelector('aside[aria-label="Machine settings"]'))
export const zoomState = (page) => page.evaluate(() => document.querySelector('[data-zoom]')?.getAttribute('data-zoom') ?? null)
export const currentZoom = (page) => page.evaluate(() => {
  const el = document.querySelector('.react-flow__viewport')
  const m = el?.style.transform.match(/scale\(([^)]+)\)/)
  return m ? Number(m[1]) : null
})

/** Wheel steps until `done()` is true; returns how many steps it took (or -1 if it never did). */
export async function wheelUntil(page, deltaY, done, cap = 400) {
  for (let i = 1; i <= cap; i++) {
    await page.mouse.wheel({ deltaY })
    await wait(16)
    if (await done()) return i
  }
  return -1
}

/**
 * Zooms in (not measured) until the machines show their details. The plan opens zoomed out past
 * the 40% overview threshold, where slots and text are hidden; most interactions need them shown.
 */
export async function ensureNear(page, minZoom = 0.6) {
  // Fit first so the whole plan is on screen, then zoom in around the middle of the plan.
  await clickButton(page, 'Fit')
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
  await wheelUntil(page, -60, async () => (await currentZoom(page)) >= minZoom, 200)
  await wait(250)
}

/** Clicks a text button (exact trimmed text) anywhere on the page. Throws when it is not there. */
export async function clickButton(page, text) {
  const handle = await page.evaluateHandle((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t && !b.disabled) ?? null, text)
  const el = handle.asElement()
  if (!el) throw new Error(`no enabled button "${text}"`)
  await el.click()
}

/** Finds a mouse position on the canvas that is empty and clicks it (deselects). */
export async function clickEmpty(page) {
  const p = await emptyPoint(page)
  if (!p) throw new Error('no empty canvas point found')
  await page.mouse.click(p.x, p.y)
}

/**
 * Runs `action` under measure() and checks that it had its intended effect.
 * `check` runs after the measurement and returns true or false.
 */
export async function timed(page, cdp, label, action, check) {
  const before = { zoom: await currentZoom(page), state: await zoomState(page) }
  const result = await measure(page, cdp, label, action)
  result.ok = check ? await check() : true
  result.zoom = `${before.zoom?.toFixed(2)} ${before.state} -> ${(await currentZoom(page))?.toFixed(2)} ${await zoomState(page)}`
  return result
}

/** Median of every metric over the runs of one scenario. Component renders are medians per component. */
export function summarise(name, size, runs) {
  const med = (f) => median(runs.map(f))
  const names = new Set(runs.flatMap((r) => Object.keys(r.renders)))
  const renders = {}
  for (const n of names) renders[n] = med((r) => r.renders[n] ?? 0)
  return {
    name,
    size,
    runs: runs.length,
    scriptMs: med((r) => r.scriptMs),
    renderMs: med((r) => r.renderMs),
    styleMs: med((r) => r.cpuMs.UpdateLayoutTree ?? 0),
    layoutMs: med((r) => r.cpuMs.Layout ?? 0),
    prePaintMs: med((r) => r.cpuMs.PrePaint ?? 0),
    paintMs: med((r) => r.cpuMs.Paint ?? 0),
    layerizeMs: med((r) => r.cpuMs.Layerize ?? 0),
    longestTaskMs: med((r) => r.longestTaskMs),
    commits: med((r) => r.commits),
    renderTotal: med((r) => r.renderTotal),
    slowestInputMs: med((r) => Math.round(r.interactions[0]?.duration ?? 0)),
    layoutCount: med((r) => r.counts.Layout ?? 0),
    paintCount: med((r) => r.counts.Paint ?? 0),
    ok: runs.every((r) => r.ok !== false),
    checks: runs.map((r) => (r.ok === false ? 'FAILED' : 'ok')).join(','),
    zoom: [...new Set(runs.map((r) => r.zoom).filter(Boolean))].join('; '),
    renders,
  }
}

export function printSummary(s) {
  const top = Object.entries(s.renders)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([n, c]) => `${n} x${c}`)
    .join(', ')
  console.log(
    `${s.name} [${s.size}] (median of ${s.runs}; checks per run: ${s.checks})\n` +
      `  script ${s.scriptMs} ms | style+layout+paint ${s.renderMs} ms = style ${s.styleMs} + layout ${s.layoutMs} + prePaint ${s.prePaintMs} + paint ${s.paintMs} + layerize ${s.layerizeMs}\n` +
      `  longest task ${s.longestTaskMs} ms | slowest input-to-paint ${s.slowestInputMs} ms | commits ${s.commits} | renders ${s.renderTotal}${top ? ` (${top})` : ''}` +
      (s.zoom ? `\n  zoom: ${s.zoom}` : ''),
  )
}

/** Writes all summaries of one script to OUT_DIR/<name>.json and returns the path. */
export function saveSummaries(name, summaries) {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const file = path.join(OUT_DIR, `${name}.json`)
  fs.writeFileSync(file, JSON.stringify(summaries, null, 2))
  return file
}

export { wait }

/**
 * Reads arguments: `node graph-x.mjs [sizes] [prod|dev] [near|open]`.
 * `near` (default) zooms in to where machine details are drawn before measuring; `open` keeps the
 * zoom the plan opens with (overview mode for the large and huge plans).
 */
export function parseArgs(defaults = 'medium,large,huge') {
  const sizes = (process.argv[2] ?? defaults).split(',').map((s) => s.trim()).filter(Boolean)
  const origin = process.argv[3] === 'dev' ? 'dev' : 'prod'
  const zoomMode = process.argv[4] === 'open' ? 'open' : 'near'
  return { sizes, origin, zoomMode }
}
