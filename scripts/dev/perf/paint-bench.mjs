// Paint cost of the graph, compared between variants: one browser per variant, runs alternate
// between them (ABAB.., BABA.. on the next run) so drift on a busy machine hits both alike.
//
//   node scripts/dev/perf/paint-bench.mjs [options]
//     --variants before,after      names from VARIANTS in paint-variants.mjs (first is the reference)
//     --sizes large,giant          plan sizes (lib.mjs PLANS)
//     --dsf 1,2                    device scale factors
//     --scen pan,zoomx,zoomn,select   scenarios from paint-lib.mjs SCENARIOS
//     --runs 5                     runs per scenario and variant
//     --out <file.json>            where to write every raw result (default: OS temp folder)
//
// Prints, per plan size, scale factor and scenario, the median CPU time of each kind of paint work
// (Paint, PrePaint, Layerize, Commit on the main thread; RasterTask on raster workers; GPUTask in
// the GPU process) and their sum ("pipeline"), with the change against the first variant.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openVariant, row, runScenario, summarise } from './paint-lib.mjs'
import { VARIANTS } from './paint-variants.mjs'

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean)

const variants = list(arg('variants', 'before,after')).map((name) => {
  if (!VARIANTS[name]) throw new Error(`unknown variant ${name}`)
  return { name, ...VARIANTS[name] }
})
const sizes = list(arg('sizes', 'large,giant'))
const dsfs = list(arg('dsf', '1,2')).map(Number)
const scenarios = list(arg('scen', 'pan,zoomx,zoomn,select'))
const RUNS = Number(arg('runs', '5'))
const OUT = arg('out', path.join(os.tmpdir(), 'st-planner-perf', `paint-bench-${Date.now()}.json`))
fs.mkdirSync(path.dirname(OUT), { recursive: true })

const all = []
const pct = (a, b) => (b ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}%` : '')

for (const size of sizes) {
  for (const dsf of dsfs) {
    const opened = {}
    try {
      for (const v of variants) opened[v.name] = await openVariant(v, size, dsf)
      for (const scen of scenarios) {
        const results = Object.fromEntries(variants.map((v) => [v.name, []]))
        for (let run = 0; run < RUNS; run++) {
          const order = run % 2 === 0 ? variants : [...variants].reverse()
          for (const v of order) {
            try {
              results[v.name].push(await runScenario(opened[v.name], scen, run))
            } catch (error) {
              console.log(`  ${size} dsf${dsf} ${scen} ${v.name} run ${run}: ${error.message.split('\n')[0]}`)
            }
          }
        }
        console.log(`\n== ${size} plan, dsf ${dsf}, ${scen}`)
        let ref
        for (const v of variants) {
          const s = summarise(results[v.name])
          ref ??= s
          console.log(row(v.name, s) + (s === ref ? '' : `\n${''.padEnd(16)}vs ${variants[0].name}: pipeline ${pct(s.pipeline, ref.pipeline)}, raster ${pct(s.RasterTask, ref.RasterTask)}, GPU ${pct(s.GPUTask, ref.GPUTask)}, paint ${pct(s.Paint, ref.Paint)}, per frame ${pct(s.pipelinePerFrame, ref.pipelinePerFrame)}`))
          const errors = opened[v.name].page.errors
          if (errors.length) console.log(`${''.padEnd(16)}page errors: ${errors.slice(0, 2).join(' | ')}`)
          all.push({ size, dsf, scen, variant: v.name, summary: s, raw: results[v.name].map((r) => ({ cpuMs: r.cpuMs, counts: r.counts, zoom: r.zoom, selected: r.selected, moving: r.moving, wallMs: r.wallMs })) })
        }
        fs.writeFileSync(OUT, JSON.stringify(all, null, 2))
      }
    } finally {
      for (const o of Object.values(opened)) await o.browser.close().catch(() => {})
    }
  }
}
console.log(`\nwritten ${OUT}`)
