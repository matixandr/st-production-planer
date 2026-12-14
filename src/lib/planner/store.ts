'use client'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Dataset, Recipe } from '@/lib/data/dataset'
import { TICKS_PER_SECOND } from '@/lib/gt'
import { closesLoop, expandStep } from './expand'
import { resolveMachine } from './machine'
import { emptyPlan, type NodeConfig, type Plan, type Position, type RateUnit } from './plan'
import { defaultCandidates } from './rank'
import { resolveRef } from './solve'

interface PlannerState {
  plan: Plan
  unit: RateUnit
  /** Graph node key of the node shown in the inspector. */
  selected: string | null
  /** Draw a node for every raw input, or keep the graph to machines only. */
  showSupply: boolean

  setUnit: (unit: RateUnit) => void
  setShowSupply: (show: boolean) => void
  select: (key: string | null) => void
  rename: (name: string) => void
  reset: () => void

  addTarget: (data: Dataset, thing: number) => void
  setTargetRate: (thing: string, rate: number) => void
  removeTarget: (data: Dataset, thing: string) => void

  /** Make `thing` with `recipe` (replacing whatever made it before). */
  setRecipe: (data: Dataset, thing: number, recipe: Recipe) => void
  /** Stop making `thing`; it becomes a raw input again. */
  clearRecipe: (data: Dataset, thing: number) => void
  removeNode: (data: Dataset, recipeId: string) => void
  /** Give every raw input its best recipe that does not close a loop, one level deep. Returns how many were given one. */
  expandInputs: (data: Dataset) => number
  configure: (recipeId: string, patch: Partial<NodeConfig>) => void
  /** Use `thing` wherever the plan needs "any of" the given tag. */
  choose: (data: Dataset, tagId: string, thing: string) => void
  /** Replace the whole plan (import, shared link). */
  load: (plan: Plan) => void

  move: (key: string, position: Position) => void
  tidy: () => void
}

/**
 * Drop recipes nothing asks for any more, and their settings. A thing stays made while it is a target
 * or an input of a recipe that stays; a recipe stays while it still makes something. Dropping a recipe
 * can leave its own inputs unasked for, and so on down the chain. Recipes that only feed each other in
 * a ring keep each other. Exported for scripts/dev/perf/fixB-check.ts.
 */
export function prune(data: Dataset, plan: Plan): Plan {
  const makes = { ...plan.makes }
  // How many targets and recipe inputs ask for each thing, and the things each recipe asks for.
  // An "any of" ingredient keeps resolving to the same member while its recipe stays: that member is
  // made and asked for, so it stays too. Resolving once up front is therefore enough.
  const askedFor = new Map<string, number>()
  const ask = (key: string) => askedFor.set(key, (askedFor.get(key) ?? 0) + 1)
  for (const target of plan.targets) ask(target.thing)
  const inputsOf = new Map<string, string[]>()
  for (const recipeId of new Set(Object.values(makes))) {
    const recipe = data.recipeById(recipeId)
    if (!recipe) continue
    const keys = recipe.inputs.map((input) => data.key(resolveRef(data, plan, input.ref)))
    inputsOf.set(recipeId, keys)
    for (const key of keys) ask(key)
  }
  // How many things each recipe is still chosen to make.
  const making = new Map<string, number>()
  for (const recipeId of Object.values(makes)) making.set(recipeId, (making.get(recipeId) ?? 0) + 1)

  const unasked = Object.keys(makes).filter((key) => !askedFor.get(key))
  for (let key = unasked.pop(); key !== undefined; key = unasked.pop()) {
    const recipeId = makes[key]
    delete makes[key]
    const left = making.get(recipeId)! - 1
    making.set(recipeId, left)
    if (left > 0) continue
    for (const input of inputsOf.get(recipeId) ?? []) {
      const count = askedFor.get(input)! - 1
      askedFor.set(input, count)
      if (count === 0 && makes[input] !== undefined) unasked.push(input)
    }
  }
  const nodes = Object.fromEntries(Object.entries(plan.nodes).filter(([id]) => making.get(id)))
  return { ...plan, makes, nodes }
}

