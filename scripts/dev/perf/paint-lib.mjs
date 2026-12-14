// Shared helpers for the paint measurements (painting, rasterising and compositing the graph).
// Built on lib.mjs and graph-util.mjs, which are not changed.
//
// A "variant" is a page to measure: { name, origin, css? }. `origin` is a static server (for example
// a copy of the build from before a change, and the current build), `css` an optional stylesheet
// injected after load, to screen a candidate rule before it goes into globals.css.
//
// Every scenario starts from the same view: Fit, then wheel steps at the middle of the canvas until
// the zoom is within 5% of the scenario's target. The plan layout does not depend on CSS, so two
// variants of the same plan see the same machines.

import { measure, median, open, pan, planLink, ready, wait, zoom } from './lib.mjs'
import { clickButton, currentZoom, emptyPoint, visibleMachines, zoomState } from './graph-util.mjs'

export const WIDTH = 1720
export const HEIGHT = 980
// Middle of the canvas: the sidebar takes the left 400 px on a wide window.
export const CX = 1060
export const CY = 490

/** Opens `variant` on a plan of `size` at device scale factor `dsf`. Returns { browser, page, cdp }. */
export async function openVariant(variant, size, dsf = 1) {
  for (let attempt = 1; ; attempt++) {
    let opened
    try {
      opened = await open(null, { width: WIDTH, height: HEIGHT })
      // Before navigating: the icon atlas size is chosen once per page load from devicePixelRatio.
      await opened.page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: dsf })
      await opened.page.goto(planLink(size, variant.origin), { waitUntil: 'networkidle0', timeout: 180000 })
      await ready(opened.page)
      if (variant.css) await opened.page.addStyleTag({ content: variant.css })
      await wait(800)
      return opened
    } catch (error) {
      if (opened) await opened.browser.close().catch(() => {})
      if (attempt >= 3) throw error
      console.log(`  open ${variant.name} failed (${error.message.split('\n')[0]}), retry ${attempt}`)
      await wait(3000)
    }
  }
}

async function stableZoom(page) {
  let last = await currentZoom(page)
  for (let i = 0; i < 20; i++) {
    await wait(120)
    const z = await currentZoom(page)
    if (z === last) return z
    last = z
  }
  return last
}

/** Fit, then wheel at the canvas middle until the zoom is within 5% of `target`. */
export async function setZoom(page, target) {
  await clickButton(page, 'Fit')
  await stableZoom(page)
  await page.mouse.move(CX, CY)
  for (let i = 0; i < 300; i++) {
    const z = await currentZoom(page)
    if (z === null) break
    if (z < target / 1.05) await page.mouse.wheel({ deltaY: -30 })
    else if (z > target * 1.05) await page.mouse.wheel({ deltaY: 30 })
    else break
    await wait(25)
  }
  return stableZoom(page)
}

/** Clicks the empty canvas: deselects, closes the inspector. */
export async function deselect(page) {
  const p = await emptyPoint(page)
  if (p) await page.mouse.click(p.x, p.y)
  await wait(300)
}

export const SCENARIOS = {
  // Drag the canvas in a circle for 2 s at 50% zoom (details shown, many machines on screen).
  pan: { zoom: 0.5, action: async (page) => {
    const p = await emptyPoint(page)
    if (!p) throw new Error('no empty canvas point')
    await pan(page, 2000, p.x, p.y)
  } },
  // The same at 100%.
  pan100: { zoom: 1, action: async (page) => {
    const p = await emptyPoint(page)
    if (!p) throw new Error('no empty canvas point')
    await pan(page, 2000, p.x, p.y)
  } },
  // Wheel in and out for 2 s from 30%: crosses the 40% overview threshold both ways (0.3 .. ~0.8).
  zoomx: { zoom: 0.3, action: (page) => zoom(page, 2000, CX, CY) },
  // Wheel in and out for 2 s from 50%: stays above the threshold (0.5 .. ~1.35).
  zoomn: { zoom: 0.5, action: (page) => zoom(page, 2000, CX, CY) },
  // Select a machine and keep it selected for 2 s: its belts march, its progress arrow fills.
  // The machine is picked among those whose header is really on top (not under a belt label).
  select: { zoom: 0.8, action: async (page, run, machines) => {
    const m = machines[run % machines.length]
    await page.mouse.click(m.x, m.y)
    await wait(2000)
  }, before: async (page) => {
    const machines = await visibleMachines(page)
    if (machines.length === 0) throw new Error('no machine to click')
    return machines
  }, after: deselect },
}

export const FIELDS = ['Paint', 'PrePaint', 'Layerize', 'Commit', 'RasterTask', 'GPUTask', 'UpdateLayoutTree']

/** Paint pipeline CPU of one measurement: everything after style and layout, on every thread. */
export const pipeline = (r) => ['Paint', 'PrePaint', 'Layerize', 'Commit', 'RasterTask', 'GPUTask'].reduce((s, f) => s + (r.cpuMs[f] ?? 0), 0)

/** One scenario run on an open page. Returns the measure() result plus zoom info. */
export async function runScenario(opened, name, run) {
  const { page, cdp } = opened
  const sc = SCENARIOS[name]
  const z0 = await setZoom(page, sc.zoom)
  const state0 = await zoomState(page)
  const prepared = sc.before ? await sc.before(page) : undefined
  await wait(400)
  const r = await measure(page, cdp, `${name} ${run}`, () => sc.action(page, run, prepared))
  r.zoom = `${z0?.toFixed(2)} ${state0} -> ${(await currentZoom(page))?.toFixed(2)} ${await zoomState(page)}`
  r.selected = await page.evaluate(() => document.querySelectorAll('.react-flow__node.selected').length)
  r.moving = await page.evaluate(() => document.querySelectorAll('.flow-edge-dash[data-moving="true"]').length)
  if (sc.after) await sc.after(page)
  return r
}

const round = (v) => Math.round(v * 10) / 10

export function summarise(results) {
  const out = { runs: results.length }
  for (const f of FIELDS) out[f] = round(median(results.map((r) => r.cpuMs[f] ?? 0)))
  out.pipeline = round(median(results.map(pipeline)))
  out.frames = median(results.map((r) => r.counts.Commit ?? 0))
  out.paints = median(results.map((r) => r.counts.Paint ?? 0))
  out.rasterPerRun = results.map((r) => round(r.cpuMs.RasterTask ?? 0))
  out.gpuPerRun = results.map((r) => round(r.cpuMs.GPUTask ?? 0))
  out.pipelinePerRun = results.map((r) => round(pipeline(r)))
  out.pipelinePerFrame = round(median(results.map((r) => pipeline(r) / Math.max(1, r.counts.Commit ?? 1))))
  out.zooms = [...new Set(results.map((r) => r.zoom))].slice(0, 3)
  return out
}

export function row(name, s) {
  return (
    `${name.padEnd(14)} pipeline ${String(s.pipeline).padStart(7)} | paint ${s.Paint} prepaint ${s.PrePaint} layerize ${s.Layerize} commit ${s.Commit} | raster ${s.RasterTask} | GPU ${s.GPUTask} | style ${s.UpdateLayoutTree}` +
    ` | frames ${s.frames} | per frame ${s.pipelinePerFrame}\n${''.padEnd(16)}pipeline/run ${s.pipelinePerRun.join(' ')} | GPU/run ${s.gpuPerRun.join(' ')}`
  )
}
