// The planner's view of the modpack: every item, fluid, tag, recipe type and recipe.
// Files are produced by scripts/build-data.mjs.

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
  private readonly keyToThing = new Map<string, number>()
  private readonly idToRecipe = new Map<string, number>()
  private readonly lowerNames: string[]
  // Compressed "thing -> recipes that output it" table.
  private readonly producerStart: Uint32Array
  private readonly producerList: Uint32Array
  private readonly machineThings = new Set<number>()

  constructor(things: RawThings, recipes: RawRecipe[]) {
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
    this.lowerNames = this.names.map((n) => n.toLowerCase())

    for (let i = 0; i < this.thingCount; i++) this.keyToThing.set(this.key(i), i)
    for (const type of this.types) for (const m of type.machines) this.machineThings.add(m[0])

    // A recipe can list the same output several times (different chances); count it once.
    const outputsOf = (r: number): number[] => {
      const things: number[] = []
      for (const entry of recipes[r][5]) {
        const thing = typeof entry === 'number' ? entry : entry[0]
        if (!things.includes(thing)) things.push(thing)
      }
      return things
    }
    const counts = new Uint32Array(this.thingCount + 1)
    for (let r = 0; r < recipes.length; r++) {
      this.idToRecipe.set(recipes[r][1], r)
      for (const thing of outputsOf(r)) counts[thing + 1]++
    }
    for (let i = 0; i < this.thingCount; i++) counts[i + 1] += counts[i]
    this.producerStart = counts
    this.producerList = new Uint32Array(counts[this.thingCount])
    const cursor = counts.slice(0, this.thingCount)
    for (let r = 0; r < recipes.length; r++) {
      for (const thing of outputsOf(r)) this.producerList[cursor[thing]++] = r
    }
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
    const scored: [score: number, thing: number][] = []
    for (let i = 0; i < this.thingCount; i++) {
      const name = this.lowerNames[i]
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
      scored.push([score, i])
    }
    scored.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    return scored.slice(0, limit).map((s) => s[1])
  }
}

export async function loadDataset(onProgress?: (step: string) => void): Promise<Dataset> {
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? ''
  const get = async (name: string) => {
    const res = await fetch(`${base}/data/${name}`)
    if (!res.ok) throw new Error(`Could not load ${name} (${res.status})`)
    return res.json()
  }
  onProgress?.('Loading items')
  const thingsPromise = get('things.json')
  const recipesPromise = get('recipes.json')
  const things = (await thingsPromise) as RawThings
  onProgress?.('Loading recipes')
  const recipes = (await recipesPromise) as { recipes: RawRecipe[] }
  onProgress?.('Indexing')
  return new Dataset(things, recipes.recipes)
}
