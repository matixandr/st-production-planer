'use client'

import {
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  useViewportStore,
  type Edge,
  type Node,
  type NodeMouseHandler,
  type OnNodeDrag,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useCallback, useEffect, useMemo, useRef, type ReactNode, type Ref } from 'react'
import { arrangeFast } from '@/lib/planner/layout'
import type { Link } from '@/lib/planner/solve'
import { usePlanner } from '@/lib/planner/store'
import { FlowEdge, RecipeNode, TerminalNode } from './graph-nodes'
import { RECIPE_WIDTH, TERMINAL_HEIGHT, TERMINAL_WIDTH } from './node-size'
import { useGraphShape, type GraphShape } from './solution-context'

const nodeTypes = { recipe: RecipeNode, terminal: TerminalNode }
const edgeTypes = { flow: FlowEdge }

// The pixel font and the icons are only sharp at these zoom levels, so "fit" lands on one of them.
const CRISP_ZOOMS = [1, 0.5]
/** Width the inspector panel takes from the right side of the canvas. */
const INSPECTOR_SPACE = 432
/** Below this zoom nothing is readable, so nodes switch to a cheap overview: one big icon each. */
const OVERVIEW_ZOOM = 0.4
/** Above this many nodes the view jumps (Fit, zoom buttons) instead of gliding there. */
const SMOOTH_FIT_LIMIT = 30
/** Low enough for Fit to show a plan of several hundred machines whole. */
const MIN_ZOOM = 0.05
const MAX_ZOOM = 2
/** Every node gets the same empty data object: React Flow passes it to the node as a prop. */
const NO_DATA = {}

/**
 * Width to keep clear for the inspector while a machine is selected. On a canvas narrower than
 * about two inspectors the panel covers most of it whatever we do, and keeping its width free would
 * leave the graph little or even negative room, so then nothing is kept free.
 */
const inspectorSpace = (canvasWidth: number) => (canvasWidth >= 2 * INSPECTOR_SPACE ? INSPECTOR_SPACE : 0)

interface Box {
  key: string
  type: 'recipe' | 'terminal'
  width: number
  height: number
  /** A wanted product: the layout keeps these in the last column. */
  output: boolean
}

function boxes(shape: GraphShape, showSupply: boolean): Box[] {
  return [
    ...shape.nodes.map((n): Box => ({ key: n.key, type: 'recipe', width: RECIPE_WIDTH, height: n.height, output: false })),
    ...shape.terminals
      .filter((t) => showSupply || t.kind !== 'source')
      .map((t): Box => ({ key: t.key, type: 'terminal', width: TERMINAL_WIDTH, height: TERMINAL_HEIGHT, output: t.kind === 'target' })),
  ]
}

/** Snap to a 4px grid so nodes still sit on whole pixels at quarter zoom. */
const snap = (n: number) => Math.round(n / 4) * 4

/**
 * Left-to-right layered layout: supplies on the left, outputs on the right. This used to be dagre,
 * which took over a second on 330 nodes and eight on 600; see src/lib/planner/layout.ts.
 */
function arrange(items: Box[], links: Link[]): Map<string, { x: number; y: number }> {
  return arrangeFast(items, links)
}

/** Whether two canvas nodes would look and behave the same. `data` is always NO_DATA. */
function sameNode(a: Node, b: Node): boolean {
  return (
    a.type === b.type &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.selected === b.selected &&
    a.selectable === b.selectable
  )
}

/**
 * The canvas's outer box. Only this follows the zoom level, to switch the nodes to their overview
 * look (a CSS attribute, see .node-overview in globals.css): crossing the threshold re-renders this
 * one element, and React keeps the graph inside, which it receives as the same `children`.
 */
function ZoomFrame({ ref, children }: { ref: Ref<HTMLDivElement>; children: ReactNode }) {
  // A boolean, so this re-renders when the threshold is crossed, not on every zoom step.
  const far = useViewportStore((s) => s.transform[2] < OVERVIEW_ZOOM)
  return (
    <div ref={ref} className="h-full w-full" data-zoom={far ? 'far' : 'near'}>
      {children}
    </div>
  )
}

