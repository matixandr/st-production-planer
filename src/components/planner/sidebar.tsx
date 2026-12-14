'use client'

import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { useData } from '@/components/data-context'
import { Slot, ThingTip } from '@/components/ui/slot'
import { TIERS } from '@/lib/gt'
import * as fmt from '@/lib/format'
import { UNIT_LABEL, UNIT_SECONDS, type RateUnit, type Target } from '@/lib/planner/plan'
import { encodePlan } from '@/lib/planner/share'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { useSolution } from './solution-context'

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

/** Number field that keeps what the user typed until it parses, so "0." or "" can be typed. */
function RateField({ value, onChange, label }: { value: number; onChange: (value: number) => void; label: string }) {
  const shown = String(Number(value.toPrecision(6)))
  // null while the field is not being edited; then it simply mirrors the plan.
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      className="mc-input min-h-[36px] w-[104px] flex-none px-2 py-1 text-right"
      inputMode="decimal"
      aria-label={label}
      value={draft ?? shown}
      onFocus={(e) => {
        setDraft(shown)
        e.currentTarget.select()
      }}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        setDraft(e.target.value)
        const parsed = Number(e.target.value.replace(',', '.'))
        if (e.target.value.trim() !== '' && Number.isFinite(parsed) && parsed >= 0) onChange(parsed)
      }}
    />
  )
}

function TargetRow({ target, unit }: { target: Target; unit: RateUnit }) {
  const data = useData()
  const setTargetRate = usePlanner((s) => s.setTargetRate)
  const removeTarget = usePlanner((s) => s.removeTarget)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const thing = data.thingOf(target.thing)
  if (thing === undefined) {
    return (
      <li className="flex items-center justify-between gap-2">
        <span className="truncate text-[#a00000]">{target.thing} is not in this pack version</span>
        <button type="button" className="mc-btn mc-btn-sm" onClick={() => removeTarget(data, target.thing)}>
          Remove
        </button>
      </li>
    )
  }
  const fluid = data.isFluid(thing)
  return (
    <li className="flex items-center gap-2">
      <Slot
        thing={thing}
        onClick={() => openRecipePicker(thing)}
        label={`${data.names[thing]}: choose recipe`}
        tooltip={() => (
          <ThingTip thing={thing}>
            <span className="text-mc-yellow">Click to change its recipe</span>
          </ThingTip>
        )}
      />
      <span className="min-w-0 flex-1 truncate">{data.names[thing]}</span>
      <RateField
        value={target.rate * UNIT_SECONDS[unit]}
        onChange={(value) => setTargetRate(target.thing, value / UNIT_SECONDS[unit])}
        label={`${data.names[thing]} per ${unit === 's' ? 'second' : unit === 'min' ? 'minute' : 'hour'}${fluid ? ' in millibuckets' : ''}`}
      />
      <button type="button" className="mc-btn mc-btn-sm" aria-label={`Remove ${data.names[thing]}`} onClick={() => removeTarget(data, target.thing)}>
        x
      </button>
    </li>
  )
}

function ThingLine({ thing, text, onClick, hint }: { thing: number; text: string; onClick?: () => void; hint?: string }) {
  const data = useData()
  return (
    <li className="flex items-center gap-2">
      <Slot
        thing={thing}
        onClick={onClick}
        tooltip={() => <ThingTip thing={thing}>{hint ? <span className="text-mc-yellow">{hint}</span> : null}</ThingTip>}
      />
      <span className="min-w-0 flex-1 truncate">{data.names[thing]}</span>
      <span className="flex-none">{text}</span>
    </li>
  )
}

const UNITS: RateUnit[] = ['s', 'min', 'h']

