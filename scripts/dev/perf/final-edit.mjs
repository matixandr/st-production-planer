// Final measurement of editing a plan: what each edit costs, before and after the optimisation.
//
//   node scripts/dev/perf/final-edit.mjs [sizes...]          default sizes: large giant
//   node scripts/dev/perf/final-edit.mjs medium large giant
//   BEFORE_ORIGIN (default http://127.0.0.1:3002), AFTER_ORIGIN (default http://127.0.0.1:3003)
//   PERF_RUNS=3 (default) runs per table row
//
// Sizes: small, medium, large, huge, giant (the keys of PLANS in lib.mjs).
//
// Conditions, alternated for every run (never one finished before the next starts):
//   before-old  BEFORE origin, the plan as the old app built it (oldPlanLink)
//   before-new  BEFORE origin, the loop-free plan the new app builds (planLink)
//   after       AFTER origin, planLink
//
// Edits (each run opens a fresh page, does setup that is not measured, then measures one edit with
// lib.mjs measure()). Every edit is checked on the page: a value, a node or a chip has to change.
//   rate              one digit typed into the rate field of the first target (the value is selected
//                     first, unmeasured; the measured keystroke replaces it)
//   tier              one voltage chip click in the inspector of a selected GregTech machine
//   remove            "Remove" in the inspector of machine 0 (the only control that removes a machine)
//   supply            "Hide supply nodes", then "Show supply nodes" (both measured, one page)
//   add               "Add item", type "steel plate", Enter (the whole picker flow is measured)
// Plus, once per condition, on a blank planner: add "Nano Processor Mainframe" (unmeasured), then press
// "Make all" until the tree stops growing; every press is measured.
//
// Output: markdown tables on stdout, every raw number in .cache/perf-final/edit.json.
// A failed run is recorded (with its error) and the script carries on. The browser of a failed run is
// closed before the next one starts.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLANS, clickMachine, clickText, measure, oldPlanLink, open, planLink, ready, wait } from './lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const OUT_DIR = path.join(ROOT, '.cache', 'perf-final')
const OUT = path.join(OUT_DIR, 'edit.json')
const BEFORE = process.env.BEFORE_ORIGIN ?? 'http://127.0.0.1:3002'
const AFTER = process.env.AFTER_ORIGIN ?? 'http://127.0.0.1:3003'
const RUNS = Number(process.env.PERF_RUNS ?? 3)
const SETTLE_MS = 800
const MAKE_ALL_CAP = 15
const RATE_DIGITS = ['7', '3', '9']
const RATE_WARM = '4'
const VOLTAGES = ['LV', 'MV', 'HV', 'EV', 'IV', 'LuV', 'ZPM', 'UV', 'UHV']

const CONDITIONS = [
  { key: 'before-old', origin: BEFORE, link: (size) => oldPlanLink(size, BEFORE) },
  { key: 'before-new', origin: BEFORE, link: (size) => planLink(size, BEFORE) },
  { key: 'after', origin: AFTER, link: (size) => planLink(size, AFTER) },
]
const MAKE_ALL_CONDITIONS = [
  { key: 'before', origin: BEFORE },
  { key: 'after', origin: AFTER },
]

const argSizes = process.argv.slice(2)
const unknownSizes = argSizes.filter((s) => !(s in PLANS))
if (unknownSizes.length) {
  console.error(`unknown size(s): ${unknownSizes.join(', ')}. Use: ${Object.keys(PLANS).join(', ')}`)
  process.exit(2)
}
const SIZES = argSizes.length ? [...new Set(argSizes)] : ['large', 'giant']

const state = {
  startedAt: new Date().toISOString(),
  origins: { before: BEFORE, after: AFTER },
  runsPerRow: RUNS,
  sizes: SIZES,
  settleMs: SETTLE_MS,
  records: [],
  makeAll: [],
}

function save() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(state, null, 1))
}

const firstLine = (e) => String(e?.message ?? e).split('\n')[0]
const round = (n) => (n === null || n === undefined || Number.isNaN(n) ? n : Math.round(n * 10) / 10)

// ---- page helpers (the same selectors the edit-* scripts use; checked against both builds) ----

/** Machines on the canvas. */
const countNodes = (page) => page.$$eval('.react-flow__node-recipe', (els) => els.length)
/** Every node on the canvas: machines plus the supply nodes that the Hide/Show toggle adds and removes. */
const countAllNodes = (page) => page.$$eval('.react-flow__node', (els) => els.length)
const countEdges = (page) => page.$$eval('.react-flow__edge', (els) => els.length)

