import { Dataset, FULL_CHANCE, type Recipe, type Stack } from '@/lib/data/dataset'
import { TICKS_PER_SECOND, TIERS, boostedChance } from '@/lib/gt'
import { resolveMachine, type MachineSetup } from './machine'
import type { Plan } from './plan'

const EPSILON = 1e-9

export interface SolvedSlot {
  stack: Stack
  /** Concrete item or fluid used for this slot. */
  thing: number
  /** Average amount used or made by one run. */
  perRun: number
  /** Per second, across all machines. */
  rate: number
  /** Input that is needed but not used up (tool, catalyst, mould). */
  kept: boolean
  /** Chance shown on the slot, 0..1, or 1 when certain. */
  chance: number
}

export interface SolvedNode {
  key: string
  recipe: Recipe
  setup: MachineSetup
  /** Recipe runs per second. */
  runs: number
  inputs: SolvedSlot[]
  outputs: SolvedSlot[]
  /** Machines needed, as an exact fraction. NaN when the recipe has no fixed time. */
  machines: number
  /** Average EU/t drawn by all machines of this node. */
  power: number
  /** Average steam mB/t. */
  steam: number
  /** Things this node was added to make. */
  makes: number[]
}

export type TerminalKind = 'source' | 'target' | 'byproduct'

export interface Terminal {
  key: string
  kind: TerminalKind
  thing: number
  rate: number
}

export interface Link {
  key: string
  from: string
  to: string
  thing: number
  rate: number
}

export interface TierPower {
  tier: number
  power: number
  machines: number
  /** Amps at the tier's voltage if every machine runs at once. */
  amps: number
}

export interface Solution {
  nodes: SolvedNode[]
  terminals: Terminal[]
  links: Link[]
  power: { total: number; steam: number; tiers: TierPower[] }
  /** Machine block -> how many to build. */
  machines: { thing: number; count: number }[]
  /** Loops in the plan that never settle (a recipe that needs more than it makes). */
  unstable: boolean
}

/** Which concrete thing an ingredient slot uses: the user's pick, something the plan already makes, or the pack's default. */
export function resolveRef(data: Dataset, plan: Plan, ref: number): number {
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

export function solve(data: Dataset, plan: Plan): Solution {
  // Recipes in the plan, deduplicated, each with the things it was chosen to make.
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

  const nodes: SolvedNode[] = recipeIds.map((id, slot) => {
    const recipe = data.recipeById(id)!
    const setup = resolveMachine(data, recipe, plan.nodes[id])
    const inputs: SolvedSlot[] = recipe.inputs.map((stack) => {
      const kept = stack.chance === 0
      return {
        stack,
        thing: resolveRef(data, plan, stack.ref),
        perRun: kept ? 0 : (stack.amount * stack.chance) / FULL_CHANCE,
        rate: 0,
        kept,
        chance: stack.chance / FULL_CHANCE,
      }
    })
    const outputs: SolvedSlot[] = recipe.outputs.map((stack) => {
      const chance = boostedChance(stack.chance, stack.boost, setup.overclocks)
      return { stack, thing: stack.ref, perRun: stack.amount * chance, rate: 0, kept: false, chance }
    })
    return { key: `r:${id}`, recipe, setup, runs: 0, inputs, outputs, machines: 0, power: 0, steam: 0, makes: makesOf[slot] }
  })

  // Per thing: who uses it and who makes it, per run.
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

  // Runs per second for every recipe, by repeated substitution. Each recipe runs often enough
  // to cover what the rest of the plan needs of the things it was chosen to make.
  const runs = new Float64Array(nodes.length)
  let unstable = false
  let settled = nodes.length === 0
  for (let pass = 0; pass < 4000 && !settled; pass++) {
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
    if (change < 1e-10) settled = true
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

  // Route every thing from whoever has it to whoever needs it.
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
  }
}
