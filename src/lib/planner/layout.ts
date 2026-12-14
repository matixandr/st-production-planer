// Fast layered layout for the plan graph: links run left to right, supplies on the left, the plan's
// outputs in the last column.
//
// It replaces dagre, which adds a dummy node in every column a long link passes and took seconds on large
// plans. Plans have many long links (a base material feeds machines at every depth), so this layout never
// adds dummies: a long link counts directly between its two ends. Apart from a capped network simplex, the
// work is a fixed number of sweeps over boxes and links.
//
// Steps:
//  1. Loops: a depth-first walk from the outputs against the flow; a link that leads back to a box on the
//     walk is turned around, for layout purposes only.
//  2. Columns: every box as far right as what it feeds allows, then boxes move one at a time to the column,
//     within their allowed range, that shortens their links most, then network simplex finishes the job
//     (it can move whole runs of boxes). Boxes with a single link (a supply for one machine, a leftover of
//     one machine) sit next to that machine; a shared supply sits just left of its first consumer.
//  3. Order within columns, per connected group: a depth-first order from the outputs to start with, then
//     sweeps that sort each column by the mean height of the boxes it links to; the order with the fewest
//     link crossings wins.
//  4. Heights: sweeps that place each column, in its order and without overlap, as close as possible to
//     the boxes it links to (weighted least squares, solved exactly per column by pool-adjacent-violators).
// Groups that reach an output are stacked top to bottom, largest first; the rest are packed in rows below.
// Everything depends on keys and links only, never on the order of the input, so the same plan always
// gets the same layout.

export interface LayoutBox {
  key: string
  width: number
  height: number
  /** One of the plan's outputs: kept in the last column. Ignored for a box that a link leads out of. */
  output?: boolean
}

export interface LayoutLink {
  from: string
  to: string
}

/** Space between boxes in one column. */
const GAP_Y = 28
/** Space between columns, where edge labels sit. A multiple of the grid, so columns stay on it. */
const GAP_X = 152
/** Space between separate groups stacked on top of each other. */
const GROUP_GAP = 96
const GRID = 4

/** Sweeps that reorder the columns, alternating direction. */
const ORDER_SWEEPS = 12
/** The first sweeps look at one side only, as plain barycenter ordering does; later ones at both. */
const ONE_SIDED_SWEEPS = 2
/** Sweeps that only move boxes up and down, order fixed. */
const PLACE_SWEEPS = 24
/** How hard a shared supply pulls its consumers towards its column, against 1 for other links. */
const SUPPLY_PULL = 0.25

/** Network simplex exchanges allowed per box: a safety net, as it starts close to the optimum. */
const NS_PIVOTS_PER_BOX = 2
/** Column width assumed while counting crossings, before the real column widths are known. */
const RECIPE_SPAN = 324

/**
 * Stable insertion sort of ids[0..n) by key[id]. Returns how many pairs were out of order (ties do not
 * count): how many links cross inside a strip, when key is their height at its far side and they entered
 * it in this order. Insertion sort takes time n plus that count, and orders barely change between strips.
 */
function inversions(ids: Int32Array, key: Float64Array, n: number): number {
  let found = 0
  for (let i = 1; i < n; i++) {
    const id = ids[i]
    const k = key[id]
    let j = i - 1
    while (j >= 0 && key[ids[j]] > k) {
      ids[j + 1] = ids[j]
      j--
    }
    found += i - 1 - j
    ids[j + 1] = id
  }
  return found
}

/**
 * Network simplex (Gansner et al. 1993, as dagre does it): integer positions `at` that minimise the
 * weighted sum of at[head] - at[tail] over all edges, subject to at[head] - at[tail] >= 1. Starts from the
 * feasible positions given and improves them in place, stopping after `maxPivots` exchanges at the latest.
 * Returns each node's component number.
 */
