// Which machines of an expanded plan run zero times, and why? npx tsx scripts/dev/idle.ts <item id> [depth]
import fs from 'node:fs'
import { Dataset } from '@/lib/data/dataset'
import { expand } from '@/lib/planner/expand'
import { emptyPlan } from '@/lib/planner/plan'
import { defaultRecipe } from '@/lib/planner/rank'
import { solve } from '@/lib/planner/solve'

const data = new Dataset(JSON.parse(fs.readFileSync('public/data/things.json', 'utf8')), JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes)
const key = process.argv[2] ?? 'gtceu:quantum_processor_mainframe'
const depth = Number(process.argv[3] ?? 14)
const target = data.thingOf(key)
if (target === undefined) throw new Error(`unknown thing ${key}`)

const start = emptyPlan()
start.targets.push({ thing: key, rate: 1 / 60 })
const first = defaultRecipe(data, target)
if (first) start.makes[key] = first.id
const { plan } = expand(data, start, depth)
const solution = solve(data, plan)

const idle = solution.nodes.filter((node) => node.runs === 0)
console.log(`${solution.nodes.length} machines, ${idle.length} run zero times (${idle.filter((n) => n.stuck).length} stuck)`)
for (const node of idle) {
  for (const thing of node.makes) {
    // Who asks for this thing, and who else gives it?
    const users = solution.nodes.filter((other) => other !== node && other.inputs.some((slot) => slot.thing === thing))
    const givers = solution.nodes.filter((other) => other !== node && other.outputs.some((slot) => slot.thing === thing && slot.rate > 0))
    const used = users.reduce((sum, other) => sum + other.inputs.filter((slot) => slot.thing === thing && !slot.kept).reduce((a, slot) => a + slot.rate, 0), 0)
    const given = givers.reduce((sum, other) => sum + other.outputs.filter((slot) => slot.thing === thing).reduce((a, slot) => a + slot.rate, 0), 0)
    const kept = users.filter((other) => other.inputs.some((slot) => slot.thing === thing && slot.kept)).length
    console.log(
      `  ${node.stuck ? 'STUCK ' : ''}${node.recipe.id}\n` +
        `      makes ${data.key(thing)}: used by ${users.length} (${kept} keep it, not use it up) at ${used.toExponential(2)}/s, ` +
        `also given off by ${givers.length} at ${given.toExponential(2)}/s`,
    )
  }
}
