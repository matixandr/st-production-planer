// Prints a planner link for an item with its recipe tree expanded: npx tsx scripts/dev/make-link.ts <item id> [depth] [origin]
import fs from 'node:fs'
import { Dataset } from '@/lib/data/dataset'
import { emptyPlan } from '@/lib/planner/plan'
import { defaultRecipe } from '@/lib/planner/rank'
import { encodePlan } from '@/lib/planner/share'
import { resolveRef } from '@/lib/planner/solve'

const things = JSON.parse(fs.readFileSync('public/data/things.json', 'utf8'))
const recipes = JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes
const data = new Dataset(things, recipes)

const targetKey = process.argv[2] ?? 'gtceu:lv_machine_hull'
const depth = Number(process.argv[3] ?? 2)
const origin = process.argv[4] ?? 'http://localhost:3000'
const target = data.thingOf(targetKey)
if (target === undefined) throw new Error(`unknown thing ${targetKey}`)

const plan = emptyPlan()
plan.targets.push({ thing: targetKey, rate: 1 / 60 })
const first = defaultRecipe(data, target)
if (first) plan.makes[targetKey] = first.id
for (let d = 0; d < depth; d++) {
  for (const id of new Set(Object.values(plan.makes))) {
    for (const input of data.recipeById(id)!.inputs) {
      if (input.chance === 0) continue
      const key = data.key(resolveRef(data, plan, input.ref))
      if (plan.makes[key]) continue
      const candidate = defaultRecipe(data, data.thingOf(key)!)
      if (candidate && !Object.values(plan.makes).includes(candidate.id)) plan.makes[key] = candidate.id
    }
  }
}
console.log(`${origin}/#p=${encodePlan(plan)}`)