/** Output rate of one machine running `recipe` flat out, per second. */
function oneMachineRate(data: Dataset, recipe: Recipe, thing: number): number {
  const setup = resolveMachine(data, recipe, undefined)
  const perRun = recipe.outputs.filter((o) => o.ref === thing).reduce((sum, o) => sum + (o.amount * o.chance) / 10000, 0)
  // Hand-crafted things have no machine speed to go by: start at one per minute.
  if (setup.duration <= 0 || perRun <= 0) return 1 / 60
  return (perRun * TICKS_PER_SECOND) / setup.duration
}

export const usePlanner = create<PlannerState>()(
  persist(
    (set, get) => ({
      plan: emptyPlan(),
      unit: 'min',
      selected: null,
      showSupply: true,

      setUnit: (unit) => set({ unit }),
      setShowSupply: (showSupply) => set({ showSupply }),
      select: (selected) => set({ selected }),
      rename: (name) => set((s) => ({ plan: { ...s.plan, name } })),
      reset: () => set({ plan: emptyPlan(), selected: null }),

      addTarget: (data, thing) => {
        const key = data.key(thing)
        const { plan } = get()
        if (plan.targets.some((t) => t.thing === key)) return
        // A new target can be something the plan already uses up to make another target; its
        // best recipe may then close a loop, so take the best one that does not.
        const recipe = plan.makes[key]
          ? data.recipeById(plan.makes[key])
          : defaultCandidates(data, thing).find((candidate) => !closesLoop(data, plan, thing, candidate))
        const rate = recipe ? oneMachineRate(data, recipe, thing) : 1 / 60
        const makes = recipe ? { ...plan.makes, [key]: recipe.id } : plan.makes
        set({
          plan: { ...plan, targets: [...plan.targets, { thing: key, rate }], makes },
          selected: recipe ? `r:${recipe.id}` : null,
        })
      },
      setTargetRate: (thing, rate) =>
        set((s) => ({
          plan: { ...s.plan, targets: s.plan.targets.map((t) => (t.thing === thing ? { ...t, rate } : t)) },
        })),
      removeTarget: (data, thing) =>
        set((s) => ({
          plan: prune(data, { ...s.plan, targets: s.plan.targets.filter((t) => t.thing !== thing) }),
          selected: null,
        })),

      setRecipe: (data, thing, recipe) =>
        set((s) => ({
          plan: prune(data, { ...s.plan, makes: { ...s.plan.makes, [data.key(thing)]: recipe.id } }),
          selected: `r:${recipe.id}`,
        })),
      clearRecipe: (data, thing) =>
        set((s) => {
          const makes = { ...s.plan.makes }
          delete makes[data.key(thing)]
          return { plan: prune(data, { ...s.plan, makes }), selected: null }
        }),
      removeNode: (data, recipeId) =>
        set((s) => {
          const makes = Object.fromEntries(Object.entries(s.plan.makes).filter(([, id]) => id !== recipeId))
          return { plan: prune(data, { ...s.plan, makes }), selected: null }
        }),
      expandInputs: (data) => {
        const { added, plan } = expandStep(data, get().plan)
        if (added.length > 0) set({ plan })
        return added.length
      },
      configure: (recipeId, patch) =>
        set((s) => {
          const next = { ...s.plan.nodes[recipeId], ...patch }
          for (const k of Object.keys(next) as (keyof NodeConfig)[]) if (next[k] === undefined) delete next[k]
          return { plan: { ...s.plan, nodes: { ...s.plan.nodes, [recipeId]: next } } }
        }),
      choose: (data, tagId, thing) =>
        set((s) => ({ plan: prune(data, { ...s.plan, choices: { ...s.plan.choices, [tagId]: thing } }) })),
      load: (plan) => set({ plan: { ...emptyPlan(), ...plan }, selected: null }),

      move: (key, position) => set((s) => ({ plan: { ...s.plan, positions: { ...s.plan.positions, [key]: position } } })),
      tidy: () => set((s) => ({ plan: { ...s.plan, positions: {} } })),
    }),
    {
      name: 'st-planner',
      version: 1,
      partialize: (s) => ({ plan: s.plan, unit: s.unit, showSupply: s.showSupply }),
    },
  ),
)
