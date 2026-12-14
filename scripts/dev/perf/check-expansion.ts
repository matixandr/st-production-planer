// Checks the loop-free "Make all" (src/lib/planner/expand.ts), the linear prune in store.ts and the
// cached ranking in rank.ts against frozen copies of the code they replaced.
// Run from the project root: npx tsx scripts/dev/perf/check-expansion.ts
import { Dataset, type Recipe } from '@/lib/data/dataset'
import { closesLoop, expand, expandStep } from '@/lib/planner/expand'
import { emptyPlan, type Plan } from '@/lib/planner/plan'
import { defaultCandidates, defaultRecipe, rankedRecipes, recipeScore } from '@/lib/planner/rank'
import { resolveRef, solve } from '@/lib/planner/solve'
import { cpuMs, fmt, loadThingsAndRecipes, prepare } from './engine-common'
import { components, dependencies, originalLoop } from './engine-passes'

const TARGETS = [
  'gtceu:lv_electric_motor',
  'gtceu:electric_blast_furnace',
  'gtceu:luv_machine_hull',
  'gtceu:nano_processor_mainframe',
  'gtceu:quantum_processor_mainframe',
  'gtceu:wetware_processor_mainframe',
]
const DEPTH = 14

let failures = 0
function check(ok: boolean, what: string) {
  if (!ok) {
    failures++
    console.log(`FAIL: ${what}`)
  }
}

// ---------------------------------------------------------------- frozen copies of the old code

/** rank.ts before the change. */
function oldRanked(data: Dataset, thing: number): Recipe[] {
  return data
    .producers(thing)
    .map((recipe) => ({ recipe, score: recipeScore(data, recipe, thing) }))
    .sort((a, b) => a.score - b.score || (a.recipe.id < b.recipe.id ? -1 : 1))
    .map((r) => r.recipe)
}
function oldDefaultRecipe(data: Dataset, thing: number): Recipe | undefined {
  let best: Recipe | undefined
  let bestScore = Infinity
  for (const recipe of data.producers(thing)) {
    const score = recipeScore(data, recipe, thing)
    if (score < bestScore || (score === bestScore && best !== undefined && recipe.id < best.id)) {
      best = recipe
      bestScore = score
    }
  }
  return bestScore < 50000 ? best : undefined
}

