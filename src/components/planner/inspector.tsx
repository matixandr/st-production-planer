'use client'

import { AnimatePresence, motion, type Transition } from 'motion/react'
import { memo, useCallback, useMemo, type ReactNode } from 'react'
import { useData } from '@/components/data-context'
import { Slot, ThingTip } from '@/components/ui/slot'
import { MACHINE_MULTI, MACHINE_STEAM, type MachineEntry } from '@/lib/data/dataset'
import { COILS, LV, MAX_TIER, TIERS, furnaceTemperature } from '@/lib/gt'
import * as fmt from '@/lib/format'
import type { SolvedNode } from '@/lib/planner/solve'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { recipeFacts } from './recipe-row'
import { useSolution } from './solution-context'

// Every edit to the plan brings a new solution, and the inspector reads it. The solver hands back
// the same node object while the machine's numbers stay the same, so the panel is memoized on it;
// inside, chips and item rows are memoized on plain values, so a setting that only changes the
// machine count (tier, parallels, coil) re-renders the numbers box and the chips that changed,
// not the rows of items.

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-ink-soft">{label}</span>
      {children}
    </div>
  )
}

/**
 * A toggle button. Memoized, and like Slot's `onPick` it calls `onPick(value)`, so one stable
 * function serves a whole row of chips and a click re-renders only the chips whose state changed.
 */
const Chip = memo(function Chip({
  value = 0,
  pressed,
  disabled,
  onPick,
  children,
  color,
}: {
  value?: number
  pressed: boolean
  disabled?: boolean
  onPick: (value: number) => void
  children: ReactNode
  color?: string
}) {
  return (
    <button type="button" className="mc-btn mc-btn-sm" data-pressed={pressed} aria-pressed={pressed} disabled={disabled} onClick={() => onPick(value)} style={color && !disabled ? { color } : undefined}>
      {children}
    </button>
  )
})

const MachineSettings = memo(function MachineSettings({ node }: { node: SolvedNode }) {
  const data = useData()
  const configure = usePlanner((s) => s.configure)
  const config = usePlanner((s) => s.plan.nodes[node.recipe.id])
  const { recipe, setup } = node
  const id = recipe.id
  const perfect = config?.perfect === true
  // One handler per kind of chip, kept while the same recipe is shown (see Chip). A multiblock
  // slot calls pickMachine with its own thing.
  const pickMachine = useCallback((thing: number) => configure(id, { machine: data.key(thing) }), [configure, id, data])
  const pickStation = useCallback(() => configure(id, { machine: 'station' }), [configure, id])
  const pickTier = useCallback((tier: number) => configure(id, { tier }), [configure, id])
  const pickCoil = useCallback((coil: number) => configure(id, { coil }), [configure, id])
  const togglePerfect = useCallback(() => configure(id, { perfect: perfect ? undefined : true }), [configure, id, perfect])

  const machines = recipe.type.machines
  if (machines.length === 0) return null

  const steam = (m: MachineEntry) => (m[2] & MACHINE_STEAM) !== 0
  const multi = (m: MachineEntry) => (m[2] & MACHINE_MULTI) !== 0
  const singles = machines.filter((m) => !steam(m) && !multi(m))
  const steams = machines.filter((m) => steam(m) && !multi(m))
  const multis = machines.filter(multi)
  const minimum = Math.max(LV, setup.recipeTier)
  const usingStation = config?.machine === 'station'

  return (
    <>
      {singles.length > 0 || steams.length > 0 || recipe.type.proxy ? (
        <Field label={singles.length > 0 ? 'Machine tier' : 'Machine'}>
          <div className="flex flex-wrap gap-1">
            {recipe.type.proxy ? (
              <Chip pressed={usingStation} onPick={pickStation}>
                {recipe.type.name === 'Smelting' ? 'Furnace' : 'No power'}
              </Chip>
            ) : null}
            {steams.map((m) => (
              <Chip key={m[0]} value={m[0]} pressed={!usingStation && setup.thing === m[0]} disabled={setup.recipeTier > LV} onPick={pickMachine}>
                {m[1] >= 1 ? 'HP steam' : 'Steam'}
              </Chip>
            ))}
            {singles.map((m) => (
              <Chip key={m[0]} value={m[0]} pressed={!usingStation && setup.thing === m[0]} disabled={m[1] < minimum} onPick={pickMachine} color={TIERS[m[1]].color}>
                {TIERS[m[1]].name}
              </Chip>
            ))}
          </div>
        </Field>
      ) : null}

      {multis.length > 0 ? (
        <Field label={singles.length > 0 ? 'Or a multiblock' : 'Multiblock'}>
          <div className="flex flex-wrap">
            {multis.map((m) => (
              <Slot key={m[0]} thing={m[0]} selected={!usingStation && setup.thing === m[0]} onPick={pickMachine} />
            ))}
          </div>
        </Field>
      ) : null}

      {setup.tierIsFree ? (
        <>
          <Field label="Voltage">
            <div className="flex flex-wrap gap-1">
              {TIERS.map((tier, t) =>
                t >= LV && t <= MAX_TIER ? (
                  <Chip key={tier.name} value={t} pressed={setup.tier === t} disabled={t < minimum} onPick={pickTier} color={tier.color}>
                    {tier.name}
                  </Chip>
                ) : null,
              )}
            </div>
          </Field>
          <div className="flex flex-wrap items-end gap-4">
            <Field label="Parallel recipes">
              <input
                className="mc-input min-h-[36px] w-[96px] px-2 py-1 text-right"
                inputMode="numeric"
                aria-label="Recipes run at once in each machine"
                // The plan's own setting first: the solved setup is the same number once the solver
                // catches up, but it may lag a render behind, and a field showing that stale value
                // would undo a keystroke typed meanwhile ("13", Backspace, "4" became "134").
                value={config?.parallel ?? setup.parallel}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value))
                  configure(id, { parallel: Number.isFinite(n) && n >= 1 ? Math.min(n, 4096) : 1 })
                }}
              />
            </Field>
            <Chip pressed={perfect} onPick={togglePerfect}>
              Perfect overclock
            </Chip>
          </div>
        </>
      ) : null}

      {setup.coil !== null && recipe.extra.t !== undefined ? (
        <Field label={`Coil (recipe needs ${recipe.extra.t} K)`}>
          <div className="flex flex-wrap gap-1">
            {COILS.map((coil, i) => (
              <Chip key={coil.name} value={i} pressed={setup.coil === i} disabled={furnaceTemperature(coil, setup.tier) < recipe.extra.t!} onPick={pickCoil}>
                {coil.name}
              </Chip>
            ))}
          </div>
        </Field>
      ) : null}
    </>
  )
})

