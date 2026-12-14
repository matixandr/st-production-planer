// Compares dagre (the layout used before, as graph.tsx called it) with arrangeFast on the real plans, and asserts
// the hard requirements of the new layout.
// Run: npx tsx scripts/dev/perf/check-layout.ts [--rebuild] [--quick] [--only <substring>]
//   --quick   skip dagre on the two largest plans (it takes ~10 s a run there)
import { graphlib, layout } from '@dagrejs/dagre'
import { arrangeFast, type LayoutBox } from '@/lib/planner/layout'
import { loadGraphs, shortName, type GBox, type GLink, type TestGraph } from './layout-graphs'

export type Positions = Map<string, { x: number; y: number }>

const snap = (n: number) => Math.round(n / 4) * 4

/** graph.tsx arrange(), copied (graph.tsx imports React and CSS, so it cannot be imported here). */
export function arrangeDagre(items: GBox[], links: GLink[]): Positions {
  const g = new graphlib.Graph({ multigraph: true })
  g.setGraph({ rankdir: 'LR', nodesep: 28, ranksep: 150, edgesep: 20, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const item of items) g.setNode(item.key, { width: item.width, height: item.height })
  for (const link of links) g.setEdge(link.from, link.to, {}, link.key)
  layout(g)
  const positions: Positions = new Map()
  for (const item of items) {
    const placed = g.node(item.key)
    positions.set(item.key, { x: snap(placed.x - item.width / 2), y: snap(placed.y - item.height / 2) })
  }
  return positions
}

/** The call graph.tsx should make. */
export function toLayoutBoxes(items: GBox[]): LayoutBox[] {
  return items.map((b) => ({ key: b.key, width: b.width, height: b.height, output: b.kind === 'target' }))
}
export const arrangeNew = (items: GBox[], links: GLink[]): Positions => arrangeFast(toLayoutBoxes(items), links)

export interface Metrics {
  ms: number
  overlaps: number
  /** Pairs in one column (overlapping horizontally) closer than 28 px. */
  tight: number
  backwards: number
  crossings: number
  total: number
  mean: number
  longest: number
  width: number
  height: number
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

export function measure(graph: TestGraph, pos: Positions): Omit<Metrics, 'ms'> {
  const boxes = graph.boxes
  const byKey = new Map(boxes.map((b) => [b.key, b]))
  let overlaps = 0
  let tight = 0
  const rect = boxes.map((b) => {
    const p = pos.get(b.key)
    if (!p) throw new Error(`no position for ${b.key}`)
    return { x: p.x, y: p.y, w: b.width, h: b.height }
  })
  for (let i = 0; i < rect.length; i++) {
    const a = rect[i]
    for (let j = i + 1; j < rect.length; j++) {
      const b = rect[j]
      const xOverlap = a.x < b.x + b.w && b.x < a.x + a.w
      if (!xOverlap) continue
      const yOverlap = a.y < b.y + b.h && b.y < a.y + a.h
      if (yOverlap) overlaps++
      else {
        const gap = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h))
        if (gap < 28) tight++
      }
    }
  }
  // Each link as the straight segment from the right middle of its source to the left middle of its target.
  const segs: { a: string; b: string; x1: number; y1: number; x2: number; y2: number }[] = []
  let backwards = 0
  let total = 0
  let longest = 0
  for (const l of graph.links) {
    const s = byKey.get(l.from)
    const t = byKey.get(l.to)
    if (!s || !t || l.from === l.to) continue
    const ps = pos.get(l.from)!
    const pt = pos.get(l.to)!
    const x1 = ps.x + s.width
    const y1 = ps.y + s.height / 2
    const x2 = pt.x
    const y2 = pt.y + t.height / 2
    if (x1 > x2) backwards++
    const len = Math.hypot(x2 - x1, y2 - y1)
    total += len
    longest = Math.max(longest, len)
    segs.push({ a: l.from, b: l.to, x1, y1, x2, y2 })
  }
  const orient = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax))
  let crossings = 0
  for (let i = 0; i < segs.length; i++) {
    const p = segs[i]
    const pMinX = Math.min(p.x1, p.x2)
    const pMaxX = Math.max(p.x1, p.x2)
    const pMinY = Math.min(p.y1, p.y2)
    const pMaxY = Math.max(p.y1, p.y2)
    for (let j = i + 1; j < segs.length; j++) {
      const q = segs[j]
      // Links that share a box meet there; that is not a crossing.
      if (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b) continue
      if (Math.max(q.x1, q.x2) < pMinX || Math.min(q.x1, q.x2) > pMaxX || Math.max(q.y1, q.y2) < pMinY || Math.min(q.y1, q.y2) > pMaxY) continue
      const o1 = orient(p.x1, p.y1, p.x2, p.y2, q.x1, q.y1)
      const o2 = orient(p.x1, p.y1, p.x2, p.y2, q.x2, q.y2)
      const o3 = orient(q.x1, q.y1, q.x2, q.y2, p.x1, p.y1)
      const o4 = orient(q.x1, q.y1, q.x2, q.y2, p.x2, p.y2)
      if (o1 * o2 < 0 && o3 * o4 < 0) crossings++
    }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const r of rect) {
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.w)
    maxY = Math.max(maxY, r.y + r.h)
  }
  return {
    overlaps,
    tight,
    backwards,
    crossings,
    total,
    mean: segs.length ? total / segs.length : 0,
    longest,
    width: rect.length ? maxX - minX : 0,
    height: rect.length ? maxY - minY : 0,
  }
}


