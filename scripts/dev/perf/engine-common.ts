// Shared helpers for check-expansion.ts and engine-passes.ts.
// Run from the project root, e.g. npx tsx scripts/dev/perf/engine-passes.ts
import fs from 'node:fs'
import { Dataset, FULL_CHANCE } from '@/lib/data/dataset'
import { boostedChance } from '@/lib/gt'
import { resolveMachine, type MachineSetup } from '@/lib/planner/machine'
import { emptyPlan, type Plan } from '@/lib/planner/plan'
import { defaultRecipe } from '@/lib/planner/rank'
import { resolveRef } from '@/lib/planner/solve'
import type { Recipe } from '@/lib/data/dataset'

/** The five test plans from the brief: [target item, expansion depth]. */
export const TEST_PLANS: [string, number][] = [
  ['gtceu:electric_blast_furnace', 14],
  ['gtceu:luv_machine_hull', 14],
  ['gtceu:nano_processor_mainframe', 14],
  ['gtceu:quantum_processor_mainframe', 14],
  ['gtceu:wetware_processor_mainframe', 14],
]

export function loadThingsAndRecipes() {
  const things = JSON.parse(fs.readFileSync('public/data/things.json', 'utf8'))
  const recipes = JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes
  return { things, recipes }
}

export function loadDataset(): Dataset {
  const { things, recipes } = loadThingsAndRecipes()
  return new Dataset(things, recipes)
}

/** Same construction as scripts/dev/plan-size.ts (the planner's expansion of inputs, depth levels deep). */
export function buildPlan(data: Dataset, item: string, depth: number): Plan {
  const target = data.thingOf(item)
  if (target === undefined) throw new Error('unknown item ' + item)
  const plan = emptyPlan()
  plan.targets.push({ thing: item, rate: 1 / 60 })
  const first = defaultRecipe(data, target)
  if (first) plan.makes[item] = first.id
  const used = new Set<string>(first ? [first.id] : [])
  for (let d = 0; d < depth; d++) {
    let added = 0
    for (const id of [...used]) {
      for (const input of data.recipeById(id)!.inputs) {
        if (input.chance === 0) continue
        const inputKey = data.key(resolveRef(data, plan, input.ref))
        if (plan.makes[inputKey]) continue
        const candidate = defaultRecipe(data, data.thingOf(inputKey)!)
        if (candidate && !used.has(candidate.id)) {
          plan.makes[inputKey] = candidate.id
          used.add(candidate.id)
          added++
        }
      }
    }
    if (added === 0) break
  }
  return plan
}

export interface Stats {
  median: number
  min: number
  reps: number
  /** How many calls of fn each timed sample averaged over (1 for slow functions). */
  callsPerSample: number
}

/**
 * CPU time of fn in ms per call (user + system, process.cpuUsage). Warm-up runs first. For fast
 * functions each sample averages several calls so one sample lasts at least `minSampleMs` of CPU,
 * which keeps the Windows timer granularity from dominating. Returns the median and the minimum over `reps` samples.
 */
export function cpuMs(fn: () => unknown, reps = 20, warmup = 3, minSampleMs = 60): Stats {
  for (let i = 0; i < warmup; i++) fn()
  // Calibrate how many calls make one sample. The wall clock is used here: process.cpuUsage() reads 0 for
  // sub-millisecond work on this machine, which made the call count explode.
  let calls = 1
  for (;;) {
    const t = performance.now()
    for (let i = 0; i < calls; i++) fn()
    const ms = performance.now() - t
    if (ms >= minSampleMs || calls >= 1e5) break
    calls = Math.min(1e5, Math.max(calls * 2, Math.ceil((calls * minSampleMs) / Math.max(ms, 0.01))))
  }
  const samples: number[] = []
  for (let r = 0; r < reps; r++) {
    const t = process.cpuUsage()
    for (let i = 0; i < calls; i++) fn()
    const d = process.cpuUsage(t)
    samples.push((d.user + d.system) / 1000 / calls)
  }
  const sorted = [...samples].sort((a, b) => a - b)
  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], reps, callsPerSample: calls }
}

export const fmt = (ms: number) => (ms < 10 ? ms.toFixed(3) : ms < 100 ? ms.toFixed(2) : ms.toFixed(1))

// ---- Flow tables: the same construction as the start of solve() (solve.ts:94-151), without running it. ----

export interface Flow {
  node: number
  amount: number
}

export interface Prepared {
  recipeIds: string[]
  recipes: Recipe[]
  setups: MachineSetup[]
  /** For each node: the things it was chosen to make (thing ids). */
  makes: number[][]
  /** Per-run amounts per node, as solve() builds them. */
  inputs: { thing: number; perRun: number }[][]
  outputs: { thing: number; perRun: number }[][]
  uses: Map<number, Flow[]>
  gives: Map<number, Flow[]>
  wanted: Map<number, number>
}

export function prepare(data: Dataset, plan: Plan): Prepared {
  const recipeIds: string[] = []
  const recipeSlot = new Map<string, number>()
  const makesOf: number[][] = []
  for (const [thingKey, recipeId] of Object.entries(plan.makes)) {
    const thing = data.thingOf(thingKey)
    const recipe = data.recipeById(recipeId)
    if (thing === undefined || !recipe) continue
    let slot = recipeSlot.get(recipeId)
    if (slot === undefined) {
      slot = recipeIds.length
      recipeSlot.set(recipeId, slot)
      recipeIds.push(recipeId)
      makesOf.push([])
    }
    makesOf[slot].push(thing)
  }
  const recipes: Recipe[] = []
  const setups: MachineSetup[] = []
  const inputs: { thing: number; perRun: number }[][] = []
  const outputs: { thing: number; perRun: number }[][] = []
  recipeIds.forEach((id) => {
    const recipe = data.recipeById(id)!
    const setup = resolveMachine(data, recipe, plan.nodes[id])
    recipes.push(recipe)
    setups.push(setup)
    inputs.push(
      recipe.inputs.map((stack) => {
        const kept = stack.chance === 0
        return { thing: resolveRef(data, plan, stack.ref), perRun: kept ? 0 : (stack.amount * stack.chance) / FULL_CHANCE }
      }),
    )
    outputs.push(
      recipe.outputs.map((stack) => {
        const chance = boostedChance(stack.chance, stack.boost, setup.overclocks)
        return { thing: stack.ref, perRun: stack.amount * chance }
      }),
    )
  })
  const uses = new Map<number, Flow[]>()
  const gives = new Map<number, Flow[]>()
  const add = (map: Map<number, Flow[]>, thing: number, node: number, amount: number) => {
    if (amount <= 0) return
    let list = map.get(thing)
    if (!list) map.set(thing, (list = []))
    const existing = list.find((f) => f.node === node)
    if (existing) existing.amount += amount
    else list.push({ node, amount })
  }
  inputs.forEach((ins, n) => ins.forEach((s) => add(uses, s.thing, n, s.perRun)))
  outputs.forEach((outs, n) => outs.forEach((s) => add(gives, s.thing, n, s.perRun)))
  const wanted = new Map<number, number>()
  for (const target of plan.targets) {
    const thing = data.thingOf(target.thing)
    if (thing !== undefined && target.rate > 0) wanted.set(thing, (wanted.get(thing) ?? 0) + target.rate)
  }
  return { recipeIds, recipes, setups, makes: makesOf, inputs, outputs, uses, gives, wanted }
}
