// The planner's view of the modpack: every item, fluid, tag, recipe type and recipe.
// Files are produced by scripts/build-data.mjs.

import { nextPaint, nextTask, parseRecipes } from './slices'

export const FULL_CHANCE = 10000

export const MACHINE_MULTI = 1
export const MACHINE_STEAM = 2
export const MACHINE_GENERATOR = 4

/** [machine item, voltage tier, flags] */
export type MachineEntry = [thing: number, tier: number, flags: number]

export interface RecipeType {
  id: string
  name: string
  /** Thing index of the block that runs this recipe type, or -1. */
  icon: number
  kind: 'gt' | 'craft' | 'other'
  group?: string
  machines: MachineEntry[]
  /** Vanilla recipes GregTech also runs in its electric machines. */
  proxy?: 1
}

export interface RecipeExtra {
  /** Programmed circuit number. */
  c?: number
  /** Blast furnace temperature in kelvin. */
  t?: number
  /** Cleanroom: 1 regular, 2 sterile. */
  cr?: number
  /** EU needed to start (fusion and similar). */
  eu0?: number
  cwu?: number
  tot?: 1
  dim?: string
  res?: 1
  /** Recycling recipe (machine back into materials). */
  rc?: 1
  heat?: number
  rf?: number
  wet?: 1
}

type RawEntry = number | [number, number] | [number, number, number] | [number, number, number, number]
type RawRecipe = [type: number, id: string, duration: number, eut: number, inputs: RawEntry[], outputs: RawEntry[], extra?: RecipeExtra]

interface RawThings {
  v: number
  generated: string
  items: { ids: string[]; names: string[] }
  fluids: { ids: string[]; names: string[] }
  icons: number[]
  cost: { tier: number[]; depth: number[] }
  /** `sizes` lists the resolutions available, each in its own folder under /data/icons/. */
  atlas: { size: number; sizes?: number[]; cols: number; sheets: number }
  tags: { ids: string[]; members: number[][] }
  types: RecipeType[]
  mods: Record<string, string>
}

/** One input or output of a recipe. */
export interface Stack {
  /** Thing index (>= 0) or a tag encoded as -(tagIndex + 1). */
  ref: number
  amount: number
  /** Out of 10000. For inputs, 0 means "needed but not used up". */
  chance: number
  /** Extra chance per voltage tier above the recipe's own, out of 10000. */
  boost: number
}

export interface Recipe {
  index: number
  id: string
  type: RecipeType
  /** Ticks. 0 when the recipe has no fixed duration (crafting). */
  duration: number
  /** EU per tick. Negative for generators. */
  eut: number
  inputs: Stack[]
  outputs: Stack[]
  extra: RecipeExtra
}

const toStack = (entry: RawEntry): Stack =>
  typeof entry === 'number'
    ? { ref: entry, amount: 1, chance: FULL_CHANCE, boost: 0 }
    : { ref: entry[0], amount: entry[1], chance: entry[2] ?? FULL_CHANCE, boost: entry[3] ?? 0 }

/** The lookup tables of a Dataset, as built by `indexDataset`. */
export interface DatasetIndex {
  keyToThing: Map<string, number>
  idToRecipe: Map<string, number>
  /** Compressed "thing -> recipes that output it" table: thing t's recipes are list[start[t]] to list[start[t + 1] - 1]. */
  producerStart: Uint32Array
  producerList: Uint32Array
  machineThings: Set<number>
}

/** How long one slice of indexing runs before it pauses, in ms. */
const SLICE_MS = 8

/**
 * Builds a Dataset's lookup tables. It is a generator so the loader can build them in slices: it
 * yields after about SLICE_MS of work, and the loader lets the browser paint before going on.
 * `new Dataset(things, recipes)` without an index runs it to the end in one go, so both ways run
 * the same code and get the same tables.
 */
