// Final load measurement: how much faster (or slower) the planner became at opening the site and loading a plan.
//   node scripts/dev/perf/final-load.mjs [size ...]
// Sizes: empty (the bare site, no plan), small, medium, large, huge, giant. Default: empty medium large giant.
// Origins come from the environment: BEFORE_ORIGIN (default http://127.0.0.1:3002), AFTER_ORIGIN (default http://127.0.0.1:3003).
//
// Conditions per plan size:
//   before-old  the plan as the old app built it (recipe loops included), served by BEFORE
//   before-new  the loop-free plan the new app builds, served by BEFORE
//   after       the same loop-free plan, served by AFTER
// The bare site has two conditions: before and after (the origin alone, no plan).
//
// Environment:
//   RUNS=3  runs per row. Use an odd number: the library's median takes the upper middle of an even count.
//
// Method: each round runs every row once, in a different rotated order from the round before, so that no
// row always goes first or always follows the same neighbour. Every run uses a fresh browser (new profile,
// empty HTTP cache, no state from earlier runs). A failed run is recorded, its browser is closed, and the
// script carries on. Failed runs are left out of the medians and listed under the table.
//
// Output: a markdown table on stdout, and every raw number (per run, including CPU-derived metrics and the
// plan links used) in .cache/perf-final/load.json, rewritten after each run so a crash keeps partial results.
// Wall-clock time is stored in the JSON but not in the table: this machine is shared, so use CPU-based numbers.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { measure, median, oldPlanLink, open, planLink } from './lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const OUT_FILE = path.join(ROOT, '.cache', 'perf-final', 'load.json')

const BEFORE = process.env.BEFORE_ORIGIN ?? 'http://127.0.0.1:3002'
const AFTER = process.env.AFTER_ORIGIN ?? 'http://127.0.0.1:3003'
const RUNS = Number(process.env.RUNS ?? 3)
const TIMEOUT = 300000 // The old build on a giant plan can take well over 10 s; be generous.

const ALL_SIZES = ['empty', 'small', 'medium', 'large', 'huge', 'giant']
const DEFAULT_SIZES = ['empty', 'medium', 'large', 'giant']
const sizes = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_SIZES
for (const s of sizes) {
  if (!ALL_SIZES.includes(s)) {
    console.error(`unknown size "${s}"; use one of ${ALL_SIZES.join(', ')}`)
    process.exit(2)
  }
}

const conditionsFor = (size) => (size === 'empty' ? ['before', 'after'] : ['before-old', 'before-new', 'after'])
const originOf = (condition) => (condition === 'after' ? AFTER : BEFORE)

/** Rows = (plan size, condition), each with the URL it opens. Link generation happens before any timing. */
function buildRows() {
  const rows = []
  for (const size of sizes) {
    for (const condition of conditionsFor(size)) {
      const row = { key: `${size}/${condition}`, size, condition, origin: originOf(condition), url: null, linkError: null }
      try {
        if (size === 'empty') row.url = `${row.origin}/`
        else if (condition === 'before-old') row.url = oldPlanLink(size, BEFORE)
        else row.url = planLink(size, originOf(condition))
      } catch (e) {
        row.linkError = String(e.message ?? e).split('\n').slice(0, 3).join(' | ')
      }
      rows.push(row)
    }
  }
  return rows
}

async function preflight(origin) {
  try {
    const res = await fetch(`${origin}/`, { signal: AbortSignal.timeout(10000) })
    return `HTTP ${res.status}`
  } catch (e) {
    return `unreachable (${e.cause?.code ?? e.message})`
  }
}

/** Opens a fresh browser, measures one load of `row.url`, and always closes the browser. */
async function runOnce(row, run) {
  const label = `${row.key} run ${run}`
  let browser
  try {
    const session = await open(null)
    browser = session.browser
    const { page, cdp } = session
    const extra = []
    page.on('response', (res) => {
      if (res.status() >= 400) extra.push(`HTTP ${res.status()} ${res.url()}`)
    })
    page.on('requestfailed', (req) => extra.push(`request failed ${req.failure()?.errorText} ${req.url()}`))

    const result = await measure(
      page,
      cdp,
      label,
      async () => {
        await page.goto(row.url, { waitUntil: 'networkidle0', timeout: TIMEOUT })
        if (row.size === 'empty') {
          await page.waitForFunction(() => [...document.querySelectorAll('main p')].some((p) => p.textContent.startsWith('What do you want')), {
            polling: 'raf',
            timeout: TIMEOUT,
          })
        } else {
          const handle = await page.waitForSelector('.react-flow__node-recipe', { timeout: TIMEOUT })
          await handle?.dispose()
        }
      },
      { settleMs: 1000 },
    )
    const nodes = await page.evaluate(() => document.querySelectorAll('.react-flow__node-recipe').length)
    const hasIntro = await page.evaluate(() => [...document.querySelectorAll('main p')].some((p) => p.textContent.startsWith('What do you want')))
    const errors = [...page.errors, ...extra]
    return {
      ok: true,
      error: null,
      run,
      url: row.url,
      nodes,
      hasIntro,
      errors,
      wallMs: result.wallMs,
      scriptMs: result.scriptMs,
      busyMs: result.busyMs,
      longestTaskMs: result.longestTaskMs,
      renderMs: result.renderMs,
      commits: result.commits,
      renderTotal: result.renderTotal,
      renders: result.renders,
      cpuMs: result.cpuMs,
      counts: result.counts,
      domNodes: result.domNodes,
      heapMB: result.heapMB,
      longTasks: result.longTasks,
    }
  } catch (e) {
    return { ok: false, error: String(e.message ?? e).split('\n').slice(0, 3).join(' | '), run, url: row.url }
  } finally {
    await browser?.close().catch(() => {})
  }
}

