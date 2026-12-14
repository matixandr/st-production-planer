// "Make all": give the raw inputs of a plan a recipe each, without building loops that cannot run.
//
// A loop here is a chain of recipes where each one uses up what the next one makes and the last
// one uses up what the first one makes, with nothing feeding it from outside: unpacking a dust
// into small dusts while packing small dusts into the dust, or smelting a dust into an ingot
// while macerating the ingot back into the dust. No production rate satisfies such a loop, so
// the automatic choice never closes one. A loop the user picks on purpose (some recycling loops
// do gain something) is left alone: only this automatic expansion avoids them.
import type { Dataset, Recipe } from '@/lib/data/dataset'
import type { Plan } from './plan'
import { defaultCandidates } from './rank'
import { resolveRef } from './solve'

export interface Expansion {
  /** The plan with the new recipes, or the plan given if nothing was added. */
  plan: Plan
  /** Things given a recipe, in the order they were added. */
  added: number[]
  /**
   * Things left as supplies because their recipes would have closed a loop: every candidate ranked
   * above the first one already in the plan (every candidate, if none is) would have closed one.
   */
  blocked: number[]
}

/**
 * Does `recipe` use up `goal`, directly or through the recipes `plan` picked for its inputs, their
 * inputs and so on? "Any of" ingredients resolve as in the solver. Inputs that are needed but not
 * used up (tools, moulds, catalysts) are not followed: a recipe never waits for more of those.
 */
function usesUp(data: Dataset, plan: Plan, recipe: Recipe, goal: number): boolean {
  const seen = new Set<string>([recipe.id])
  const stack = [recipe]
  for (let current = stack.pop(); current; current = stack.pop()) {
    for (const input of current.inputs) {
      if (input.chance === 0) continue
      const thing = resolveRef(data, plan, input.ref)
      if (thing === goal) return true
      const id = plan.makes[data.key(thing)]
      if (id === undefined || seen.has(id)) continue
      seen.add(id)
      const next = data.recipeById(id)
      if (next) stack.push(next)
    }
  }
  return false
}

/**
 * Would making `thing` with `recipe` put `thing` among its own inputs, so that the recipe could only
 * run on its own output? Judged with that choice already made, because making `thing` can also
 * change which member an "any of" ingredient elsewhere in the plan resolves to.
 */
export function closesLoop(data: Dataset, plan: Plan, thing: number, recipe: Recipe): boolean {
  return usesUp(data, { ...plan, makes: { ...plan.makes, [data.key(thing)]: recipe.id } }, recipe, thing)
}

/**
 * One press of "Make all": every input used up by a recipe already in the plan that has no recipe of
 * its own gets the best-ranked recipe that does not close a loop. When none qualifies, or the best
 * that does is already in the plan for something else, the input stays a supply.
 *
 * Recipes are added one at a time and each is judged against the plan with the earlier ones in it,
 * so the result never holds a loop that the expansion made, whatever order the inputs come in. The
 * order is the plan's own (recipes in the order they were picked, inputs in recipe order), so the
 * result is the same every time for the same plan.
 */
export function expandStep(data: Dataset, plan: Plan): Expansion {
  const makes = { ...plan.makes }
  const next: Plan = { ...plan, makes }
  const inUse = new Set(Object.values(makes))
  const added: number[] = []
  const blocked: number[] = []
  // Each thing is judged once per step, even when several recipes use it.
  const judged = new Set<string>()
  for (const id of new Set(Object.values(plan.makes))) {
    const recipe = data.recipeById(id)
    if (!recipe) continue
    for (const input of recipe.inputs) {
      if (input.chance === 0) continue
      const thing = resolveRef(data, next, input.ref)
      const key = data.key(thing)
      if (makes[key] !== undefined || judged.has(key)) continue
      judged.add(key)
      let picked: Recipe | undefined
      let loops = 0
      for (const candidate of defaultCandidates(data, thing)) {
        // A recipe already in the plan is not picked for a second thing: the solver would run it as
        // fast as the more demanding of the two needs, tying both products to one machine and leaving
        // a surplus of the other that nobody chose. It already makes this thing as a byproduct, which
        // the solver counts, so the thing stays a supply for whatever is still missing. Going on to a
        // lower-ranked recipe would add a second maker that usually gives off the first one's product
        // in turn (desulfurising natural gas and desulfurising refinery gas both make hydrogen
        // sulfide and refinery gas), tying the two just the same.
        if (inUse.has(candidate.id)) break
        makes[key] = candidate.id
        if (!usesUp(data, next, candidate, thing)) {
          picked = candidate
          break
        }
        delete makes[key]
        loops++
      }
      if (picked) {
        inUse.add(picked.id)
        added.push(thing)
      } else if (loops > 0) {
        blocked.push(thing)
      }
    }
  }
  return { plan: added.length > 0 ? next : plan, added, blocked }
}

/** Repeats `expandStep` up to `depth` times, stopping once a step adds nothing. */
export function expand(data: Dataset, plan: Plan, depth: number): Expansion {
  let current = plan
  const added: number[] = []
  const blocked = new Set<number>()
  for (let level = 0; level < depth; level++) {
    const step = expandStep(data, current)
    current = step.plan
    for (const thing of step.blocked) blocked.add(thing)
    if (step.added.length === 0) break
    added.push(...step.added)
  }
  return { plan: current, added, blocked: [...blocked].filter((thing) => current.makes[data.key(thing)] === undefined) }
}