/**
 * One ingredient. Memoized on plain values: the solved slot is a new object after most edits, but
 * its thing, rate text and buttons rarely change, and then the row (with its slot) skips the render.
 */
const InputRow = memo(function InputRow({
  thing,
  tag,
  text,
  alternatives,
  action,
}: {
  thing: number
  /** The recipe's ingredient reference: negative for "any of" a tag. */
  tag: number
  text: string
  alternatives: number
  /** Label of the recipe button, or null when the ingredient cannot or need not be made. */
  action: 'Make' | 'Change' | null
}) {
  const data = useData()
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const openOptionPicker = useUi((s) => s.openOptionPicker)
  // Kept while the ingredient is the same, so the memoized slot does not re-render with the row.
  const tooltip = useCallback(() => <ThingTip thing={thing} accepts={data.tagLabel(tag)} />, [data, thing, tag])
  return (
    <li className="flex items-center gap-2">
      <Slot thing={thing} tooltip={tooltip} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{data.names[thing]}</span>
        <span className="block truncate text-ink-soft">{text}</span>
      </span>
      {alternatives > 1 ? (
        <button type="button" className="mc-btn mc-btn-sm" onClick={() => openOptionPicker(tag)}>
          1 of {alternatives}
        </button>
      ) : null}
      {action ? (
        <button type="button" className="mc-btn mc-btn-sm" onClick={() => openRecipePicker(thing)}>
          {action}
        </button>
      ) : null}
    </li>
  )
})

/** One product, memoized on its thing and rate text like InputRow. */
const OutputRow = memo(function OutputRow({ thing, text }: { thing: number; text: string }) {
  const data = useData()
  return (
    <li className="flex items-center gap-2">
      <Slot thing={thing} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{data.names[thing]}</span>
        <span className="block truncate text-ink-soft">{text}</span>
      </span>
    </li>
  )
})

/**
 * Everything about one machine. Memoized on the solved node, which the solver keeps while the
 * machine's numbers are the same: an edit elsewhere in the plan then skips the whole panel. The unit
 * and the plan's recipe choices come from the store, so a change to those still reaches it.
 */