// ---- Aggregation and output ----

const stat = (values) => {
  if (values.length === 0) return null
  return { median: median(values), min: Math.min(...values), max: Math.max(...values) }
}

function summarise(row, runs) {
  const ok = runs.filter((r) => r.ok)
  const col = (key) => stat(ok.map((r) => r[key]))
  const errorCounts = new Map()
  for (const r of ok) for (const e of r.errors) errorCounts.set(e, (errorCounts.get(e) ?? 0) + 1)
  return {
    key: row.key,
    size: row.size,
    condition: row.condition,
    url: row.url,
    linkError: row.linkError,
    attempted: runs.length,
    okRuns: ok.length,
    failures: runs.filter((r) => !r.ok).map((r) => `run ${r.run}: ${r.error}`),
    stats: {
      scriptMs: col('scriptMs'),
      busyMs: col('busyMs'),
      longestTaskMs: col('longestTaskMs'),
      renderMs: col('renderMs'),
      commits: col('commits'),
      renderTotal: col('renderTotal'),
      nodes: col('nodes'),
      domNodes: col('domNodes'),
      wallMs: col('wallMs'),
    },
    hasIntro: ok.length ? ok.every((r) => r.hasIntro) : null,
    pageErrors: [...errorCounts.entries()].map(([message, count]) => ({ message, count })),
  }
}

const fmt = (s) => (s == null ? 'n/a' : s.min === s.max ? `${s.median}` : `${s.median} (${s.min}-${s.max})`)

function markdown(summaries, meta) {
  const lines = []
  lines.push(`Runs per row: ${meta.runs}. Cells show median (min-max). Origins: before ${meta.before}, after ${meta.after}.`)
  lines.push('')
  lines.push('| Plan | Condition | OK runs | Script ms | Busy ms | Longest task ms | Style+layout+paint ms | React commits | Component renders | Machine nodes on screen | Page errors (total) |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|')
  for (const s of summaries) {
    if (s.okRuns === 0) {
      const why = s.linkError ? `link failed: ${s.linkError}` : `FAILED: ${s.failures.join('; ')}`
      lines.push(`| ${s.size} | ${s.condition} | 0/${s.attempted} | ${why} | | | | | | | |`)
      continue
    }
    const errs = s.pageErrors.reduce((a, e) => a + e.count, 0)
    lines.push(
      `| ${s.size} | ${s.condition} | ${s.okRuns}/${s.attempted} | ${fmt(s.stats.scriptMs)} | ${fmt(s.stats.busyMs)} | ${fmt(s.stats.longestTaskMs)} | ${fmt(s.stats.renderMs)} | ${fmt(s.stats.commits)} | ${fmt(s.stats.renderTotal)} | ${fmt(s.stats.nodes)} | ${errs} |`,
    )
  }
  const failed = summaries.filter((s) => s.failures.length || s.linkError)
  if (failed.length) {
    lines.push('')
    lines.push('Failed or incomplete rows:')
    for (const s of failed) {
      if (s.linkError) lines.push(`- ${s.key}: link generation failed: ${s.linkError}`)
      for (const f of s.failures) lines.push(`- ${s.key}: ${f}`)
    }
  }
  const withErrors = summaries.filter((s) => s.pageErrors.length)
  if (withErrors.length) {
    lines.push('')
    lines.push('Page errors and failed requests (count is across runs):')
    for (const s of withErrors) for (const e of s.pageErrors) lines.push(`- ${s.key} x${e.count}: ${e.message.slice(0, 200)}`)
  }
  const introWrong = summaries.filter((s) => s.size === 'empty' && s.hasIntro === false)
  if (introWrong.length) lines.push('\nWARNING: the bare site did not show the "What do you want to build?" text in some runs.')
  return lines.join('\n')
}

// ---- Main ----

const started = new Date().toISOString()
const rows = buildRows()
const originStatus = { before: await preflight(BEFORE), after: await preflight(AFTER) }
console.log(`servers: before ${BEFORE} ${originStatus.before} | after ${AFTER} ${originStatus.after}`)
for (const row of rows) console.log(`row ${row.key}: ${row.linkError ? `LINK FAILED ${row.linkError}` : row.url.slice(0, 80) + (row.url.length > 80 ? '...' : '')}`)

const runsByRow = new Map(rows.map((r) => [r.key, []]))
const raw = { meta: { started, before: BEFORE, after: AFTER, runs: RUNS, sizes, originStatus, host: process.platform }, rows: [], runs: [] }

function save(summaries) {
  raw.rows = summaries
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true })
  fs.writeFileSync(OUT_FILE, JSON.stringify(raw, null, 2))
}

const usable = rows.filter((r) => !r.linkError)
for (let round = 1; round <= RUNS; round++) {
  const shift = (round - 1) % Math.max(1, usable.length)
  const order = [...usable.slice(shift), ...usable.slice(0, shift)]
  for (const row of order) {
    const result = await runOnce(row, round)
    console.log(
      result.ok
        ? `${row.key} run ${round}: script ${result.scriptMs} ms, busy ${result.busyMs} ms, longest ${result.longestTaskMs} ms, commits ${result.commits}, nodes ${result.nodes}, errors ${result.errors.length}`
        : `${row.key} run ${round}: FAILED ${result.error}`,
    )
    runsByRow.get(row.key).push(result)
    raw.runs.push({ key: row.key, size: row.size, condition: row.condition, ...result })
    save(rows.map((r) => summarise(r, runsByRow.get(r.key))))
  }
}

const summaries = rows.map((r) => summarise(r, runsByRow.get(r.key)))
save(summaries)
console.log('')
console.log(markdown(summaries, { runs: RUNS, before: BEFORE, after: AFTER }))
console.log(`\nRaw numbers: ${OUT_FILE}`)
