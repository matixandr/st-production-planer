'use client'

import { EdgeLabelRenderer, Handle, Position, getSmoothStepPath, type EdgeProps, type NodeProps } from '@xyflow/react'
import { memo } from 'react'
import { useData } from '@/components/data-context'
import { ItemIcon, Slot, ThingTip } from '@/components/ui/slot'
import { tip } from '@/components/ui/tooltip'
import { TIERS } from '@/lib/gt'
import * as fmt from '@/lib/format'
import type { SolvedNode, SolvedSlot } from '@/lib/planner/solve'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { GRID_COLUMNS, RECIPE_WIDTH, SLOT, TERMINAL_HEIGHT, TERMINAL_WIDTH, gridRows, portOffset, portThings, recipeHeight } from './node-size'
import { useSolution } from './solution-context'

function SlotTip({ slot, input }: { slot: SolvedSlot; input: boolean }) {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  const fluid = data.isFluid(slot.thing)
  return (
    <ThingTip thing={slot.thing} accepts={input ? data.tagLabel(slot.stack.ref) : null}>
      {slot.kept ? (
        <span className="text-mc-yellow">Not used up</span>
      ) : (
        <span className="text-mc-yellow">
          {fmt.rate(slot.rate, unit, fluid)} {input ? 'needed' : 'made'}
        </span>
      )}
      {!slot.kept && slot.chance < 1 ? <span className="text-mc-gray">{fmt.compact(slot.chance * 100)}% chance per run</span> : null}
    </ThingTip>
  )
}

/** The furnace progress arrow. Fills while the node is selected, to show which machine you are looking at. */
function ProgressArrow({ active, seconds }: { active: boolean; seconds: number }) {
  const shape = 'M0 10h26V0l18 15-18 15V20H0z'
  return (
    <svg width="44" height="30" viewBox="0 0 44 30" aria-hidden className="flex-none">
      <path d={shape} fill="#8b8b8b" />
      {active ? (
        <path
          d={shape}
          fill="#ffffff"
          className="progress-arrow-fill"
          style={{ animation: `progress-fill ${Math.min(6, Math.max(0.8, seconds))}s steps(22) infinite` }}
        />
      ) : null}
    </svg>
  )
}

/** A block of slots. Empty ones are painted as a repeating background rather than as elements. */
const OVERVIEW_ICON = 96

function slotGrid(slots: React.ReactNode[], rows: number) {
  return (
    <div className="mc-slot-grid grid flex-none content-start" style={{ gridTemplateColumns: `repeat(${GRID_COLUMNS}, ${SLOT}px)`, width: GRID_COLUMNS * SLOT, height: rows * SLOT }}>
      {slots}
    </div>
  )
}

