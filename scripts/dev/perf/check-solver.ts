// Checks the runs solver in src/lib/planner/solve.ts against a frozen copy of the original
// repeated-substitution solver (git HEAD 50a4441), on the five test plans and on random systems.
// Run from the project root: npx tsx scripts/dev/perf/check-solver.ts [--no-timing] [--stress]
// --stress: ten times the random cases, another seed.
import fs from 'node:fs'
import { Dataset, FULL_CHANCE, type Recipe } from '@/lib/data/dataset'
import { TICKS_PER_SECOND, TIERS, boostedChance, tierOfVoltage } from '@/lib/gt'
import { resolveMachine } from '@/lib/planner/machine'
import { emptyPlan, type Plan } from '@/lib/planner/plan'
import { solve, type Link, type Solution, type SolvedNode, type Terminal, type TierPower } from '@/lib/planner/solve'

// ======================================================================================
// Frozen copies from git HEAD (do not edit): resolveRef and solve() from
// src/lib/planner/solve.ts, recipeScore and defaultRecipe from src/lib/planner/rank.ts.
// The only changes: solve takes the pass limit and the settle threshold as parameters
// (defaults are the original 4000 and 1e-10) and also returns `settled` and `passes`.
// ======================================================================================

function resolveRefHead(data: Dataset, plan: Plan, ref: number): number {
  if (ref >= 0) return ref
  const members = data.tagMembers[-ref - 1]
  const picked = plan.choices[data.tagIds[-ref - 1]]
  if (picked !== undefined) {
    const thing = data.thingOf(picked)
    if (thing !== undefined && members.includes(thing)) return thing
  }
  for (const m of members) if (plan.makes[data.key(m)] !== undefined) return m
  return members[0]
}

interface Flow {
  node: number
  amount: number
}

type HeadNode = Omit<SolvedNode, 'stuck'>
interface HeadSolution {
  nodes: HeadNode[]
  terminals: Terminal[]
  links: Link[]
  power: { total: number; steam: number; tiers: TierPower[] }
  machines: { thing: number; count: number }[]
  unstable: boolean
  settled: boolean
  passes: number
}

