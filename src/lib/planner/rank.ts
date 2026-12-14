import { Dataset, FULL_CHANCE, type Recipe } from '@/lib/data/dataset'
import { tierOfVoltage } from '@/lib/gt'

const UNREACHED = 255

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

export function rankedRecipes(data: Dataset, thing: number): Recipe[] {
  return data
    .producers(thing)
    .map((recipe) => ({ recipe, score: recipeScore(data, recipe, thing) }))
    .sort((a, b) => a.score - b.score || (a.recipe.id < b.recipe.id ? -1 : 1))
    .map((r) => r.recipe)
}

export function defaultRecipe(data: Dataset, thing: number): Recipe | undefined {
  let best: Recipe | undefined
  let bestScore = Infinity
  for (const recipe of data.producers(thing)) {
    const score = recipeScore(data, recipe, thing)
    if (score < bestScore || (score === bestScore && best !== undefined && recipe.id < best.id)) {
      best = recipe
      bestScore = score
    }
  }
  // A recycling or looping recipe is not a default worth offering.
  return bestScore < 50000 ? best : undefined
}
