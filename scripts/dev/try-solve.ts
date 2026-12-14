// Quick manual check of the solver against the real dataset: npx tsx scripts/dev/try-solve.ts <item id> [depth]
import fs from 'node:fs'
import { Dataset } from '@/lib/data/dataset'
import { TIERS } from '@/lib/gt'
import { emptyPlan } from '@/lib/planner/plan'
import { defaultRecipe, rankedRecipes } from '@/lib/planner/rank'
import { resolveRef, solve } from '@/lib/planner/solve'

const things = JSON.parse(fs.readFileSync('public/data/things.json', 'utf8'))
const recipes = JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes
const t0 = performance.now()
const data = new Dataset(things, recipes)
console.log(`indexed ${data.recipeCount} recipes in ${(performance.now() - t0).toFixed(0)} ms`)

const targetKey = process.argv[2] ?? 'gtceu:lv_machine_hull'
const depth = Number(process.argv[3] ?? 3)
const target = data.thingOf(targetKey)
if (target === undefined) throw new Error('unknown thing ' + targetKey)

console.log(`\nways to make ${data.names[target]}:`)
for (const r of rankedRecipes(data, target).slice(0, 6)) {
  console.log(`  ${r.type.name.padEnd(22)} ${r.id}  eut=${r.eut} dur=${r.duration}`)
}

const plan = emptyPlan()
plan.targets.push({ thing: targetKey, rate: 1 / 60 })
const first = defaultRecipe(data, target)
if (first) plan.makes[targetKey] = first.id
for (let d = 0; d < depth; d++) {
  for (const id of new Set(Object.values(plan.makes))) {
    const recipe = data.recipeById(id)!
    for (const input of recipe.inputs) {
      if (input.chance === 0) continue
      const thing = resolveRef(data, plan, input.ref)
      const key = data.key(thing)
      if (plan.makes[key]) continue
      const candidate = defaultRecipe(data, thing)
      if (candidate && !Object.values(plan.makes).includes(candidate.id)) plan.makes[key] = candidate.id
    }
  }
}

const t1 = performance.now()
const solution = solve(data, plan)
console.log(`\nsolved ${solution.nodes.length} nodes in ${(performance.now() - t1).toFixed(1)} ms, unstable=${solution.unstable}`)
const perMin = (n: number) => (n * 60).toFixed(3)
for (const node of solution.nodes) {
  const s = node.setup
  console.log(
    `  ${node.recipe.type.name.padEnd(20)} ${(s.thing >= 0 ? data.names[s.thing] : '-').padEnd(26)} x${Number.isNaN(node.machines) ? '  n/a' : node.machines.toFixed(3)}  ${s.gregtech ? (s.steam ?? TIERS[s.tier].name) : ''} ${node.power.toFixed(1)} EU/t` +
      `\n      in:  ${node.inputs.map((i) => `${i.kept ? '(kept) ' : perMin(i.rate) + ' '}${data.names[i.thing]}`).join(', ')}` +
      `\n      out: ${node.outputs.map((o) => `${perMin(o.rate)} ${data.names[o.thing]}`).join(', ')}`,
  )
}
console.log('\nterminals (per min):')
for (const t of solution.terminals) console.log(`  ${t.kind.padEnd(9)} ${perMin(t.rate).padStart(12)} ${data.names[t.thing]}`)
console.log(`\npower: ${solution.power.total.toFixed(1)} EU/t`, solution.power.tiers.map((t) => `${TIERS[t.tier].name}: ${t.power.toFixed(1)} EU/t, ${t.machines} machines, ${t.amps.toFixed(2)} A`).join(' | '))
console.log('links:', solution.links.length)
