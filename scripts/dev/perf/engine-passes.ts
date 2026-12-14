// Instrumented copy of the original runs loop of src/lib/planner/solve.ts (commit 50a4441), kept as the reference for check-expansion.ts.
// Counts passes, per-pass CPU time, how the change shrinks, and which recipes form loops.
// Run: npx tsx scripts/dev/perf/engine-passes.ts
import { cpuMs, buildPlan, fmt, loadDataset, prepare, TEST_PLANS, type Prepared } from './engine-common'
import type { Dataset } from '@/lib/data/dataset'

const EPSILON = 1e-9
const MAX_PASSES = 4000

export interface LoopResult {
  runs: Float64Array
  passes: number
  settled: boolean
  unstable: boolean
  changes: number[]
}

/** Same arithmetic as solve.ts:159-189. `order` changes the visiting order only (null = index order). */
export function originalLoop(p: Prepared, order: number[] | null, maxPasses = MAX_PASSES): LoopResult {
  const { uses, gives, wanted, makes } = p
  const amountIn = (map: Map<number, { node: number; amount: number }[]>, thing: number, node: number) =>
    map.get(thing)?.find((f) => f.node === node)?.amount ?? 0
  const count = makes.length
  const runs = new Float64Array(count)
  let unstable = false
  let settled = count === 0
  const changes: number[] = []
  let passes = 0
  for (let pass = 0; pass < maxPasses && !settled; pass++) {
    passes++
    let change = 0
    for (let k = 0; k < count; k++) {
      const n = order ? order[k] : k
      let required = 0
      for (const thing of makes[n]) {
        const net = amountIn(gives, thing, n) - amountIn(uses, thing, n)
        if (net <= EPSILON) {
          unstable = true
          continue
        }
        let need = wanted.get(thing) ?? 0
        for (const f of uses.get(thing) ?? []) if (f.node !== n) need += runs[f.node] * f.amount
        for (const f of gives.get(thing) ?? []) if (f.node !== n) need -= runs[f.node] * f.amount
        required = Math.max(required, need / net)
      }
      if (!(required > 0)) required = 0
      change = Math.max(change, Math.abs(required - runs[n]) / Math.max(1e-12, required, runs[n]))
      runs[n] = required
    }
    changes.push(change)
    if (change < 1e-10) settled = true
    else if (!Number.isFinite(change) || runs.some((r) => r > 1e15)) break
  }
  return { runs, passes, settled, unstable, changes }
}

/** Node n depends on node m when m uses or gives a thing that n was chosen to make (the runs of m enter n's need). */
export function dependencies(p: Prepared): number[][] {
  const deps: number[][] = p.makes.map(() => [])
  p.makes.forEach((things, n) => {
    const seen = new Set<number>()
    for (const thing of things) {
      for (const f of [...(p.uses.get(thing) ?? []), ...(p.gives.get(thing) ?? [])]) {
        if (f.node !== n && !seen.has(f.node)) {
          seen.add(f.node)
          deps[n].push(f.node)
        }
      }
    }
  })
  return deps
}

/** Tarjan's strongly connected components. Output is dependency-first: every component comes after the ones it depends on. */
export function components(deps: number[][]): number[][] {
  const n = deps.length
  const index = new Array<number>(n).fill(-1)
  const low = new Array<number>(n).fill(0)
  const onStack = new Array<boolean>(n).fill(false)
  const stack: number[] = []
  const out: number[][] = []
  let counter = 0
  const visit = (v: number) => {
    index[v] = low[v] = counter++
    stack.push(v)
    onStack[v] = true
    for (const w of deps[v]) {
      if (index[w] < 0) {
        visit(w)
        low[v] = Math.min(low[v], low[w])
      } else if (onStack[w]) low[v] = Math.min(low[v], index[w])
    }
    if (low[v] === index[v]) {
      const comp: number[] = []
      let w: number
      do {
        w = stack.pop()!
        onStack[w] = false
        comp.push(w)
      } while (w !== v)
      out.push(comp)
    }
  }
  for (let v = 0; v < n; v++) if (index[v] < 0) visit(v)
  return out
}

