// Shows how the planner ranks the recipes for an item: npx tsx scripts/dev/why.ts <item id> [count]
import fs from 'node:fs'
import { Dataset } from '@/lib/data/dataset'
import { recipeScore } from '@/lib/planner/rank'

const data = new Dataset(JSON.parse(fs.readFileSync('public/data/things.json', 'utf8')), JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes)
for (const key of process.argv[2].split(',')) {
  const thing = data.thingOf(key)
  if (thing === undefined) throw new Error(`unknown thing ${key}`)
  console.log(`\n${data.names[thing]}  (tier ${data.costTier[thing]}, depth ${data.costDepth[thing]}, ${data.producerCount(thing)} recipes)`)
  const scored = data.producers(thing).map((r) => ({ r, s: recipeScore(data, r, thing) })).sort((a, b) => a.s - b.s)
  for (const { r, s } of scored.slice(0, Number(process.argv[3] ?? 8))) {
    const ins = r.inputs.map((i) => {
      const t = data.options(i.ref)[0]
      return `${i.amount}x ${data.names[t]}[t${data.costTier[t]} d${data.costDepth[t]}]${i.chance === 0 ? '(kept)' : ''}`
    })
    console.log(`  ${s.toFixed(1).padStart(9)}  ${r.type.name.padEnd(20)} eut=${String(r.eut).padEnd(6)} ${r.id}\n             ${ins.join(', ')}`)
  }
}
