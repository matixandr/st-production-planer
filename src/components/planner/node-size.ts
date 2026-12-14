import type { SolvedNode } from '@/lib/planner/solve'

// Node sizes are computed, not measured, so the graph can be laid out before it is drawn.

export const SLOT = 36
export const GRID_COLUMNS = 3

export const RECIPE_WIDTH = 324
export const TERMINAL_WIDTH = 268
export const TERMINAL_HEIGHT = 52

const HEADER = 12 + SLOT + 10
const FOOTER = 8 + 20 + 12

export function inputSlotCount(node: SolvedNode): number {
  return node.inputs.length + (node.recipe.extra.c !== undefined ? 1 : 0)
}

export function gridRows(node: SolvedNode): number {
  return Math.max(1, Math.ceil(inputSlotCount(node) / GRID_COLUMNS), Math.ceil(node.outputs.length / GRID_COLUMNS))
}

export function recipeHeight(node: SolvedNode): number {
  return HEADER + gridRows(node) * SLOT + FOOTER
}

/** Things that enter or leave a recipe node, one connection point each. */
export function portThings(node: SolvedNode): { inputs: number[]; outputs: number[] } {
  const inputs: number[] = []
  for (const slot of node.inputs) if (!slot.kept && !inputs.includes(slot.thing)) inputs.push(slot.thing)
  const outputs: number[] = []
  for (const slot of node.outputs) if (!outputs.includes(slot.thing)) outputs.push(slot.thing)
  return { inputs, outputs }
}

/** Vertical offset of the i-th of n connection points on a node of the given height. */
export const portOffset = (i: number, n: number, height: number) => Math.round(((i + 1) / (n + 1)) * height)
