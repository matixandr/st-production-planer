import { Dataset, FULL_CHANCE, type Recipe, type Stack } from '@/lib/data/dataset'
import { TICKS_PER_SECOND, TIERS, boostedChance } from '@/lib/gt'
import { resolveMachine, type MachineSetup } from './machine'
import type { Plan } from './plan'

const EPSILON = 1e-9
/** Runs per second beyond this are not a real answer: a loop that runs away, or an absurd target. */
const RUNS_LIMIT = 1e15
/** Largest loop, in policies, that is solved by trying every policy when policy iteration fails. */
const MAX_POLICIES = 1024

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
  /**
   * The recipe has no finite number of runs, so it is shown at 0: it is part of a loop that feeds
   * on itself and never builds up a surplus, or it uses up at least as much of everything it was
   * chosen to make as it makes. Its products then come from supplies.
   */
  stuck: boolean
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
  /**
   * Part of the plan has no finite answer: a loop that never builds a surplus (its recipes are
   * marked stuck and run 0 times), or a recipe that needs more of its product than it makes.
   */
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

/**
 * Works out a plan: how often every recipe runs, what that costs in machines and power, and how
 * every item and fluid gets from the recipes that make it to the ones that use it. Whatever the
 * recipes cannot cover becomes a supply, whatever is left over a byproduct.
 */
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
    return { key: `r:${id}`, recipe, setup, runs: 0, inputs, outputs, machines: 0, power: 0, steam: 0, makes: makesOf[slot], stuck: false }
  })

  // Per thing: who uses it and who makes it, per run. Nodes are added in order, so a node that
  // already has an entry for the thing finds it at the end of the list.
  const uses = new Map<number, Flow[]>()
  const gives = new Map<number, Flow[]>()
  const add = (map: Map<number, Flow[]>, thing: number, node: number, amount: number) => {
    if (amount <= 0) return
    let list = map.get(thing)
    if (!list) map.set(thing, (list = []))
    const last = list[list.length - 1]
    if (last?.node === node) last.amount += amount
    else list.push({ node, amount })
  }
  nodes.forEach((node, n) => {
    for (const slot of node.inputs) add(uses, slot.thing, n, slot.perRun)
    for (const slot of node.outputs) add(gives, slot.thing, n, slot.perRun)
  })

  const wanted = new Map<number, number>()
  for (const target of plan.targets) {
    const thing = data.thingOf(target.thing)
    if (thing !== undefined && target.rate > 0) wanted.set(thing, (wanted.get(thing) ?? 0) + target.rate)
  }

  // Runs per second for every recipe. Each recipe runs often enough to cover what the rest of the
  // plan needs of the things it was chosen to make.
  const { runs, stuck, unstable } = solveRuns(makesOf, uses, gives, wanted)

  const tierPower = new Map<number, TierPower>()
  const machineCount = new Map<number, number>()
  let totalPower = 0
  let totalSteam = 0
  nodes.forEach((node, n) => {
    node.runs = runs[n]
    node.stuck = stuck[n] === 1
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

/**
 * One thing a recipe was chosen to make, and what that asks of the recipe:
 * runs = (want + sum of coefs[i] * runs of nodes[i]) / net.
 */
interface Need {
  /** Made minus used up of the thing by one run of the recipe itself. Always positive. */
  net: number
  /** Asked for by the plan's targets, per second. */
  want: number
  /** Other recipes that use or make the thing. */
  nodes: number[]
  /** For each of them: amount used minus amount made by one of its runs. */
  coefs: number[]
}

/**
 * Runs per second of every recipe: each one runs often enough to cover what the rest of the plan
 * needs of the most demanding thing it was chosen to make, and never less than zero.
 *
 * A recipe's runs depend on the runs of the other recipes that use or make its things. Grouped
 * into strongly connected components of that "depends on" graph, almost every recipe stands
 * alone and is worked out once, after everything it depends on. The rest form loops, such as
 * hydrogen and oxygen each made from something that gives off the other. A loop is solved as a
 * whole (see solveLoop).
 *
 * A loop can have no finite answer: "unpack a dust into four small dusts" and "pack four small
 * dusts into a dust" return exactly what they use, so as soon as anything outside asks for either
 * dust, any number of runs falls short. Such a loop runs 0 times and is marked stuck. Recipes that
 * use its products then get them from a supply, and recipes that make its ingredients see no
 * demand from it.
 */
function solveRuns(makes: number[][], uses: Map<number, Flow[]>, gives: Map<number, Flow[]>, wanted: Map<number, number>) {
  const count = makes.length
  const runs = new Float64Array(count)
  const stuck = new Uint8Array(count)
  let unstable = false

  // Everything a recipe's runs depend on, gathered once so nothing is searched while solving.
  const needs: Need[][] = makes.map((things, n) => {
    const list: Need[] = []
    for (const thing of things) {
      let made = 0
      let used = 0
      const coefs = new Map<number, number>()
      for (const f of uses.get(thing) ?? []) {
        if (f.node === n) used = f.amount
        else coefs.set(f.node, (coefs.get(f.node) ?? 0) + f.amount)
      }
      for (const f of gives.get(thing) ?? []) {
        if (f.node === n) made = f.amount
        else coefs.set(f.node, (coefs.get(f.node) ?? 0) - f.amount)
      }
      const net = made - used
      // The recipe eats at least as much of the thing as it makes: no number of runs helps.
      if (net <= EPSILON) {
        unstable = true
        continue
      }
      const need: Need = { net, want: wanted.get(thing) ?? 0, nodes: [], coefs: [] }
      // A recipe that gives back exactly what it takes (a catalyst listed both ways) does not matter.
      for (const [m, coef] of coefs) {
        if (coef === 0) continue
        need.nodes.push(m)
        need.coefs.push(coef)
      }
      list.push(need)
    }
    // Chosen only for things it eats as fast as it makes them: it runs 0 times, stuck on itself.
    if (list.length === 0) stuck[n] = 1
    return list
  })

  const valueOf = (need: Need): number => {
    let total = need.want
    for (let i = 0; i < need.nodes.length; i++) total += need.coefs[i] * runs[need.nodes[i]]
    return total / need.net
  }

  const groups = components(needs.map((list) => [...new Set(list.flatMap((need) => need.nodes))]))
  const group = new Int32Array(count)
  const place = new Int32Array(count)
  groups.forEach((members, g) =>
    members.forEach((n, i) => {
      group[n] = g
      place[n] = i
    }),
  )

  /**
   * Solves one loop by policy iteration. The policy says, for each recipe of the loop, which of
   * its needs decides its runs, or that it does not run at all. With the policy fixed the loop is a
   * linear system, solved exactly. Then every recipe moves to whichever choice now asks the most of
   * it (not running, when every need comes out negative), and this repeats until no recipe moves.
   * The runs then answer every recipe's need, so whatever start leads there, the answer is real.
   *
   * The first start is "nothing runs". Moving only to strictly larger values, the runs then grow
   * step by step towards the smallest answer, the one repeated substitution from zero reaches, and
   * a loop that returns exactly what it uses stays at zero while nothing asks it for anything. That
   * holds while no recipe of the loop gives off what another one was chosen to make. With such
   * byproducts runs can also fall: a recipe whose byproduct is what keeps the loop in check is only
   * switched on after the others, which may already have run away. So the second start is
   * "everything runs". Byproducts can still make both go round in circles, so a small loop then has
   * every policy tried; the answer, if there is one, is among them.
   *
   * A singular system, absurd runs, a policy seen before or too many steps end an attempt. When
   * all fail the loop has no answer to show; its runs are left for the caller to clear.
   */
  const solveLoop = (members: number[]): boolean => {
    const size = members.length
    const self = group[members[0]]
    // Each step usually switches on at least one more recipe, so the loop size plus slack is enough.
    const maxSteps = 3 * size + 20

    // Runs of the loop for a fixed policy: one row per running recipe,
    //   runs - sum over the loop of (coef / net) * runs = (want + rest) / net,
    // where "rest" comes from recipes outside the loop, already worked out. Recipes that do not run
    // are 0 and are left out.
    const solvePolicy = (choice: Int32Array): boolean => {
      const row = new Int32Array(size).fill(-1)
      const running: number[] = []
      for (let i = 0; i < size; i++) if (choice[i] >= 0) row[i] = running.push(i) - 1
      const rows = running.map(() => new Float64Array(running.length + 1))
      running.forEach((i, r) => {
        const need = needs[members[i]][choice[i]]
        const cells = rows[r]
        cells[r] = 1
        let rest = need.want
        for (let t = 0; t < need.nodes.length; t++) {
          const m = need.nodes[t]
          if (group[m] !== self) rest += need.coefs[t] * runs[m]
          else if (row[place[m]] >= 0) cells[row[place[m]]] -= need.coefs[t] / need.net
        }
        cells[running.length] = rest / need.net
      })
      const values = solveLinear(rows)
      if (!values) return false
      for (const value of values) if (!(Math.abs(value) <= RUNS_LIMIT)) return false
      members.forEach((n, i) => (runs[n] = row[i] < 0 ? 0 : values[row[i]]))
      return true
    }

    // Moves every recipe to its best choice at the current runs. Returns whether any moved.
    const improve = (choice: Int32Array): boolean => {
      let changed = false
      for (let i = 0; i < size; i++) {
        const list = needs[members[i]]
        let best = choice[i]
        let bestValue = best < 0 ? 0 : valueOf(list[best])
        if (bestValue < 0) {
          best = -1
          bestValue = 0
        }
        for (let o = 0; o < list.length; o++) {
          const value = valueOf(list[o])
          if (value > bestValue + 1e-12 * Math.max(1, bestValue)) {
            best = o
            bestValue = value
          }
        }
        if (best !== choice[i]) {
          choice[i] = best
          changed = true
        }
      }
      return changed
    }

    const attempt = (choice: Int32Array): boolean => {
      const tried = new Set<string>()
      for (let step = 0; step < maxSteps; step++) {
        const key = choice.join()
        if (tried.has(key)) return false
        tried.add(key)
        if (!solvePolicy(choice)) return false
        if (!improve(choice)) return true
      }
      return false
    }

    if (attempt(new Int32Array(size).fill(-1))) return true
    // Everything runs, each recipe following its need that asks the most with the loop at zero.
    for (const n of members) runs[n] = 0
    const everything = new Int32Array(size).fill(-1)
    members.forEach((n, i) => {
      let best = -Infinity
      needs[n].forEach((need, o) => {
        const value = valueOf(need)
        if (value > best) {
          best = value
          everything[i] = o
        }
      })
    })
    if (attempt(everything)) return true

    let policies = 1
    for (const n of members) policies *= needs[n].length + 1
    if (policies > MAX_POLICIES) return false
    const choice = new Int32Array(size)
    for (let code = 0; code < policies; code++) {
      let rest = code
      members.forEach((n, i) => {
        const options = needs[n].length + 1
        choice[i] = (rest % options) - 1
        rest = Math.floor(rest / options)
      })
      if (solvePolicy(choice) && !improve(choice)) return true
    }
    return false
  }

  // Components come out after everything they depend on, so each is solved exactly once.
  for (const members of groups) {
    if (members.length === 1) {
      const n = members[0]
      let required = 0
      for (const need of needs[n]) required = Math.max(required, valueOf(need))
      runs[n] = required > 0 ? required : 0
      // Only an absurd target gets this far. Runs like that mean nothing: show none, flag the plan.
      if (runs[n] > RUNS_LIMIT) {
        runs[n] = 0
        unstable = true
      }
    } else if (solveLoop(members)) {
      // Policy iteration settles within rounding; a running recipe can end a hair below zero.
      for (const n of members) if (!(runs[n] > 0)) runs[n] = 0
    } else {
      unstable = true
      for (const n of members) {
        runs[n] = 0
        stuck[n] = 1
      }
    }
  }
  return { runs, stuck, unstable }
}

/**
 * Strongly connected components of a graph given as lists of edges per node (Tarjan's algorithm).
 * Each component comes after every component it has an edge into. Iterative, so a long chain of
 * recipes cannot overflow the call stack.
 */
function components(edges: number[][]): number[][] {
  const count = edges.length
  const index = new Int32Array(count).fill(-1)
  const low = new Int32Array(count)
  const nextEdge = new Int32Array(count)
  const onStack = new Uint8Array(count)
  const stack: number[] = []
  const path: number[] = []
  const out: number[][] = []
  let counter = 0
  const open = (v: number) => {
    index[v] = low[v] = counter++
    stack.push(v)
    onStack[v] = 1
    path.push(v)
  }
  for (let root = 0; root < count; root++) {
    if (index[root] >= 0) continue
    open(root)
    while (path.length > 0) {
      const v = path[path.length - 1]
      if (nextEdge[v] < edges[v].length) {
        const w = edges[v][nextEdge[v]++]
        if (index[w] < 0) open(w)
        else if (onStack[w]) low[v] = Math.min(low[v], index[w])
        continue
      }
      path.pop()
      if (path.length > 0) {
        const parent = path[path.length - 1]
        low[parent] = Math.min(low[parent], low[v])
      }
      if (low[v] === index[v]) {
        const members: number[] = []
        let w: number
        do {
          w = stack.pop()!
          onStack[w] = 0
          members.push(w)
        } while (w !== v)
        out.push(members)
      }
    }
  }
  return out
}

/**
 * Solves a small dense linear system by Gaussian elimination with partial pivoting. Each row holds
 * its coefficients followed by the right-hand side; the rows are changed. Returns null when the
 * system is singular, which for a loop means it returns exactly what it uses.
 */
function solveLinear(rows: Float64Array[]): Float64Array | null {
  const size = rows.length
  for (let c = 0; c < size; c++) {
    let p = c
    for (let r = c + 1; r < size; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[p][c])) p = r
    if (!(Math.abs(rows[p][c]) > EPSILON)) return null
    ;[rows[c], rows[p]] = [rows[p], rows[c]]
    const pivot = rows[c]
    for (let r = c + 1; r < size; r++) {
      const f = rows[r][c] / pivot[c]
      if (f === 0) continue
      for (let col = c; col <= size; col++) rows[r][col] -= f * pivot[col]
    }
  }
  const x = new Float64Array(size)
  for (let r = size - 1; r >= 0; r--) {
    let s = rows[r][size]
    for (let col = r + 1; col < size; col++) s -= rows[r][col] * x[col]
    x[r] = s / rows[r][r]
  }
  return x
}
