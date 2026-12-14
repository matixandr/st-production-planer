'use client'

import { memo } from 'react'
import { useData } from '@/components/data-context'
import { ItemIcon, Slot, ThingTip } from '@/components/ui/slot'
import { FULL_CHANCE, type Recipe } from '@/lib/data/dataset'
import { TIERS, tierOfVoltage } from '@/lib/gt'
import * as fmt from '@/lib/format'
import { baseEut } from '@/lib/planner/machine'

/** Short facts about a recipe that decide whether you can run it: voltage, time, special needs. */
export function recipeFacts(recipe: Recipe): { text: string; color?: string }[] {
  const facts: { text: string; color?: string }[] = []
  const eut = baseEut(recipe, recipe.type.machines.length > 0)
  if (recipe.eut < 0) facts.push({ text: `Generates ${fmt.eu(-recipe.eut)}`, color: '#55ff55' })
  else if (eut > 0) {
    const tier = TIERS[tierOfVoltage(eut)]
    facts.push({ text: tier.name, color: tier.color })
    facts.push({ text: fmt.eu(eut) })
  }
  if (recipe.duration > 0) facts.push({ text: fmt.duration(recipe.duration) })
  const x = recipe.extra
  if (x.c !== undefined) facts.push({ text: `Circuit ${x.c}` })
  if (x.t) facts.push({ text: `${x.t} K` })
  if (x.cr) facts.push({ text: x.cr === 2 ? 'Sterile cleanroom' : 'Cleanroom' })
  if (x.eu0) facts.push({ text: `${fmt.compact(x.eu0)} EU to start` })
  if (x.cwu) facts.push({ text: `${x.cwu} CWU/t` })
  if (x.res) facts.push({ text: 'Needs research' })
  if (x.dim) facts.push({ text: x.dim.replace(/^.*:/, '').replace(/_/g, ' ') })
  if (x.heat) facts.push({ text: x.heat === 2 ? 'Superheated' : 'Heated' })
  if (x.wet) facts.push({ text: 'Waterlogged' })
  if (x.rc) facts.push({ text: 'Recycling' })
  return facts
}

/**
 * A recipe the way a recipe viewer shows it: machine, what goes in, what comes out.
 *
 * Memoized: a recipe list shows over a hundred of these, and its props are a recipe (the dataset
 * keeps one object per recipe) and a number, so a row only renders again for another recipe. That
 * also covers the input slots below, whose tooltips are new functions on every render.
 */
export const RecipeRow = memo(function RecipeRow({ recipe, highlight }: { recipe: Recipe; highlight?: number }) {
  const data = useData()
  const circuit = data.thingOf('gtceu:programmed_circuit') ?? -1
  return (
    <div className="flex flex-col gap-2 text-left">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-2">
          <ItemIcon thing={recipe.type.icon} size={16} />
          <span>{recipe.type.name}</span>
        </span>
        {recipeFacts(recipe).map((fact, i) => (
          <span key={i} className={fact.color ? 'bg-well px-[6px]' : 'text-ink-soft'} style={fact.color ? { color: fact.color } : undefined}>
            {fact.text}
          </span>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <div className="flex flex-wrap">
          {recipe.inputs.map((stack, i) => {
            const thing = data.options(stack.ref)[0]
            return (
              <Slot
                key={i}
                thing={thing}
                count={fmt.slotCount(stack.amount, data.isFluid(thing))}
                corner={stack.chance === 0 ? 'NC' : stack.chance < FULL_CHANCE ? `${fmt.compact(stack.chance / 100)}%` : undefined}
                tooltip={() => (
                  <ThingTip thing={thing} accepts={data.tagLabel(stack.ref)}>
                    {stack.ref < 0 && !data.tagLabel(stack.ref) ? <span className="text-mc-gray">One of {data.options(stack.ref).length} items</span> : null}
                    {stack.chance === 0 ? <span className="text-mc-yellow">Not used up</span> : null}
                  </ThingTip>
                )}
              />
            )
          })}
          {recipe.extra.c !== undefined ? <Slot thing={circuit} count={String(recipe.extra.c)} corner="NC" /> : null}
          {recipe.inputs.length === 0 && recipe.extra.c === undefined ? <span className="px-1 text-ink-soft">nothing</span> : null}
        </div>
        <svg width="22" height="16" viewBox="0 0 22 16" aria-hidden className="flex-none">
          <path d="M0 5h13V0l9 8-9 8v-5H0z" fill="#7d7b90" />
        </svg>
        <div className="flex flex-wrap">
          {recipe.outputs.map((stack, i) => (
            <Slot
              key={i}
              thing={stack.ref}
              count={fmt.slotCount(stack.amount, data.isFluid(stack.ref))}
              corner={stack.chance < FULL_CHANCE ? `${fmt.compact(stack.chance / 100)}%` : undefined}
              selected={stack.ref === highlight}
            />
          ))}
        </div>
      </div>
    </div>
  )
})