export function solveHead(data: Dataset, plan: Plan, maxPasses = 4000, settleAt = 1e-10): HeadSolution {
  const EPSILON = 1e-9
  const recipeIds: string[] = []
  const recipeSlot = new Map<string, number>()
  const makesOf: number[][] = []
  const makerOf = new Map<number, number>()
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
    makerOf.set(thing, slot)
  }

  const nodes: HeadNode[] = recipeIds.map((id, slot) => {
    const recipe = data.recipeById(id)!
    const setup = resolveMachine(data, recipe, plan.nodes[id])
    const inputs = recipe.inputs.map((stack) => {
      const kept = stack.chance === 0
      return {
        stack,
        thing: resolveRefHead(data, plan, stack.ref),
        perRun: kept ? 0 : (stack.amount * stack.chance) / FULL_CHANCE,
        rate: 0,
        kept,
        chance: stack.chance / FULL_CHANCE,
      }
    })
    const outputs = recipe.outputs.map((stack) => {
      const chance = boostedChance(stack.chance, stack.boost, setup.overclocks)
      return { stack, thing: stack.ref, perRun: stack.amount * chance, rate: 0, kept: false, chance }
    })
    return { key: `r:${id}`, recipe, setup, runs: 0, inputs, outputs, machines: 0, power: 0, steam: 0, makes: makesOf[slot] }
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
  nodes.forEach((node, n) => {
    for (const slot of node.inputs) add(uses, slot.thing, n, slot.perRun)
    for (const slot of node.outputs) add(gives, slot.thing, n, slot.perRun)
  })
  const amountIn = (map: Map<number, Flow[]>, thing: number, node: number) => map.get(thing)?.find((f) => f.node === node)?.amount ?? 0

  const wanted = new Map<number, number>()
  for (const target of plan.targets) {
    const thing = data.thingOf(target.thing)
    if (thing !== undefined && target.rate > 0) wanted.set(thing, (wanted.get(thing) ?? 0) + target.rate)
  }

  const runs = new Float64Array(nodes.length)
  let unstable = false
  let settled = nodes.length === 0
  let passes = 0
  for (let pass = 0; pass < maxPasses && !settled; pass++) {
    passes++
    let change = 0
    for (let n = 0; n < nodes.length; n++) {
      let required = 0
      for (const thing of nodes[n].makes) {
        const net = amountIn(gives, thing, n) - amountIn(uses, thing, n)
        if (net <= EPSILON) {
          unstable = true
          continue
        }
        let need = wanted.get(thing) ?? 0
        for (const f of uses.get(thing) ?? []) if (f.node !== n) need += runs[f.node] * f.amount
        for (const f of gives.get(thing) ?? []) if (f.node !== n) need -= runs[f.node] * f.amount
        required = Math.max(required, need / net)
      }
      if (!(required > 0)) required = 0
      change = Math.max(change, Math.abs(required - runs[n]) / Math.max(1e-12, required, runs[n]))
      runs[n] = required
    }
    if (change < settleAt) settled = true
    else if (!Number.isFinite(change) || runs.some((r) => r > 1e15)) break
  }
  if (!settled) {
    unstable = true
    for (let n = 0; n < runs.length; n++) if (!Number.isFinite(runs[n]) || runs[n] > 1e15) runs[n] = 0
  }

  const tierPower = new Map<number, TierPower>()
  const machineCount = new Map<number, number>()
  let totalPower = 0
  let totalSteam = 0
  nodes.forEach((node, n) => {
    node.runs = runs[n]
    for (const slot of node.inputs) slot.rate = slot.perRun * node.runs
    for (const slot of node.outputs) slot.rate = slot.perRun * node.runs
    const { setup } = node
    if (setup.duration > 0) {
      const running = node.runs * (setup.duration / TICKS_PER_SECOND)
      node.machines = running / setup.parallel
      node.power = running * setup.eut
      node.steam = running * setup.steam_mb
    } else {
      node.machines = NaN
    }
    totalPower += node.power
    totalSteam += node.steam
    if (setup.thing >= 0 && node.machines > EPSILON) {
      const count = Math.ceil(node.machines - 1e-6)
      machineCount.set(setup.thing, (machineCount.get(setup.thing) ?? 0) + count)
      if (setup.gregtech && !setup.steam && setup.eut > 0) {
        let entry = tierPower.get(setup.tier)
        if (!entry) tierPower.set(setup.tier, (entry = { tier: setup.tier, power: 0, machines: 0, amps: 0 }))
        entry.power += node.power
        entry.machines += count
        entry.amps += (count * setup.parallel * setup.eut) / TIERS[setup.tier].voltage
      }
    }
  })

  const terminals: Terminal[] = []
  const links: Link[] = []
  const things = new Set<number>([...uses.keys(), ...gives.keys(), ...wanted.keys()])
  for (const thing of things) {
    const suppliers: { key: string; amount: number }[] = []
    const consumers: { key: string; amount: number }[] = []
    const perNode = new Map<number, number>()
    for (const f of gives.get(thing) ?? []) perNode.set(f.node, (perNode.get(f.node) ?? 0) + runs[f.node] * f.amount)
    for (const f of uses.get(thing) ?? []) perNode.set(f.node, (perNode.get(f.node) ?? 0) - runs[f.node] * f.amount)
    let supply = 0
    let demand = 0
    for (const [n, net] of perNode) {
      if (net > EPSILON) {
        suppliers.push({ key: nodes[n].key, amount: net })
        supply += net
      } else if (net < -EPSILON) {
        consumers.push({ key: nodes[n].key, amount: -net })
        demand += -net
      }
    }
    const target = wanted.get(thing) ?? 0
    const thingKey = data.key(thing)
    if (target > 0) {
      const key = `out:${thingKey}`
      terminals.push({ key, kind: 'target', thing, rate: target })
      consumers.push({ key, amount: target })
      demand += target
    }
    const tolerance = Math.max(EPSILON, 1e-7 * Math.max(supply, demand))
    if (demand - supply > tolerance) {
      const key = `in:${thingKey}`
      terminals.push({ key, kind: 'source', thing, rate: demand - supply })
      suppliers.unshift({ key, amount: demand - supply })
    } else if (supply - demand > tolerance) {
      const key = `by:${thingKey}`
      terminals.push({ key, kind: 'byproduct', thing, rate: supply - demand })
      consumers.push({ key, amount: supply - demand })
    }
    let s = 0
    let c = 0
    while (s < suppliers.length && c < consumers.length) {
      const moved = Math.min(suppliers[s].amount, consumers[c].amount)
      if (moved > tolerance * 0.01) {
        links.push({ key: `${suppliers[s].key}>${consumers[c].key}|${thingKey}`, from: suppliers[s].key, to: consumers[c].key, thing, rate: moved })
      }
      suppliers[s].amount -= moved
      consumers[c].amount -= moved
      if (suppliers[s].amount <= tolerance * 0.01) s++
      if (consumers[c].amount <= tolerance * 0.01) c++
    }
  }

  return {
    nodes,
    terminals,
    links,
    power: { total: totalPower, steam: totalSteam, tiers: [...tierPower.values()].sort((a, b) => a.tier - b.tier) },
    machines: [...machineCount.entries()].map(([thing, count]) => ({ thing, count })).sort((a, b) => b.count - a.count || a.thing - b.thing),
    unstable,
    settled,
    passes,
  }
}

const UNREACHED = 255

function recipeScoreHead(data: Dataset, recipe: Recipe, thing: number): number {
  let score = 0
  if (recipe.extra.rc) score += 100000
  if (recipe.eut < 0) score += 100000
  if (/creative|dummy/.test(recipe.type.id)) score += 50000

  const position = recipe.outputs.findIndex((o) => o.ref === thing)
  const output = recipe.outputs[position]
  if (position > 0) score += 300
  if (output && output.chance < FULL_CHANCE) score += 500

  let tier = recipe.eut > 0 ? tierOfVoltage(recipe.eut) : 0
  let depth = 0
  let consumed = 0
  for (const input of recipe.inputs) {
    if (input.chance === 0) continue
    consumed++
    const options = data.options(input.ref)
    if (options.includes(thing)) score += 60000
    const best = options[0]
    const inputTier = data.costTier[best]
    if (inputTier === UNREACHED) {
      score += 20000
      continue
    }
    if (inputTier > tier) tier = inputTier
    if (data.costDepth[best] > depth) depth = data.costDepth[best]
  }
  score += tier * 1000 + Math.min(900, depth * 4)

  if (recipe.type.kind === 'craft') score += 2
  if (recipe.extra.cr) score += 3
  score += consumed * 0.2
  return score
}

function defaultRecipeHead(data: Dataset, thing: number): Recipe | undefined {
  let best: Recipe | undefined
  let bestScore = Infinity
  for (const recipe of data.producers(thing)) {
    const score = recipeScoreHead(data, recipe, thing)
    if (score < bestScore || (score === bestScore && best !== undefined && recipe.id < best.id)) {
      best = recipe
      bestScore = score
    }
  }
  return bestScore < 50000 ? best : undefined
}

// ======================================================================================
// Test plans: the expansion of scripts/dev/make-link.ts and try-solve.ts at git HEAD
// (also scripts/dev/perf/engine-common.ts buildPlan), with the frozen ranking above.
// ======================================================================================

const TEST_PLANS: [string, number][] = [
  ['gtceu:electric_blast_furnace', 14],
  ['gtceu:luv_machine_hull', 14],
  ['gtceu:nano_processor_mainframe', 14],
  ['gtceu:quantum_processor_mainframe', 14],
  ['gtceu:wetware_processor_mainframe', 14],
]

export function buildPlan(data: Dataset, item: string, depth: number): Plan {
  const target = data.thingOf(item)
  if (target === undefined) throw new Error('unknown item ' + item)
  const plan = emptyPlan()
  plan.targets.push({ thing: item, rate: 1 / 60 })
  const first = defaultRecipeHead(data, target)
  if (first) plan.makes[item] = first.id
  const used = new Set<string>(first ? [first.id] : [])
  for (let d = 0; d < depth; d++) {
    let added = 0
    for (const id of [...used]) {
      for (const input of data.recipeById(id)!.inputs) {
        if (input.chance === 0) continue
        const inputKey = data.key(resolveRefHead(data, plan, input.ref))
        if (plan.makes[inputKey]) continue
        const candidate = defaultRecipeHead(data, data.thingOf(inputKey)!)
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

// ======================================================================================
// Comparison helpers
// ======================================================================================

/** Relative difference with an absolute floor: runs below 1e-9 per second (one run in 30 years) count as equal. */
export const relDiff = (a: number, b: number, floor = 1e-9) => (a === b ? 0 : Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), floor))

let failures = 0
function check(ok: boolean, label: string) {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
}

interface Compared {
  maxRuns: number
  worst: string
  sameTerminals: boolean
  terminalDetail: string
  maxTerminal: number
  links: [number, number]
  maxLink: number
}

export function compare(before: { nodes: HeadNode[]; terminals: Terminal[]; links: Link[] }, after: Solution, skip = new Set<string>()): Compared {
  const runsAfter = new Map(after.nodes.map((n) => [n.key, n.runs]))
  let maxRuns = 0
  let worst = '-'
  for (const node of before.nodes) {
    if (skip.has(node.key)) continue
    const other = runsAfter.get(node.key)
    const d = other === undefined ? Infinity : relDiff(node.runs, other)
    if (d > maxRuns) {
      maxRuns = d
      worst = node.key
    }
  }
  const termKey = (t: Terminal) => `${t.kind} ${t.thing}`
  const a = new Map(before.terminals.map((t) => [termKey(t), t.rate]))
  const b = new Map(after.terminals.map((t) => [termKey(t), t.rate]))
  const onlyBefore = [...a.keys()].filter((k) => !b.has(k))
  const onlyAfter = [...b.keys()].filter((k) => !a.has(k))
  let maxTerminal = 0
  for (const [k, rate] of a) if (b.has(k)) maxTerminal = Math.max(maxTerminal, relDiff(rate, b.get(k)!))
  const la = new Map(before.links.map((l) => [l.key, l.rate]))
  let maxLink = 0
  for (const l of after.links) maxLink = Math.max(maxLink, la.has(l.key) ? relDiff(l.rate, la.get(l.key)!) : Infinity)
  return {
    maxRuns,
    worst,
    sameTerminals: onlyBefore.length === 0 && onlyAfter.length === 0,
    terminalDetail: onlyBefore.length || onlyAfter.length ? `only before: ${onlyBefore.join(', ') || '-'}; only after: ${onlyAfter.join(', ') || '-'}` : '',
    maxTerminal,
    links: [before.links.length, after.links.length],
    maxLink,
  }
}

function reportComparison(c: Compared, what: string) {
  check(c.maxRuns < 1e-9, `${what}: max relative difference in runs ${c.maxRuns.toExponential(2)} (at ${c.worst}) < 1e-9`)
  check(c.sameTerminals, `${what}: same terminals (kind and thing)${c.terminalDetail ? ' ' + c.terminalDetail : ''}`)
  check(c.maxTerminal < 1e-6, `${what}: terminal rates within ${c.maxTerminal.toExponential(2)} relative < 1e-6`)
  check(c.links[0] === c.links[1], `${what}: links ${c.links[0]} before, ${c.links[1]} after (link rates differ by at most ${c.maxLink.toExponential(2)})`)
}

/** Every number in the solution: finite (machines may be NaN for recipes with no fixed time) and not negative. */
export function numbersOk(s: Solution): string[] {
  const bad: string[] = []
  const look = (v: number, what: string, nanOk = false) => {
    if (nanOk && Number.isNaN(v)) return
    if (!Number.isFinite(v)) bad.push(`${what} not finite (${v})`)
    else if (v < 0) bad.push(`${what} negative (${v})`)
  }
  for (const n of s.nodes) {
    look(n.runs, `${n.key} runs`)
    look(n.machines, `${n.key} machines`, n.setup.duration <= 0)
    look(n.power, `${n.key} power`)
    look(n.steam, `${n.key} steam`)
    for (const slot of [...n.inputs, ...n.outputs]) {
      look(slot.rate, `${n.key} slot rate`)
      look(slot.perRun, `${n.key} slot perRun`)
    }
  }
  for (const t of s.terminals) look(t.rate, `terminal ${t.key}`)
  for (const l of s.links) look(l.rate, `link ${l.key}`)
  look(s.power.total, 'power total')
  look(s.power.steam, 'steam total')
  for (const t of s.power.tiers) {
    look(t.power, 'tier power')
    look(t.amps, 'tier amps')
    look(t.machines, 'tier machines')
  }
  for (const m of s.machines) look(m.count, 'machine count')
  return bad
}

/**
 * Per thing: made by recipes + supplied = used by recipes + target + byproduct, and the links
 * carry it all. Returns the largest relative imbalance.
 */
export function balance(s: Solution): number {
  const made = new Map<number, number>()
  const used = new Map<number, number>()
  const bump = (m: Map<number, number>, t: number, v: number) => m.set(t, (m.get(t) ?? 0) + v)
  for (const n of s.nodes) {
    for (const slot of n.inputs) bump(used, slot.thing, slot.rate)
    for (const slot of n.outputs) bump(made, slot.thing, slot.rate)
  }
  for (const t of s.terminals) bump(t.kind === 'source' ? made : used, t.thing, t.rate)
  let worst = 0
  for (const t of new Set([...made.keys(), ...used.keys()])) {
    const a = made.get(t) ?? 0
    const b = used.get(t) ?? 0
    worst = Math.max(worst, Math.abs(a - b) / Math.max(a, b, 1e-6))
  }
  return worst
}

/**
 * How far the runs are from answering every recipe's need, as the original solver defines it:
 * max over recipes that are not stuck of |F(runs) - runs| / max(runs, F, 1e-9), where
 * F = max(0, max over made things of (wanted + sum of other recipes' use minus make) / net).
 */
export function residual(s: Solution, wantedKeys: { thing: string; rate: number }[], data: Dataset): number {
  const wanted = new Map<number, number>()
  for (const t of wantedKeys) {
    const thing = data.thingOf(t.thing)
    if (thing !== undefined && t.rate > 0) wanted.set(thing, (wanted.get(thing) ?? 0) + t.rate)
  }
  const usedBy = new Map<number, Map<number, number>>()
  const madeBy = new Map<number, Map<number, number>>()
  const bump = (m: Map<number, Map<number, number>>, thing: number, node: number, v: number) => {
    if (v <= 0) return
    let inner = m.get(thing)
    if (!inner) m.set(thing, (inner = new Map()))
    inner.set(node, (inner.get(node) ?? 0) + v)
  }
  s.nodes.forEach((n, i) => {
    for (const slot of n.inputs) bump(usedBy, slot.thing, i, slot.perRun)
    for (const slot of n.outputs) bump(madeBy, slot.thing, i, slot.perRun)
  })
  let worst = 0
  s.nodes.forEach((node, n) => {
    if (node.stuck) return
    let required = 0
    for (const t of node.makes) {
      const net = (madeBy.get(t)?.get(n) ?? 0) - (usedBy.get(t)?.get(n) ?? 0)
      if (net <= 1e-9) continue
      let need = wanted.get(t) ?? 0
      for (const [m, v] of usedBy.get(t) ?? []) if (m !== n) need += s.nodes[m].runs * v
      for (const [m, v] of madeBy.get(t) ?? []) if (m !== n) need -= s.nodes[m].runs * v
      required = Math.max(required, need / net)
    }
    required = Math.max(0, required)
    worst = Math.max(worst, relDiff(required, node.runs))
  })
  return worst
}

interface OracleNeed {
  net: number
  want: number
  coefs: Map<number, number>
}

/**
 * Independent check for loops marked stuck: groups the stuck recipes into loops (strongly connected
 * components of "depends on"), then tries every policy of each loop (each recipe off, or following
 * one of its needs), solves it and tests whether it is a real answer: every recipe at
 * max(0, its largest need), all needs taken with the rest of the plan's runs as solve() left them.
 * Returns the number of stuck loops that do have an answer, and how many were too big to try.
 */
export function stuckLoopsWithAnAnswer(s: Solution, targets: { thing: string; rate: number }[], data: Dataset): { loops: number; missed: number; tooBig: number } {
  const wanted = new Map<number, number>()
  for (const t of targets) {
    const thing = data.thingOf(t.thing)
    if (thing !== undefined && t.rate > 0) wanted.set(thing, (wanted.get(thing) ?? 0) + t.rate)
  }
  const flows = (pick: (n: SolvedNode) => { thing: number; perRun: number }[]) => {
    const m = new Map<number, Map<number, number>>()
    s.nodes.forEach((n, i) => {
      for (const slot of pick(n)) {
        if (slot.perRun <= 0) continue
        let inner = m.get(slot.thing)
        if (!inner) m.set(slot.thing, (inner = new Map()))
        inner.set(i, (inner.get(i) ?? 0) + slot.perRun)
      }
    })
    return m
  }
  const usedBy = flows((n) => n.inputs)
  const madeBy = flows((n) => n.outputs)
  const needs: OracleNeed[][] = s.nodes.map((node, n) => {
    const list: OracleNeed[] = []
    for (const t of node.makes) {
      const net = (madeBy.get(t)?.get(n) ?? 0) - (usedBy.get(t)?.get(n) ?? 0)
      if (net <= 1e-9) continue
      const coefs = new Map<number, number>()
      for (const [m, v] of usedBy.get(t) ?? []) if (m !== n) coefs.set(m, (coefs.get(m) ?? 0) + v)
      for (const [m, v] of madeBy.get(t) ?? []) if (m !== n) coefs.set(m, (coefs.get(m) ?? 0) - v)
      list.push({ net, want: wanted.get(t) ?? 0, coefs })
    }
    return list
  })
  // Loops among the stuck recipes (recursive Tarjan: these systems are tiny).
  const stuck = s.nodes.flatMap((n, i) => (n.stuck ? [i] : []))
  const isStuck = new Set(stuck)
  const index = new Map<number, number>()
  const low = new Map<number, number>()
  const stack: number[] = []
  const loops: number[][] = []
  let counter = 0
  const visit = (v: number) => {
    index.set(v, counter)
    low.set(v, counter++)
    stack.push(v)
    for (const need of needs[v]) {
      for (const w of need.coefs.keys()) {
        if (!isStuck.has(w)) continue
        if (!index.has(w)) {
          visit(w)
          low.set(v, Math.min(low.get(v)!, low.get(w)!))
        } else if (stack.includes(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: number[] = []
      let w: number
      do {
        w = stack.pop()!
        comp.push(w)
      } while (w !== v)
      if (comp.length > 1) loops.push(comp)
    }
  }
  for (const v of stuck) if (!index.has(v)) visit(v)

  let missed = 0
  let tooBig = 0
  for (const loop of loops) {
    const radix = loop.map((n) => needs[n].length + 1)
    const total = radix.reduce((a, b) => a * b, 1)
    if (total > 20000) {
      tooBig++
      continue
    }
    const inLoop = new Map(loop.map((n, i) => [n, i]))
    const runs = s.nodes.map((n) => n.runs)
    let found = false
    for (let code = 0; code < total && !found; code++) {
      // Decode the policy: -1 off, else the need followed.
      const choice: number[] = []
      let rest = code
      for (const r of radix) {
        choice.push((rest % r) - 1)
        rest = Math.floor(rest / r)
      }
      const on = loop.flatMap((_, i) => (choice[i] >= 0 ? [i] : []))
      const k = on.length
      const rowOf = new Map(on.map((i, r) => [i, r]))
      const a = on.map(() => new Array<number>(k + 1).fill(0))
      on.forEach((i, r) => {
        const need = needs[loop[i]][choice[i]]
        a[r][r] = need.net
        let rhs = need.want
        for (const [m, coef] of need.coefs) {
          const j = inLoop.get(m)
          if (j === undefined) rhs += coef * runs[m]
          else if (rowOf.has(j)) a[r][rowOf.get(j)!] -= coef
        }
        a[r][k] = rhs
      })
      // Gaussian elimination, skipping singular policies.
      let singular = false
      for (let c = 0; c < k && !singular; c++) {
        let p = c
        for (let r = c + 1; r < k; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r
        if (Math.abs(a[p][c]) < 1e-12) singular = true
        else {
          ;[a[c], a[p]] = [a[p], a[c]]
          for (let r = 0; r < k; r++) {
            if (r === c) continue
            const f = a[r][c] / a[c][c]
            for (let col = c; col <= k; col++) a[r][col] -= f * a[c][col]
          }
        }
      }
      if (singular) continue
      for (const n of loop) runs[n] = 0
      on.forEach((i, r) => (runs[loop[i]] = a[r][k] / a[r][r]))
      // A real answer: every recipe of the loop sits at max(0, its largest need).
      found = loop.every((n) => {
        let best = 0
        for (const need of needs[n]) {
          let v = need.want
          for (const [m, coef] of need.coefs) v += coef * runs[m]
          best = Math.max(best, v / need.net)
        }
        return runs[n] >= -1e-12 && relDiff(best, runs[n]) < 1e-7
      })
    }
    if (found) missed++
  }
  return { loops: loops.length, missed, tooBig }
}

/** Recipes whose runs depend, directly or through others, on a recipe in `start` (and `start` itself). */
function dependents(s: Solution, start: number[]): Set<number> {
  const touches = new Map<number, Set<number>>()
  s.nodes.forEach((n, i) => {
    for (const slot of [...n.inputs, ...n.outputs]) {
      if (slot.perRun <= 0) continue
      let set = touches.get(slot.thing)
      if (!set) touches.set(slot.thing, (set = new Set()))
      set.add(i)
    }
  })
  // n depends on m when m uses or makes something n was chosen to make.
  const dependentsOf: number[][] = s.nodes.map(() => [])
  s.nodes.forEach((n, i) => {
    for (const thing of n.makes) for (const m of touches.get(thing) ?? []) if (m !== i) dependentsOf[m].push(i)
  })
  const hit = new Set(start)
  const queue = [...start]
  while (queue.length) {
    const m = queue.pop()!
    for (const n of dependentsOf[m]) if (!hit.has(n)) {
      hit.add(n)
      queue.push(n)
    }
  }
  return hit
}

/** Things made by stuck recipes that the rest of the plan needs must come from a supply at the full rate. */
function stuckProductsSupplied(s: Solution): string[] {
  const problems: string[] = []
  const stuckThings = new Set<number>()
  for (const n of s.nodes) if (n.stuck) for (const t of n.makes) stuckThings.add(t)
  for (const thing of stuckThings) {
    let need = 0
    let made = 0
    for (const n of s.nodes) {
      for (const slot of n.inputs) if (slot.thing === thing) need += slot.rate
      for (const slot of n.outputs) if (slot.thing === thing) made += slot.rate
    }
    for (const t of s.terminals) if (t.kind === 'target' && t.thing === thing) need += t.rate
    const short = need - made
    const source = s.terminals.find((t) => t.kind === 'source' && t.thing === thing)
    if (short > 1e-9 && (!source || relDiff(source.rate, short) > 1e-6)) problems.push(`thing ${thing}: short ${short}, supply ${source?.rate ?? 'none'}`)
  }
  return problems
}

// ======================================================================================
// Timing
// ======================================================================================

/** Wall-clock ms per call: warm-up, then the median of `batches` timed batches. */
function timeMs(fn: () => unknown, batches = 20): number {
  for (let i = 0; i < 3; i++) fn()
  let t = performance.now()
  fn()
  fn()
  const estimate = (performance.now() - t) / 2
  const calls = Math.max(1, Math.ceil(40 / Math.max(estimate, 0.001)))
  const samples: number[] = []
  for (let b = 0; b < batches; b++) {
    t = performance.now()
    for (let i = 0; i < calls; i++) fn()
    samples.push((performance.now() - t) / calls)
  }
  samples.sort((a, b) => a - b)
  return (samples[9] + samples[10]) / 2
}

// ======================================================================================
// Random systems, run through the real solve() on a synthetic dataset
// ======================================================================================

export function mulberry32(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export type Entry = [thing: number, amount: number, chance: number]
export interface CaseRecipe {
  inputs: Entry[]
  outputs: Entry[]
  makes: number[]
}
export type Expect = 'solvable' | 'stuck' | 'idle' | 'divergent' | 'unknown'
export interface Case {
  kind: string
  expect: Expect
  things: number
  recipes: CaseRecipe[]
  targets: { thing: number; rate: number }[]
  /** Recipe indices of the special loop. */
  ring: number[]
  /** Recipes whose product only the ring uses. */
  feeders: number[]
}

export function syntheticData(c: Case): { data: Dataset; plan: Plan } {
  const ids = Array.from({ length: c.things }, (_, i) => `test:t${i}`)
  const things = {
    v: 1,
    generated: 'test',
    items: { ids, names: ids },
    fluids: { ids: [], names: [] },
    icons: ids.map(() => 0),
    cost: { tier: ids.map(() => 0), depth: ids.map(() => 0) },
    atlas: { size: 32, cols: 1, sheets: 1 },
    tags: { ids: [], members: [] },
    types: [{ id: 'test:machine', name: 'Test machine', icon: -1, kind: 'other', machines: [] }],
    mods: {},
  }
  const raw = c.recipes.map((r, i) => [0, `test:r${i}`, 20, 0, r.inputs, r.outputs])
  const data = new Dataset(things as never, raw as never)
  const plan = emptyPlan('random')
  c.recipes.forEach((r, i) => {
    for (const t of r.makes) plan.makes[`test:t${t}`] = `test:r${i}`
  })
  for (const t of c.targets) plan.targets.push({ thing: `test:t${t.thing}`, rate: t.rate })
  return { data, plan }
}

/**
 * A ring of recipes: recipe i makes thing R[i] and uses R[i+1], so each needs the next. `gain` is
 * how much the ring asks of itself per unit made: below 1 it has an answer, exactly 1 it returns
 * what it uses (singular), above 1 it eats more than it makes. Around it: feeder recipes for the
 * ring's other ingredients, consumers of its products and targets.
 */
export function ringCase(rnd: () => number, kind: string, expect: Expect, gain: number, exact: boolean, demand: boolean, byproducts: boolean): Case {
  let things = 0
  const recipes: CaseRecipe[] = []
  const targets: { thing: number; rate: number }[] = []
  const L = 2 + Math.floor(rnd() * 5)
  const R = Array.from({ length: L }, () => things++)
  // ratio[i] = used of R[i+1] per run of i, over made of R[i+1] per run of i+1; their product is the gain.
  const ratio = Array.from({ length: L }, () => (exact ? 1 : 0.3 + rnd() * 1.2))
  if (!exact) {
    const scale = Math.pow(gain / ratio.reduce((a, b) => a * b, 1), 1 / L)
    for (let i = 0; i < L; i++) ratio[i] *= scale
  }
  const ring: number[] = []
  // Made per run, as solve() works it out (amount times chance). Exact rings use whole amounts at
  // full chance, so used / made is exactly 1 in floating point.
  const made: number[] = []
  for (let i = 0; i < L; i++) {
    const amount = exact ? 1 + Math.floor(rnd() * 8) : 0.5 + rnd() * 8
    const chance = exact || rnd() < 0.6 ? FULL_CHANCE : 3000 + Math.floor(rnd() * 7000)
    made.push(amount * boostedChance(chance, 0, 0))
    recipes.push({ inputs: [], outputs: [[R[i], amount, chance]], makes: [R[i]] })
    ring.push(recipes.length - 1)
  }
  // Inputs now that every ring recipe's made amount per run is known.
  for (let i = 0; i < L; i++) {
    const next = (i + 1) % L
    recipes[ring[i]].inputs.push([R[next], ratio[i] * made[next], FULL_CHANCE])
  }
  // Byproducts inside the ring: some ring recipe also gives off another ring thing.
  if (byproducts) {
    for (let i = 0; i < L; i++) {
      if (rnd() < 0.4 && L > 2) {
        const j = (i + 2 + Math.floor(rnd() * (L - 2))) % L
        if (j !== i) recipes[ring[i]].outputs.push([R[j], (0.05 + rnd() * 0.4) * made[j], FULL_CHANCE])
      }
    }
  }
  // Feeders: ring recipes that also need something made outside the ring from a raw material.
  const feeders: number[] = []
  for (let i = 0; i < L; i++) {
    if (rnd() < 0.5) {
      const raw = things++
      const fed = things++
      recipes.push({ inputs: [[raw, 1 + Math.floor(rnd() * 4), FULL_CHANCE]], outputs: [[fed, 1 + Math.floor(rnd() * 3), FULL_CHANCE]], makes: [fed] })
      feeders.push(recipes.length - 1)
      recipes[ring[i]].inputs.push([fed, 0.5 + rnd() * 3, FULL_CHANCE])
    }
  }
  if (demand) {
    // Consumers: a short chain on top of a ring product, ending in a target.
    let from = R[Math.floor(rnd() * L)]
    const chain = 1 + Math.floor(rnd() * 3)
    for (let k = 0; k < chain; k++) {
      const product = things++
      const inputs: Entry[] = [[from, 0.5 + rnd() * 4, FULL_CHANCE]]
      if (rnd() < 0.5) inputs.push([things++, 1, FULL_CHANCE])
      recipes.push({ inputs, outputs: [[product, 1 + Math.floor(rnd() * 3), FULL_CHANCE]], makes: [product] })
      from = product
    }
    targets.push({ thing: from, rate: 0.01 + rnd() })
    if (rnd() < 0.3) targets.push({ thing: R[Math.floor(rnd() * L)], rate: 0.01 + rnd() })
  } else {
    // Something unrelated to ask for, so the plan is not empty.
    const raw = things++
    const product = things++
    recipes.push({ inputs: [[raw, 2, FULL_CHANCE]], outputs: [[product, 1, FULL_CHANCE]], makes: [product] })
    targets.push({ thing: product, rate: 0.5 })
  }
  // Shuffle recipe order so loops do not always come first.
  const order = recipes.map((_, i) => i).sort(() => rnd() - 0.5)
  const position = new Map(order.map((old, now) => [old, now]))
  return {
    kind,
    expect,
    things,
    recipes: order.map((old) => recipes[old]),
    targets,
    ring: ring.map((i) => position.get(i)!),
    feeders: feeders.map((i) => position.get(i)!),
  }
}

/** Free-form systems as in engine-verify.ts: random uses, byproducts, chances; each thing made by at most one recipe. */
export function mixedCase(rnd: () => number): Case {
  const N = 2 + Math.floor(rnd() * 12)
  const T = 2 + Math.floor(rnd() * 8)
  const recipes: CaseRecipe[] = []
  const taken = new Set<number>()
  for (let n = 0; n < N; n++) {
    const makes: number[] = []
    const count = 1 + Math.floor(rnd() * 2)
    for (let i = 0; i < count; i++) {
      const t = Math.floor(rnd() * T)
      if (!taken.has(t)) {
        taken.add(t)
        makes.push(t)
      }
    }
    const inputs: Entry[] = []
    const usedHere = new Map<number, number>()
    for (let t = 0; t < T; t++) {
      if (rnd() < 0.3) {
        const u = 0.2 + rnd() * 2
        usedHere.set(t, u)
        inputs.push([t, u, FULL_CHANCE])
      }
    }
    const outputs: Entry[] = []
    for (const t of makes) outputs.push([t, (usedHere.get(t) ?? 0) + 0.02 + rnd() * 2, FULL_CHANCE])
    if (rnd() < 0.3) outputs.push([Math.floor(rnd() * T), 0.1 + rnd(), rnd() < 0.5 ? FULL_CHANCE : 2000 + Math.floor(rnd() * 8000)])
    // A recipe made for nothing is not in a plan.
    if (makes.length) recipes.push({ inputs, outputs, makes })
  }
  const targets: { thing: number; rate: number }[] = []
  for (let t = 0; t < T; t++) if (rnd() < 0.4) targets.push({ thing: t, rate: 0.1 + rnd() })
  return { kind: 'mixed', expect: 'unknown', things: T, recipes, targets, ring: [], feeders: [] }
}

export function randomKinds(rnd: () => number): { name: string; make: () => Case; count: number; refPasses: number }[] {
  return [
    { name: 'ring, gain < 1, no byproducts', make: () => ringCase(rnd, 'ring', 'solvable', 0.05 + rnd() * 0.9, false, true, false), count: 600, refPasses: 200000 },
    { name: 'ring, gain < 1, byproducts in the ring', make: () => ringCase(rnd, 'ring+by', 'solvable', 0.05 + rnd() * 0.9, false, true, true), count: 600, refPasses: 200000 },
    { name: 'ring, gain exactly 1, demand', make: () => ringCase(rnd, 'singular', 'stuck', 1, true, true, false), count: 300, refPasses: 5000 },
    { name: 'ring, gain exactly 1, no demand', make: () => ringCase(rnd, 'idle', 'idle', 1, true, false, false), count: 300, refPasses: 5000 },
    { name: 'ring, gain > 1, demand', make: () => ringCase(rnd, 'divergent', 'divergent', 1.2 + rnd() * 2, false, true, false), count: 300, refPasses: 5000 },
    { name: 'mixed (random uses and byproducts)', make: () => mixedCase(rnd), count: 1500, refPasses: 200000 },
  ]
}

function randomTests() {
  console.log('\n=== 3. Random systems through solve() on a synthetic dataset ===')
  const stress = process.argv.includes('--stress')
  const kinds = randomKinds(mulberry32(stress ? 777 : 20261214))
  if (stress) {
    for (const k of kinds) {
      k.count *= 10
      k.refPasses = Math.min(k.refPasses, 20000)
    }
  }

  // The oracle below must not be vacuous: on rings that do have an answer, marked stuck by hand, it has to find it.
  {
    const own = mulberry32(99)
    let found = 0
    const trials = 200
    for (let i = 0; i < trials; i++) {
      const c = ringCase(own, 'ring+by', 'solvable', 0.05 + own() * 0.9, false, true, own() < 0.5)
      const { data, plan } = syntheticData(c)
      const s = solve(data, plan)
      for (const r of c.ring) {
        const node = s.nodes.find((n) => n.key === `r:test:r${r}`)!
        node.stuck = true
        node.runs = 0
      }
      if (stuckLoopsWithAnAnswer(s, plan.targets, data).missed === 1) found++
    }
    check(found === trials, `oracle self-test: finds the answer of ${found}/${trials} solvable rings marked stuck by hand`)
  }
  for (const kind of kinds) {
    const tally = { cases: 0, refSettled: 0, refUnsettled: 0, compared: 0, newStuck: 0, newUnstable: 0, expectationMet: 0, expectationFailed: 0, numberProblems: 0, imbalance: 0, solvedWhereRefDidNot: 0, badResidual: 0, settledButStuck: 0, stuckLoops: 0, stuckLoopsWithAnswer: 0, stuckLoopsTooBig: 0 }
    let maxResidual = 0
    let maxRuns = 0
    let maxTerm = 0
    let linkMismatch = 0
    let termMismatch = 0
    const examples: string[] = []
    for (let i = 0; i < kind.count; i++) {
      const c = kind.make()
      const { data, plan } = syntheticData(c)
      const after = solve(data, plan)
      const ref = solveHead(data, plan, kind.refPasses, 1e-14)
      tally.cases++
      if (ref.settled) tally.refSettled++
      else tally.refUnsettled++
      const stuckCount = after.nodes.filter((n) => n.stuck).length
      if (stuckCount) tally.newStuck++
      if (after.unstable) tally.newUnstable++
      const bad = numbersOk(after)
      if (bad.length) {
        tally.numberProblems++
        if (examples.length < 3) examples.push(`${c.kind} #${i}: ${bad[0]}`)
      }
      if (balance(after) > 1e-6) tally.imbalance++
      const res = residual(after, plan.targets, data)
      maxResidual = Math.max(maxResidual, res)
      if (res > 1e-9) {
        tally.badResidual++
        if (examples.length < 3) examples.push(`${c.kind} #${i}: fixed-point residual ${res.toExponential(2)}`)
      }

      // Settled reference: the new answer must be the same fixed point.
      if (ref.settled && !ref.unstable) {
        tally.compared++
        const cmp = compare(ref, after)
        maxRuns = Math.max(maxRuns, cmp.maxRuns)
        maxTerm = Math.max(maxTerm, cmp.maxTerminal)
        if (!cmp.sameTerminals) termMismatch++
        if (cmp.links[0] !== cmp.links[1]) linkMismatch++
        if (stuckCount) {
          tally.settledButStuck++
          if (examples.length < 3) examples.push(`${c.kind} #${i}: stuck although the reference settled`)
        }
      }
      if (!ref.settled && !after.unstable) tally.solvedWhereRefDidNot++
      if (stuckCount) {
        const oracle = stuckLoopsWithAnAnswer(after, plan.targets, data)
        tally.stuckLoops += oracle.loops
        tally.stuckLoopsWithAnswer += oracle.missed
        tally.stuckLoopsTooBig += oracle.tooBig
        if (oracle.missed && examples.length < 3) examples.push(`${c.kind} #${i}: a stuck loop has an answer`)
      }

      let met = true
      const ringNodes = c.ring.map((r) => after.nodes.find((n) => n.key === `r:test:r${r}`)!)
      const feederNodes = c.feeders.map((r) => after.nodes.find((n) => n.key === `r:test:r${r}`)!)
      // A ring with gain below 1 always has an answer (F maps [0, answer without byproducts] into itself).
      if (c.expect === 'solvable') met = stuckCount === 0 && !after.unstable
      if (c.expect === 'stuck' || c.expect === 'divergent') {
        met = after.unstable && ringNodes.every((n) => n.stuck && n.runs === 0) && feederNodes.every((n) => n.runs === 0) && stuckProductsSupplied(after).length === 0
      }
      if (c.expect === 'idle') met = !after.unstable && stuckCount === 0 && ringNodes.every((n) => n.runs === 0) && feederNodes.every((n) => n.runs === 0)
      if (c.expect !== 'unknown') {
        if (met) tally.expectationMet++
        else {
          tally.expectationFailed++
          if (examples.length < 3) examples.push(`${c.kind} #${i}: expectation '${c.expect}' not met (ref settled ${ref.settled}, unstable ${after.unstable}, stuck ${stuckCount})`)
        }
      }
    }
    console.log(`\n${kind.name}: ${JSON.stringify(tally)}`)
    if (tally.compared) {
      console.log(`  against the settled reference (${tally.compared} cases): max rel diff runs ${maxRuns.toExponential(2)}, terminal rates ${maxTerm.toExponential(2)}, terminal set mismatches ${termMismatch}, link count mismatches ${linkMismatch}`)
      check(maxRuns < 1e-9 && termMismatch === 0 && linkMismatch === 0 && maxTerm < 1e-6, `${kind.name}: same answer as the reference run to convergence`)
    }
    if (kind.make !== undefined && tally.cases - tally.expectationMet - tally.expectationFailed === 0) check(tally.expectationFailed === 0, `${kind.name}: expectation met in ${tally.expectationMet}/${tally.cases}`)
    if (tally.stuckLoops) check(tally.stuckLoopsWithAnswer === 0, `${kind.name}: no loop marked stuck has an answer (tried every policy of ${tally.stuckLoops - tally.stuckLoopsTooBig} loops, ${tally.stuckLoopsTooBig} too big to try)`)
    check(tally.settledButStuck === 0, `${kind.name}: nothing stuck where the reference settled (${tally.settledButStuck})`)
    check(tally.badResidual === 0, `${kind.name}: every answer given is a real fixed point (largest residual ${maxResidual.toExponential(2)}), including ${tally.solvedWhereRefDidNot} where the reference never settled`)
    check(tally.numberProblems === 0, `${kind.name}: all numbers finite and not negative`)
    check(tally.imbalance === 0, `${kind.name}: every thing balances (made + supplied = used + target + byproduct)`)
    for (const e of examples) console.log('    e.g. ' + e)
  }
}

// ======================================================================================
// Main
// ======================================================================================

function main() {
  const timing = !process.argv.includes('--no-timing')
  const t0 = performance.now()
  const data = new Dataset(JSON.parse(fs.readFileSync('public/data/things.json', 'utf8')), JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes)
  console.log(`dataset: ${data.recipeCount} recipes, loaded in ${(performance.now() - t0).toFixed(0)} ms`)
  const plans = TEST_PLANS.map(([item, depth]) => ({ item, plan: buildPlan(data, item, depth) }))

  console.log('\n=== 1. Plans without an unsolvable loop: original vs new ===')
  for (const { item, plan } of plans) {
    // Cut: drop the make entry of one stuck recipe at a time until the original settles.
    let current = plan
    const removed: string[] = []
    for (let round = 0; round < 80; round++) {
      const before = solveHead(data, current)
      if (before.settled) break
      const stuck = solve(data, current).nodes.find((n) => n.stuck)
      if (!stuck) {
        removed.push('(original does not settle but nothing is stuck: cannot cut)')
        break
      }
      const key = data.key(stuck.makes[0])
      removed.push(key)
      const makes = { ...current.makes }
      delete makes[key]
      current = { ...current, makes }
    }
    const before = solveHead(data, current)
    const after = solve(data, current)
    console.log(`\n${item}: ${after.nodes.length} machines${removed.length ? ` after removing ${removed.length} make entries: ${removed.join(', ')}` : ', nothing to cut'}`)
    console.log(`  original: settled ${before.settled} in ${before.passes} passes, unstable ${before.unstable}; new: unstable ${after.unstable}, stuck ${after.nodes.filter((n) => n.stuck).length}`)
    check(before.settled, 'original settles')
    check(!after.unstable && after.nodes.every((n) => !n.stuck), 'new: not unstable, nothing stuck')
    reportComparison(compare(before, after), 'original vs new')
    const res = residual(after, current.targets, data)
    check(res < 1e-9, `new runs answer every recipe's need (fixed-point residual ${res.toExponential(2)})`)
  }

  console.log('\n=== 2. Uncut plans with unsolvable loops ===')
  for (const { item, plan } of plans.slice(1)) {
    const before = solveHead(data, plan)
    const after = solve(data, plan)
    const stuck = after.nodes.flatMap((n, i) => (n.stuck ? [i] : []))
    console.log(`\n${item}: ${after.nodes.length} machines, original settled ${before.settled} (${before.passes} passes)`)
    console.log(`  stuck recipes (${stuck.length}): ${stuck.map((i) => after.nodes[i].makes.map((t) => data.key(t)).join('+')).join(', ')}`)
    check(after.unstable, 'unstable is true')
    check(stuck.length > 0, 'at least one node is stuck')
    check(stuck.every((i) => after.nodes[i].runs === 0), 'every stuck node has runs 0')
    const bad = numbersOk(after)
    check(bad.length === 0, `every number finite (machines NaN only for recipes without a fixed time) and nothing negative${bad.length ? ': ' + bad.slice(0, 3).join('; ') : ''}`)
    const short = stuckProductsSupplied(after)
    check(short.length === 0, `what stuck recipes would make comes from supplies at the full rate${short.length ? ': ' + short.slice(0, 3).join('; ') : ''}`)
    check(balance(after) < 1e-6, `every thing balances (largest imbalance ${balance(after).toExponential(2)})`)
    const affected = dependents(after, stuck)
    const skip = new Set([...affected].map((i) => after.nodes[i].key))
    const zeroed = [...affected].filter((i) => !after.nodes[i].stuck && after.nodes[i].runs === 0 && before.nodes[i].runs > 0).length
    console.log(`  recipes whose runs depend on a stuck loop: ${affected.size - stuck.length} outside the loops (${zeroed} of them now 0, all their runs came from the loop)`)
    const cmp = compare(before, after, skip)
    check(cmp.maxRuns < 1e-9, `recipes not depending on a stuck loop: runs as before (max rel diff ${cmp.maxRuns.toExponential(2)})`)
    const res = residual(after, plan.targets, data)
    check(res < 1e-9, `recipes that are not stuck answer their need, with stuck ones at 0 (fixed-point residual ${res.toExponential(2)})`)
  }

  randomTests()

  if (timing) {
    console.log('\n=== 4. Timing: one full solve(), wall clock, median of 20 batches after warm-up ===')
    console.log('plan                                  | machines | ms before | ms after | speed-up')
    for (const { item, plan } of plans) {
      const machines = solve(data, plan).nodes.length
      const before = timeMs(() => solveHead(data, plan))
      const after = timeMs(() => solve(data, plan))
      console.log(`${item.padEnd(38)}| ${String(machines).padStart(8)} | ${before.toFixed(3).padStart(9)} | ${after.toFixed(3).padStart(8)} | ${(before / after).toFixed(1).padStart(7)}x`)
    }
  }

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
  process.exitCode = failures === 0 ? 0 : 1
}

if (process.argv[1]?.endsWith('check-solver.ts')) main()
