'use client'

import { EdgeLabelRenderer, Handle, Position, getSmoothStepPath, type EdgeProps, type NodeProps } from '@xyflow/react'
import { memo, useMemo } from 'react'
import { useData } from '@/components/data-context'
import { ItemIcon, Slot, ThingTip } from '@/components/ui/slot'
import { tip } from '@/components/ui/tooltip'
import { TIERS } from '@/lib/gt'
import * as fmt from '@/lib/format'
import type { Plan } from '@/lib/planner/plan'
import type { SolvedNode, TerminalKind } from '@/lib/planner/solve'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { GRID_COLUMNS, RECIPE_WIDTH, SLOT, TERMINAL_HEIGHT, TERMINAL_WIDTH, gridRows, portOffset, portThings, recipeHeight } from './node-size'
import { useSolution } from './solution-context'

// Rendering budget: a plan change that keeps the graph's structure (a rate, a machine tier) gives
// each machine one render of RecipeNodeView, and nothing below it re-renders unless what it shows
// changed. Slot, ItemIcon, Port and ProgressArrow are memoized and get only plain values or
// functions that keep their identity, so they skip; a belt re-renders only its rate label.

/**
 * Tooltip of a slot on a machine. It looks the slot up in the current solution when it is drawn,
 * so the function that creates it never has to change and the slot itself does not re-render
 * when only the rate in its tooltip did. It also stays current while shown.
 */