function countNetUnstable(p: Prepared): number {
  let bad = 0
  p.makes.forEach((things, n) => {
    for (const thing of things) {
      const g = (p.gives.get(thing) ?? []).find((f) => f.node === n)?.amount ?? 0
      const u = (p.uses.get(thing) ?? []).find((f) => f.node === n)?.amount ?? 0
      if (g - u <= EPSILON) bad++
    }
  })
  return bad
}

function main() {
  const data: Dataset = loadDataset()
  for (const [item, depth] of TEST_PLANS) {
    const plan = buildPlan(data, item, depth)
    const p = prepare(data, plan)
    const deps = dependencies(p)
    const comps = components(deps)
    const loops = comps.filter((c) => c.length > 1 || deps[c[0]].includes(c[0]))
    const inLoops = loops.reduce((s, c) => s + c.length, 0)
    const largest = loops.reduce((a, c) => (c.length > a.length ? c : a), [] as number[])

    const base = originalLoop(p, null)
    const timing = cpuMs(() => originalLoop(p, null), 20, 3)
    const perPass = timing.median / base.passes
    const idx = (k: number) => (k < base.changes.length ? base.changes[k].toExponential(2) : '-')
    const firstBelow = (t: number) => {
      const k = base.changes.findIndex((c) => c < t)
      return k < 0 ? 'never' : String(k + 1)
    }
    const tail = base.changes.slice(-2)
    const ratio = tail.length === 2 && tail[0] > 0 ? (tail[1] / tail[0]).toFixed(5) : 'n/a'

    const tarjanOrder = comps.flat()
    const reverseOrder = [...Array(p.makes.length).keys()].reverse()
    const byTarjan = originalLoop(p, tarjanOrder)
    const byReverse = originalLoop(p, reverseOrder)

    console.log(`\n=== ${item} (depth ${depth}) ===`)
    console.log(`machines (recipe nodes) ${p.makes.length}, dependency edges ${deps.reduce((s, d) => s + d.length, 0)}`)
    console.log(`components ${comps.length}; components with a loop ${loops.length}; recipes inside loops ${inLoops}; largest loop ${largest.length}`)
    console.log(`pairs with net output <= eps (sets unstable): ${countNetUnstable(p)}`)
    console.log(`original loop, index order: passes ${base.passes}, settled ${base.settled}, unstable ${base.unstable}`)
    console.log(`  change in pass 1 ${idx(0)}, pass 2 ${idx(1)}, pass 10 ${idx(9)}, pass 100 ${idx(99)}, pass 1000 ${idx(999)}, last ${base.changes.length ? base.changes[base.changes.length - 1].toExponential(2) : '-'}`)
    console.log(`  passes until change < 1e-3: ${firstBelow(1e-3)}, < 1e-6: ${firstBelow(1e-6)}, < 1e-10: ${firstBelow(1e-10)}`)
    console.log(`  change ratio between the last two passes ${ratio} (about the loop gain)`)
    console.log(`  CPU per solve loop: median ${fmt(timing.median)} ms, min ${fmt(timing.min)} ms; per pass median ${fmt(perPass)} ms`)
    console.log(`original loop, dependency-first order (Tarjan): passes ${byTarjan.passes}, settled ${byTarjan.settled}`)
    console.log(`original loop, reverse index order:           passes ${byReverse.passes}, settled ${byReverse.settled}`)
    if (largest.length > 0) {
      console.log(`largest loop, recipes (first 12) and what each makes:`)
      for (const n of largest.slice(0, 12)) {
        const made = p.makes[n].map((t) => data.key(t)).join(', ')
        console.log(`  ${p.recipeIds[n]}  makes ${made}`)
      }
    }
  }
}

if (process.argv[1]?.endsWith('engine-passes.ts')) main()
