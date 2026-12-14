// Prints a planner link for an item with its recipe tree expanded: npx tsx scripts/dev/make-link.ts <item id> [depth] [origin]
import fs from 'node:fs'
import { Dataset } from '@/lib/data/dataset'
import { expand } from '@/lib/planner/expand'
import { emptyPlan } from '@/lib/planner/plan'
import { defaultRecipe } from '@/lib/planner/rank'
import { encodePlan } from '@/lib/planner/share'

const things = JSON.parse(fs.readFileSync('public/data/things.json', 'utf8'))
const recipes = JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes
const data = new Dataset(things, recipes)

const targetKey = process.argv[2] ?? 'gtceu:lv_machine_hull'
const depth = Number(process.argv[3] ?? 2)
const origin = process.argv[4] ?? 'http://localhost:3000'
const target = data.thingOf(targetKey)
if (target === undefined) throw new Error(`unknown thing ${targetKey}`)

const start = emptyPlan()
start.targets.push({ thing: targetKey, rate: 1 / 60 })
const first = defaultRecipe(data, target)
if (first) start.makes[targetKey] = first.id
const { plan } = expand(data, start, depth)
console.log(`${origin}/#p=${encodePlan(plan)}`)
