'use client'

import { createContext, useContext, useDeferredValue, useMemo, type ReactNode } from 'react'
import { useData } from '@/components/data-context'
import type { Dataset } from '@/lib/data/dataset'
import type { Plan } from '@/lib/planner/plan'
import { solve, type Link, type SolvedNode, type Solution, type Terminal, type TerminalKind } from '@/lib/planner/solve'
import { usePlanner } from '@/lib/planner/store'
import { recipeHeight } from './node-size'

/**
 * What the graph is made of, without any rates: which machines, supplies, outputs and belts exist,
 * and how tall each machine is drawn. The object stays the same while that structure does, so a
 * change of rate or machine tier leaves the canvas (layout, node list, edge list) alone.
 */
export interface GraphShape {
  nodes: { key: string; height: number }[]
  terminals: { key: string; kind: TerminalKind }[]
  /**
   * The belts as they were when this structure first appeared. Only their ends and item are meant
   * to be read here: `rate` is not kept up to date. Current rates are in `useSolution().link`.
   */
  links: Link[]
}

export interface SolutionLookup {
  solution: Solution
  node: Map<string, SolvedNode>
  terminal: Map<string, Terminal>
  link: Map<string, Link>
  /** The plan's recipe choices this solution was worked out from (may trail the store briefly). */
  makes: Plan['makes']
  shape: GraphShape
}

type PlanInput = Pick<Plan, 'targets' | 'makes' | 'nodes' | 'choices'>

/**
 * Deep equality for the plain data a solver returns (objects, arrays, numbers, strings). Anything
 * else, such as a Map or a class instance, only counts as equal when it is the very same object.
 */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false
    return true
  }
  const plain = (o: object) => {
    const proto = Object.getPrototypeOf(o)
    return proto === Object.prototype || proto === null
  }
  if (!plain(a) || !plain(b)) return false
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  for (const k of ka) if (!(k in b) || !same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false
  return true
}

/** The previous object when it holds exactly the same values, so memoized components skip it. */
function keep<T extends { key: string }>(next: T[], before: Map<string, T> | undefined): T[] {
  if (!before) return next
  return next.map((item) => {
    const old = before.get(item.key)
    return old && same(old, item) ? old : item
  })
}

function shapeOf(solution: Solution, before: GraphShape | undefined): GraphShape {
  const shape: GraphShape = {
    nodes: solution.nodes.map((n) => ({ key: n.key, height: recipeHeight(n) })),
    terminals: solution.terminals.map((t) => ({ key: t.key, kind: t.kind })),
    links: solution.links,
  }
  if (!before) return shape
  const unchanged =
    same(shape.nodes, before.nodes) &&
    same(shape.terminals, before.terminals) &&
    shape.links.length === before.links.length &&
    shape.links.every((l, i) => {
      const b = before.links[i]
      return l.key === b.key && l.from === b.from && l.to === b.to && l.thing === b.thing
    })
  return unchanged ? before : shape
}

function build(data: Dataset, input: PlanInput, before: SolutionLookup | null): SolutionLookup {
  const solved = solve(data, { name: '', ...input, positions: {} })
  // Reuse every machine, terminal and belt whose values did not change. A tier change then gives
  // one new node object and the other machines on the canvas do not re-render.
  const nodes = keep(solved.nodes, before?.node)
  const terminals = keep(solved.terminals, before?.terminal)
  const links = keep(solved.links, before?.link)
  const solution: Solution = { ...solved, nodes, terminals, links }
  return {
    solution,
    node: new Map(nodes.map((n) => [n.key, n])),
    terminal: new Map(terminals.map((t) => [t.key, t])),
    link: new Map(links.map((l) => [l.key, l])),
    makes: input.makes,
    shape: shapeOf(solution, before?.shape),
  }
}

/**
 * A solver for one dataset that remembers its answers by plan input. The deferred render and an
 * urgent one (see SolutionProvider) can ask for the same input and share one solve, and each new
 * solution is built against the one before it so unchanged parts keep their identity. The cache is
 * private to the returned function: calling it during render only ever adds answers that any later
 * render would compute the same way.
 */
function solver(data: Dataset) {
  const answers = new WeakMap<PlanInput, SolutionLookup>()
  let last: SolutionLookup | null = null
  return (input: PlanInput): SolutionLookup => {
    let found = answers.get(input)
    if (!found) {
      found = build(data, input, last)
      answers.set(input, found)
      last = found
    }
    return found
  }
}

const SolutionContext = createContext<SolutionLookup | null>(null)
const ShapeContext = createContext<GraphShape | null>(null)

/**
 * Solves the current plan and shares the result with everything on screen.
 *
 * The solve and everything that shows its result run as a deferred render: a keystroke or a click
 * first paints the control that was touched, with the previous solution still on screen, and React
 * works out the new one afterwards, starting over if another change arrives meanwhile. On a large
 * plan this is the difference between a digit appearing at once and a second later.
 */
export function SolutionProvider({ children }: { children: ReactNode }) {
  const data = useData()
  // Read the fields one by one: dragging a node changes plan.positions, which needs no solve.
  const targets = usePlanner((s) => s.plan.targets)
  const makes = usePlanner((s) => s.plan.makes)
  const nodes = usePlanner((s) => s.plan.nodes)
  const choices = usePlanner((s) => s.plan.choices)
  const selected = usePlanner((s) => s.selected)
  const lookup = useMemo(() => solver(data), [data])
  const input = useMemo<PlanInput>(() => ({ targets, makes, nodes, choices }), [targets, makes, nodes, choices])
  const deferredInput = useDeferredValue(input)
  const deferredSelected = useDeferredValue(selected)
  const deferred = lookup(deferredInput)
  // Choosing a recipe or adding an item changes the plan and selects the new machine in one step.
  // The inspector reads the selection straight from the store, so against the old solution it would
  // find nothing and close, then open again a moment later. Solve that kind of change right away.
  // Only a selection that has just changed counts: one that points at a machine the plan no longer
  // has must not turn every later edit into a blocking one.
  const value = selected !== null && selected !== deferredSelected && !deferred.node.has(selected) ? lookup(input) : deferred
  return (
    <SolutionContext.Provider value={value}>
      <ShapeContext.Provider value={value.shape}>{children}</ShapeContext.Provider>
    </SolutionContext.Provider>
  )
}

/** The current solution. Every consumer re-renders when it changes; read the shape when that suffices. */
export function useSolution(): SolutionLookup {
  const value = useContext(SolutionContext)
  if (!value) throw new Error('useSolution must be used inside SolutionProvider')
  return value
}

/** The structure of the graph only. Does not change when only rates do. */
export function useGraphShape(): GraphShape {
  const value = useContext(ShapeContext)
  if (!value) throw new Error('useGraphShape must be used inside SolutionProvider')
  return value
}