/** Sum of the counts in the "Machines to build" list. */
const machinesToBuild = (page) =>
  page.evaluate(() => {
    const h = [...document.querySelectorAll('h2')].find((e) => e.textContent.trim() === 'Machines to build')
    if (!h) return 0
    return [...h.closest('section').querySelectorAll('span.flex-none')].reduce((sum, s) => sum + Number(s.textContent.trim().replace(/^x/, '')), 0)
  })

/** aria-labels of the rate fields in the "Produce" section: one per target. */
const producedNames = (page) =>
  page.evaluate(() => {
    const section = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent.trim() === 'Produce')
    return section ? [...section.querySelectorAll('input[inputmode="decimal"]')].map((i) => i.getAttribute('aria-label')) : []
  })

const rateValue = (page) =>
  page.evaluate(() => {
    const section = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent.trim() === 'Produce')
    return section?.querySelector('input[inputmode="decimal"]')?.value ?? null
  })

async function rateField(page) {
  const handle = await page.evaluateHandle(() => {
    const section = [...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent.trim() === 'Produce')
    return section?.querySelector('input[inputmode="decimal"]') ?? null
  })
  const el = handle.asElement()
  if (!el) throw new Error('no rate field in the Produce section')
  return el
}

const hasEnabledButton = (page, text) => page.evaluate((text) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === text && !b.disabled), text)

/** Clicks an enabled button inside the inspector ("Machine settings") with exactly this text. */
async function clickInspector(page, text) {
  const handle = await page.evaluateHandle((text) => {
    const aside = document.querySelector('aside[aria-label="Machine settings"]')
    return aside ? ([...aside.querySelectorAll('button')].find((b) => b.textContent.trim() === text && !b.disabled) ?? null) : null
  }, text)
  const el = handle.asElement()
  if (!el) throw new Error(`no enabled inspector button "${text}"`)
  await el.click()
}

const inspectorHas = (page, text) =>
  page.evaluate((text) => {
    const aside = document.querySelector('aside[aria-label="Machine settings"]')
    return aside ? [...aside.querySelectorAll('button')].some((b) => b.textContent.trim() === text && !b.disabled) : false
  }, text)

/** The voltage chips of the open inspector: which one is pressed, which are enabled and not pressed. */
const voltageState = (page) =>
  page.evaluate((names) => {
    const aside = document.querySelector('aside[aria-label="Machine settings"]')
    if (!aside) return null
    const chips = [...aside.querySelectorAll('button')].filter((b) => names.includes(b.textContent.trim()))
    return {
      chips: chips.length,
      pressed: chips.find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent.trim() ?? null,
      enabled: chips.filter((b) => !b.disabled && b.getAttribute('aria-pressed') !== 'true').map((b) => b.textContent.trim()),
    }
  }, VOLTAGES)

/** Selects the first of the first 25 machines whose inspector shows voltage chips. Setup only. */
async function selectTieredMachine(page) {
  const count = await countNodes(page)
  for (let n = 0; n < Math.min(count, 25); n++) {
    if (!(await clickMachine(page, n))) continue
    await wait(300)
    const v = await voltageState(page)
    if (v && v.chips > 0) return true
    await clickInspector(page, 'Close').catch(() => {})
    await wait(200)
  }
  return false
}

async function selectAllIn(page, field) {
  await field.focus()
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyA')
  await page.keyboard.up('Control')
}

/** Opens the item picker, waits for its search box, and closes it again (setup, not measured). */
async function warmPicker(page) {
  await clickText(page, 'Add item')
  await page.waitForSelector('input[aria-label="Search items"]', { timeout: 10000 })
  await page.keyboard.press('Escape')
  await wait(SETTLE_MS)
  if (await page.$('input[aria-label="Search items"]')) throw new Error('item picker did not close after Escape')
}

// ---- measuring ----

