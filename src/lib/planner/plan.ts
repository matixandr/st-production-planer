// A saved production plan. Everything is keyed by stable ids (item ids, recipe ids)
// so a plan survives the dataset being rebuilt for a new modpack version.

export interface NodeConfig {
  /** Key of the machine block that runs the recipe. "station" means the plain, non-GregTech block. */
  machine?: string
  /** Voltage tier, for machines without a fixed tier (multiblocks). */
  tier?: number
  /** Recipes run at once in one machine (parallel hatch or built-in). */
  parallel?: number
  /** Index into COILS for blast furnace style recipes. */
  coil?: number
  /** Machine quarters the time per overclock instead of halving it. */
  perfect?: boolean
}

export interface Target {
  thing: string
  /** Wanted output per second (items, or mB for fluids). */
  rate: number
}

export interface Position {
  x: number
  y: number
}

export interface Plan {
  name: string
  targets: Target[]
  /** Thing key -> id of the recipe that makes it. Things missing here are raw inputs. */
  makes: Record<string, string>
  /** Recipe id -> machine settings. */
  nodes: Record<string, NodeConfig>
  /** Tag id -> thing key picked for "any of these" ingredients. */
  choices: Record<string, string>
  /** Graph node key -> position the user dragged it to. */
  positions: Record<string, Position>
}

export const emptyPlan = (name = 'New factory'): Plan => ({
  name,
  targets: [],
  makes: {},
  nodes: {},
  choices: {},
  positions: {},
})

export type RateUnit = 's' | 'min' | 'h'

export const UNIT_SECONDS: Record<RateUnit, number> = { s: 1, min: 60, h: 3600 }
export const UNIT_LABEL: Record<RateUnit, string> = { s: '/s', min: '/min', h: '/h' }
