'use client'

import { graphlib, layout } from '@dagrejs/dagre'
import { Panel, ReactFlow, ReactFlowProvider, useNodesState, useReactFlow, useViewportStore, type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { Link, Solution } from '@/lib/planner/solve'
import { usePlanner } from '@/lib/planner/store'
import { FlowEdge, RecipeNode, TerminalNode } from './graph-nodes'
import { RECIPE_WIDTH, TERMINAL_HEIGHT, TERMINAL_WIDTH, recipeHeight } from './node-size'
import { useSolution } from './solution-context'

const nodeTypes = { recipe: RecipeNode, terminal: TerminalNode }
const edgeTypes = { flow: FlowEdge }

// The pixel font and the icons are only sharp at these zoom levels, so "fit" lands on one of them.
const CRISP_ZOOMS = [1, 0.5]
/** Width the inspector panel takes from the right side of the canvas. */
const INSPECTOR_SPACE = 432
/** Below this zoom nothing is readable, so nodes switch to a cheap overview: one big icon each. */
const OVERVIEW_ZOOM = 0.4
/** Above this many nodes the view jumps to fit instead of gliding there. */
const SMOOTH_FIT_LIMIT = 30
const MIN_ZOOM = 0.125
const MAX_ZOOM = 2

interface Box {
  key: string
  type: 'recipe' | 'terminal'
  width: number
  height: number
}

function boxes(solution: Solution, showSupply: boolean): Box[] {
  return [
    ...solution.nodes.map((n): Box => ({ key: n.key, type: 'recipe', width: RECIPE_WIDTH, height: recipeHeight(n) })),
    ...solution.terminals
      .filter((t) => showSupply || t.kind !== 'source')
      .map((t): Box => ({ key: t.key, type: 'terminal', width: TERMINAL_WIDTH, height: TERMINAL_HEIGHT })),
  ]
}

/** Snap to a 4px grid so nodes still sit on whole pixels at quarter zoom. */
const snap = (n: number) => Math.round(n / 4) * 4

/** Left-to-right layered layout: supplies on the left, outputs on the right. */
function arrange(items: Box[], links: Link[]): Map<string, { x: number; y: number }> {
  const g = new graphlib.Graph({ multigraph: true })
  g.setGraph({ rankdir: 'LR', nodesep: 28, ranksep: 150, edgesep: 20, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const item of items) g.setNode(item.key, { width: item.width, height: item.height })
  for (const link of links) g.setEdge(link.from, link.to, {}, link.key)
  layout(g)
  const positions = new Map<string, { x: number; y: number }>()
  for (const item of items) {
    const placed = g.node(item.key)
    positions.set(item.key, { x: snap(placed.x - item.width / 2), y: snap(placed.y - item.height / 2) })
  }
  return positions
}

function Canvas() {
  const { solution } = useSolution()
  const saved = usePlanner((s) => s.plan.positions)
  const selected = usePlanner((s) => s.selected)
  const select = usePlanner((s) => s.select)
  const move = usePlanner((s) => s.move)
  const showSupply = usePlanner((s) => s.showSupply)
  const setShowSupply = usePlanner((s) => s.setShowSupply)
  const { setViewport, getViewport } = useReactFlow()
  const wrapper = useRef<HTMLDivElement>(null)
  // A boolean, so the canvas re-renders when the threshold is crossed, not on every zoom step.
  const far = useViewportStore((s) => s.transform[2] < OVERVIEW_ZOOM)

  // The layout only depends on which nodes exist and how they connect, not on the rates.
  const items = useMemo(() => boxes(solution, showSupply), [solution, showSupply])
  const links = useMemo(() => (showSupply ? solution.links : solution.links.filter((l) => !l.from.startsWith('in:'))), [solution.links, showSupply])
  const shape = useMemo(() => `${items.map((i) => `${i.key}:${i.height}`).join('|')}#${links.map((l) => l.key).join('|')}`, [items, links])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `shape` stands in for items and links
  const arranged = useMemo(() => arrange(items, links), [shape])

  const placed = useMemo<Node[]>(
    () =>
      items.map((item) => ({
        id: item.key,
        type: item.type,
        position: saved[item.key] ?? arranged.get(item.key) ?? { x: 0, y: 0 },
        width: item.width,
        height: item.height,
        data: {},
        selectable: item.type === 'recipe',
        connectable: false,
      })),
    [items, arranged, saved],
  )
  // Selecting a machine replaces only that one node object, so the canvas re-renders one node
  // rather than all of them.
  const derived = useMemo<Node[]>(() => placed.map((n) => (n.id === selected ? { ...n, selected: true } : n)), [placed, selected])

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(derived)
  // Canvas node -> the derived node it was made from, to tell which ones are unchanged.
  const origin = useRef(new WeakMap<Node, Node>())
  useEffect(() => {
    setNodes((previous) => {
      const before = new Map(previous.map((n) => [n.id, n]))
      return derived.map((n) => {
        const old = before.get(n.id)
        if (old && origin.current.get(old) === n) return old
        const next = { ...n, measured: old?.measured }
        origin.current.set(next, n)
        return next
      })
    })
  }, [derived, setNodes])

  const edges = useMemo<Edge[]>(
    () =>
      links.map((link) => ({
        id: link.key,
        source: link.from,
        target: link.to,
        sourceHandle: link.from.startsWith('r:') ? `out:${link.thing}` : undefined,
        targetHandle: link.to.startsWith('r:') ? `in:${link.thing}` : undefined,
        type: 'flow',
        // A supply or output node already states its rate, so only label machine-to-machine links.
        data: { thing: link.thing, rate: link.rate, labelled: link.from.startsWith('r:') && link.to.startsWith('r:') },
        selectable: false,
        focusable: false,
      })),
    [links],
  )

  // Latest node boxes, read by `fit` without making it change identity on every render.
  const latest = useRef(derived)
  useEffect(() => {
    latest.current = derived
  }, [derived])

  const fit = useCallback(
    (animate: boolean) => {
      const el = wrapper.current
      const list = latest.current
      if (!el || list.length === 0) return
      let left = Infinity
      let top = Infinity
      let right = -Infinity
      let bottom = -Infinity
      for (const n of list) {
        left = Math.min(left, n.position.x)
        top = Math.min(top, n.position.y)
        right = Math.max(right, n.position.x + (n.width ?? 0))
        bottom = Math.max(bottom, n.position.y + (n.height ?? 0))
      }
      const margin = 32
      // The inspector covers the right edge of the canvas while a machine is selected.
      const width = el.clientWidth - (usePlanner.getState().selected ? INSPECTOR_SPACE : 0)
      const exact = Math.min((width - margin * 2) / (right - left), (el.clientHeight - margin * 2 - 40) / (bottom - top))
      // Text is only readable (and sharp) at 1 and 0.5; below that the graph is an overview anyway.
      const zoom = CRISP_ZOOMS.find((z) => z <= exact) ?? Math.max(MIN_ZOOM, exact)
      void setViewport(
        {
          x: Math.round((width - (right - left) * zoom) / 2 - left * zoom),
          y: Math.round((el.clientHeight - 40 - (bottom - top) * zoom) / 2 - top * zoom),
          zoom,
        },
        // Animating a zoom repaints every node on every frame; only worth it for small graphs.
        { duration: animate && list.length <= SMOOTH_FIT_LIMIT ? 300 : 0 },
      )
    },
    [setViewport],
  )

  // Bring the whole line into view whenever its structure changes.
  const lastShape = useRef<string | null>(null)
  useEffect(() => {
    if (lastShape.current === shape) return
    const first = lastShape.current === null
    lastShape.current = shape
    const id = window.setTimeout(() => fit(!first), first ? 0 : 60)
    return () => window.clearTimeout(id)
  }, [shape, fit])

  // Selecting a machine opens the inspector over the right edge; slide the graph if it would cover that machine.
  useEffect(() => {
    const el = wrapper.current
    const node = selected ? latest.current.find((n) => n.id === selected) : undefined
    if (!el || !node) return
    const view = getViewport()
    const nodeRight = (node.position.x + (node.width ?? 0)) * view.zoom + view.x
    const limit = el.clientWidth - INSPECTOR_SPACE - 16
    if (nodeRight > limit) void setViewport({ ...view, x: Math.round(view.x - (nodeRight - limit)) }, { duration: 200 })
  }, [selected, getViewport, setViewport])

  const zoomBy = (factor: number) => {
    const el = wrapper.current
    if (!el) return
    const view = getViewport()
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor))
    // Keep the centre of the canvas where it is.
    const cx = el.clientWidth / 2
    const cy = el.clientHeight / 2
    void setViewport(
      { x: Math.round(cx - ((cx - view.x) / view.zoom) * zoom), y: Math.round(cy - ((cy - view.y) / view.zoom) * zoom), zoom },
      { duration: 150 },
    )
  }

  return (
    <div ref={wrapper} className="h-full w-full" data-zoom={far ? 'far' : 'near'}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => select(node.type === 'recipe' ? node.id : null)}
        onPaneClick={() => select(null)}
        onNodeDragStop={(_, node) => move(node.id, { x: snap(node.position.x), y: snap(node.position.y) })}
        onInit={() => fit(false)}
        nodesConnectable={false}
        edgesFocusable={false}
        deleteKeyCode={null}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        forceColorMode="dark"
      >
        <Panel position="bottom-left">
          <div className="flex" role="group" aria-label="Zoom">
            <button type="button" className="mc-btn mc-btn-sm" aria-label="Zoom out" onClick={() => zoomBy(0.5)}>
              -
            </button>
            <button type="button" className="mc-btn mc-btn-sm" aria-label="Zoom in" onClick={() => zoomBy(2)}>
              +
            </button>
            <button type="button" className="mc-btn mc-btn-sm" onClick={() => fit(true)}>
              Fit
            </button>
            <button type="button" className="mc-btn mc-btn-sm ml-2" onClick={() => setShowSupply(!showSupply)}>
              {showSupply ? 'Hide supply nodes' : 'Show supply nodes'}
            </button>
          </div>
        </Panel>
      </ReactFlow>
    </div>
  )
}

export function Graph() {
  return (
    <ReactFlowProvider>
      <Canvas />
    </ReactFlowProvider>
  )
}