/** lib.mjs measure(), reduced to the numbers this script keeps. */
async function timed(page, cdp, step, action) {
  const m = await measure(page, cdp, step, action, { settleMs: SETTLE_MS })
  return {
    step,
    scriptMs: m.scriptMs,
    renderMs: m.renderMs,
    longestTaskMs: m.longestTaskMs,
    busyMs: m.busyMs,
    wallMs: m.wallMs,
    commits: m.commits,
    renderTotal: m.renderTotal,
    renders: m.renders,
    slowestInputMs: m.interactions[0] ? round(m.interactions[0].duration) : null,
    cpuMs: m.cpuMs,
  }
}

/**
 * Opens a plan (or the blank planner) in a fresh page and waits until it can be used. The machine is
 * shared and busy, so a launch or a load can fail: up to 3 attempts, each with a fresh browser. A failed
 * attempt's browser is closed before the next one starts. Returns { browser, page, cdp, badResponses, attempts }.
 */
async function openWith(url, { blank = false } = {}) {
  let lastError = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    let opened
    try {
      opened = await open(null)
    } catch (e) {
      lastError = e
      await wait(3000)
      continue
    }
    const { page } = opened
    opened.badResponses = []
    opened.attempts = attempt
    page.on('response', (r) => {
      if (r.status() >= 400) opened.badResponses.push(`${r.status()} ${new URL(r.url()).pathname}`)
    })
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
      if (blank) {
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Add item'), { timeout: 60000 })
      } else {
        await ready(page, 1500)
      }
      return opened
    } catch (e) {
      lastError = e
      await opened.browser.close().catch(() => {})
      await wait(3000)
    }
  }
  throw new Error(`could not open ${url} after 3 attempts: ${firstLine(lastError)}`)
}

// ---- the edits. Each returns an array of steps: { ...timed, check }. `run` picks the digit / chip. ----

async function editRate(page, cdp, run) {
  const digit = RATE_DIGITS[run % RATE_DIGITS.length]
  const snapshot = async () => ({ nodes: await countNodes(page), build: await machinesToBuild(page), value: await rateValue(page) })
  await selectAllIn(page, await rateField(page))
  await page.keyboard.type(RATE_WARM)
  await wait(SETTLE_MS)
  await selectAllIn(page, await rateField(page))
  const before = await snapshot()
  const m = await timed(page, cdp, 'rate: one digit', () => page.keyboard.type(digit))
  const after = await snapshot()
  return [
    {
      ...m,
      check: {
        valueBefore: before.value,
        typed: digit,
        valueAfter: after.value,
        passed: after.value === digit,
        machines: [before.nodes, after.nodes],
        machinesToBuild: [before.build, after.build],
        changed: before.nodes !== after.nodes || before.build !== after.build,
      },
    },
  ]
}

async function editTier(page, cdp) {
  if (!(await selectTieredMachine(page))) throw new Error('no machine with voltage chips among the first 25 machines')
  await wait(300)
  // Warm-up click (not measured) on a chip other than EV, so the measured click is the same change
  // (to EV, when EV is enabled) in every condition.
  const warm = (await voltageState(page)).enabled.find((c) => c !== 'EV')
  if (warm) {
    await clickInspector(page, warm)
    await wait(SETTLE_MS)
  }
  const start = await voltageState(page)
  const target = start.enabled.includes('EV') ? 'EV' : start.enabled[0]
  if (!target) throw new Error('no enabled voltage chip to click')
  const beforeBuild = await machinesToBuild(page)
  const beforeNodes = await countNodes(page)
  const m = await timed(page, cdp, 'voltage tier chip', () => clickInspector(page, target))
  const after = await voltageState(page)
  return [
    {
      ...m,
      check: {
        pressedBefore: start.pressed,
        clicked: target,
        pressedAfter: after.pressed,
        passed: after.pressed === target,
        machines: [beforeNodes, await countNodes(page)],
        machinesToBuild: [beforeBuild, await machinesToBuild(page)],
      },
    },
  ]
}

/** Selects the machine at `index` (in the order the canvas lists them) and removes it from the inspector. */
async function editRemove(page, cdp, index) {
  if (!(await clickMachine(page, index))) throw new Error(`no machine node at index ${index} in the viewport`)
  await wait(400)
  const removed = await page.evaluate(() => document.querySelector('aside[aria-label="Machine settings"] h2, aside[aria-label="Machine settings"] h3')?.textContent.trim() ?? null)
  if (!(await inspectorHas(page, 'Remove'))) throw new Error('the inspector has no Remove button after selecting the machine')
  const beforeNodes = await countNodes(page)
  const beforeBuild = await machinesToBuild(page)
  const m = await timed(page, cdp, 'remove machine (inspector Remove)', () => clickInspector(page, 'Remove'))
  const afterNodes = await countNodes(page)
  const afterBuild = await machinesToBuild(page)
  return [
    {
      ...m,
      check: { removed, machines: [beforeNodes, afterNodes], machinesToBuild: [beforeBuild, afterBuild], passed: afterNodes < beforeNodes },
    },
  ]
}

