import { Dataset, MACHINE_MULTI, MACHINE_STEAM, type MachineEntry, type Recipe } from '@/lib/data/dataset'
import { COILS, LV, furnaceTemperature, lowestCoilFor, overclock, tierOfVoltage } from '@/lib/gt'
import type { NodeConfig } from './plan'

/** How a recipe actually runs once a machine and its settings are chosen. */
export interface MachineSetup {
  /** Machine block, or -1 when the recipe needs no machine we know of. */
  thing: number
  /** GregTech machine (electric or steam) as opposed to a crafting grid, furnace, Create contraption... */
  gregtech: boolean
  multiblock: boolean
  steam: 'lp' | 'hp' | null
  /** Voltage tier the machine runs at. */
  tier: number
  /** Whether the tier can be changed without swapping the block. */
  tierIsFree: boolean
  recipeTier: number
  overclocks: number
  parallel: number
  coil: number | null
  /** Ticks per run after overclocking. 0 when the recipe has no fixed time. */
  duration: number
  /** EU/t drawn by one running recipe. */
  eut: number
  /** mB of steam per tick drawn by one running recipe. */
  steam_mb: number
  /** False when the chosen machine cannot run the recipe (voltage or temperature too low). */
  ok: boolean
  problem?: string
}

const isSteam = (m: MachineEntry) => (m[2] & MACHINE_STEAM) !== 0
const isMulti = (m: MachineEntry) => (m[2] & MACHINE_MULTI) !== 0

/** EU/t the recipe asks for. Vanilla smelting run in GregTech furnaces costs 4 EU/t. */
export function baseEut(recipe: Recipe, gregtech: boolean): number {
  if (recipe.eut > 0) return recipe.eut
  return gregtech && recipe.type.proxy ? 4 : 0
}

export function defaultMachine(recipe: Recipe): MachineEntry | null {
  const machines = recipe.type.machines
  if (machines.length === 0) return null
  const need = Math.max(LV, tierOfVoltage(baseEut(recipe, true)))
  const single = machines.find((m) => !isSteam(m) && !isMulti(m) && m[1] >= need)
  if (single) return single
  const multi = machines.find((m) => !isSteam(m) && isMulti(m))
  if (multi) return multi
  return machines.find((m) => !isSteam(m)) ?? machines[0]
}

export function resolveMachine(data: Dataset, recipe: Recipe, config: NodeConfig | undefined): MachineSetup {
  const type = recipe.type
  const station: MachineSetup = {
    thing: type.icon,
    gregtech: false,
    multiblock: false,
    steam: null,
    tier: 0,
    tierIsFree: false,
    recipeTier: 0,
    overclocks: 0,
    parallel: 1,
    coil: null,
    duration: recipe.duration,
    eut: 0,
    steam_mb: 0,
    ok: true,
  }
  if (type.machines.length === 0 || config?.machine === 'station') return station

  let entry: MachineEntry | null = null
  if (config?.machine) {
    const wanted = data.thingOf(config.machine)
    entry = type.machines.find((m) => m[0] === wanted) ?? null
  }
  entry ??= defaultMachine(recipe)
  if (!entry) return station

  const eut = baseEut(recipe, true)
  const recipeTier = tierOfVoltage(eut)
  const multi = isMulti(entry)
  const parallel = multi ? Math.max(1, Math.floor(config?.parallel ?? 1)) : 1
  const setup: MachineSetup = {
    ...station,
    thing: entry[0],
    gregtech: true,
    multiblock: multi,
    recipeTier,
    parallel,
  }

  if (isSteam(entry)) {
    const high = !multi && entry[1] >= 1
    setup.steam = high ? 'hp' : 'lp'
    setup.duration = recipe.duration * (multi ? 1.5 : high ? 1 : 2)
    setup.steam_mb = eut * (high ? 2 : 1)
    if (multi && config?.parallel === undefined) setup.parallel = 8
    if (recipeTier > LV) {
      setup.ok = false
      setup.problem = 'Steam machines only run recipes up to LV (32 EU/t).'
    }
    return setup
  }

  const minimum = Math.max(LV, recipeTier)
  setup.tierIsFree = multi
  setup.tier = multi ? Math.max(minimum, config?.tier ?? minimum) : entry[1]

  let recipeTemperature: number | undefined
  let machineTemperature: number | undefined
  if (recipe.extra.t !== undefined) {
    const coil = Math.min(COILS.length - 1, config?.coil ?? lowestCoilFor(recipe.extra.t, setup.tier))
    setup.coil = coil
    recipeTemperature = recipe.extra.t
    machineTemperature = furnaceTemperature(COILS[coil], setup.tier)
    if (machineTemperature < recipeTemperature) {
      setup.ok = false
      setup.problem = `Needs ${recipeTemperature} K, this coil reaches ${machineTemperature} K.`
    }
  }

  const oc = overclock({
    eut,
    duration: recipe.duration,
    tier: setup.tier,
    perfect: config?.perfect,
    recipeTemperature,
    machineTemperature,
  })
  setup.duration = oc.duration
  setup.eut = oc.eut
  setup.overclocks = oc.overclocks
  if (!oc.ok) {
    setup.ok = false
    setup.problem = 'Voltage tier is too low for this recipe.'
  }
  return setup
}
