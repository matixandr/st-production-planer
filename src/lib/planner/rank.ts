import { Dataset, FULL_CHANCE, type Recipe } from '@/lib/data/dataset'
import { tierOfVoltage } from '@/lib/gt'

const UNREACHED = 255

/** Scores from here up mark recycling, generator, creative and self-feeding recipes: never picked on their own. */
const NOT_A_DEFAULT = 50000

/**
 * Lower is better. Orders the ways to make a thing so the first one is a sensible default:
 * a real production recipe that makes the thing on purpose, at the earliest point in the
 * pack's progression, in the fewest steps.
 */
export function recipeScore(data: Dataset, recipe: Recipe, thing: number): number {
  let score = 0
  if (recipe.extra.rc) score += 100000
  if (recipe.eut < 0) score += 100000
  if (/creative|dummy/.test(recipe.type.id)) score += 50000

  const position = recipe.outputs.findIndex((o) => o.ref === thing)
  const output = recipe.outputs[position]
  if (position > 0) score += 300
  if (output && output.chance < FULL_CHANCE) score += 500

  // Progression point of the recipe: its own voltage, or the hardest ingredient to get.
  let tier = recipe.eut > 0 ? tierOfVoltage(recipe.eut) : 0
  let depth = 0
  let consumed = 0
  for (const input of recipe.inputs) {
    if (input.chance === 0) continue
    consumed++
    const options = data.options(input.ref)
    if (options.includes(thing)) score += 60000
    // Members are stored cheapest first.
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

interface Ranking {
  /** Every recipe that makes the thing, best first. */
  all: readonly Recipe[]
  /** The leading part of `all` that may be picked without asking. */
  defaults: readonly Recipe[]
}

// Rankings already worked out, per dataset. A WeakMap so a dataset that is no longer used can still
// be collected together with its rankings.
const rankings = new WeakMap<Dataset, Map<number, Ranking>>()

function ranking(data: Dataset, thing: number): Ranking {
  let perThing = rankings.get(data)
  if (!perThing) rankings.set(data, (perThing = new Map()))
  let found = perThing.get(thing)
  if (!found) {
    const scored = data
      .producers(thing)
      .map((recipe) => ({ recipe, score: recipeScore(data, recipe, thing) }))
      .sort((a, b) => a.score - b.score || (a.recipe.id < b.recipe.id ? -1 : 1))
    let cut = 0
    while (cut < scored.length && scored[cut].score < NOT_A_DEFAULT) cut++
    const all = Object.freeze(scored.map((r) => r.recipe))
    found = { all, defaults: Object.freeze(all.slice(0, cut)) }
    perThing.set(thing, found)
  }
  return found
}

/** Every recipe that makes `thing`, best first. Shared between callers: do not modify. */
export function rankedRecipes(data: Dataset, thing: number): readonly Recipe[] {
  return ranking(data, thing).all
}

/** The recipes good enough to pick for `thing` without asking, best first (no recycling, generators or self-feeding ones). */
export function defaultCandidates(data: Dataset, thing: number): readonly Recipe[] {
  return ranking(data, thing).defaults
}

/** The best of `defaultCandidates`, or undefined when no recipe is worth picking without asking. */
export function defaultRecipe(data: Dataset, thing: number): Recipe | undefined {
  return ranking(data, thing).defaults[0]
}