const supplyLabel = (page) => page.evaluate(() => [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).find((t) => /supply nodes$/.test(t)) ?? null)

async function editSupply(page, cdp) {
  // Warm-up pair (not measured), so the first use of the layout path stays out of the numbers.
  await clickText(page, 'Hide supply nodes')
  await wait(SETTLE_MS)
  await clickText(page, 'Show supply nodes')
  await wait(SETTLE_MS)
  const snap = async () => ({ machines: await countNodes(page), canvasNodes: await countAllNodes(page), edges: await countEdges(page), label: await supplyLabel(page) })
  const start = await snap()
  const hide = await timed(page, cdp, 'Hide supply nodes', () => clickText(page, 'Hide supply nodes'))
  const mid = await snap()
  const show = await timed(page, cdp, 'Show supply nodes', () => clickText(page, 'Show supply nodes'))
  const end = await snap()
  return [
    {
      ...hide,
      check: {
        machines: [start.machines, mid.machines],
        canvasNodes: [start.canvasNodes, mid.canvasNodes],
        edges: [start.edges, mid.edges],
        buttonAfter: mid.label,
        passed: mid.label === 'Show supply nodes' && mid.canvasNodes < start.canvasNodes && mid.edges < start.edges,
      },
    },
    {
      ...show,
      check: {
        machines: [mid.machines, end.machines],
        canvasNodes: [mid.canvasNodes, end.canvasNodes],
        edges: [mid.edges, end.edges],
        buttonAfter: end.label,
        passed: end.label === 'Hide supply nodes' && end.canvasNodes === start.canvasNodes && end.edges === start.edges,
      },
    },
  ]
}

async function editAdd(page, cdp) {
  await warmPicker(page)
  const beforeTargets = await producedNames(page)
  const beforeNodes = await countNodes(page)
  const beforeBuild = await machinesToBuild(page)
  const m = await timed(page, cdp, 'add item: open picker, type "steel plate", Enter', async () => {
    await clickText(page, 'Add item')
    await page.waitForSelector('input[aria-label="Search items"]', { timeout: 10000 })
    await page.keyboard.type('steel plate')
    await wait(300)
    await page.keyboard.press('Enter')
  })
  const afterTargets = await producedNames(page)
  return [
    {
      ...m,
      check: {
        targets: [beforeTargets.length, afterTargets.length],
        added: afterTargets.filter((n) => !beforeTargets.includes(n)),
        machines: [beforeNodes, await countNodes(page)],
        machinesToBuild: [beforeBuild, await machinesToBuild(page)],
        passed: afterTargets.length === beforeTargets.length + 1,
      },
    },
  ]
}

const EDITS = [
  { key: 'rate', label: 'One digit into the rate field', run: editRate },
  { key: 'tier', label: 'Voltage tier chip (inspector)', run: editTier },
  // Two removals: the machine second in the canvas order (a small cascade) and the top machine, whose
  // recipe the plan needs, so removing it prunes almost the whole plan.
  { key: 'remove', label: 'Remove machine #2 in canvas order (inspector)', run: (page, cdp) => editRemove(page, cdp, 1) },
  { key: 'remove-top', label: 'Remove machine #1 (top, cascades)', run: (page, cdp) => editRemove(page, cdp, 0) },
  { key: 'supply', label: 'Hide / show supply nodes', run: editSupply },
  { key: 'add', label: 'Add a second item (picker)', run: editAdd },
]

// ---- running ----

const tag = (record) => `${record.size} ${record.edit} ${record.condition} run ${record.run}`

