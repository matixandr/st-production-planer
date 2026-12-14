// The real test graphs for the layout check, built the way graph.tsx builds them, cached on disk.
// Used by check-layout.ts. Run alone to rebuild the cache:
//   npx tsx scripts/dev/perf/layout-graphs.ts
// The plan expansion is copied here (from scripts/dev/perf/engine-common.ts / plan-size.ts) instead of imported.
// The cache in .cache/layout-graphs/ keeps the test
// graphs fixed while src/ changes underneath; pass --rebuild to check-layout to refresh it.
import fs from 'node:fs'
import path from 'node:path'
import { RECIPE_WIDTH, TERMINAL_HEIGHT, TERMINAL_WIDTH, recipeHeight } from '@/components/planner/node-size'
import { Dataset } from '@/lib/data/dataset'
import { emptyPlan, type Plan } from '@/lib/planner/plan'
import { defaultRecipe } from '@/lib/planner/rank'
import { resolveRef, solve } from '@/lib/planner/solve'

export const TARGETS: [string, number][] = [
  ['gtceu:lv_electric_motor', 2],
  ['gtceu:electric_blast_furnace', 14],
  ['gtceu:luv_machine_hull', 14],
  ['gtceu:nano_processor_mainframe', 14],
  ['gtceu:quantum_processor_mainframe', 14],
  ['gtceu:wetware_processor_mainframe', 14],
]

export type BoxKind = 'recipe' | 'source' | 'target' | 'byproduct'
export interface GBox {
  key: string
  kind: BoxKind
  width: number
  height: number
}
export interface GLink {
  key: string
  from: string
  to: string
}
export interface TestGraph {
  target: string
  depth: number
  mode: 'supply' | 'nosupply'
  boxes: GBox[]
  links: GLink[]
}

const CACHE = path.join('.cache', 'layout-graphs', 'graphs.json')

function buildPlan(data: Dataset, item: string, depth: number): Plan {
  const target = data.thingOf(item)
  if (target === undefined) throw new Error('unknown item ' + item)
  const plan = emptyPlan()
  plan.targets.push({ thing: item, rate: 1 / 60 })
  const first = defaultRecipe(data, target)
  if (first) plan.makes[item] = first.id
  const used = new Set<string>(first ? [first.id] : [])
  for (let d = 0; d < depth; d++) {
    let added = 0
    for (const id of [...used]) {
      for (const input of data.recipeById(id)!.inputs) {
        if (input.chance === 0) continue
        const inputKey = data.key(resolveRef(data, plan, input.ref))
        if (plan.makes[inputKey]) continue
        const candidate = defaultRecipe(data, data.thingOf(inputKey)!)
        if (candidate && !used.has(candidate.id)) {
          plan.makes[inputKey] = candidate.id
          used.add(candidate.id)
          added++
        }
      }
    }
    if (added === 0) break
  }
  return plan
}

function build(): TestGraph[] {
  const data = new Dataset(JSON.parse(fs.readFileSync('public/data/things.json', 'utf8')), JSON.parse(fs.readFileSync('public/data/recipes.json', 'utf8')).recipes)
  const out: TestGraph[] = []
  for (const [target, depth] of TARGETS) {
    const solution = solve(data, buildPlan(data, target, depth))
    // graph.tsx boxes(): recipe nodes first, then terminals; links in solution order.
    const all: GBox[] = [
      ...solution.nodes.map((n): GBox => ({ key: n.key, kind: 'recipe', width: RECIPE_WIDTH, height: recipeHeight(n) })),
      ...solution.terminals.map((t): GBox => ({ key: t.key, kind: t.kind, width: TERMINAL_WIDTH, height: TERMINAL_HEIGHT })),
    ]
    const links = solution.links.map((l) => ({ key: l.key, from: l.from, to: l.to }))
    out.push({ target, depth, mode: 'supply', boxes: all, links })
    out.push({
      target,
      depth,
      mode: 'nosupply',
      boxes: all.filter((b) => b.kind !== 'source'),
      links: links.filter((l) => !l.from.startsWith('in:')),
    })
  }
  return out
}

export function loadGraphs(rebuild = process.argv.includes('--rebuild')): TestGraph[] {
  if (!rebuild && fs.existsSync(CACHE)) return JSON.parse(fs.readFileSync(CACHE, 'utf8')) as TestGraph[]
  const graphs = build()
  fs.mkdirSync(path.dirname(CACHE), { recursive: true })
  fs.writeFileSync(CACHE, JSON.stringify(graphs))
  return graphs
}

export const shortName = (target: string) => target.replace(/^.*:/, '')

if (process.argv[1] && /layout-graphs\.ts$/.test(process.argv[1])) {
  for (const g of loadGraphs(true)) console.log(`${g.target.padEnd(36)} ${g.mode.padEnd(9)} boxes ${String(g.boxes.length).padStart(4)}  links ${String(g.links.length).padStart(4)}`)
}
