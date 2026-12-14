'use client'

import Link from 'next/link'
import { memo, useCallback, useState, type ReactNode } from 'react'
import { useData } from '@/components/data-context'
import { Slot, ThingTip } from '@/components/ui/slot'
import { TIERS } from '@/lib/gt'
import * as fmt from '@/lib/format'
import { UNIT_LABEL, UNIT_SECONDS, type RateUnit, type Target } from '@/lib/planner/plan'
import { encodePlan } from '@/lib/planner/share'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { useSolution } from './solution-context'

// The sidebar lists every supply, leftover and machine of the plan: hundreds of rows, each with a
// slot and an icon, on a big plan. So it is cut into parts that each subscribe to only what they
// show. Dragging a machine (which rewrites plan.positions) or selecting one reaches none of them,
// and the rows are memoized on plain values (a thing, a formatted rate), so after a solve only the
// rows whose text changed render again.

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

/**
 * One wanted item. Memoized: changing one rate gives only that target a new object (the store
 * keeps the others), so the other rows skip the render.
 */
const TargetRow = memo(function TargetRow({ target, unit }: { target: Target; unit: RateUnit }) {
  const data = useData()
  const setTargetRate = usePlanner((s) => s.setTargetRate)
  const removeTarget = usePlanner((s) => s.removeTarget)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const thing = data.thingOf(target.thing)
  // Kept for the row's life, so typing a rate does not re-render the slot and its icon.
  const tooltip = useCallback(
    () =>
      thing === undefined ? null : (
        <ThingTip thing={thing}>
          <span className="text-mc-yellow">Click to change its recipe</span>
        </ThingTip>
      ),
    [thing],
  )
  if (thing === undefined) {
    return (
      <li className="flex items-center justify-between gap-2">
        <span className="truncate text-bad">{target.thing} is not in this pack version</span>
        <button type="button" className="mc-btn mc-btn-sm" onClick={() => removeTarget(data, target.thing)}>
          Remove
        </button>
      </li>
    )
  }
  const fluid = data.isFluid(thing)
  return (
    <li className="flex items-center gap-2">
      <Slot thing={thing} onPick={openRecipePicker} label={`${data.names[thing]}: choose recipe`} tooltip={tooltip} />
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
})

/**
 * A supply, leftover or machine row. Memoized on plain values: a solve hands out new terminal
 * objects, but a row whose thing and text are the same skips the render. `onPick` is one shared
 * function (the picker's opener), which the slot calls with the row's thing.
 */
const ThingLine = memo(function ThingLine({ thing, text, onPick, hint }: { thing: number; text: string; onPick?: (thing: number) => void; hint?: string }) {
  const data = useData()
  // Only changes with the thing or hint, so a new rate leaves the slot and its icon alone.
  const tooltip = useCallback(() => <ThingTip thing={thing}>{hint ? <span className="text-mc-yellow">{hint}</span> : null}</ThingTip>, [thing, hint])
  return (
    <li className="flex items-center gap-2">
      <Slot thing={thing} onPick={onPick} tooltip={tooltip} />
      <span className="min-w-0 flex-1 truncate">{data.names[thing]}</span>
      <span className="flex-none">{text}</span>
    </li>
  )
})

const UNITS: RateUnit[] = ['s', 'min', 'h']
const MAKE_HINT = 'Click to choose how to make it'

/** Targets and the unit buttons. Reads the targets array, which a drag or a solve does not touch. */
function Produce() {
  const targets = usePlanner((s) => s.plan.targets)
  const unit = usePlanner((s) => s.unit)
  const setUnit = usePlanner((s) => s.setUnit)
  const openItemPicker = useUi((s) => s.openItemPicker)
  return (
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
      {targets.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {targets.map((target) => (
            <TargetRow key={target.thing} target={target} unit={unit} />
          ))}
        </ul>
      ) : null}
      <button type="button" className="mc-btn" onClick={openItemPicker}>
        Add item
      </button>
    </Section>
  )
}

/**
 * Power, supplies, leftovers and machines: everything worked out by the solver. The only part that
 * reads the solution, so it alone renders when a new one arrives (the rows inside only if their text
 * changed).
 */
function Summary() {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  const expandInputs = usePlanner((s) => s.expandInputs)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const { solution } = useSolution()

  const supplies = solution.terminals.filter((t) => t.kind === 'source').sort((a, b) => b.rate - a.rate)
  const leftovers = solution.terminals.filter((t) => t.kind === 'byproduct').sort((a, b) => b.rate - a.rate)
  const expandable = supplies.some((t) => data.producerCount(t.thing) > 0)

  return (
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
                  onPick={craftable ? openRecipePicker : undefined}
                  hint={craftable ? MAKE_HINT : undefined}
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
        <p className="border-2 border-bad bg-bad-bg p-2 text-[#ffc9c9]">
          Part of this line feeds on itself without ever producing a surplus, so its numbers are zero. Change one of the recipes in the loop.
        </p>
      ) : null}
    </>
  )
}

/**
 * "Copy link". Its own component so the label switching to "Link copied" and back re-renders this
 * button only. The plan is read when clicked rather than subscribed to: it changes on every drag
 * and edit, and the button does not care until it is pressed.
 */
function CopyLinkButton() {
  const [copied, setCopied] = useState(false)
  const copyLink = async () => {
    const url = `${window.location.origin}${window.location.pathname}#p=${encodePlan(usePlanner.getState().plan)}`
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      window.prompt('Copy this link', url)
    }
  }
  return (
    <button type="button" className="mc-btn mc-btn-sm" onClick={copyLink}>
      {copied ? 'Link copied' : 'Copy link'}
    </button>
  )
}

function PlanActions() {
  const reset = usePlanner((s) => s.reset)
  const tidy = usePlanner((s) => s.tidy)
  // A boolean rather than the positions: every drop of a dragged machine writes new positions, but
  // only the first one changes whether "Tidy layout" is shown.
  const moved = usePlanner((s) => Object.keys(s.plan.positions).length > 0)
  return (
    <div className="flex flex-wrap gap-2">
      <CopyLinkButton />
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
  )
}

export function Sidebar() {
  const data = useData()
  // Whether there is a plan at all is the only thing this frame needs; the parts below subscribe to
  // their own data, so a rate change or a new solution does not re-render the frame.
  const hasPlan = usePlanner((s) => s.plan.targets.length > 0)

  return (
    <aside className="mc-panel z-10 flex w-full flex-none flex-col max-lg:max-h-[46%] lg:h-full lg:w-[400px]">
      <header className="flex flex-col gap-1 px-4 pt-4 pb-3">
        <h1>Star Technology Planner</h1>
        <p className="text-ink-soft">
          {data.recipeCount.toLocaleString('en-US')} recipes, pack data from {data.generated}
        </p>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4">
        <Produce />
        {hasPlan ? <Summary /> : null}
      </div>

      <footer className="flex flex-col gap-2 border-t-2 border-panel-lo px-4 py-3">
        {hasPlan ? <PlanActions /> : null}
        <p className="text-[9px] leading-[12px] text-ink-soft">
          NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.{' '}
          <Link href="/credits" prefetch={false} className="underline hover:text-ink">
            Credits and licences
          </Link>
        </p>
      </footer>
    </aside>
  )
}