function RecipeNodeView({ node, selected }: { node: SolvedNode; selected: boolean }) {
  const data = useData()
  const { setup, recipe } = node
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const showSupply = usePlanner((s) => s.showSupply)
  const makes = usePlanner((s) => s.plan.makes)
  const rows = gridRows(node)
  const height = recipeHeight(node)
  const ports = portThings(node)
  const programmedCircuit = data.thingOf('gtceu:programmed_circuit') ?? -1
  const tier = setup.gregtech ? (setup.steam ? { name: setup.steam === 'hp' ? 'HP steam' : 'Steam', color: '#aaaaaa' } : TIERS[setup.tier]) : null
  const title = setup.thing >= 0 && setup.multiblock ? data.names[setup.thing] : recipe.type.name
  const product = node.makes[0] ?? node.outputs[0]?.thing ?? setup.thing

  const inputs = node.inputs.map((slot, i) => (
    <Slot
      key={`in-${i}`}
      thing={slot.thing}
      count={fmt.slotCount(slot.stack.amount, data.isFluid(slot.thing))}
      corner={slot.kept ? 'NC' : slot.chance < 1 ? `${fmt.compact(slot.chance * 100)}%` : undefined}
      plus={!showSupply && !slot.kept && makes[data.key(slot.thing)] === undefined && data.producerCount(slot.thing) > 0}
      tooltip={() => <SlotTip slot={slot} input />}
      onClick={slot.kept ? undefined : () => openRecipePicker(slot.thing)}
      label={`${data.names[slot.thing]}: choose how to make it`}
    />
  ))
  if (recipe.extra.c !== undefined) {
    inputs.push(
      <Slot
        key="circuit"
        thing={programmedCircuit}
        count={String(recipe.extra.c)}
        corner="NC"
        tooltip={() => (
          <div className="flex flex-col gap-[2px]">
            <span>Programmed Circuit</span>
            <span className="text-mc-yellow">Configuration {recipe.extra.c}</span>
            <span className="text-mc-gray">Not used up</span>
          </div>
        )}
      />,
    )
  }
  const outputs = node.outputs.map((slot, i) => (
    <Slot
      key={`out-${i}`}
      thing={slot.thing}
      count={fmt.slotCount(slot.stack.amount, data.isFluid(slot.thing))}
      corner={slot.chance < 1 ? `${fmt.compact(slot.chance * 100)}%` : undefined}
      tooltip={() => <SlotTip slot={slot} input={false} />}
    />
  ))

  return (
    <div
      className="mc-panel relative"
      style={{ width: RECIPE_WIDTH, height, padding: 10, outline: selected ? '2px solid #ffff55' : undefined, outlineOffset: selected ? 2 : undefined }}
    >
      {ports.inputs.map((thing, i) => (
        <Handle key={`in:${thing}`} id={`in:${thing}`} type="target" position={Position.Left} style={{ top: portOffset(i, ports.inputs.length, height) }} />
      ))}
      {ports.outputs.map((thing, i) => (
        <Handle key={`out:${thing}`} id={`out:${thing}`} type="source" position={Position.Right} style={{ top: portOffset(i, ports.outputs.length, height) }} />
      ))}

      {/* Zoomed far out, the node is just its product: see .node-overview in globals.css. */}
      <span className="node-overview absolute" style={{ left: (RECIPE_WIDTH - OVERVIEW_ICON) / 2 - 4, top: (height - OVERVIEW_ICON) / 2 - 4 }}>
        <ItemIcon thing={product} size={OVERVIEW_ICON} />
      </span>
      <div className="node-detail">
      <div className="flex items-start gap-2" style={{ height: SLOT }}>
        <span className="mc-slot">
          <ItemIcon thing={setup.thing} className="absolute top-[2px] left-[2px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate">{title}</div>
          <div className="flex items-baseline gap-2">
            {Number.isNaN(node.machines) ? (
              <span className="text-ink-soft">by hand</span>
            ) : (
              <span className={setup.ok ? '' : 'text-[#a00000]'}>{fmt.machines(node.machines)}</span>
            )}
            {tier ? (
              <span className="bg-[#2a2a2a] px-[6px]" style={{ color: tier.color }}>
                {tier.name}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="mt-[10px] flex items-center justify-between">
        {slotGrid(inputs, rows)}
        <ProgressArrow active={selected} seconds={setup.duration / 20} />
        {slotGrid(outputs, rows)}
      </div>

      <div className="mt-2 flex items-baseline justify-between gap-2 text-ink-soft">
        <span className="truncate">{setup.duration > 0 ? fmt.duration(setup.duration) : ''}</span>
        {setup.ok ? (
          <span className="truncate">{node.power > 0 ? fmt.eu(node.power) : node.steam > 0 ? `${fmt.compact(node.steam)} mB/t steam` : ''}</span>
        ) : (
          <span className="truncate text-[#a00000]">Check machine</span>
        )}
      </div>
      </div>
    </div>
  )
}

export const RecipeNode = memo(function RecipeNode({ id, selected }: NodeProps) {
  const { node } = useSolution()
  const solved = node.get(id)
  if (!solved) return null
  return <RecipeNodeView node={solved} selected={selected ?? false} />
})

const TERMINAL_LABEL = { source: 'Supply', target: 'Output', byproduct: 'Left over' } as const

export const TerminalNode = memo(function TerminalNode({ id }: NodeProps) {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const { terminal } = useSolution()
  const t = terminal.get(id)
  if (!t) return null
  const fluid = data.isFluid(t.thing)
  const craftable = t.kind === 'source' && data.producerCount(t.thing) > 0
  const dark = t.kind !== 'target'
  const accent = t.kind === 'target' ? '#007f00' : t.kind === 'byproduct' ? '#ffaa00' : '#aaaaaa'

  const body = (
    <>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
      <span className="mc-slot">
        <ItemIcon thing={t.thing} className="absolute top-[2px] left-[2px]" />
      </span>
      <span className="node-detail min-w-0 flex-1 text-left">
        <span className={`block truncate ${dark ? 'mc-shadow text-white' : ''}`}>{data.names[t.thing]}</span>
        <span className={`block truncate ${dark ? 'mc-shadow' : ''}`} style={{ color: accent }}>
          {TERMINAL_LABEL[t.kind]} {fmt.rate(t.rate, unit, fluid)}
        </span>
      </span>
    </>
  )
  const className = `relative flex items-center gap-2 px-3 ${dark ? 'border-2 border-[#000000] bg-void-lift shadow-[inset_2px_2px_0_0_#3a3550,inset_-2px_-2px_0_0_#0c0a12]' : 'mc-panel'}`
  const style = { width: TERMINAL_WIDTH, height: TERMINAL_HEIGHT }

  if (craftable) {
    return (
      <button
        type="button"
        className={`${className} nodrag cursor-pointer hover:bg-[#2c2840] focus-visible:outline-2 focus-visible:outline-mc-yellow`}
        style={style}
        onClick={() => openRecipePicker(t.thing)}
        {...tip(() => (
          <ThingTip thing={t.thing}>
            <span className="text-mc-yellow">Click to choose how to make it</span>
          </ThingTip>
        ))}
      >
        {body}
      </button>
    )
  }
  return (
    <div className={className} style={style} {...tip(() => <ThingTip thing={t.thing} />)}>
      {body}
    </div>
  )
})

export const FlowEdge = memo(function FlowEdge({ source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data: edgeData }: EdgeProps) {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  // Belts animate only next to the selected machine. Read here, not passed down, so selecting
  // a machine re-renders its own few edges instead of all of them.
  const moving = usePlanner((s) => s.selected !== null && (s.selected === source || s.selected === target))
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 0 })
  const thing = (edgeData?.thing as number | undefined) ?? -1
  const flow = (edgeData?.rate as number | undefined) ?? 0
  const fluid = thing >= 0 && data.isFluid(thing)
  return (
    <>
      <path d={path} className="flow-edge" stroke="#000000" style={{ strokeWidth: 8 }} />
      <path d={path} className="flow-edge" stroke={fluid ? '#2c4f9e' : '#5b5b5b'} />
      <path d={path} className="flow-edge-dash" data-moving={moving} stroke={fluid ? '#7fb2ff' : '#c6c6c6'} />
      {edgeData?.labelled ? (
      <EdgeLabelRenderer>
        <div
          className="nodrag nopan pointer-events-auto absolute flex items-center gap-1 border-2 border-black bg-[#14121c] px-[6px] py-[2px]"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          {...tip(() => (
            <ThingTip thing={thing}>
              <span className="text-mc-yellow">{fmt.rate(flow, unit, fluid)}</span>
            </ThingTip>
          ))}
        >
          <ItemIcon thing={thing} size={16} />
          <span className="mc-shadow whitespace-nowrap text-white">{fmt.rate(flow, unit, fluid)}</span>
        </div>
      </EdgeLabelRenderer>
      ) : null}
    </>
  )
})
