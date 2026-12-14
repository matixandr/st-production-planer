import { TICKS_PER_SECOND } from './gt'
import { UNIT_LABEL, UNIT_SECONDS, type RateUnit } from './planner/plan'

const trim = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s)

/** Up to three significant digits, with k / M / G for big numbers. */
export function compact(n: number): string {
  if (!Number.isFinite(n)) return '?'
  const abs = Math.abs(n)
  if (abs === 0) return '0'
  if (abs >= 1e9) return `${trim((n / 1e9).toPrecision(3))}G`
  if (abs >= 1e6) return `${trim((n / 1e6).toPrecision(3))}M`
  if (abs >= 1e4) return `${trim((n / 1e3).toPrecision(3))}k`
  if (abs >= 100) return String(Math.round(n))
  if (abs >= 1) return trim(n.toFixed(abs >= 10 ? 1 : 2))
  if (abs >= 0.001) return trim(n.toPrecision(2))
  return n.toExponential(1)
}

/** Count shown in the corner of a slot. Fluids are in mB, shown as buckets from 1000 up. */
export function slotCount(amount: number, fluid: boolean): string {
  if (fluid) {
    if (amount >= 1000) return `${compact(amount / 1000)}B`
    return `${compact(amount)}mB`
  }
  return amount === 1 ? '' : compact(amount)
}

export function rate(perSecond: number, unit: RateUnit, fluid: boolean): string {
  const value = perSecond * UNIT_SECONDS[unit]
  if (!fluid) return `${compact(value)}${UNIT_LABEL[unit]}`
  if (value >= 1000) return `${compact(value / 1000)} B${UNIT_LABEL[unit]}`
  return `${compact(value)} mB${UNIT_LABEL[unit]}`
}

export function eu(perTick: number): string {
  return `${compact(perTick)} EU/t`
}

export function duration(ticks: number): string {
  if (ticks <= 0) return 'instant'
  const seconds = ticks / TICKS_PER_SECOND
  if (seconds >= 120) return `${compact(seconds / 60)} min`
  return `${compact(seconds)} s`
}

export function machines(count: number): string {
  if (Number.isNaN(count)) return ''
  return `x${compact(count)}`
}