export function* indexDataset(things: RawThings, recipes: RawRecipe[]): Generator<void, DatasetIndex, void> {
  const itemIds = things.items.ids
  const fluidIds = things.fluids.ids
  const itemCount = itemIds.length
  const thingCount = itemCount + fluidIds.length
  let deadline = performance.now() + SLICE_MS
  // Reading the clock costs something too, so only every 1024 rounds.
  const tired = (round: number) => (round & 1023) === 1023 && performance.now() > deadline
  const rested = () => {
    deadline = performance.now() + SLICE_MS
  }

  // The same keys as Dataset.key().
  const keyToThing = new Map<string, number>()
  for (let i = 0; i < thingCount; i++) {
    keyToThing.set(i < itemCount ? itemIds[i] : `fluid:${fluidIds[i - itemCount]}`, i)
    if (tired(i)) {
      yield
      rested()
    }
  }
  const machineThings = new Set<number>()
  for (const type of things.types) for (const m of type.machines) machineThings.add(m[0])

  // One pass over the recipes works out each recipe's distinct outputs, counts the producers of
  // every thing, and fills the id map. A recipe can list the same output several times (different
  // chances); it counts once. `seenIn[thing]` holds the last recipe that listed it, which spots a
  // repeat without searching the recipe's outputs so far. The outputs are kept, flat, for the
  // second pass, which places each recipe in its outputs' lists.
  const idToRecipe = new Map<string, number>()
  const counts = new Uint32Array(thingCount + 1)
  const seenIn = new Int32Array(thingCount).fill(-1)
  const outputStart = new Uint32Array(recipes.length + 1)
  const outputs: number[] = []
  for (let r = 0; r < recipes.length; r++) {
    const recipe = recipes[r]
    idToRecipe.set(recipe[1], r)
    for (const entry of recipe[5]) {
      const thing = typeof entry === 'number' ? entry : entry[0]
      if (seenIn[thing] === r) continue
      seenIn[thing] = r
      outputs.push(thing)
      counts[thing + 1]++
    }
    outputStart[r + 1] = outputs.length
    if (tired(r)) {
      yield
      rested()
    }
  }
  for (let i = 0; i < thingCount; i++) counts[i + 1] += counts[i]
  const producerList = new Uint32Array(counts[thingCount])
  const cursor = counts.slice(0, thingCount)
  for (let r = 0; r < recipes.length; r++) {
    for (let k = outputStart[r]; k < outputStart[r + 1]; k++) producerList[cursor[outputs[k]]++] = r
    if (tired(r)) {
      yield
      rested()
    }
  }
  return { keyToThing, idToRecipe, producerStart: counts, producerList, machineThings }
}

function runToEnd<T>(steps: Generator<void, T, void>): T {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** What search() looks through. Built on the first search: only the item picker needs it. */
interface SearchTables {
  lowerNames: string[]
  /** All lower-cased names in one string, "\n" between them; name t starts at nameStart[t]. */
  nameText: string
  nameStart: Uint32Array
  /** The same for the ids. */
  idText: string
  idStart: Uint32Array
}

function joined(list: string[]): { text: string; start: Uint32Array } {
  const start = new Uint32Array(list.length + 1)
  for (let i = 0; i < list.length; i++) start[i + 1] = start[i] + list[i].length + 1
  return { text: list.join('\n'), start }
}

/**
 * Sets marks[t] for every thing t whose entry in `text` contains `word`. One indexOf over the
 * whole text finds the next such thing; then the search goes on from the start of the thing after
 * it. A match never runs across two entries, because words have no whitespace and "\n" is what
 * separates entries.
 */
function markContaining(text: string, start: Uint32Array, word: string, marks: Uint8Array): void {
  let thing = 0
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, start[thing + 1])) {
    while (start[thing + 1] <= at) thing++
    marks[thing] = 1
  }
}

/** How many entries `list.slice(0, limit)` keeps of a list this long. */
function sliceLength(limit: number, length: number): number {
  const end = Math.trunc(limit) || 0
  return end < 0 ? Math.max(length + end, 0) : Math.min(end, length)
}

/**
 * Positions of the `count` lowest scores, lowest first, ties in position order: the same order as
 * sorting every [score, position] pair, without sorting them all. `Math.floor(score * 10)` never
 * goes down as the score goes up, so a lower key always means a lower score: a counting sort by key
 * puts the entries in order up to ties within a key, and only those ties need sorting by exact
 * score. Sorting stops at the bucket that holds the last entry wanted.
 */