function networkSimplex(count: number, tail: Int32Array, head: Int32Array, weight: Float64Array, at: Int32Array, maxPivots: number): Int32Array {
  const m = tail.length
  const ends = new Int32Array(2 * m)
  for (let e = 0; e < m; e++) {
    ends[2 * e] = tail[e]
    ends[2 * e + 1] = head[e]
  }
  // Edges at each node: entries are indices into `ends`, so the edge is entry >> 1.
  const inc = adjacency(count, ends)
  const other = (e: number, v: number) => (tail[e] === v ? head[e] : tail[e])
  const slack = (e: number) => at[head[e]] - at[tail[e]] - 1
  const inTree = new Uint8Array(m)
  const component = new Int32Array(count).fill(-1)
  const roots: number[] = []

  // A spanning tree of tight edges for each component. When it cannot grow, the whole tree shifts so that
  // the tightest edge leaving it becomes tight; that keeps every edge feasible.
  const members: number[] = []
  for (let start = 0; start < count; start++) {
    if (component[start] >= 0) continue
    const id = roots.length
    roots.push(start)
    members.length = 0
    members.push(start)
    component[start] = id
    for (;;) {
      for (let k = 0; k < members.length; k++) {
        const v = members[k]
        for (let i = inc.start[v]; i < inc.start[v + 1]; i++) {
          const e = inc.list[i] >> 1
          const u = other(e, v)
          if (component[u] < 0 && slack(e) === 0) {
            component[u] = id
            inTree[e] = 1
            members.push(u)
          }
        }
      }
      let best = -1
      let bestSlack = Infinity
      for (const v of members) {
        for (let i = inc.start[v]; i < inc.start[v + 1]; i++) {
          const e = inc.list[i] >> 1
          if (component[other(e, v)] < 0 && slack(e) < bestSlack) {
            best = e
            bestSlack = slack(e)
          }
        }
      }
      if (best < 0) break
      const delta = component[tail[best]] === id ? bestSlack : -bestSlack
      for (const v of members) at[v] += delta
    }
  }

  // Postorder numbers (lim), the lowest number in each subtree (low), and parents. A subtree's nodes are
  // post[low - 1] .. post[lim - 1].
  const parent = new Int32Array(count)
  const parentEdge = new Int32Array(count)
  const low = new Int32Array(count)
  const lim = new Int32Array(count)
  const post = new Int32Array(count)
  const stackNode = new Int32Array(count)
  const stackNext = new Int32Array(count)
  /** Numbers the subtree under r (reached through edge `through`, or -1 at a root) from `next` on. */
  const number = (r: number, through: number, next: number): number => {
    parentEdge[r] = through
    parent[r] = through < 0 ? -1 : other(through, r)
    low[r] = next
    let top = 0
    stackNode[0] = r
    stackNext[0] = inc.start[r]
    while (top >= 0) {
      const v = stackNode[top]
      if (stackNext[top] < inc.start[v + 1]) {
        const e = inc.list[stackNext[top]++] >> 1
        if (!inTree[e] || e === parentEdge[v]) continue
        const u = other(e, v)
        parent[u] = v
        parentEdge[u] = e
        low[u] = next
        top++
        stackNode[top] = u
        stackNext[top] = inc.start[u]
      } else {
        lim[v] = next
        post[next - 1] = v
        next++
        top--
      }
    }
    return next
  }
  let next = 1
  for (const r of roots) next = number(r, -1, next)

  // Cut value of a tree edge: the weight of edges across the cut it makes, in its direction minus against.
  // Children first, so each node can build on the cut values below it.
  const cut = new Float64Array(m)
  for (let k = 0; k < count; k++) {
    const v = post[k]
    const e = parentEdge[v]
    if (e < 0) continue
    const childIsTail = tail[e] === v
    let value = weight[e]
    for (let i = inc.start[v]; i < inc.start[v + 1]; i++) {
      const f = inc.list[i] >> 1
      if (f === e) continue
      const towardHead = (tail[f] === v) === childIsTail
      value += towardHead ? weight[f] : -weight[f]
      if (inTree[f]) value += towardHead ? -cut[f] : cut[f]
    }
    cut[e] = value
  }
  /** Walks up from v until its subtree holds w, changing the cut values on the way; returns where it stopped. */
  const climb = (v: number, w: number, change: number, forward: boolean): number => {
    while (!(low[v] <= lim[w] && lim[w] <= lim[v])) {
      const e = parentEdge[v]
      cut[e] += (tail[e] === v) === forward ? change : -change
      v = parent[v]
    }
    return v
  }

  // Exchanges, the most negative cut value first, updating only the part of the tree that changes (as
  // graphviz does).
  for (let pivot = 0; pivot < maxPivots; pivot++) {
    let leave = -1
    let most = 0
    for (let e = 0; e < m; e++) {
      if (inTree[e] && cut[e] < most) {
        leave = e
        most = cut[e]
      }
    }
    if (leave < 0) break
    // The edge to enter: the tightest one from the leaving edge's head side to its tail side.
    const flip = lim[tail[leave]] > lim[head[leave]]
    const under = flip ? head[leave] : tail[leave]
    const lo = low[under]
    const hi = lim[under]
    let enter = -1
    let best = Infinity
    for (let f = 0; f < m; f++) {
      if (inTree[f]) continue
      const tailUnder = lo <= lim[tail[f]] && lim[tail[f]] <= hi
      const headUnder = lo <= lim[head[f]] && lim[head[f]] <= hi
      if (flip === tailUnder && flip !== headUnder && slack(f) < best) {
        best = slack(f)
        enter = f
      }
    }
    if (enter < 0) break
    // Move the side under the leaving edge so the entering edge becomes tight.
    if (best > 0) {
      const delta = flip ? best : -best
      for (let k = low[under] - 1; k < lim[under]; k++) at[post[k]] += delta
    }
    const value = cut[leave]
    const top = climb(tail[enter], head[enter], value, true)
    climb(head[enter], tail[enter], value, false)
    cut[enter] = -value
    cut[leave] = 0
    inTree[leave] = 0
    inTree[enter] = 1
    number(top, parentEdge[top], low[top])
  }
  return component
}

