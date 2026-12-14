'use client'

import { AnimatePresence, motion } from 'motion/react'
import type { ReactNode } from 'react'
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

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-ink-soft">{label}</span>
      {children}
    </div>
  )
}

function Chip({ pressed, disabled, onClick, children, color }: { pressed: boolean; disabled?: boolean; onClick: () => void; children: ReactNode; color?: string }) {
  return (
    <button type="button" className="mc-btn mc-btn-sm" data-pressed={pressed} aria-pressed={pressed} disabled={disabled} onClick={onClick} style={color && !disabled ? { color } : undefined}>
      {children}
    </button>
  )
}

function MachineSettings({ node }: { node: SolvedNode }) {
  const data = useData()
  const configure = usePlanner((s) => s.configure)
  const config = usePlanner((s) => s.plan.nodes[node.recipe.id])
  const { recipe, setup } = node
  const machines = recipe.type.machines
  if (machines.length === 0) return null

  const id = recipe.id
  const steam = (m: MachineEntry) => (m[2] & MACHINE_STEAM) !== 0
  const multi = (m: MachineEntry) => (m[2] & MACHINE_MULTI) !== 0
  const singles = machines.filter((m) => !steam(m) && !multi(m))
  const steams = machines.filter((m) => steam(m) && !multi(m))
  const multis = machines.filter(multi)
  const minimum = Math.max(LV, setup.recipeTier)
  const usingStation = config?.machine === 'station'
  const pick = (m: MachineEntry) => configure(id, { machine: data.key(m[0]) })

  return (
    <>
      {singles.length > 0 || steams.length > 0 || recipe.type.proxy ? (
        <Field label={singles.length > 0 ? 'Machine tier' : 'Machine'}>
          <div className="flex flex-wrap gap-1">
            {recipe.type.proxy ? (
              <Chip pressed={usingStation} onClick={() => configure(id, { machine: 'station' })}>
                {recipe.type.name === 'Smelting' ? 'Furnace' : 'No power'}
              </Chip>
            ) : null}
            {steams.map((m) => (
              <Chip key={m[0]} pressed={!usingStation && setup.thing === m[0]} disabled={setup.recipeTier > LV} onClick={() => pick(m)}>
                {m[1] >= 1 ? 'HP steam' : 'Steam'}
              </Chip>
            ))}
            {singles.map((m) => (
              <Chip key={m[0]} pressed={!usingStation && setup.thing === m[0]} disabled={m[1] < minimum} onClick={() => pick(m)} color={TIERS[m[1]].color}>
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
              <Slot key={m[0]} thing={m[0]} selected={!usingStation && setup.thing === m[0]} onClick={() => pick(m)} />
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
                  <Chip key={tier.name} pressed={setup.tier === t} disabled={t < minimum} onClick={() => configure(id, { tier: t })} color={tier.color}>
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
                value={setup.parallel}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value))
                  configure(id, { parallel: Number.isFinite(n) && n >= 1 ? Math.min(n, 4096) : 1 })
                }}
              />
            </Field>
            <Chip pressed={config?.perfect === true} onClick={() => configure(id, { perfect: config?.perfect ? undefined : true })}>
              Perfect overclock
            </Chip>
          </div>
        </>
      ) : null}

      {setup.coil !== null && recipe.extra.t !== undefined ? (
        <Field label={`Coil (recipe needs ${recipe.extra.t} K)`}>
          <div className="flex flex-wrap gap-1">
            {COILS.map((coil, i) => (
              <Chip key={coil.name} pressed={setup.coil === i} disabled={furnaceTemperature(coil, setup.tier) < recipe.extra.t!} onClick={() => configure(id, { coil: i })}>
                {coil.name}
              </Chip>
            ))}
          </div>
        </Field>
      ) : null}
    </>
  )
}

function Body({ node }: { node: SolvedNode }) {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  const makes = usePlanner((s) => s.plan.makes)
  const removeNode = usePlanner((s) => s.removeNode)
  const select = usePlanner((s) => s.select)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const openOptionPicker = useUi((s) => s.openOptionPicker)
  const { recipe, setup } = node
  const facts = recipeFacts(recipe).filter((f) => !f.color)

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

      {!setup.ok ? <p className="border-2 border-[#a00000] bg-[#e8c0c0] p-2 text-[#600000]">{setup.problem}</p> : null}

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
          {node.inputs.map((slot, i) => {
            const fluid = data.isFluid(slot.thing)
            const made = makes[data.key(slot.thing)] !== undefined
            const craftable = data.producerCount(slot.thing) > 0
            const alternatives = slot.stack.ref < 0 ? data.options(slot.stack.ref).length : 1
            return (
              <li key={i} className="flex items-center gap-2">
                <Slot thing={slot.thing} tooltip={() => <ThingTip thing={slot.thing} accepts={data.tagLabel(slot.stack.ref)} />} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{data.names[slot.thing]}</span>
                  <span className="block truncate text-ink-soft">{slot.kept ? 'not used up' : fmt.rate(slot.rate, unit, fluid)}</span>
                </span>
                {alternatives > 1 ? (
                  <button type="button" className="mc-btn mc-btn-sm" onClick={() => openOptionPicker(slot.stack.ref)}>
                    1 of {alternatives}
                  </button>
                ) : null}
                {!slot.kept && craftable ? (
                  <button type="button" className="mc-btn mc-btn-sm" onClick={() => openRecipePicker(slot.thing)}>
                    {made ? 'Change' : 'Make'}
                  </button>
                ) : null}
              </li>
            )
          })}
          {node.inputs.length === 0 ? <li className="text-ink-soft">Nothing.</li> : null}
        </ul>
      </Field>

      <Field label="Comes out">
        <ul className="flex flex-col gap-1">
          {node.outputs.map((slot, i) => (
            <li key={i} className="flex items-center gap-2">
              <Slot thing={slot.thing} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{data.names[slot.thing]}</span>
                <span className="block truncate text-ink-soft">
                  {fmt.rate(slot.rate, unit, data.isFluid(slot.thing))}
                  {slot.chance < 1 ? `, ${fmt.compact(slot.chance * 100)}% chance` : ''}
                </span>
              </span>
            </li>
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
}

/** Settings for the machine you clicked: tier, parallels, coils, and what flows through it. */
export function Inspector() {
  const selected = usePlanner((s) => s.selected)
  const { node } = useSolution()
  const solved = selected ? node.get(selected) : undefined
  return (
    <AnimatePresence>
      {solved ? (
        <motion.aside
          key="inspector"
          aria-label="Machine settings"
          className="mc-panel absolute top-3 right-3 bottom-3 z-20 flex w-[420px] max-w-[calc(100%-24px)] flex-col gap-4 overflow-y-auto p-4"
          initial={{ x: 40, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 40, opacity: 0 }}
          transition={{ duration: 0.14, ease: 'easeOut' }}
        >
          <Body node={solved} />
        </motion.aside>
      ) : null}
    </AnimatePresence>
  )
}