function lowestFirst(scores: number[], count: number): number[] {
  const n = scores.length
  const keys = new Int32Array(n)
  let maxKey = 0
  for (let j = 0; j < n; j++) {
    const key = Math.floor(scores[j] * 10)
    keys[j] = key
    if (key > maxKey) maxKey = key
  }
  const bucketStart = new Int32Array(maxKey + 2)
  for (let j = 0; j < n; j++) bucketStart[keys[j] + 1]++
  for (let k = 0; k <= maxKey; k++) bucketStart[k + 1] += bucketStart[k]
  const order = new Int32Array(n)
  const fill = bucketStart.slice(0, maxKey + 1)
  for (let j = 0; j < n; j++) order[fill[keys[j]]++] = j
  const out: number[] = []
  for (let k = 0; k <= maxKey && out.length < count; k++) {
    const from = bucketStart[k]
    const to = bucketStart[k + 1]
    if (to - from > 1) order.subarray(from, to).sort((a, b) => scores[a] - scores[b] || a - b)
    for (let p = from; p < to && out.length < count; p++) out.push(order[p])
  }
  return out
}

export class Dataset {
  readonly generated: string
  readonly itemCount: number
  readonly thingCount: number
  readonly ids: string[]
  readonly names: string[]
  readonly icons: number[]
  /** Lowest voltage tier each thing can be made at from raw materials (255: only through loops). */
  readonly costTier: number[]
  /** Number of recipe steps from raw materials at that tier. */
  readonly costDepth: number[]
  readonly atlas: RawThings['atlas']
  readonly tagIds: string[]
  readonly tagMembers: number[][]
  readonly types: RecipeType[]
  readonly mods: Record<string, string>
  readonly recipeCount: number

  private readonly raw: RawRecipe[]
  private readonly cache = new Map<number, Recipe>()
  private readonly keyToThing: Map<string, number>
  private readonly idToRecipe: Map<string, number>
  // Compressed "thing -> recipes that output it" table.
  private readonly producerStart: Uint32Array
  private readonly producerList: Uint32Array
  private readonly machineThings: Set<number>
  private searchCache?: SearchTables

  /** `index` is the result of `indexDataset(things, recipes)`, if it was built beforehand in slices. */
  constructor(things: RawThings, recipes: RawRecipe[], index: DatasetIndex = runToEnd(indexDataset(things, recipes))) {
    this.generated = things.generated
    this.itemCount = things.items.ids.length
    this.ids = things.items.ids.concat(things.fluids.ids)
    this.names = things.items.names.concat(things.fluids.names)
    this.thingCount = this.ids.length
    this.icons = things.icons
    this.costTier = things.cost.tier
    this.costDepth = things.cost.depth
    this.atlas = things.atlas
    this.tagIds = things.tags.ids
    this.tagMembers = things.tags.members
    this.types = things.types
    this.mods = things.mods
    this.raw = recipes
    this.recipeCount = recipes.length
    this.keyToThing = index.keyToThing
    this.idToRecipe = index.idToRecipe
    this.producerStart = index.producerStart
    this.producerList = index.producerList
    this.machineThings = index.machineThings
  }

  private get searchTables(): SearchTables {
    if (!this.searchCache) {
      const lowerNames = this.names.map((n) => n.toLowerCase())
      const names = joined(lowerNames)
      const ids = joined(this.ids)
      this.searchCache = { lowerNames, nameText: names.text, nameStart: names.start, idText: ids.text, idStart: ids.start }
    }
    return this.searchCache
  }

  /** Lower-cased names (also read by scripts/dev/perf/pick-search-node.mjs). */
  private get lowerNames(): string[] {
    return this.searchTables.lowerNames
  }

  isFluid(thing: number): boolean {
    return thing >= this.itemCount
  }

  /** Stable name used in saved plans: the item id, or "fluid:" + the fluid id. */
  key(thing: number): string {
    return thing >= this.itemCount ? `fluid:${this.ids[thing]}` : this.ids[thing]
  }

  thingOf(key: string): number | undefined {
    return this.keyToThing.get(key)
  }

  modName(thing: number): string {
    const id = this.ids[thing]
    const ns = id.slice(0, id.indexOf(':'))
    return this.mods[ns] ?? ns
  }

  isMachine(thing: number): boolean {
    return this.machineThings.has(thing)
  }