const Body = memo(function Body({ node }: { node: SolvedNode }) {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  const makes = usePlanner((s) => s.plan.makes)
  const removeNode = usePlanner((s) => s.removeNode)
  const select = usePlanner((s) => s.select)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const { recipe, setup } = node
  const facts = useMemo(() => recipeFacts(recipe).filter((f) => !f.color), [recipe])

  return (
    <>
      <div className="flex items-start gap-2">
        <Slot thing={setup.thing} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate">{setup.thing >= 0 && setup.gregtech ? data.names[setup.thing] : recipe.type.name}</h2>
          {setup.thing >= 0 && setup.gregtech ? <p className="truncate text-ink-soft">{recipe.type.name} recipe</p> : null}
        </div>
        <button type="button" className="mc-btn mc-btn-sm" onClick={() => select(null)}>
          Close
        </button>
      </div>

      {!setup.ok ? <p className="border-2 border-bad bg-bad-bg p-2 text-[#ffc9c9]">{setup.problem}</p> : null}

      <div className="mc-inset flex flex-col gap-1 p-3 text-white">
        {Number.isNaN(node.machines) ? (
          <div className="mc-shadow">Made by hand, so there is no machine count.</div>
        ) : (
          <div className="mc-shadow flex justify-between gap-2">
            <span>Machines</span>
            <span className="text-mc-yellow">
              {fmt.compact(node.machines)} (build {Math.max(1, Math.ceil(node.machines - 1e-6))})
            </span>
          </div>
        )}
        {setup.duration > 0 ? (
          <div className="mc-shadow flex justify-between gap-2">
            <span>One run</span>
            <span>
              {fmt.duration(setup.duration)}
              {setup.overclocks > 0 ? `, ${setup.overclocks} overclock${setup.overclocks > 1 ? 's' : ''}` : ''}
            </span>
          </div>
        ) : null}
        {setup.eut > 0 ? (
          <div className="mc-shadow flex justify-between gap-2">
            <span>Each machine</span>
            <span>
              {fmt.eu(setup.eut * setup.parallel)}, {fmt.compact((setup.eut * setup.parallel) / TIERS[setup.tier].voltage)} A
            </span>
          </div>
        ) : null}
        {node.power > 0 ? (
          <div className="mc-shadow flex justify-between gap-2">
            <span>Average draw</span>
            <span>{fmt.eu(node.power)}</span>
          </div>
        ) : null}
        {node.steam > 0 ? (
          <div className="mc-shadow flex justify-between gap-2">
            <span>Steam</span>
            <span>{fmt.compact(node.steam)} mB/t</span>
          </div>
        ) : null}
        {facts.length > 0 ? <div className="mc-shadow text-mc-gray">{facts.map((f) => f.text).join(', ')}</div> : null}
      </div>

      <MachineSettings node={node} />

      <Field label="Goes in">
        <ul className="flex flex-col gap-1">
          {node.inputs.map((slot, i) => (
            <InputRow
              key={i}
              thing={slot.thing}
              tag={slot.stack.ref}
              text={slot.kept ? 'not used up' : fmt.rate(slot.rate, unit, data.isFluid(slot.thing))}
              alternatives={slot.stack.ref < 0 ? data.options(slot.stack.ref).length : 1}
              action={!slot.kept && data.producerCount(slot.thing) > 0 ? (makes[data.key(slot.thing)] !== undefined ? 'Change' : 'Make') : null}
            />
          ))}
          {node.inputs.length === 0 ? <li className="text-ink-soft">Nothing.</li> : null}
        </ul>
      </Field>

      <Field label="Comes out">
        <ul className="flex flex-col gap-1">
          {node.outputs.map((slot, i) => (
            <OutputRow
              key={i}
              thing={slot.thing}
              text={`${fmt.rate(slot.rate, unit, data.isFluid(slot.thing))}${slot.chance < 1 ? `, ${fmt.compact(slot.chance * 100)}% chance` : ''}`}
            />
          ))}
        </ul>
      </Field>

      <div className="flex flex-wrap gap-2">
        {node.makes.length > 0 ? (
          <button type="button" className="mc-btn" onClick={() => openRecipePicker(node.makes[0])}>
            Change recipe
          </button>
        ) : null}
        <button type="button" className="mc-btn" onClick={() => removeNode(data, recipe.id)}>
          Remove
        </button>
      </div>
      <p className="text-[9px] leading-[12px] break-all text-ink-soft">{recipe.id}</p>
    </>
  )
})

// Module constants, not inline objects: motion compares them on each render of the panel.
const ENTER = { x: 40, opacity: 0 }
const SHOWN = { x: 0, opacity: 1 }
const SLIDE: Transition = { duration: 0.14, ease: 'easeOut' }

/**
 * The sliding panel. Memoized on the solved node, so a new solution that leaves this machine alone
 * stops at Inspector and does not re-render the animation wrappers. When the node goes away,
 * AnimatePresence keeps showing the last one while the panel slides out.
 */
const Panel = memo(function Panel({ node }: { node: SolvedNode | undefined }) {
  return (
    <AnimatePresence>
      {node ? (
        <motion.aside
          key="inspector"
          aria-label="Machine settings"
          className="mc-panel absolute top-3 right-3 bottom-3 z-20 flex w-[420px] max-w-[calc(100%-24px)] flex-col gap-4 overflow-y-auto p-4"
          initial={ENTER}
          animate={SHOWN}
          exit={ENTER}
          transition={SLIDE}
        >
          <Body node={node} />
        </motion.aside>
      ) : null}
    </AnimatePresence>
  )
})

/** Settings for the machine you clicked: tier, parallels, coils, and what flows through it. */
export function Inspector() {
  const selected = usePlanner((s) => s.selected)
  const { node } = useSolution()
  return <Panel node={selected ? node.get(selected) : undefined} />
}