/**
 * A small edit, as removing a machine in the app does: one machine in the middle of the plan goes, and what
 * it made for others now comes from a supply (shown only in the supply mode).
 */
export function removeOneMachine(graph: TestGraph): TestGraph {
  const feedsOne = graph.boxes.filter(
    (b) => b.kind === 'recipe' && graph.links.some((l) => l.to === b.key) && graph.links.filter((l) => l.from === b.key && l.to.startsWith('r:')).length === 1,
  )
  const gone = feedsOne.map((b) => b.key).sort()[Math.floor(feedsOne.length / 2)]
  const boxes = graph.boxes.filter((b) => b.key !== gone)
  const links = graph.links.filter((l) => l.from !== gone && l.to !== gone)
  if (graph.mode === 'supply') {
    graph.links
      .filter((l) => l.from === gone && l.to.startsWith('r:'))
      .forEach((l, i) => {
        boxes.push({ key: `in:edit${i}`, kind: 'source', width: 268, height: 52 })
        links.push({ key: `edit${i}`, from: `in:edit${i}`, to: l.to })
      })
  }
  return { ...graph, boxes, links }
}

/** Share of the boxes both layouts have that moved more than 50 px, relative to the output box. */
export function moved(before: Positions, after: Positions, graph: TestGraph): number {
  const anchor = graph.boxes.find((b) => b.kind === 'target')!.key
  const a0 = before.get(anchor)!
  const a1 = after.get(anchor)!
  let both = 0
  let count = 0
  for (const [key, p] of before) {
    const q = after.get(key)
    if (!q) continue
    both++
    if (Math.hypot(q.x - a1.x - (p.x - a0.x), q.y - a1.y - (p.y - a0.y)) > 50) count++
  }
  return count / both
}

function time(fn: () => unknown, runs: number, warm: number): number {
  for (let i = 0; i < warm; i++) fn()
  const samples: number[] = []
  for (let i = 0; i < runs; i++) {
    const t = performance.now()
    fn()
    samples.push(performance.now() - t)
  }
  return median(samples)
}