/** The loop of scripts/dev/plan-size.ts and engine-common buildPlan before the change (the standard test plans were made with it). */
function oldExpandScripts(data: Dataset, start: Plan, depth: number): Plan {
  const plan: Plan = { ...start, makes: { ...start.makes } }
  const used = new Set<string>(Object.values(plan.makes))
  for (let d = 0; d < depth; d++) {
    let added = 0
    for (const id of [...used]) {
      for (const input of data.recipeById(id)!.inputs) {
        if (input.chance === 0) continue
        const inputKey = data.key(resolveRef(data, plan, input.ref))
        if (plan.makes[inputKey]) continue
        const candidate = oldDefaultRecipe(data, data.thingOf(inputKey)!)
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

/** store.ts expandInputs before the change: one press of "Make all". */
function oldStoreStep(data: Dataset, plan: Plan): { plan: Plan; added: number } {
  const makes = { ...plan.makes }
  let added = 0
  for (const recipeId of new Set(Object.values(plan.makes))) {
    const recipe = data.recipeById(recipeId)
    if (!recipe) continue
    for (const input of recipe.inputs) {
      if (input.chance === 0) continue
      const thing = resolveRef(data, plan, input.ref)
      const key = data.key(thing)
      if (makes[key] !== undefined) continue
      const candidate = oldDefaultRecipe(data, thing)
      if (!candidate || Object.values(makes).includes(candidate.id)) continue
      makes[key] = candidate.id
      added++
    }
  }
  return { plan: added > 0 ? { ...plan, makes } : plan, added }
}
function oldExpandStore(data: Dataset, start: Plan, depth: number): Plan {
  let plan = start
  for (let d = 0; d < depth; d++) {
    const step = oldStoreStep(data, plan)
    plan = step.plan
    if (step.added === 0) break
  }
  return plan
}

/** store.ts prune before the change. Counts its rounds in `oldPruneRounds`. */
let oldPruneRounds = 0
function oldPrune(data: Dataset, plan: Plan): Plan {
  const makes = { ...plan.makes }
  const targets = new Set(plan.targets.map((t) => t.thing))
  oldPruneRounds = 0
  for (;;) {
    oldPruneRounds++
    const needed = new Set<string>(targets)
    for (const recipeId of new Set(Object.values(makes))) {
      const recipe = data.recipeById(recipeId)
      if (!recipe) continue
      for (const input of recipe.inputs) needed.add(data.key(resolveRef(data, { ...plan, makes }, input.ref)))
    }
    const alive = new Set<string>()
    for (const [thing, recipeId] of Object.entries(makes)) if (needed.has(thing)) alive.add(recipeId)
    let removed = false
    for (const [thing, recipeId] of Object.entries(makes)) {
      if (!alive.has(recipeId) || !needed.has(thing)) {
        delete makes[thing]
        removed = true
      }
    }
    if (!removed) break
  }
  const used = new Set(Object.values(makes))
  const nodes = Object.fromEntries(Object.entries(plan.nodes).filter(([id]) => used.has(id)))
  return { ...plan, makes, nodes }
}

// ---------------------------------------------------------------- loop analysis

const machinesOf = (data: Dataset, plan: Plan) =>
  new Set(Object.entries(plan.makes).filter(([key, id]) => data.thingOf(key) !== undefined && data.recipeById(id)).map(([, id]) => id)).size

/**
 * Loops of recipes that use up each other's products: strongly connected components of the graph
 * "recipe -> recipe the plan picked for one of its used-up inputs", with more than one recipe or a
 * recipe that uses up its own product. This is what the expansion promises never to create.
 */
function inputLoops(data: Dataset, plan: Plan): string[][] {
  const ids = [...new Set(Object.entries(plan.makes).filter(([key, id]) => data.thingOf(key) !== undefined && data.recipeById(id)).map(([, id]) => id))]
  const slot = new Map(ids.map((id, i) => [id, i]))
  const edges: number[][] = ids.map((id) => {
    const out = new Set<number>()
    for (const input of data.recipeById(id)!.inputs) {
      if (input.chance === 0) continue
      const maker = plan.makes[data.key(resolveRef(data, plan, input.ref))]
      if (maker !== undefined && slot.has(maker)) out.add(slot.get(maker)!)
    }
    return [...out]
  })
  return components(edges)
    .filter((c) => c.length > 1 || edges[c[0]].includes(c[0]))
    .map((c) => c.map((n) => ids[n]))
}

/** Components of the solver's own dependency graph (engine-passes.ts: also links through byproducts) with more than one recipe. */
function solverLoops(data: Dataset, plan: Plan): string[][] {
  const p = prepare(data, plan)
  return components(dependencies(p))
    .filter((c) => c.length > 1)
    .map((c) => c.map((n) => p.recipeIds[n]))
}

/** Reactions (same used-up inputs and outputs) that the plan runs in more than one machine, e.g. a chemical reactor and a large chemical reactor. */
function twinReactions(data: Dataset, plan: Plan): string[][] {
  const byReaction = new Map<string, string[]>()
  for (const id of new Set(Object.values(plan.makes))) {
    const r = data.recipeById(id)
    if (!r) continue
    const list = (stacks: Recipe['inputs']) => stacks.filter((s) => s.chance > 0).map((s) => `${s.ref}*${s.amount}@${s.chance}`).sort().join(' ')
    const key = `${list(r.inputs)} > ${list(r.outputs)}`
    byReaction.set(key, [...(byReaction.get(key) ?? []), id])
  }
  return [...byReaction.values()].filter((ids) => ids.length > 1)
}

const thingsMadeBy = (plan: Plan, id: string) =>
  Object.entries(plan.makes)
    .filter(([, r]) => r === id)
    .map(([k]) => k)

function startPlan(data: Dataset, key: string): Plan {
  const plan = emptyPlan()
  plan.targets.push({ thing: key, rate: 1 / 60 })
  const first = defaultRecipe(data, data.thingOf(key)!)
  if (first) plan.makes[key] = first.id
  return plan
}

/** A copy of `plan` whose `makes` lists its entries in a shuffled order (the order expandStep walks them). */
function shuffled(plan: Plan, seed: number): Plan {
  let s = seed
  const random = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
  const entries = Object.entries(plan.makes)
  for (let i = entries.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[entries[i], entries[j]] = [entries[j], entries[i]]
  }
  return { ...plan, makes: Object.fromEntries(entries) }
}

// ---------------------------------------------------------------- main

async function main() {
  // The store persists to window.localStorage; give it an in-memory one so it does not warn on every change.
  const memory = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).window = {
    localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) },
  }
  const { prune, usePlanner } = await import('@/lib/planner/store')
  const store = () => usePlanner.getState()

  const { things, recipes } = loadThingsAndRecipes()
  const data = new Dataset(things, recipes)

  // ---- 1. ranking: same order and default as before, and cached.
  {
    let compared = 0
    let orderDiffs = 0
    let defaultDiffs = 0
    let candidatePrefixDiffs = 0
    for (let thing = 0; thing < data.thingCount; thing++) {
      if (data.producerCount(thing) === 0) continue
      compared++
      const before = oldRanked(data, thing).map((r) => r.id)
      const after = rankedRecipes(data, thing).map((r) => r.id)
      if (before.join('\n') !== after.join('\n')) orderDiffs++
      if (oldDefaultRecipe(data, thing)?.id !== defaultRecipe(data, thing)?.id) defaultDiffs++
      const offered = defaultCandidates(data, thing).map((r) => r.id)
      const expected = before.filter((_, i) => recipeScore(data, data.recipeById(before[i])!, thing) < 50000)
      if (offered.join('\n') !== expected.join('\n') || offered.join('\n') !== after.slice(0, offered.length).join('\n')) candidatePrefixDiffs++
    }
    console.log(`ranking: ${compared} things compared; order differs ${orderDiffs}, default differs ${defaultDiffs}, candidates differ ${candidatePrefixDiffs}`)
    check(orderDiffs === 0 && defaultDiffs === 0 && candidatePrefixDiffs === 0, 'ranking identical to the old code')

    let busiest = 0
    for (let thing = 0; thing < data.thingCount; thing++) if (data.producerCount(thing) > data.producerCount(busiest)) busiest = thing
    const fresh = new Dataset(things, recipes)
    let t = performance.now()
    rankedRecipes(fresh, busiest)
    const first = performance.now() - t
    t = performance.now()
    const again = rankedRecipes(fresh, busiest)
    const second = performance.now() - t
    check(again === rankedRecipes(fresh, busiest) && Object.isFrozen(again), 'ranked list is cached and frozen')
    console.log(`ranking cache: ${data.names[busiest]} (${data.producerCount(busiest)} recipes) first call ${fmt(first)} ms, second call ${fmt(second)} ms`)
  }

  // ---- 2. plans: old and new expansion.
  console.log(`\nplans expanded to depth ${DEPTH}. machines = distinct recipes; input loops = recipes using up each other's products (what the expansion avoids);`)
  console.log(`solver loops = components of the solver's dependency graph, which also links a recipe to whoever makes its byproduct.`)
  console.log(`unstable (old solver) = the repeated substitution solve.ts used before (engine-passes originalLoop) does not settle; unstable (solve.ts) = solve() on disk now says so.`)
  console.log(`old = loop of the scripts (how the standard test plans were made), old-store = the store's old "Make all" pressed ${DEPTH} times.\n`)
  const header = ['target', 'machines old', 'old-store', 'new', 'input loops old', 'new', 'solver loops old', 'new', 'unstable (old solver) old', 'new', 'unstable (solve.ts) old', 'new', 'blocked']
  const oldSolverUnstable = (plan: Plan) => {
    const run = originalLoop(prepare(data, plan), null)
    return run.unstable || !run.settled ? 'yes' : 'no'
  }
  console.log(header.join(' | '))
  const plans: { key: string; old: Plan; oldStore: Plan; fresh: Plan; blocked: number[] }[] = []
  for (const key of TARGETS) {
    const start = startPlan(data, key)
    const old = oldExpandScripts(data, start, DEPTH)
    const oldStore = oldExpandStore(data, start, DEPTH)
    const result = expand(data, start, DEPTH)
    const again = expand(data, startPlan(data, key), DEPTH)
    check(JSON.stringify(again.plan) === JSON.stringify(result.plan), `${key}: expansion is deterministic`)
    plans.push({ key, old, oldStore, fresh: result.plan, blocked: result.blocked })
    const oldLoops = inputLoops(data, old)
    const newLoops = inputLoops(data, result.plan)
    const oldSolver = solverLoops(data, old)
    const newSolver = solverLoops(data, result.plan)
    console.log(
      [
        key,
        machinesOf(data, old),
        machinesOf(data, oldStore),
        machinesOf(data, result.plan),
        oldLoops.length,
        newLoops.length,
        oldSolver.length,
        newSolver.length,
        oldSolverUnstable(old),
        oldSolverUnstable(result.plan),
        solve(data, old).unstable ? 'yes' : 'no',
        solve(data, result.plan).unstable ? 'yes' : 'no',
        result.blocked.length,
      ].join(' | '),
    )
    check(newLoops.length === 0, `${key}: new plan has no input loop`)
  }

  console.log('\nnew plans in detail:')
  const sameEntries = (a: Plan, b: Plan) => JSON.stringify(Object.entries(a.makes).sort()) === JSON.stringify(Object.entries(b.makes).sort())
  for (const { key, old, oldStore, fresh, blocked } of plans) {
    const loops = inputLoops(data, fresh)
    const solverOnly = solverLoops(data, fresh)
    console.log(`\n${key}: any input loop in the new plan: ${loops.length > 0 ? 'YES' : 'no'}`)
    for (const loop of loops) console.log(`  input loop: ${loop.join(', ')}`)
    for (const loop of solverOnly) {
      console.log(`  solver loop (through byproducts) of ${loop.length} recipes:`)
      for (const id of loop) console.log(`    ${id}  makes ${thingsMadeBy(fresh, id).join(', ')}`)
    }
    // How the new plan differs from the old one, thing by thing.
    const nowSupply = Object.keys(old.makes).filter((k) => fresh.makes[k] === undefined)
    const nowMade = Object.keys(fresh.makes).filter((k) => old.makes[k] === undefined)
    const otherRecipe = Object.keys(fresh.makes).filter((k) => old.makes[k] !== undefined && old.makes[k] !== fresh.makes[k])
    const stuck = solve(data, fresh).nodes.filter((n) => (n as { stuck?: boolean }).stuck)
    if (stuck.length) console.log(`  solve.ts marks stuck: ${stuck.map((n) => `${n.recipe.id} (makes ${n.makes.map((t) => data.key(t)).join(', ')})`).join('; ')}`)
    const twins = twinReactions(data, fresh)
    console.log(`  reactions run in two machines: new plan ${twins.length}${twins.length ? ` (${twins.map((t) => t.join(' + ')).join('; ')})` : ''}, old plan ${twinReactions(data, old).length}`)
    check(twins.length === 0, `${key}: no reaction picked in two machines`)
    console.log(`  old-store plan has the same entries as the old plan: ${sameEntries(old, oldStore) ? 'yes' : 'no'}`)
    console.log(`  versus the old plan: ${nowSupply.length} things no longer made, ${nowMade.length} newly made, ${otherRecipe.length} made with another recipe`)
    const show = (keys: string[], label: string, describe: (k: string) => string) => {
      if (keys.length > 0) console.log(`    ${label}: ${keys.slice(0, 8).map(describe).join('; ')}${keys.length > 8 ? `; +${keys.length - 8} more` : ''}`)
    }
    show(nowSupply, 'no longer made', (k) => `${k} (was ${old.makes[k]})`)
    show(nowMade, 'newly made', (k) => `${k} by ${fresh.makes[k]}`)
    show(otherRecipe, 'another recipe', (k) => `${k}: ${old.makes[k]} -> ${fresh.makes[k]}`)
    // What prune would remove right after the expansion (recipes no longer asked for because an "any of" ingredient moved to another member).
    const unasked = machinesOf(data, fresh) - machinesOf(data, oldPrune(data, fresh))
    console.log(`  recipes nothing asks for after the expansion: ${unasked}`)
    console.log(`  left as supplies because their recipes would close a loop: ${blocked.length}`)
    for (const thing of blocked.slice(0, 6)) {
      const key = data.key(thing)
      const refused = defaultCandidates(data, thing).map((r) => {
        const inUse = Object.values(fresh.makes).includes(r.id)
        return `${r.id} (${inUse ? 'in use' : closesLoop(data, fresh, thing, r) ? 'closes a loop' : 'acceptable now'})`
      })
      console.log(`    ${data.names[thing]} [${key}] old expansion used ${old.makes[key] ?? '(supply)'}; candidates: ${refused.slice(0, 3).join(', ')}${refused.length > 3 ? `, +${refused.length - 3} more` : ''}`)
    }
  }

  // ---- 3. the loop check agrees with the loops of the old plans.
  {
    let tested = 0
    let agreed = 0
    for (const { old } of plans) {
      for (const loop of inputLoops(data, old)) {
        for (const id of loop) {
          for (const key of thingsMadeBy(old, id)) {
            const thing = data.thingOf(key)!
            const without: Plan = { ...old, makes: { ...old.makes } }
            delete without.makes[key]
            if (thingsMadeBy(old, id).length > 1) continue // a recipe making two things can sit in a loop through the other one
            tested++
            if (closesLoop(data, without, thing, data.recipeById(id)!)) agreed++
          }
        }
      }
    }
    console.log(`\ncloseLoop on the recipes inside the old plans' loops (each taken out and asked about again): ${agreed}/${tested} say it closes a loop`)
    check(tested > 0 && agreed === tested, 'closesLoop recognises every loop of the old plans')
  }

  // ---- 4. no loop whatever the order the expansion visits the inputs in.
  {
    let runs = 0
    let withLoops = 0
    for (const key of ['gtceu:luv_machine_hull', 'gtceu:quantum_processor_mainframe']) {
      for (let seed = 1; seed <= 5; seed++) {
        let plan = startPlan(data, key)
        for (let d = 0; d < DEPTH; d++) {
          const step = expandStep(data, shuffled(plan, seed * 100 + d))
          plan = step.plan
          if (step.added.length === 0) break
        }
        runs++
        if (inputLoops(data, plan).length > 0) withLoops++
      }
    }
    console.log(`expansion with the plan's entries shuffled before every step: ${runs} runs, ${withLoops} with an input loop`)
    check(withLoops === 0, 'no loop in any visiting order')
  }

  // ---- 5. the store: "Make all" uses the new code, and a loop the user picks stays.
  {
    const start = expand(data, startPlan(data, 'gtceu:luv_machine_hull'), 3).plan
    store().load(start)
    const count = store().expandInputs(data)
    const expected = expandStep(data, start)
    check(count === expected.added.length && JSON.stringify(store().plan.makes) === JSON.stringify(expected.plan.makes), 'store expandInputs = expandStep')
    console.log(`store "Make all" on luv_machine_hull at depth 3: ${count} added, same as expandStep: ${JSON.stringify(store().plan.makes) === JSON.stringify(expected.plan.makes)}`)

    const big = plans.find((p) => p.key === 'gtceu:luv_machine_hull')!
    const thing = big.blocked.find((t) => defaultCandidates(data, t).some((r) => !Object.values(big.fresh.makes).includes(r.id) && closesLoop(data, big.fresh, t, r)))
    if (thing === undefined) console.log('no blocked thing to test a user loop with')
    else {
      const looping = defaultCandidates(data, thing).find((r) => !Object.values(big.fresh.makes).includes(r.id) && closesLoop(data, big.fresh, thing, r))!
      store().load(big.fresh)
      store().setRecipe(data, thing, looping)
      const kept = store().plan.makes[data.key(thing)] === looping.id
      const loops = inputLoops(data, store().plan).length
      console.log(`user picks ${looping.id} for ${data.names[thing]} by hand: kept ${kept}, input loops in the plan ${loops}`)
      check(kept && loops > 0, 'a loop picked by hand stays')
    }
  }

  // ---- 6. prune: the new one (through the store's actions) gives the same makes and nodes as the old one.
  {
    let cases = 0
    let same = 0
    const compare = (label: string, before: Plan, expected: Plan) => {
      cases++
      const got = store().plan
      const ok = JSON.stringify(got.makes) === JSON.stringify(expected.makes) && JSON.stringify(got.nodes) === JSON.stringify(expected.nodes)
      if (ok) same++
      else console.log(`FAIL prune differs: ${label} (${Object.keys(before.makes).length} entries before; old ${Object.keys(expected.makes).length}, new ${Object.keys(got.makes).length})`)
    }
    for (const { key, old, fresh } of plans) {
      for (const [name, base] of [
        ['old', old],
        ['new', fresh],
      ] as const) {
        // Give some recipes settings, plus one for a recipe that is not in the plan.
        const ids = [...new Set(Object.values(base.makes))]
        const nodes: Plan['nodes'] = { 'nowhere:recipe': { tier: 1 } }
        ids.forEach((id, i) => {
          if (i % 3 === 0) nodes[id] = { tier: 4, parallel: 2 }
        })
        const plan: Plan = { ...base, nodes }
        const label = `${key} ${name}`
        // Remove machines spread over the plan, the target's own recipe included.
        for (const i of [0, 1, Math.floor(ids.length / 4), Math.floor(ids.length / 2), ids.length - 1]) {
          if (i >= ids.length) continue
          const recipeId = ids[i]
          store().load(plan)
          store().removeNode(data, recipeId)
          compare(`${label} removeNode ${recipeId}`, plan, oldPrune(data, { ...plan, makes: Object.fromEntries(Object.entries(plan.makes).filter(([, id]) => id !== recipeId)) }))
        }
        // Stop making a couple of things.
        const keys = Object.keys(plan.makes)
        for (const k of [keys[Math.floor(keys.length / 3)], keys[keys.length - 2]]) {
          if (!k) continue
          store().load(plan)
          store().clearRecipe(data, data.thingOf(k)!)
          const makes = { ...plan.makes }
          delete makes[k]
          compare(`${label} clearRecipe ${k}`, plan, oldPrune(data, { ...plan, makes }))
        }
        // Remove the only target: what stays is whatever feeds itself in a ring.
        store().load(plan)
        store().removeTarget(data, plan.targets[0].thing)
        compare(`${label} removeTarget`, plan, oldPrune(data, { ...plan, targets: [] }))
        // Pick another member for an "any of" ingredient.
        let tag: { id: string; member: string } | undefined
        for (const id of ids) {
          for (const input of data.recipeById(id)!.inputs) {
            if (input.ref < 0 && data.tagMembers[-input.ref - 1].length > 1) {
              tag = { id: data.tagIds[-input.ref - 1], member: data.key(data.tagMembers[-input.ref - 1][1]) }
              break
            }
          }
          if (tag) break
        }
        if (tag) {
          store().load(plan)
          store().choose(data, tag.id, tag.member)
          compare(`${label} choose ${tag.id}`, plan, oldPrune(data, { ...plan, choices: { ...plan.choices, [tag.id]: tag.member } }))
        }
      }
    }
    console.log(`prune: ${same}/${cases} cases give identical makes and nodes`)
    check(cases > 0 && same === cases, 'prune identical to the old one')
  }

  // ---- 7. timings on the largest plan.
  {
    const largest = plans.reduce((a, b) => (machinesOf(data, b.fresh) > machinesOf(data, a.fresh) ? b : a))
    console.log(`\ntimings (CPU ms, median of 20) on ${largest.key}:`)
    for (const [name, plan] of [
      ['old plan', largest.old],
      ['new plan', largest.fresh],
    ] as const) {
      const before = cpuMs(() => oldStoreStep(data, plan), 20, 3)
      const after = cpuMs(() => expandStep(data, plan), 20, 3)
      console.log(`  one "Make all" step on the ${name} (${machinesOf(data, plan)} machines): old ${fmt(before.median)} ms, new ${fmt(after.median)} ms (ranking cached)`)
    }
    // First press after loading the page: nothing ranked yet (a fresh Dataset has an empty cache).
    for (const [name, run] of [
      ['old', (d: Dataset, p: Plan) => oldStoreStep(d, p)],
      ['new', (d: Dataset, p: Plan) => expandStep(d, p)],
    ] as const) {
      const fresh = new Dataset(things, recipes)
      const t = performance.now()
      run(fresh, largest.fresh)
      console.log(`  first step on a fresh dataset, ${name}: ${fmt(performance.now() - t)} ms`)
    }
    const start = startPlan(data, largest.key)
    const fullOld = cpuMs(() => oldExpandStore(data, start, DEPTH), 5, 1)
    const fullNew = cpuMs(() => expand(data, start, DEPTH), 5, 1)
    console.log(`  whole expansion to depth ${DEPTH} from the target alone: old ${fmt(fullOld.median)} ms, new ${fmt(fullNew.median)} ms (ranking cached)`)

    // Removing one machine: the one whose removal makes the old prune go round the most times, and one from the middle.
    for (const [name, plan] of [
      ['old plan', largest.old],
      ['new plan', largest.fresh],
    ] as const) {
      const ids = [...new Set(Object.values(plan.makes))]
      const without = (victim: string) => ({ ...plan, makes: Object.fromEntries(Object.entries(plan.makes).filter(([, id]) => id !== victim)) })
      let worst = ids[0]
      let worstRounds = 0
      let identical = 0
      for (const id of ids) {
        const expected = oldPrune(data, without(id))
        if (oldPruneRounds > worstRounds) {
          worstRounds = oldPruneRounds
          worst = id
        }
        const got = prune(data, without(id))
        if (JSON.stringify([got.makes, got.nodes]) === JSON.stringify([expected.makes, expected.nodes])) identical++
      }
      console.log(`  prune after removing each machine of the ${name} in turn: ${identical}/${ids.length} identical to the old prune`)
      check(identical === ids.length, `prune identical for every single removal from the ${name}`)
      for (const [which, victim] of [
        ['most rounds', worst],
        ['middle', ids[Math.floor(ids.length / 2)]],
      ] as const) {
        const input = without(victim)
        const after = prune(data, input)
        oldPrune(data, input)
        const rounds = oldPruneRounds
        const t0 = cpuMs(() => oldPrune(data, input), 20, 3)
        const t1 = cpuMs(() => prune(data, input), 20, 3)
        console.log(
          `  remove one machine (${which}: ${victim}) from the ${name} (${ids.length} machines, ${ids.length - machinesOf(data, after) - 1} more go with it): old prune ${fmt(t0.median)} ms in ${rounds} rounds, new prune ${fmt(t1.median)} ms`,
        )
      }
    }
  }

  console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) FAILED`)
  process.exitCode = failures === 0 ? 0 : 1
}

void main()