/** One edit, one condition, one fresh page. Never throws: a failure is recorded in the record. */
async function runOne(cond, size, edit, run) {
  const record = { size, condition: cond.key, edit: edit.key, run: run + 1, ok: false }
  let opened = null
  try {
    opened = await openWith(cond.link(size))
    record.nodesAtStart = await countNodes(opened.page)
    record.steps = await edit.run(opened.page, opened.cdp, run)
    record.ok = true
  } catch (e) {
    record.error = firstLine(e)
  } finally {
    if (opened) {
      record.pageErrors = opened.page.errors.slice(0, 20)
      record.badResponses = opened.badResponses
      record.attempts = opened.attempts
      await opened.browser.close().catch(() => {})
      await wait(1500) // let Chrome release its profile before the next launch
    }
  }
  if (record.ok) {
    const s = record.steps.map((x) => `${x.step}: script ${round(x.scriptMs)} ms, render ${round(x.renderMs)} ms, longest ${round(x.longestTaskMs)} ms, check ${x.check.passed ? 'ok' : 'FAILED'}`).join(' | ')
    console.log(`${tag(record)}: ${s}`)
  } else {
    console.log(`${tag(record)}: FAILED: ${record.error}`)
  }
  return record
}

/** A fresh blank planner: add Nano Processor Mainframe (not measured), then press "Make all" until the tree stops growing. */
async function runMakeAll(cond, run) {
  const record = { build: cond.key, run: run + 1, ok: false, presses: [] }
  let opened = null
  try {
    opened = await openWith(`${cond.origin}/`, { blank: true })
    const { page, cdp } = opened
    await clickText(page, 'Add item')
    await page.waitForSelector('input[aria-label="Search items"]', { timeout: 10000 })
    await page.keyboard.type('Nano Processor Mainframe')
    await wait(600)
    await page.keyboard.press('Enter')
    await page.waitForSelector('.react-flow__node-recipe', { timeout: 30000 })
    await wait(1000)
    record.nodesAtStart = await countNodes(page)
    record.stop = `${MAKE_ALL_CAP} presses (cap)`
    for (let k = 1; k <= MAKE_ALL_CAP; k++) {
      if (!(await hasEnabledButton(page, 'Make all'))) {
        record.stop = 'Make all button gone'
        break
      }
      const nodesBefore = await countNodes(page)
      const buildBefore = await machinesToBuild(page)
      const m = await timed(page, cdp, `make all ${k}`, () => clickText(page, 'Make all'))
      const nodesAfter = await countNodes(page)
      const buildAfter = await machinesToBuild(page)
      record.presses.push({ press: k, nodesBefore, nodesAfter, buildBefore, buildAfter, ...m })
      if (nodesAfter === nodesBefore) {
        record.stop = 'tree stopped growing'
        break
      }
    }
    record.endNodes = await countNodes(page)
    record.endBuild = await machinesToBuild(page)
    record.pageErrors = page.errors.slice(0, 20)
    record.badResponses = opened.badResponses
    record.ok = true
  } catch (e) {
    record.error = firstLine(e)
    if (opened) {
      record.pageErrors = opened.page.errors.slice(0, 20)
      record.badResponses = opened.badResponses
    }
  } finally {
    if (opened) await opened.browser.close().catch(() => {})
  }
  if (record.ok) {
    const total = record.presses.reduce((a, p) => a + p.scriptMs, 0)
    console.log(`make all ${cond.key} run ${record.run}: ${record.presses.length} presses, end ${record.endNodes} machines (${record.stop}), total script ${round(total)} ms`)
  } else {
    console.log(`make all ${cond.key} run ${record.run}: FAILED: ${record.error}`)
  }
  return record
}

// ---- tables ----

