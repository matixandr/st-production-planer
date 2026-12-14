// Markdown tables from paint-bench.mjs result files: medians per plan size, scale factor and scenario,
// each variant against the first one in the file.
//   node scripts/dev/perf/paint-table.mjs <result.json> [more.json ...]
import fs from 'node:fs'

const rows = process.argv.slice(2).flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8')))
const pct = (a, b) => (b ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}%` : '–')
const groups = new Map()
for (const r of rows) {
  const key = `${r.size} | dsf ${r.dsf} | ${r.scen}`
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(r)
}
console.log('| plan, dsf, scenario | variant | pipeline ms | Paint | PrePaint | Layerize | Commit | Raster | GPU | frames | pipeline/frame |')
console.log('|---|---|---|---|---|---|---|---|---|---|---|')
for (const [key, list] of groups) {
  const ref = list[0].summary
  for (const r of list) {
    const s = r.summary
    const cmp = (f) => (r === list[0] ? `${s[f]}` : `${s[f]} (${pct(s[f], ref[f])})`)
    console.log(`| ${r === list[0] ? key : ''} | ${r.variant} | ${cmp('pipeline')} | ${cmp('Paint')} | ${s.PrePaint} | ${cmp('Layerize')} | ${s.Commit} | ${cmp('RasterTask')} | ${cmp('GPUTask')} | ${s.frames} | ${cmp('pipelinePerFrame')} |`)
  }
}