const snap = (n: number) => Math.round(n / GRID) * GRID
const snapUp = (n: number) => Math.ceil(n / GRID) * GRID

/** Compressed adjacency: the edges of node v are list[start[v]] .. list[start[v + 1] - 1]. */
interface Adjacency {
  start: Int32Array
  list: Int32Array
}

function adjacency(n: number, ends: Int32Array): Adjacency {
  const start = new Int32Array(n + 1)
  for (let e = 0; e < ends.length; e++) start[ends[e] + 1]++
  for (let v = 0; v < n; v++) start[v + 1] += start[v]
  const fill = start.slice(0, n)
  const list = new Int32Array(ends.length)
  // Edges are visited in index order, so each node's list keeps that order.
  for (let e = 0; e < ends.length; e++) list[fill[ends[e]]++] = e
  return { start, list }
}

/** Distinct (from, to) pairs in increasing order of from * n + to, with how often each occurs. */
function pairs(n: number, a: ArrayLike<number>, b: ArrayLike<number>, weight: ArrayLike<number>, count: number) {
  const sum = new Map<number, number>()
  for (let i = 0; i < count; i++) {
    const k = a[i] * n + b[i]
    sum.set(k, (sum.get(k) ?? 0) + weight[i])
  }
  const order = [...sum.keys()].sort((p, q) => p - q)
  const from = new Int32Array(order.length)
  const to = new Int32Array(order.length)
  const mult = new Float64Array(order.length)
  order.forEach((k, i) => {
    from[i] = Math.floor(k / n)
    to[i] = k - from[i] * n
    mult[i] = sum.get(k)!
  })
  return { from, to, mult }
}