export function Sidebar() {
  const data = useData()
  const plan = usePlanner((s) => s.plan)
  const unit = usePlanner((s) => s.unit)
  const setUnit = usePlanner((s) => s.setUnit)
  const reset = usePlanner((s) => s.reset)
  const tidy = usePlanner((s) => s.tidy)
  const expandInputs = usePlanner((s) => s.expandInputs)
  const openItemPicker = useUi((s) => s.openItemPicker)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const { solution } = useSolution()
  const [copied, setCopied] = useState(false)

  const supplies = solution.terminals.filter((t) => t.kind === 'source').sort((a, b) => b.rate - a.rate)
  const leftovers = solution.terminals.filter((t) => t.kind === 'byproduct').sort((a, b) => b.rate - a.rate)
  const hasPlan = plan.targets.length > 0
  const expandable = supplies.some((t) => data.producerCount(t.thing) > 0)
  const moved = Object.keys(plan.positions).length > 0

  const copyLink = async () => {
    const url = `${window.location.origin}${window.location.pathname}#p=${encodePlan(plan)}`
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      window.prompt('Copy this link', url)
    }
  }

  return (
    <aside className="mc-panel z-10 flex w-full flex-none flex-col max-lg:max-h-[46%] lg:h-full lg:w-[400px]">
      <header className="flex flex-col gap-1 px-4 pt-4 pb-3">
        <h1>Star Technology Planner</h1>
        <p className="text-ink-soft">
          {data.recipeCount.toLocaleString('en-US')} recipes, pack data from {data.generated}
        </p>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4">
        <Section
          title="Produce"
          aside={
            <div className="flex" role="group" aria-label="Show rates per">
              {UNITS.map((u) => (
                <button key={u} type="button" className="mc-btn mc-btn-sm" data-pressed={u === unit} aria-pressed={u === unit} onClick={() => setUnit(u)}>
                  {UNIT_LABEL[u]}
                </button>
              ))}
            </div>
          }
        >
          {hasPlan ? (
            <ul className="flex flex-col gap-2">
              {plan.targets.map((target) => (
                <TargetRow key={target.thing} target={target} unit={unit} />
              ))}
            </ul>
          ) : null}
          <button type="button" className="mc-btn" onClick={openItemPicker}>
            Add item
          </button>
        </Section>

        {hasPlan ? (
          <>
            <Section title="Power">
              {solution.power.total > 0 || solution.power.steam > 0 ? (
                <div className="mc-inset flex flex-col gap-1 p-3 text-white">
                  {solution.power.total > 0 ? (
                    <div className="mc-shadow flex justify-between gap-2">
                      <span>Average draw</span>
                      <span className="text-mc-yellow">{fmt.eu(solution.power.total)}</span>
                    </div>
                  ) : null}
                  {solution.power.tiers.map((t) => (
                    <div key={t.tier} className="mc-shadow flex justify-between gap-2">
                      <span style={{ color: TIERS[t.tier].color }}>{TIERS[t.tier].name}</span>
                      <span className="truncate text-right">
                        {fmt.eu(t.power)}, {fmt.compact(t.amps)} A peak
                      </span>
                    </div>
                  ))}
                  {solution.power.steam > 0 ? (
                    <div className="mc-shadow flex justify-between gap-2">
                      <span>Steam</span>
                      <span>{fmt.compact(solution.power.steam)} mB/t</span>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-ink-soft">Nothing in this line uses power yet.</p>
              )}
            </Section>

            <Section
              title="Supply"
              aside={
                expandable ? (
                  <button type="button" className="mc-btn mc-btn-sm" onClick={() => expandInputs(data)}>
                    Make all
                  </button>
                ) : null
              }
            >
              {supplies.length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {supplies.map((t) => {
                    const craftable = data.producerCount(t.thing) > 0
                    return (
                      <ThingLine
                        key={t.key}
                        thing={t.thing}
                        text={fmt.rate(t.rate, unit, data.isFluid(t.thing))}
                        onClick={craftable ? () => openRecipePicker(t.thing) : undefined}
                        hint={craftable ? 'Click to choose how to make it' : undefined}
                      />
                    )
                  })}
                </ul>
              ) : (
                <p className="text-ink-soft">This line needs nothing from outside.</p>
              )}
            </Section>

            {leftovers.length > 0 ? (
              <Section title="Left over">
                <ul className="flex flex-col gap-1">
                  {leftovers.map((t) => (
                    <ThingLine key={t.key} thing={t.thing} text={fmt.rate(t.rate, unit, data.isFluid(t.thing))} />
                  ))}
                </ul>
              </Section>
            ) : null}

            {solution.machines.length > 0 ? (
              <Section title="Machines to build">
                <ul className="flex flex-col gap-1">
                  {solution.machines.map((m) => (
                    <ThingLine key={m.thing} thing={m.thing} text={`x${m.count}`} />
                  ))}
                </ul>
              </Section>
            ) : null}

            {solution.unstable ? (
              <p className="border-2 border-[#a00000] bg-[#e8c0c0] p-2 text-[#600000]">
                Part of this line feeds on itself without ever producing a surplus, so its numbers are zero. Change one of the recipes in the loop.
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      <footer className="flex flex-col gap-2 border-t-2 border-panel-lo px-4 py-3">
        {hasPlan ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="mc-btn mc-btn-sm" onClick={copyLink}>
              {copied ? 'Link copied' : 'Copy link'}
            </button>
            {moved ? (
              <button type="button" className="mc-btn mc-btn-sm" onClick={tidy}>
                Tidy layout
              </button>
            ) : null}
            <button
              type="button"
              className="mc-btn mc-btn-sm"
              onClick={() => {
                if (window.confirm('Clear the whole plan?')) reset()
              }}
            >
              Clear plan
            </button>
          </div>
        ) : null}
        <p className="text-[9px] leading-[12px] text-ink-soft">
          NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.{' '}
          <Link href="/credits" className="underline hover:text-ink">
            Credits and licences
          </Link>
        </p>
      </footer>
    </aside>
  )
}