/** Seeded shuffle (mulberry32), so a failure can be reproduced. */
function shuffled<T>(xs: readonly T[], seed: number): T[] {
  let s = seed >>> 0
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

const same = (a: Positions, b: Positions) => a.size === b.size && [...a].every(([k, p]) => b.get(k)?.x === p.x && b.get(k)?.y === p.y)

const failures: string[] = []
function check(ok: boolean, what: string) {
  if (!ok) failures.push(what)
}

function edgeCases() {
  const box = (key: string, output = false): LayoutBox => ({ key, width: 324, height: 134, output })
  const empty = arrangeFast([], [])
  check(empty.size === 0, 'empty input gives an empty map')
  const one = arrangeFast([box('a')], [])
  check(one.size === 1 && one.get('a')!.x === 0 && one.get('a')!.y === 0, 'single box at 0,0')
  // Missing endpoints, duplicates, self links, a loop, and two separate chains.
  const boxes = [box('s1'), box('m1'), box('o1', true), box('s2'), box('m2'), box('o2', true), box('x'), box('y'), box('lonely')]
  const links = [
    { from: 's1', to: 'm1' },
    { from: 'm1', to: 'o1' },
    { from: 'm1', to: 'o1' },
    { from: 'm1', to: 'm1' },
    { from: 'ghost', to: 'm1' },
    { from: 'm1', to: 'ghost' },
    { from: 's2', to: 'm2' },
    { from: 'm2', to: 'o2' },
    { from: 'x', to: 'y' },
    { from: 'y', to: 'x' },
    { from: 'y', to: 'm2' },
  ]
  const pos = arrangeFast(boxes, links)
  check(pos.size === boxes.length, 'edge cases: every box placed')
  check(!pos.has('ghost'), 'edge cases: no position for a missing box')
  const g: TestGraph = { target: 'edge', depth: 0, mode: 'supply', boxes: boxes.map((b) => ({ key: b.key, kind: b.output ? 'target' : 'recipe', width: b.width, height: b.height })), links: links.map((l, i) => ({ key: String(i), ...l })) }
  const m = measure(g, pos)
  check(m.overlaps === 0 && m.tight === 0, 'edge cases: no overlap')
  const right = (a: string, b: string) => pos.get(a)!.x + 324 <= pos.get(b)!.x
  check(right('s1', 'm1') && right('m1', 'o1') && right('s2', 'm2') && right('m2', 'o2') && right('y', 'm2'), 'edge cases: links run left to right')
  check(pos.get('o1')!.x === pos.get('o2')!.x, 'edge cases: outputs share the last column')
  check(same(pos, arrangeFast(shuffled(boxes, 1), shuffled(links, 2))), 'edge cases: independent of input order')
  // Many separate components and boxes only.
  const many = Array.from({ length: 50 }, (_, i) => box(`b${String(i).padStart(2, '0')}`))
  const pm = arrangeFast(many, [])
  check(pm.size === 50, 'fifty lone boxes placed')
}

function main() {
  const quick = process.argv.includes('--quick')
  const onlyAt = process.argv.indexOf('--only')
  const only = onlyAt >= 0 ? process.argv[onlyAt + 1] : undefined
  edgeCases()
  const graphs = loadGraphs().filter((g) => !only || g.target.includes(only))
  const rows: string[][] = []
  const stability: string[] = []
  const header = ['graph', 'mode', 'boxes', 'links', 'layout', 'ms', 'overlap', 'tight', 'back', 'cross', 'total len', 'mean', 'longest', 'width', 'height']
  for (const graph of graphs) {
    const big = graph.boxes.length > 300
    const results: [string, Positions, number][] = []
    const edited = removeOneMachine(graph)
    const shift: string[] = []
    if (!(quick && big)) {
      let pos: Positions = new Map()
      const ms = time(() => (pos = arrangeDagre(graph.boxes, graph.links)), big ? 3 : 5, big ? 0 : 1)
      results.push(['dagre', pos, ms])
      shift.push(`dagre ${(moved(pos, arrangeDagre(edited.boxes, edited.links), graph) * 100).toFixed(0)}%`)
    }
    {
      let pos: Positions = new Map()
      const ms = time(() => (pos = arrangeNew(graph.boxes, graph.links)), 31, 5)
      results.push(['fast', pos, ms])
      shift.push(`fast ${(moved(pos, arrangeNew(edited.boxes, edited.links), graph) * 100).toFixed(0)}%`)
      stability.push(`${shortName(graph.target)} ${graph.mode}: ${shift.join(', ')}`)
      const m = measure(graph, pos)
      const name = `${shortName(graph.target)} ${graph.mode}`
      check(m.overlaps === 0, `${name}: ${m.overlaps} overlapping pairs`)
      check(m.tight === 0, `${name}: ${m.tight} pairs closer than 28 px in a column`)
      check([...pos.values()].every((p) => p.x % 4 === 0 && p.y % 4 === 0), `${name}: off the 4 px grid`)
      for (const seed of [11, 12]) {
        const again = arrangeNew(shuffled(graph.boxes, seed), shuffled(graph.links, seed * 7))
        check(same(pos, again), `${name}: shuffled input (seed ${seed}) gives a different layout`)
      }
    }
    for (const [name, pos, ms] of results) {
      const m = measure(graph, pos)
      rows.push([
        shortName(graph.target),
        graph.mode,
        String(graph.boxes.length),
        String(graph.links.length),
        name,
        ms < 10 ? ms.toFixed(2) : ms.toFixed(0),
        String(m.overlaps),
        String(m.tight),
        String(m.backwards),
        String(m.crossings),
        m.total.toFixed(0),
        m.mean.toFixed(0),
        m.longest.toFixed(0),
        String(m.width),
        String(m.height),
      ])
    }
  }
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (r: string[]) => '| ' + r.map((c, i) => (i < 2 || i === 4 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join(' | ') + ' |'
  console.log(line(header))
  console.log('|' + widths.map((w, i) => (i < 2 || i === 4 ? ':' : '') + '-'.repeat(w + 1) + (i < 2 || i === 4 ? '' : ':')).join('|') + '|')
  for (const r of rows) console.log(line(r))
  console.log()
  console.log('Boxes that move more than 50 px (relative to the output) when one machine in the middle is removed:')
  for (const line of stability) console.log('  ' + line)
  console.log()
  if (failures.length) {
    console.log(`FAILED (${failures.length}):`)
    for (const f of failures) console.log('  - ' + f)
    process.exitCode = 1
  } else console.log('All checks passed: edge cases, no overlap, 28 px column gaps, 4 px grid, same layout for shuffled input.')
}

if (process.argv[1] && /check-layout\.ts$/.test(process.argv[1])) main()