/** Top-left corner of every box, on a 4px grid. Links between missing boxes, and self links, are ignored. */
export function arrangeFast(boxes: readonly LayoutBox[], links: readonly LayoutLink[]): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>()

  // ---- Boxes in key order: from here on nothing depends on the order of the input. ----
  const merged = new Map<string, { width: number; height: number; output: boolean }>()
  for (const b of boxes) {
    const seen = merged.get(b.key)
    if (seen) {
      seen.width = Math.max(seen.width, b.width)
      seen.height = Math.max(seen.height, b.height)
      seen.output = seen.output || !!b.output
    } else merged.set(b.key, { width: b.width, height: b.height, output: !!b.output })
  }
  // Default sort: UTF-16 code unit order, independent of locale.
  const keys = [...merged.keys()].sort()
  const n = keys.length
  if (n === 0) return positions
  const index = new Map<string, number>()
  const width = new Float64Array(n)
  const height = new Float64Array(n)
  const output = new Uint8Array(n)
  keys.forEach((key, i) => {
    const b = merged.get(key)!
    index.set(key, i)
    width[i] = b.width
    height[i] = b.height
    output[i] = b.output ? 1 : 0
  })

  // ---- Links: both ends present, no self links, parallel links merged into one with a weight. ----
  const rawFrom: number[] = []
  const rawTo: number[] = []
  for (const link of links) {
    const a = index.get(link.from)
    const b = index.get(link.to)
    if (a === undefined || b === undefined || a === b) continue
    rawFrom.push(a)
    rawTo.push(b)
  }
  const ones = new Float64Array(rawFrom.length).fill(1)
  const { from, to, mult } = pairs(n, rawFrom, rawTo, ones, rawFrom.length)
  const edgeCount = from.length
  const outs = adjacency(n, from)
  const ins = adjacency(n, to)

  // ---- 1. Loops: walk against the flow from the outputs; a link back to a box on the walk turns around. ----
  const state = new Uint8Array(n) // 0 new, 1 on the walk, 2 done
  const reversed = new Uint8Array(edgeCount)
  const stackNode = new Int32Array(n)
  const stackNext = new Int32Array(n)
  const walk = (root: number) => {
    if (state[root] !== 0) return
    let top = 0
    stackNode[0] = root
    stackNext[0] = ins.start[root]
    state[root] = 1
    while (top >= 0) {
      const v = stackNode[top]
      if (stackNext[top] < ins.start[v + 1]) {
        const e = ins.list[stackNext[top]++]
        const u = from[e]
        if (state[u] === 1) reversed[e] = 1
        else if (state[u] === 0) {
          state[u] = 1
          top++
          stackNode[top] = u
          stackNext[top] = ins.start[u]
        }
      } else {
        state[v] = 2
        top--
      }
    }
  }
  for (let v = 0; v < n; v++) if (output[v]) walk(v)
  for (let v = 0; v < n; v++) if (outs.start[v + 1] === outs.start[v]) walk(v)
  for (let v = 0; v < n; v++) walk(v)

  // The acyclic graph used for the layout: a -> b means a sits left of b.
  const dagA = new Int32Array(edgeCount)
  const dagB = new Int32Array(edgeCount)
  for (let e = 0; e < edgeCount; e++) {
    dagA[e] = reversed[e] ? to[e] : from[e]
    dagB[e] = reversed[e] ? from[e] : to[e]
  }
  const dag = pairs(n, dagA, dagB, mult, edgeCount)
  const dagCount = dag.from.length
  const succ = adjacency(n, dag.from)
  const pred = adjacency(n, dag.to)
  const succN = (v: number) => succ.start[v + 1] - succ.start[v]
  const predN = (v: number) => pred.start[v + 1] - pred.start[v]
  const pinned = (v: number) => output[v] === 1 && succN(v) === 0

  // ---- 2. Columns, counted from the right: rank 0 is the last column. ----
  // Reverse topological order: every box after all the boxes it feeds.
  const order = new Int32Array(n)
  {
    const left = new Int32Array(n)
    let tail = 0
    for (let v = 0; v < n; v++) {
      left[v] = succN(v)
      if (left[v] === 0) order[tail++] = v
    }
    for (let head = 0; head < tail; head++) {
      const v = order[head]
      for (let i = pred.start[v]; i < pred.start[v + 1]; i++) {
        const u = dag.from[pred.list[i]]
        if (--left[u] === 0) order[tail++] = u
      }
    }
  }
  const rank = new Int32Array(n)
  for (const v of order) {
    let r = 0
    for (let i = succ.start[v]; i < succ.start[v + 1]; i++) r = Math.max(r, rank[dag.to[succ.list[i]]] + 1)
    rank[v] = r
  }

  // Followers: a box with a single link whose other end is not one too (a supply for one machine, a
  // leftover of one machine). They go next to that end afterwards and constrain nothing before.
  const deadEnd = (v: number) => succN(v) === 0 && output[v] === 0 && predN(v) > 0
  const follows = new Int32Array(n).fill(-1)
  for (let v = 0; v < n; v++) {
    if (deadEnd(v) && predN(v) === 1) {
      const p = dag.from[pred.list[pred.start[v]]]
      if (!(predN(p) === 0 && succN(p) === 1)) follows[v] = p
    }
  }
  for (let v = 0; v < n; v++) {
    if (predN(v) === 0 && succN(v) === 1) {
      const s = dag.to[succ.list[succ.start[v]]]
      if (follows[s] < 0) follows[v] = s
    }
  }

  // Move each box to the column in its allowed range that shortens its links most. Each move lowers the
  // weighted total link length, so this settles; the cap is a safety net.
  for (let pass = 0; pass < 64; pass++) {
    let moved = false
    for (let k = 0; k < n; k++) {
      const v = order[pass % 2 === 0 ? k : n - 1 - k]
      if (follows[v] >= 0 || pinned(v)) continue
      let lo = succN(v) > 0 ? 1 : 0
      let hi = Infinity
      let pullIn = 0
      let pullOut = 0
      let anyIn = false
      for (let i = succ.start[v]; i < succ.start[v + 1]; i++) {
        const e = succ.list[i]
        const u = dag.to[e]
        if (follows[u] >= 0) continue
        lo = Math.max(lo, rank[u] + 1)
        pullOut += dag.mult[e]
      }
      for (let i = pred.start[v]; i < pred.start[v + 1]; i++) {
        const e = pred.list[i]
        const u = dag.from[e]
        if (follows[u] >= 0) continue
        anyIn = true
        hi = Math.min(hi, rank[u] - 1)
        pullIn += dag.mult[e] * (predN(u) === 0 ? SUPPLY_PULL : 1)
      }
      let target: number
      if (!anyIn) target = lo
      else if (succN(v) === 0) target = hi
      else target = pullIn > pullOut ? hi : pullIn < pullOut ? lo : rank[v]
      if (target !== rank[v]) {
        rank[v] = target
        moved = true
      }
    }
    if (!moved) break
  }

  // Then network simplex from there: it also moves whole runs of boxes, which one-at-a-time moves cannot.
  // Followers stay out; the outputs count as one box, so they end up in one column.
  {
    const ns = new Int32Array(n).fill(-1)
    let count = 0
    let merged = -1
    for (let v = 0; v < n; v++) {
      if (follows[v] >= 0) continue
      if (pinned(v)) {
        if (merged < 0) merged = count++
        ns[v] = merged
      } else ns[v] = count++
    }
    const ta: number[] = []
    const hb: number[] = []
    const w: number[] = []
    for (let e = 0; e < dagCount; e++) {
      const a = dag.from[e]
      const b = dag.to[e]
      if (ns[a] < 0 || ns[b] < 0) continue
      ta.push(ns[a])
      hb.push(ns[b])
      w.push(dag.mult[e] * (predN(a) === 0 ? SUPPLY_PULL : 1))
    }
    const nsEdges = pairs(count, ta, hb, w, ta.length)
    const at = new Int32Array(count)
    for (let v = 0; v < n; v++) if (ns[v] >= 0) at[ns[v]] = -rank[v]
    const component = networkSimplex(count, nsEdges.from, nsEdges.to, nsEdges.mult, at, NS_PIVOTS_PER_BOX * count + 64)
    // Back to ranks counted from the right: from the outputs where a group has them, else from its right end.
    const reference = new Map<number, number>()
    for (let i = 0; i < count; i++) reference.set(component[i], Math.max(reference.get(component[i]) ?? -Infinity, at[i]))
    if (merged >= 0) reference.set(component[merged], at[merged])
    for (let v = 0; v < n; v++) if (ns[v] >= 0) rank[v] = reference.get(component[ns[v]])! - at[ns[v]]
    // Nothing may end up right of the outputs, or level with them unless it is a dead end.
    for (const v of order) {
      if (follows[v] >= 0) continue
      if (pinned(v)) {
        rank[v] = 0
        continue
      }
      let lo = succN(v) > 0 ? 1 : 0
      for (let i = succ.start[v]; i < succ.start[v + 1]; i++) {
        const u = dag.to[succ.list[i]]
        if (follows[u] < 0) lo = Math.max(lo, rank[u] + 1)
      }
      rank[v] = Math.max(rank[v], lo)
    }
  }
  for (let v = 0; v < n; v++) if (follows[v] >= 0) rank[v] = rank[follows[v]] + (predN(v) === 0 ? 1 : -1)

  // ---- Groups of connected boxes, largest first, then by first key. ----
  const root = new Int32Array(n)
  for (let v = 0; v < n; v++) root[v] = v
  const find = (v: number) => {
    while (root[v] !== v) {
      root[v] = root[root[v]]
      v = root[v]
    }
    return v
  }
  for (let e = 0; e < edgeCount; e++) {
    const a = find(from[e])
    const b = find(to[e])
    if (a !== b) root[Math.max(a, b)] = Math.min(a, b)
  }
  const groupOf = new Map<number, number[]>()
  for (let v = 0; v < n; v++) {
    const g = find(v)
    let list = groupOf.get(g)
    if (!list) groupOf.set(g, (list = []))
    list.push(v)
  }
  const groups = [...groupOf.values()].sort((a, b) => b.length - a.length || a[0] - b[0])

  // Link weights for placing boxes vertically: short links and links between few-linked boxes pull hardest.
  const degree = new Float64Array(n)
  for (let v = 0; v < n; v++) degree[v] = succN(v) + predN(v)
  const pull = new Float64Array(dagCount)

  const y = new Float64Array(n) // centre
  const top = new Float64Array(n)
  const desired = new Float64Array(n)
  const weight = new Float64Array(n)
  const slot = new Int32Array(n) // position within its column
  // Scratch for pool-adjacent-violators.
  const offset = new Float64Array(n)
  const blockW = new Float64Array(n)
  const blockS = new Float64Array(n)
  const blockEnd = new Int32Array(n)

  /** Place a column in its order, as close to `desired` as the gaps allow (weighted least squares). */
  const place = (column: number[]) => {
    let blocks = 0
    let o = 0
    for (let i = 0; i < column.length; i++) {
      const v = column[i]
      if (i > 0) o += (height[column[i - 1]] + height[v]) / 2 + GAP_Y
      offset[i] = o
      blockW[blocks] = weight[v]
      blockS[blocks] = weight[v] * (desired[v] - o)
      blockEnd[blocks] = i
      blocks++
      while (blocks > 1 && blockS[blocks - 2] / blockW[blocks - 2] >= blockS[blocks - 1] / blockW[blocks - 1]) {
        blockW[blocks - 2] += blockW[blocks - 1]
        blockS[blocks - 2] += blockS[blocks - 1]
        blockEnd[blocks - 2] = blockEnd[blocks - 1]
        blocks--
      }
    }
    let i = 0
    for (let b = 0; b < blocks; b++) {
      const z = blockS[b] / blockW[b]
      for (; i <= blockEnd[b]; i++) y[column[i]] = z + offset[i]
    }
  }

  /** Desired height of each box: the weighted mean height of what it links to on the sides asked for. */
  const aim = (column: number[], left: boolean, right: boolean) => {
    for (const v of column) {
      let w = 0
      let s = 0
      if (right) {
        for (let i = succ.start[v]; i < succ.start[v + 1]; i++) {
          const e = succ.list[i]
          w += pull[e]
          s += pull[e] * y[dag.to[e]]
        }
      }
      if (left) {
        for (let i = pred.start[v]; i < pred.start[v + 1]; i++) {
          const e = pred.list[i]
          w += pull[e]
          s += pull[e] * y[dag.from[e]]
        }
      }
      // A box with no links on this side keeps its place, but gives way to the others.
      desired[v] = w > 0 ? s / w : y[v]
      weight[v] = w > 0 ? w : 1e-3
    }
  }

  const reorder = (column: number[]) => {
    column.sort((a, b) => desired[a] - desired[b] || slot[a] - slot[b])
    column.forEach((v, i) => (slot[v] = i))
  }

  /**
   * Crossings among a group's links at the current heights, each link drawn straight from the right side
   * of its source's column to the left side of its target's. Swept strip by strip between column sides:
   * links enter a strip in their order at its left side, and each pair whose order differs at its right
   * side crosses inside it.
   */
  const crossings = (group: number[], high: number): number => {
    const sideX = (k: number) => (k >> 1) * (RECIPE_SPAN + GAP_X) + (k & 1 ? RECIPE_SPAN : 0)
    const strips = 2 * high
    let m = 0
    for (const v of group) m += succN(v)
    const startY = new Float64Array(m)
    const startX = new Float64Array(m)
    const slope = new Float64Array(m)
    const end = new Int32Array(m)
    const first = new Int32Array(strips + 1)
    for (const v of group) for (let i = succ.start[v]; i < succ.start[v + 1]; i++) first[2 * (high - rank[v]) + 2]++
    for (let s = 0; s < strips; s++) first[s + 1] += first[s]
    const fill = first.slice(0, strips)
    for (const v of group) {
      const s0 = 2 * (high - rank[v]) + 1
      for (let i = succ.start[v]; i < succ.start[v + 1]; i++) {
        const u = dag.to[succ.list[i]]
        const id = fill[s0]++
        const s1 = 2 * (high - rank[u])
        startY[id] = y[v]
        startX[id] = sideX(s0)
        slope[id] = (y[u] - y[v]) / (sideX(s1) - sideX(s0))
        end[id] = s1
      }
    }
    const here = new Float64Array(m) // height at the side of the strip being swept
    const later = new Float64Array(m)
    let order = new Int32Array(m)
    let merged = new Int32Array(m)
    let alive = 0
    let found = 0
    for (let s = 0; s < strips; s++) {
      const right = sideX(s + 1)
      let kept = 0
      for (let i = 0; i < alive; i++) if (end[order[i]] > s) order[kept++] = order[i]
      alive = kept
      // Links that start here, by height, then by where they head (links from one box do not cross).
      const lo = first[s]
      const hi = first[s + 1]
      if (hi > lo) {
        const fresh = new Int32Array(hi - lo)
        for (let id = lo; id < hi; id++) {
          fresh[id - lo] = id
          here[id] = startY[id]
          later[id] = startY[id] + slope[id] * (right - startX[id])
        }
        inversions(fresh, later, fresh.length)
        inversions(fresh, here, fresh.length)
        let i = 0
        let j = 0
        let k = 0
        while (i < alive || j < fresh.length) {
          if (j >= fresh.length || (i < alive && here[order[i]] <= here[fresh[j]])) merged[k++] = order[i++]
          else merged[k++] = fresh[j++]
        }
        const swap = order
        order = merged
        merged = swap
        alive = k
      }
      for (let i = 0; i < alive; i++) {
        const id = order[i]
        here[id] = startY[id] + slope[id] * (right - startX[id])
      }
      found += inversions(order, here, alive)
    }
    return found
  }

  const laid: { layers: number[][]; high: number; anchored: boolean; extent: number; dk: number; dy: number }[] = []
  let maxRank = 0
  for (const group of groups) {
    let low = Infinity
    for (const v of group) low = Math.min(low, rank[v])
    let high = 0
    for (const v of group) {
      rank[v] -= low
      high = Math.max(high, rank[v])
    }
    maxRank = Math.max(maxRank, high)
    for (const v of group) {
      for (let i = succ.start[v]; i < succ.start[v + 1]; i++) {
        const e = succ.list[i]
        const u = dag.to[e]
        pull[e] = Math.sqrt(dag.mult[e]) / (rank[v] - rank[u]) / Math.sqrt(degree[v] * degree[u])
      }
    }

    // ---- 3. Start order: depth first from the outputs, each box under the box it is laid out next to. ----
    // That box is the closest consumer that leads on to an output, or for a dead end, its closest maker.
    const children = new Map<number, number[]>()
    const roots: number[] = []
    for (const v of group) {
      let anchor = -1
      if (succN(v) > 0) {
        let best = -1
        for (let i = succ.start[v]; i < succ.start[v + 1]; i++) {
          const e = succ.list[i]
          const u = dag.to[e]
          if (deadEnd(u)) continue
          if (best < 0 || rank[u] > rank[dag.to[best]] || (rank[u] === rank[dag.to[best]] && dag.mult[e] > dag.mult[best])) best = e
        }
        if (best >= 0) anchor = dag.to[best]
      } else if (!pinned(v)) {
        for (let i = pred.start[v]; i < pred.start[v + 1]; i++) {
          const u = dag.from[pred.list[i]]
          if (anchor < 0 || rank[u] < rank[anchor]) anchor = u
        }
      }
      if (anchor < 0) roots.push(v)
      else {
        let list = children.get(anchor)
        if (!list) children.set(anchor, (list = []))
        list.push(v)
      }
    }
    roots.sort((a, b) => output[b] - output[a] || a - b)
    const layers: number[][] = Array.from({ length: high + 1 }, () => [])
    const stack: number[] = []
    for (let r = roots.length - 1; r >= 0; r--) stack.push(roots[r])
    while (stack.length > 0) {
      const v = stack.pop()!
      layers[rank[v]].push(v)
      const list = children.get(v)
      if (list) for (let c = list.length - 1; c >= 0; c--) stack.push(list[c])
    }
    for (const column of layers) {
      let cursor = 0
      column.forEach((v, i) => {
        slot[v] = i
        y[v] = cursor + height[v] / 2
        cursor += height[v] + GAP_Y
      })
    }

    // Sweeps: right to left using what each box feeds, then left to right using what feeds it; after the
    // first two, both sides count. The order with the fewest crossings wins.
    let fewest = Infinity
    let best: number[][] = layers
    const bestY = new Float64Array(group.length)
    for (let sweep = 0; sweep < ORDER_SWEEPS; sweep++) {
      if (sweep % 2 === 0) {
        for (let r = 1; r <= high; r++) {
          aim(layers[r], sweep >= ONE_SIDED_SWEEPS, true)
          reorder(layers[r])
          place(layers[r])
        }
      } else {
        for (let r = high - 1; r >= 0; r--) {
          aim(layers[r], true, sweep >= ONE_SIDED_SWEEPS)
          reorder(layers[r])
          place(layers[r])
        }
      }
      if (sweep < ONE_SIDED_SWEEPS && ORDER_SWEEPS > ONE_SIDED_SWEEPS) continue
      const found = group.length > 2 ? crossings(group, high) : 0
      if (found < fewest) {
        fewest = found
        best = layers.map((column) => column.slice())
        group.forEach((v, i) => (bestY[i] = y[v]))
      }
      if (found === 0) break
    }
    for (let r = 0; r <= high; r++) {
      layers[r] = best[r]
      layers[r].forEach((v, i) => (slot[v] = i))
    }
    group.forEach((v, i) => (y[v] = bestY[i]))

    // ---- 4. Heights, order fixed: each column in turn as close as it can get to all its links. ----
    for (let sweep = 0; sweep < PLACE_SWEEPS; sweep++) {
      for (let k = 0; k <= high; k++) {
        const column = layers[sweep % 2 === 0 ? high - k : k]
        aim(column, true, true)
        place(column)
      }
    }
    laid.push({ layers, high, anchored: group.some(pinned), extent: 0, dk: 0, dy: 0 })
  }

  // ---- Grid. Snap each group's columns down from its top, keeping the gaps. ----
  for (const g of laid) {
    let shift = Infinity
    for (const column of g.layers) for (const v of column) shift = Math.min(shift, y[v] - height[v] / 2)
    let first = Infinity
    let bottom = -Infinity
    for (const column of g.layers) {
      let floor = -Infinity
      for (const v of column) {
        let t = snap(y[v] - height[v] / 2 - shift)
        if (t < floor) t = snapUp(floor)
        top[v] = t
        floor = t + height[v] + GAP_Y
        first = Math.min(first, t)
        bottom = Math.max(bottom, t + height[v])
      }
    }
    for (const column of g.layers) for (const v of column) top[v] -= first
    g.extent = bottom - first
  }
  // Groups that lead to an output are stacked with their outputs in the last column. Groups that do not
  // (unused machines, a loop on its own) are packed side by side in rows below, from the right.
  let cursor = 0
  for (const g of laid) {
    if (!g.anchored) continue
    g.dy = cursor
    cursor += snapUp(g.extent + GROUP_GAP)
  }
  let shiftRank = 0
  let rowHeight = 0
  for (const g of laid) {
    if (g.anchored) continue
    if (shiftRank > 0 && shiftRank + g.high > maxRank) {
      cursor += snapUp(rowHeight + GROUP_GAP)
      shiftRank = 0
      rowHeight = 0
    }
    g.dk = shiftRank
    g.dy = cursor
    shiftRank += g.high + 1
    rowHeight = Math.max(rowHeight, g.extent)
  }

  // Columns from the left, each as wide as its widest box.
  const columnWidth = new Float64Array(maxRank + 1)
  for (const g of laid) {
    for (const column of g.layers) {
      for (const v of column) {
        const c = maxRank - rank[v] - g.dk
        columnWidth[c] = Math.max(columnWidth[c], snapUp(width[v]))
      }
    }
  }
  const columnX = new Float64Array(maxRank + 1)
  for (let c = 1; c <= maxRank; c++) columnX[c] = columnX[c - 1] + columnWidth[c - 1] + GAP_X
  for (const g of laid) {
    for (const column of g.layers) {
      for (const v of column) {
        const c = maxRank - rank[v] - g.dk
        // Boxes narrower than their column sit against the side their links use.
        const spare = columnWidth[c] - width[v]
        const x = succN(v) === 0 ? 0 : predN(v) === 0 ? Math.floor(spare / GRID) * GRID : snap(spare / 2)
        positions.set(keys[v], { x: columnX[c] + x, y: top[v] + g.dy })
      }
    }
  }
  return positions
}