  recipe(index: number): Recipe {
    let recipe = this.cache.get(index)
    if (!recipe) {
      const raw = this.raw[index]
      recipe = {
        index,
        id: raw[1],
        type: this.types[raw[0]],
        duration: raw[2],
        eut: raw[3],
        inputs: raw[4].map(toStack),
        outputs: raw[5].map(toStack),
        extra: raw[6] ?? {},
      }
      this.cache.set(index, recipe)
    }
    return recipe
  }

  recipeById(id: string): Recipe | undefined {
    const index = this.idToRecipe.get(id)
    return index === undefined ? undefined : this.recipe(index)
  }

  /** Number of recipes that output this thing. */
  producerCount(thing: number): number {
    return this.producerStart[thing + 1] - this.producerStart[thing]
  }

  producers(thing: number): Recipe[] {
    const out: Recipe[] = []
    for (let i = this.producerStart[thing]; i < this.producerStart[thing + 1]; i++) {
      out.push(this.recipe(this.producerList[i]))
    }
    return out
  }

  /** Things a reference can be satisfied by, best default first. */
  options(ref: number): number[] {
    return ref >= 0 ? [ref] : this.tagMembers[-ref - 1]
  }

  tagLabel(ref: number): string | null {
    if (ref >= 0) return null
    const id = this.tagIds[-ref - 1]
    return id.startsWith('any:') ? null : `#${id.replace(/^fluid:/, '')}`
  }

  /**
   * Things whose name or id contains every word of the query. Craftable things and
   * closer name matches come first.
   */
  search(query: string, limit = 400): number[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const tables = this.searchTables
    const lowerNames = this.lowerNames
    // A thing matches only if its name or id contains every word, so it must contain the longest
    // one (usually the rarest). Marking those first skips most things without looking at them;
    // the loop below still checks and scores every marked thing exactly as before. A single letter
    // is in most names, where looking at every thing is quicker than hopping from match to match.
    let marks: Uint8Array | null = null
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a), '')
    if (longest.length > 1) {
      marks = new Uint8Array(this.thingCount)
      markContaining(tables.nameText, tables.nameStart, longest, marks)
      markContaining(tables.idText, tables.idStart, longest, marks)
    }
    const scores: number[] = []
    const found: number[] = []
    for (let i = 0; i < this.thingCount; i++) {
      if (marks && marks[i] === 0) continue
      const name = lowerNames[i]
      let score = 0
      let ok = true
      for (const word of words) {
        const at = name.indexOf(word)
        if (at < 0) {
          if (!this.ids[i].includes(word)) {
            ok = false
            break
          }
          score += 40
        } else if (at > 0) score += name[at - 1] === ' ' ? 4 : 12
      }
      if (!ok) continue
      if (this.producerCount(i) === 0) score += 100
      score += name.length * 0.1
      scores.push(score)
      found.push(i)
    }
    // A short query such as "s" matches most things; only the first `limit` need ordering.
    return lowestFirst(scores, sliceLength(limit, found.length)).map((j) => found[j])
  }
}

/**
 * Fetches and indexes the dataset. All of it runs on the main thread, but in slices of a few ms,
 * and each new step's label is painted before the step starts (see ./slices.ts for why).
 */
export async function loadDataset(onProgress?: (step: string) => void): Promise<Dataset> {
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? ''
  // Text, not res.json(): that parses the whole file in one go, in a single long task.
  const get = async (name: string) => {
    const res = await fetch(`${base}/data/${name}`)
    if (!res.ok) throw new Error(`Could not load ${name} (${res.status})`)
    return res.text()
  }
  const step = async (label: string) => {
    onProgress?.(label)
    await nextPaint()
  }
  onProgress?.('Loading items')
  const thingsText = get('things.json')
  const recipesText = get('recipes.json')
  // If things.json fails, its error is the one shown and recipes.json is never awaited; a failure
  // of that one too must not be reported as an unhandled rejection.
  recipesText.catch(() => {})
  // About 20 ms on a first visit: small enough to parse in one go.
  const things = JSON.parse(await thingsText) as RawThings
  await step('Loading recipes')
  const recipes = await parseRecipes<RawRecipe>(await recipesText, nextTask)
  await step('Indexing')
  const steps = indexDataset(things, recipes)
  for (let slice = steps.next(); ; slice = steps.next()) {
    if (slice.done) return new Dataset(things, recipes, slice.value)
    await nextTask()
  }
}