function SlotTip({ nodeKey, index, input }: { nodeKey: string; index: number; input: boolean }) {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  const solved = useSolution().node.get(nodeKey)
  const slot = (input ? solved?.inputs : solved?.outputs)?.[index]
  if (!slot) return null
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

function slotTip(nodeKey: string, index: number, input: boolean) {
  return function tooltip() {
    return <SlotTip nodeKey={nodeKey} index={index} input={input} />
  }
}

/** One tooltip function per slot of a machine, the same objects on every render (see SlotTip). */
function useSlotTips(nodeKey: string, inputs: number, outputs: number) {
  return useMemo(
    () => ({
      inputs: Array.from({ length: inputs }, (_, i) => slotTip(nodeKey, i, true)),
      outputs: Array.from({ length: outputs }, (_, i) => slotTip(nodeKey, i, false)),
    }),
    [nodeKey, inputs, outputs],
  )
}

function CircuitTip({ config }: { config: number }) {
  return (
    <div className="flex flex-col gap-[2px]">
      <span>Programmed Circuit</span>
      <span className="text-mc-yellow">Configuration {config}</span>
      <span className="text-mc-gray">Not used up</span>
    </div>
  )
}

function circuitTipOf(config: number) {
  return function tooltip() {
    return <CircuitTip config={config} />
  }
}

/** The furnace progress arrow. Fills while the node is selected, to show which machine you are looking at. */
const ProgressArrow = memo(function ProgressArrow({ active, seconds }: { active: boolean; seconds: number }) {
  const shape = 'M0 10h26V0l18 15-18 15V20H0z'
  return (
    <svg width="44" height="30" viewBox="0 0 44 30" aria-hidden className="flex-none">
      <path d={shape} fill="#5a586e" />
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
})

/**
 * One connection point on a machine's edge. Handle is memoized by React Flow, but its position
 * comes in a style object that would be new on every render; this takes the number instead.
 */
const Port = memo(function Port({ id, type, top }: { id: string; type: 'source' | 'target'; top: number }) {
  return <Handle id={id} type={type} position={type === 'target' ? Position.Left : Position.Right} style={{ top }} />
})

/** A block of slots. Empty ones are painted as a repeating background rather than as elements. */
const OVERVIEW_ICON = 96

function slotGrid(slots: React.ReactNode[], rows: number) {
  return (
    <div className="mc-slot-grid grid flex-none content-start" style={{ gridTemplateColumns: `repeat(${GRID_COLUMNS}, ${SLOT}px)`, width: GRID_COLUMNS * SLOT, height: rows * SLOT }}>
      {slots}
    </div>
  )
}

const RecipeNodeView = memo(function RecipeNodeView({ node, selected, makes }: { node: SolvedNode; selected: boolean; makes: Plan['makes'] }) {
  const data = useData()
  const { setup, recipe } = node
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const showSupply = usePlanner((s) => s.showSupply)
  const tips = useSlotTips(node.key, node.inputs.length, node.outputs.length)
  const circuit = recipe.extra.c
  const circuitTip = useMemo(() => (circuit === undefined ? undefined : circuitTipOf(circuit)), [circuit])
  const rows = gridRows(node)
  const height = recipeHeight(node)
  const ports = portThings(node)
  const programmedCircuit = data.thingOf('gtceu:programmed_circuit') ?? -1
  const tier = setup.gregtech ? (setup.steam ? { name: setup.steam === 'hp' ? 'HP steam' : 'Steam', color: '#aaaaaa' } : TIERS[setup.tier]) : null
  const title = setup.thing >= 0 && setup.multiblock ? data.names[setup.thing] : recipe.type.name
  const product = node.makes[0] ?? node.outputs[0]?.thing ?? setup.thing

  // `onPick` gets the slot's own item, so the one picker function serves every slot.
  const inputs = node.inputs.map((slot, i) => (
    <Slot
      key={`in-${i}`}
      thing={slot.thing}
      count={fmt.slotCount(slot.stack.amount, data.isFluid(slot.thing))}
      corner={slot.kept ? 'NC' : slot.chance < 1 ? `${fmt.compact(slot.chance * 100)}%` : undefined}
      plus={!showSupply && !slot.kept && makes[data.key(slot.thing)] === undefined && data.producerCount(slot.thing) > 0}
      tooltip={tips.inputs[i]}
      onPick={slot.kept ? undefined : openRecipePicker}
      label={`${data.names[slot.thing]}: choose how to make it`}
    />
  ))
  if (circuit !== undefined) {
    inputs.push(<Slot key="circuit" thing={programmedCircuit} count={String(circuit)} corner="NC" tooltip={circuitTip} />)
  }
  const outputs = node.outputs.map((slot, i) => (
    <Slot
      key={`out-${i}`}
      thing={slot.thing}
      count={fmt.slotCount(slot.stack.amount, data.isFluid(slot.thing))}
      corner={slot.chance < 1 ? `${fmt.compact(slot.chance * 100)}%` : undefined}
      tooltip={tips.outputs[i]}
    />
  ))

  return (
    <div
      className="mc-panel relative"
      style={{ width: RECIPE_WIDTH, height, padding: 10, outline: selected ? '2px solid #ffff55' : undefined, outlineOffset: selected ? 2 : undefined }}
    >
      {ports.inputs.map((thing, i) => (
        <Port key={`in:${thing}`} id={`in:${thing}`} type="target" top={portOffset(i, ports.inputs.length, height)} />
      ))}
      {ports.outputs.map((thing, i) => (
        <Port key={`out:${thing}`} id={`out:${thing}`} type="source" top={portOffset(i, ports.outputs.length, height)} />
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
            {node.stuck ? (
              // A loop with no solution: the solver ran it zero times and its products show up as supplies.
              <span className="text-bad">stuck in a loop</span>
            ) : node.runs === 0 ? (
              // Another machine's by-product already covers everything this one was added to make.
              <span className="text-ink-soft">not needed</span>
            ) : Number.isNaN(node.machines) ? (
              <span className="text-ink-soft">by hand</span>
            ) : (
              <span className={setup.ok ? '' : 'text-bad'}>{fmt.machines(node.machines)}</span>
            )}
            {tier ? (
              <span className="bg-well px-[6px]" style={{ color: tier.color }}>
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
          <span className="truncate text-bad">Check machine</span>
        )}
      </div>
      </div>
    </div>
  )
})

/**
 * A machine on the canvas. It reads the whole solution, so it runs on every solve, but that is a
 * lookup: RecipeNodeView below it only renders when this machine's own values changed (the
 * solution reuses the object of a machine whose values are the same, see solution-context.tsx).
 */
export const RecipeNode = memo(function RecipeNode({ id, selected }: NodeProps) {
  const { node, makes } = useSolution()
  const solved = node.get(id)
  if (!solved) return null
  return <RecipeNodeView node={solved} selected={selected ?? false} makes={makes} />
})

const TERMINAL_LABEL = { source: 'Supply', target: 'Output', byproduct: 'Left over' } as const

const TerminalNodeView = memo(function TerminalNodeView({ thing, kind, rate }: { thing: number; kind: TerminalKind; rate: number }) {
  const data = useData()
  const unit = usePlanner((s) => s.unit)
  const openRecipePicker = useUi((s) => s.openRecipePicker)
  const fluid = data.isFluid(thing)
  const craftable = kind === 'source' && data.producerCount(thing) > 0
  const dark = kind !== 'target'
  const accent = kind === 'target' ? '#55ff55' : kind === 'byproduct' ? '#ffaa00' : '#aaaaaa'

  const body = (
    <>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
      <span className="mc-slot">
        <ItemIcon thing={thing} className="absolute top-[2px] left-[2px]" />
      </span>
      <span className="node-detail min-w-0 flex-1 text-left">
        <span className={`block truncate ${dark ? 'mc-shadow text-white' : ''}`}>{data.names[thing]}</span>
        <span className={`block truncate ${dark ? 'mc-shadow' : ''}`} style={{ color: accent }}>
          {TERMINAL_LABEL[kind]} {fmt.rate(rate, unit, fluid)}
        </span>
      </span>
    </>
  )
  const className = `relative flex items-center gap-2 px-3 ${dark ? 'border-2 border-[#000000] bg-void-lift shadow-[inset_2px_2px_0_0_#322e45,inset_-2px_-2px_0_0_#08070c]' : 'mc-panel'}`
  const style = { width: TERMINAL_WIDTH, height: TERMINAL_HEIGHT }

  if (craftable) {
    return (
      <button
        type="button"
        className={`${className} nodrag cursor-pointer hover:bg-[#28253a] focus-visible:outline-2 focus-visible:outline-mc-yellow`}
        style={style}
        onClick={() => openRecipePicker(thing)}
        {...tip(() => (
          <ThingTip thing={thing}>
            <span className="text-mc-yellow">Click to choose how to make it</span>
          </ThingTip>
        ))}
      >
        {body}
      </button>
    )
  }
  return (
    <div className={className} style={style} {...tip(() => <ThingTip thing={thing} />)}>
      {body}
    </div>
  )
})

/** A supply, output or leftover node. Like RecipeNode, a lookup that hands plain values to a memoized view. */
export const TerminalNode = memo(function TerminalNode({ id }: NodeProps) {
  const { terminal } = useSolution()
  const t = terminal.get(id)
  if (!t) return null
  return <TerminalNodeView thing={t.thing} kind={t.kind} rate={t.rate} />
})

/**
 * The rate badge on a belt between two machines: the only part of a belt that shows a rate, so the
 * only part that reads the solution and re-renders when rates change.
 */
const EdgeLabel = memo(function EdgeLabel({ id, thing, fluid, x, y }: { id: string; thing: number; fluid: boolean; x: number; y: number }) {
  const unit = usePlanner((s) => s.unit)
  const flow = useSolution().link.get(id)?.rate ?? 0
  const text = fmt.rate(flow, unit, fluid)
  return (
    <div
      className="nodrag nopan pointer-events-auto absolute flex items-center gap-1 border-2 border-black bg-void px-[6px] py-[2px]"
      style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
      {...tip(() => (
        <ThingTip thing={thing}>
          <span className="text-mc-yellow">{text}</span>
        </ThingTip>
      ))}
    >
      <ItemIcon thing={thing} size={16} />
      <span className="mc-shadow whitespace-nowrap text-white">{text}</span>
    </div>
  )
})

export const FlowEdge = memo(function FlowEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data: edgeData }: EdgeProps) {
  const data = useData()
  // Belts animate only next to the selected machine. Read here, not passed down, so selecting
  // a machine re-renders its own few edges instead of all of them.
  const moving = usePlanner((s) => s.selected !== null && (s.selected === source || s.selected === target))
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, borderRadius: 0 })
  const thing = (edgeData?.thing as number | undefined) ?? -1
  const fluid = thing >= 0 && data.isFluid(thing)
  // A belt is an outline and a colour. The dashed overlay, items on the move, is only drawn on the
  // selected machine's belts, where it animates: on every belt its dash pattern alone cost about a
  // third of the GPU time spent panning and zooming.
  return (
    <>
      <path d={path} className="flow-edge" stroke="#000000" style={{ strokeWidth: 8 }} />
      <path d={path} className="flow-edge" stroke={fluid ? '#2c4f9e' : '#5b5b5b'} />
      {moving ? <path d={path} className="flow-edge-dash" data-moving="true" stroke={fluid ? '#7fb2ff' : '#c6c6c6'} /> : null}
      {edgeData?.labelled ? (
        <EdgeLabelRenderer>
          <EdgeLabel id={id} thing={thing} fluid={fluid} x={labelX} y={labelY} />
        </EdgeLabelRenderer>
      ) : null}
    </>
  )
})
