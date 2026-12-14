// GregTech voltage tiers and overclocking, following GregTech CEu Modern's
// OverclockingLogic (the Star Technology fork keeps the same rules).

export interface Tier {
  name: string
  voltage: number
  /**
   * The Minecraft chat colour GregTech uses for the tier. The darkest ones (ULV, EV, IV, UHV,
   * OpV) are lightened so they stay readable on the site's dark windows.
   */
  color: string
}

export const TIERS: Tier[] = [
  { name: 'ULV', voltage: 8, color: '#8A8A8A' },
  { name: 'LV', voltage: 32, color: '#AAAAAA' },
  { name: 'MV', voltage: 128, color: '#55FFFF' },
  { name: 'HV', voltage: 512, color: '#FFAA00' },
  { name: 'EV', voltage: 2048, color: '#C653C6' },
  { name: 'IV', voltage: 8192, color: '#7B7BFF' },
  { name: 'LuV', voltage: 32768, color: '#FF55FF' },
  { name: 'ZPM', voltage: 131072, color: '#FF5555' },
  { name: 'UV', voltage: 524288, color: '#00AAAA' },
  { name: 'UHV', voltage: 2097152, color: '#DB4A4A' },
  { name: 'UEV', voltage: 8388608, color: '#55FF55' },
  { name: 'UIV', voltage: 33554432, color: '#00AA00' },
  { name: 'UXV', voltage: 134217728, color: '#FFFF55' },
  { name: 'OpV', voltage: 536870912, color: '#7B7BFF' },
  { name: 'MAX', voltage: 2147483648, color: '#FF5555' },
]

export const ULV = 0
export const LV = 1
export const MV = 2
export const MAX_TIER = TIERS.length - 1

export const TICKS_PER_SECOND = 20

/** Lowest tier whose voltage covers the given EU/t. */
export function tierOfVoltage(eut: number): number {
  for (let t = 0; t < TIERS.length; t++) if (eut <= TIERS[t].voltage) return t
  return MAX_TIER
}

export interface Coil {
  name: string
  temperature: number
}

export const COILS: Coil[] = [
  { name: 'Cupronickel', temperature: 1800 },
  { name: 'Kanthal', temperature: 2700 },
  { name: 'Nichrome', temperature: 3600 },
  { name: 'RTM Alloy', temperature: 4500 },
  { name: 'HSS-G', temperature: 5400 },
  { name: 'Naquadah', temperature: 7200 },
  { name: 'Trinium', temperature: 9001 },
  { name: 'Tritanium', temperature: 10800 },
  // Star Technology's own coils (kubejs/startup_scripts/objects/blocks/coils.js in the pack)
  { name: 'Zalloy', temperature: 13499 },
  { name: 'Magmada Alloy', temperature: 16199 },
  { name: 'Abyssal Alloy', temperature: 18888 },
]

/** Blast furnaces gain 100 K per voltage tier above MV. */
export const furnaceTemperature = (coil: Coil, tier: number) => coil.temperature + 100 * Math.max(0, tier - MV)

export function lowestCoilFor(recipeTemperature: number, tier: number): number {
  for (let i = 0; i < COILS.length; i++) if (furnaceTemperature(COILS[i], tier) >= recipeTemperature) return i
  return COILS.length - 1
}

export interface OverclockInput {
  eut: number
  duration: number
  /** Voltage tier the machine runs at. */
  tier: number
  /** Every overclock quarters the time instead of halving it. */
  perfect?: boolean
  /** Blast furnace recipe temperature and the furnace's actual temperature. */
  recipeTemperature?: number
  machineTemperature?: number
}

export interface OverclockResult {
  eut: number
  /** Ticks per run. Drops below 1 when the machine runs several recipes per tick. */
  duration: number
  overclocks: number
  recipeTier: number
  /** False when the machine's voltage is too low for the recipe. */
  ok: boolean
}

export function overclock(input: OverclockInput): OverclockResult {
  const recipeTier = tierOfVoltage(input.eut)
  let eut = input.eut
  let duration = input.duration
  if (eut <= 0 || duration <= 0) return { eut, duration, overclocks: 0, recipeTier, ok: true }
  if (input.tier < recipeTier) return { eut, duration, overclocks: 0, recipeTier, ok: false }

  let perfectLeft = input.perfect ? Infinity : 0
  if (input.recipeTemperature !== undefined && input.machineTemperature !== undefined) {
    const steps = Math.max(0, Math.floor((input.machineTemperature - input.recipeTemperature) / 900))
    if (input.recipeTemperature >= 900 && steps >= 1) eut *= Math.min(1, Math.pow(0.95, steps))
    perfectLeft = Math.floor(steps / 2)
  }

  let available = input.tier - recipeTier
  if (recipeTier === ULV) available--
  const maxVoltage = TIERS[input.tier].voltage
  let overclocks = 0
  while (available-- > 0) {
    if (eut * 4 > maxVoltage) break
    eut *= 4
    // Below one tick GregTech runs extra recipes in parallel, which is the same throughput.
    duration *= perfectLeft-- > 0 ? 0.25 : 0.5
    overclocks++
  }
  return { eut, duration, overclocks, recipeTier, ok: true }
}

/** Chance of a chanced output once the tier boost is applied, as a fraction. */
export function boostedChance(chance: number, boost: number, tiersAbove: number): number {
  return Math.min(10000, chance + boost * Math.max(0, tiersAbove)) / 10000
}

export const amps = (eut: number, tier: number) => eut / TIERS[tier].voltage