// What re-renders what, since a plan can put hundreds of nodes on screen:
// - React Flow re-renders the wrapper of every node whose node object or props changed. The
//   handlers given to <ReactFlow> are passed into every wrapper, so they must keep their identity
//   (useCallback below); an inline arrow would re-render every node on every render of Canvas.
// - Canvas re-renders on selection and on each drag step (it owns the node list). Neither
//   changes more than one or two node objects, so only those wrappers re-render.
// - Canvas reads the graph's shape, not the solution, so a rate change does not reach it at all.
function Canvas() {
  const shape = useGraphShape()
  const saved = usePlanner((s) => s.plan.positions)
  const selected = usePlanner((s) => s.selected)
  const select = usePlanner((s) => s.select)
  const move = usePlanner((s) => s.move)
  const showSupply = usePlanner((s) => s.showSupply)
  const setShowSupply = usePlanner((s) => s.setShowSupply)
  const { setViewport, getViewport } = useReactFlow()
  const wrapper = useRef<HTMLDivElement>(null)

  // `shape` is the same object while machines and belts stay the same (see solution-context.tsx),
  // so the layout and the node and edge lists below are rebuilt only when the structure changes.
  const items = useMemo(() => boxes(shape, showSupply), [shape, showSupply])
  const links = useMemo(() => (showSupply ? shape.links : shape.links.filter((l) => !l.from.startsWith('in:'))), [shape.links, showSupply])
  const arranged = useMemo(() => arrange(items, links), [items, links])

  const placed = useMemo<Node[]>(
    () =>
      items.map((item) => ({
        id: item.key,
        type: item.type,
        position: saved[item.key] ?? arranged.get(item.key) ?? { x: 0, y: 0 },
        width: item.width,
        height: item.height,
        data: NO_DATA,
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
      let changed = previous.length !== derived.length
      const next = derived.map((n, i) => {
        const old = before.get(n.id)
        const madeFrom = old ? origin.current.get(old) : undefined
        // Kept when it is still exactly what we made and would come out the same. `derived` is
        // rebuilt whole when one position is saved, and a new object for every node would make
        // React Flow re-render every node. A node React Flow changed itself (dragged, selected)
        // has no entry in `origin` and is replaced.
        if (old && madeFrom && (madeFrom === n || sameNode(madeFrom, n))) {
          origin.current.set(old, n)
          if (previous[i] !== old) changed = true
          return old
        }
        changed = true
        const made = { ...n, measured: old?.measured }
        origin.current.set(made, n)
        return made
      })
      // Same list: hand back the old array so React skips the update altogether.
      return changed ? next : previous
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
        // No rate in here, so the list only changes with the structure: the label reads the
        // current rate itself (EdgeLabel in graph-nodes.tsx). A supply or output node already
        // states its rate, so only machine-to-machine links get a label.
        data: { thing: link.thing, labelled: link.from.startsWith('r:') && link.to.startsWith('r:') },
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
      const width = el.clientWidth - (usePlanner.getState().selected ? inspectorSpace(el.clientWidth) : 0)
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

  // Bring the whole line into view whenever its structure changes. `arranged` is a new object
  // exactly then (and when supply nodes are shown or hidden).
  const lastLayout = useRef<Map<string, { x: number; y: number }> | null>(null)
  useEffect(() => {
    if (lastLayout.current === arranged) return
    // The first layout with nodes in it appears at once. A plan opened from a link mounts the
    // canvas empty first, because its solve runs deferred (see solution-context.tsx).
    const first = lastLayout.current === null || lastLayout.current.size === 0
    lastLayout.current = arranged
    const id = window.setTimeout(() => fit(!first), first ? 0 : 60)
    return () => window.clearTimeout(id)
  }, [arranged, fit])

  // Selecting a machine opens the inspector over the right edge; slide the graph if it would cover
  // that machine. Also runs when the selected machine first appears on the canvas, in case the
  // selection arrived before the solution that contains it.
  const selectedPlaced = selected !== null && items.some((i) => i.key === selected)
  useEffect(() => {
    const el = wrapper.current
    const node = selected ? latest.current.find((n) => n.id === selected) : undefined
    if (!el || !node) return
    const view = getViewport()
    const nodeLeft = node.position.x * view.zoom + view.x
    const nodeRight = (node.position.x + (node.width ?? 0)) * view.zoom + view.x
    const limit = el.clientWidth - inspectorSpace(el.clientWidth) - 16
    // Never so far that the machine's left edge leaves the canvas: a machine wider than the room
    // beside the inspector is better cut off on the right than on the side where it starts.
    const shift = Math.min(nodeRight - limit, nodeLeft - 16)
    if (shift > 0) void setViewport({ ...view, x: Math.round(view.x - shift) }, { duration: 200 })
  }, [selected, selectedPlaced, getViewport, setViewport])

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
      // Like Fit: every animation frame repaints the whole graph, so large ones jump.
      { duration: latest.current.length <= SMOOTH_FIT_LIMIT ? 150 : 0 },
    )
  }

  const onNodeClick = useCallback<NodeMouseHandler>((_, node) => select(node.type === 'recipe' ? node.id : null), [select])
  const onPaneClick = useCallback(() => select(null), [select])
  const onNodeDragStop = useCallback<OnNodeDrag>((_, node) => move(node.id, { x: snap(node.position.x), y: snap(node.position.y) }), [move])
  const onInit = useCallback(() => fit(false), [fit])

  return (
    <ZoomFrame ref={wrapper}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onNodeDragStop={onNodeDragStop}
        onInit={onInit}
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
    </ZoomFrame>
  )
}

export function Graph() {
  return (
    <ReactFlowProvider>
      <Canvas />
    </ReactFlowProvider>
  )
}