const medianOf = (xs) => {
  const s = [...xs].filter((x) => x !== null && x !== undefined && !Number.isNaN(x)).sort((a, b) => a - b)
  if (s.length === 0) return NaN
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
const fmtMed = (xs) => (xs.length ? `${round(medianOf(xs))}` : 'n/a')
const fmtRange = (xs) => (xs.length ? `${round(medianOf(xs))} (${round(Math.min(...xs))}–${round(Math.max(...xs))})` : 'n/a')

function sizeTable(size) {
  const lines = [
    `### ${size} plan`,
    '',
    '| edit | step | condition | runs ok | scriptMs median (min–max) | renderMs median | longestTaskMs median | React commits | component renders | check passed | page errors (runs) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  const failures = []
  for (const edit of EDITS) {
    for (const cond of CONDITIONS) {
      const recs = state.records.filter((r) => r.size === size && r.edit === edit.key && r.condition === cond.key)
      if (recs.length === 0) continue
      const ok = recs.filter((r) => r.ok)
      for (const r of recs.filter((x) => !x.ok)) failures.push(`${size} ${edit.key} ${cond.key} run ${r.run}: ${r.error}`)
      const labels = [...new Set(ok.flatMap((r) => r.steps.map((s) => s.step)))]
      if (labels.length === 0) {
        lines.push(`| ${edit.label} | — | ${cond.key} | 0/${recs.length} | failed: ${recs[0].error} | | | | | | |`)
        continue
      }
      for (const step of labels) {
        const steps = ok.map((r) => r.steps.find((s) => s.step === step)).filter(Boolean)
        const passed = steps.filter((s) => s.check.passed).length
        const errs = ok.filter((r) => r.pageErrors.length).length
        lines.push(
          `| ${edit.label} | ${step} | ${cond.key} | ${ok.length}/${recs.length} | ${fmtRange(steps.map((s) => s.scriptMs))} | ${fmtMed(steps.map((s) => s.renderMs))} | ${fmtMed(steps.map((s) => s.longestTaskMs))} | ${fmtMed(steps.map((s) => s.commits))} | ${fmtMed(steps.map((s) => s.renderTotal))} | ${passed}/${steps.length} | ${errs} |`,
        )
      }
    }
  }
  return { lines, failures }
}

function effectLines(size) {
  // What the checks saw, one line per edit and condition: the numbers that changed (medians).
  const out = []
  for (const edit of EDITS) {
    for (const cond of CONDITIONS) {
      const ok = state.records.filter((r) => r.size === size && r.edit === edit.key && r.condition === cond.key && r.ok)
      if (ok.length === 0) continue
      const first = ok[0].steps[0]
      const check = (i) => ok.map((r) => r.steps[i].check)
      const med2 = (pairs) => `${medianOf(pairs.map((p) => p[0]))} → ${medianOf(pairs.map((p) => p[1]))}`
      const bits = []
      // The first step is the one the edit is about (for supply: hide; the show step is in the table).
      const c0 = check(0)
      if (c0[0].machines) bits.push(`machines on canvas ${med2(c0.map((c) => c.machines))}`)
      if (c0[0].canvasNodes) bits.push(`canvas nodes incl. supply ${med2(c0.map((c) => c.canvasNodes))}`)
      if (c0[0].machinesToBuild) bits.push(`machines to build ${med2(c0.map((c) => c.machinesToBuild))}`)
      if (c0[0].valueAfter !== undefined) bits.push(`rate field "${c0[0].valueBefore}" → typed ${ok.map((r) => r.steps[0].check.typed).join(', ')} → field ${ok.map((r) => `"${r.steps[0].check.valueAfter}"`).join(', ')}`)
      if (c0[0].clicked !== undefined) bits.push(`tier ${[...new Set(c0.map((c) => `${c.pressedBefore} → ${c.clicked}`))].join(', ')}; pressed after ${[...new Set(c0.map((c) => c.pressedAfter))].join(', ')}`)
      if (c0[0].removed !== undefined) bits.push(`removed: ${[...new Set(c0.map((c) => c.removed))].join(' / ')}`)
      if (c0[0].added !== undefined) bits.push(`added: ${c0.map((c) => c.added.join(' + ') || '(none)').join(' ; ')}`)
      out.push(`- ${size} ${edit.key} ${cond.key}: ${bits.join('; ')}`)
    }
  }
  return out
}

function makeAllTable() {
  const lines = []
  const failures = []
  for (const cond of MAKE_ALL_CONDITIONS) {
    const recs = state.makeAll.filter((r) => r.build === cond.key)
    if (recs.length === 0) continue
    const ok = recs.filter((r) => r.ok)
    for (const r of recs.filter((x) => !x.ok)) failures.push(`make all ${cond.key} run ${r.run}: ${r.error}`)
    if (ok.length === 0) {
      lines.push(`- ${cond.key}: failed (${recs[0].error})`)
      continue
    }
    const maxPresses = Math.max(...ok.map((r) => r.presses.length))
    lines.push(
      `#### ${cond.key} (${ok.length}/${recs.length} runs ok; presses per run: ${ok.map((r) => r.presses.length).join(', ')}; stop: ${[...new Set(ok.map((r) => r.stop))].join(' / ')})`,
      '',
      '| press | machines before → after (median) | scriptMs median (min–max) | renderMs median | longestTaskMs median | React commits | component renders |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    )
    for (let k = 0; k < maxPresses; k++) {
      const ps = ok.map((r) => r.presses[k]).filter(Boolean)
      lines.push(
        `| ${k + 1} | ${medianOf(ps.map((p) => p.nodesBefore))} → ${medianOf(ps.map((p) => p.nodesAfter))} | ${fmtRange(ps.map((p) => p.scriptMs))} | ${fmtMed(ps.map((p) => p.renderMs))} | ${fmtMed(ps.map((p) => p.longestTaskMs))} | ${fmtMed(ps.map((p) => p.commits))} | ${fmtMed(ps.map((p) => p.renderTotal))} |`,
      )
    }
    const totals = ok.map((r) => ({
      script: r.presses.reduce((a, p) => a + p.scriptMs, 0),
      render: r.presses.reduce((a, p) => a + p.renderMs, 0),
      longest: Math.max(0, ...r.presses.map((p) => p.longestTaskMs)),
      commits: r.presses.reduce((a, p) => a + p.commits, 0),
      renders: r.presses.reduce((a, p) => a + p.renderTotal, 0),
    }))
    lines.push(
      '',
      `Total over all presses (median of runs): scriptMs ${fmtRange(totals.map((t) => t.script))}; renderMs ${fmtMed(totals.map((t) => t.render))}; longest single task ${fmtMed(totals.map((t) => t.longest))}; React commits ${fmtMed(totals.map((t) => t.commits))}; component renders ${fmtMed(totals.map((t) => t.renders))}; machines at end ${medianOf(ok.map((r) => r.endNodes))} (to build ${medianOf(ok.map((r) => r.endBuild))}).`,
      '',
    )
  }
  return { lines, failures }
}

function printTables() {
  const failures = []
  console.log(`\n## Edit a plan: before (${BEFORE}) vs after (${AFTER}), ${RUNS} runs per row, medians (min–max for scriptMs)\n`)
  for (const size of SIZES) {
    const t = sizeTable(size)
    console.log(t.lines.join('\n'))
    console.log('')
    failures.push(...t.failures)
  }
  console.log('### Make all, fresh blank planner + Nano Processor Mainframe\n')
  const m = makeAllTable()
  console.log(m.lines.join('\n'))
  failures.push(...m.failures)
  console.log('\n### What the checks saw (medians over the runs)\n')
  for (const size of SIZES) console.log(effectLines(size).join('\n'))
  const all = state.records.filter((r) => r.ok === false)
  const allErrors = new Map()
  for (const r of [...state.records, ...state.makeAll]) for (const e of r.pageErrors ?? []) allErrors.set(e, (allErrors.get(e) ?? 0) + 1)
  const badResponses = new Map()
  for (const r of [...state.records, ...state.makeAll]) for (const b of r.badResponses ?? []) badResponses.set(b, (badResponses.get(b) ?? 0) + 1)
  console.log('\n### Failures and page errors\n')
  console.log(failures.length ? failures.map((f) => `- FAILED ${f}`).join('\n') : '- no failed runs')
  console.log(`- failed runs in total: ${all.length + state.makeAll.filter((r) => !r.ok).length}`)
  console.log(allErrors.size ? [...allErrors].map(([e, n]) => `- console error (${n} runs): ${e}`).join('\n') : '- no page errors')
  console.log(badResponses.size ? [...badResponses].map(([b, n]) => `- HTTP error response (${n} runs): ${b}`).join('\n') : '- no HTTP error responses')
  console.log(`\nraw numbers: ${OUT}`)
}

async function main() {
  console.log(`before ${BEFORE} | after ${AFTER} | sizes ${SIZES.join(', ')} | ${RUNS} runs per row | conditions alternate per run`)
  for (const size of SIZES) {
    for (let run = 0; run < RUNS; run++) {
      for (const edit of EDITS) {
        for (const cond of CONDITIONS) {
          state.records.push(await runOne(cond, size, edit, run))
          save()
        }
      }
    }
  }
  for (let run = 0; run < RUNS; run++) {
    for (const cond of MAKE_ALL_CONDITIONS) {
      state.makeAll.push(await runMakeAll(cond, run))
      save()
    }
  }
  state.finishedAt = new Date().toISOString()
  save()
  printTables()
}

main().catch((e) => {
  state.fatal = firstLine(e)
  save()
  console.error('fatal:', e)
  process.exitCode = 1
})
