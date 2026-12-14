'use client'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Dataset, Recipe } from '@/lib/data/dataset'
import { TICKS_PER_SECOND } from '@/lib/gt'
import { resolveMachine } from './machine'
import { emptyPlan, type NodeConfig, type Plan, type Position, type RateUnit } from './plan'
import { defaultRecipe } from './rank'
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
  /** Give every raw input its default recipe, one level deep. */
  expandInputs: (data: Dataset) => number
  configure: (recipeId: string, patch: Partial<NodeConfig>) => void
  /** Use `thing` wherever the plan needs "any of" the given tag. */
  choose: (data: Dataset, tagId: string, thing: string) => void
  /** Replace the whole plan (import, shared link). */
  load: (plan: Plan) => void

  move: (key: string, position: Position) => void
  tidy: () => void
}

/** Drop recipes nothing asks for any more, and their settings. */
function prune(data: Dataset, plan: Plan): Plan {
  const makes = { ...plan.makes }
  const targets = new Set(plan.targets.map((t) => t.thing))
  for (;;) {
    const needed = new Set<string>(targets)
    for (const recipeId of new Set(Object.values(makes))) {
      const recipe = data.recipeById(recipeId)
      if (!recipe) continue
      for (const input of recipe.inputs) needed.add(data.key(resolveRef(data, { ...plan, makes }, input.ref)))
    }
    // A recipe stays while at least one thing it was chosen for is still needed.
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
        const recipe = plan.makes[key] ? data.recipeById(plan.makes[key]) : defaultRecipe(data, thing)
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
        const { plan } = get()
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
            const candidate = defaultRecipe(data, thing)
            // Skip recipes already in the plan: reusing one would tie two products together.
            if (!candidate || Object.values(makes).includes(candidate.id)) continue
            makes[key] = candidate.id
            added++
          }
        }
        if (added > 0) set({ plan: { ...plan, makes } })
        return added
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
