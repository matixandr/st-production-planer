// How big does a plan get for an item? npx tsx scripts/dev/plan-size.ts <item id>[,<item id>...] [depth]
import fs from 'node:fs'
import { Dataset } from '@/lib/data/dataset'
import { expand } from '@/lib/planner/expand'
import { emptyPlan } from '@/lib/planner/plan'
import { defaultRecipe } from '@/lib/planner/rank'
import { solve } from '@/lib/planner/solve'

const data = new Dataset(JSON.parse(fs.readFileSync('public/data/things.json', 'utf8')), JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes)
const depth = Number(process.argv[3] ?? 12)
for (const key of process.argv[2].split(',')) {
  const target = data.thingOf(key)
  if (target === undefined) {
    console.log(key, 'unknown')
    continue
  }
  const start = emptyPlan()
  start.targets.push({ thing: key, rate: 1 / 60 })
  const first = defaultRecipe(data, target)
  if (first) start.makes[key] = first.id
  const { plan } = expand(data, start, depth)
  const t0 = performance.now()
  const solution = solve(data, plan)
  console.log(`${key.padEnd(44)} machines ${String(solution.nodes.length).padStart(4)}  links ${String(solution.links.length).padStart(4)}  supplies ${String(solution.terminals.filter((t) => t.kind === 'source').length).padStart(3)}  solve ${(performance.now() - t0).toFixed(1)} ms  unstable ${solution.unstable ? 'yes' : 'no'}`)
}
