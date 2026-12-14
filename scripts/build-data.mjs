#!/usr/bin/env node
// Turns the in-game export of the Star Technology modpack into the compact
// dataset the planner loads in the browser.
//
//   node scripts/build-data.mjs [--profile <game folder>] [--no-icons | --keep-icons]
//
// Inputs, all inside the game folder (see scripts/game-export/README.md):
//   local/kubejs/export/          written by /kubejs export
//   kubejs/planner_export/        written by scripts/game-export/zz_planner_export.js
//   icon-exports-x64/             written by /iconexporter export 64
//   icon-exports-metadata.json    written by /iconexporter exportmetadata
//
// Outputs: public/data/things.json, recipes.json, mods.json and icons/<32|64>/*.webp

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const argValue = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}
const PROFILE =
  argValue('--profile') ??
  process.env.ST_PROFILE ??
  path.join(os.homedir(), '.lunarclient', 'profiles', 'star-technology')
const SKIP_ICONS = argv.includes('--no-icons')
const KEEP_ICONS = argv.includes('--keep-icons') && fs.existsSync(path.join(ROOT, 'public', 'data', 'things.json'))

const EXPORT = path.join(PROFILE, 'local', 'kubejs', 'export')
const PLANNER = path.join(PROFILE, 'kubejs', 'planner_export')
const ICON_DIR = path.join(PROFILE, 'icon-exports-x64')
const ICON_META = path.join(PROFILE, 'icon-exports-metadata.json')
const OUT = path.join(ROOT, 'public', 'data')

// Icons are packed into many small sheets (256 icons each) at two resolutions. A graph only
// touches a few dozen sheets, and small sheets stay inside the browser's decoded-image cache;
// big ones were decoded again and again while panning.
const ICON_SIZE = 64
const ICON_SIZES = [ICON_SIZE / 2, ICON_SIZE]
const SHEET_COLS = 16
const SHEET_TILES = SHEET_COLS * SHEET_COLS

// Order used to pick a default when an ingredient accepts several items.
// Mirrors the pack's own unification priorities.
const MOD_PRIORITY = ['minecraft', 'gtceu', 'kubejs', 'start_core', 'create', 'thermal']

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const stripFormatting = (s) => String(s).replace(/§./g, '').trim()

function requireDir(dir, hint) {
  if (!fs.existsSync(dir)) {
    console.error(`Missing ${dir}\n${hint}`)
    process.exit(1)
  }
}

requireDir(EXPORT, 'Run /kubejs export in the game first. See scripts/game-export/README.md.')
requireDir(PLANNER, 'Install scripts/game-export/zz_planner_export.js and load a world. See scripts/game-export/README.md.')

function walkJson(dir, onFile, rel = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkJson(full, onFile, rel ? `${rel}/${entry.name}` : entry.name)
    else if (entry.name.endsWith('.json')) onFile(full, `${rel}/${entry.name.slice(0, -5)}`)
  }
}

// rel is "<namespace>/<path>"
const relToId = (rel) => {
  const i = rel.indexOf('/')
  return `${rel.slice(0, i)}:${rel.slice(i + 1)}`
}

const namespaceOf = (id) => id.slice(0, id.indexOf(':'))
const modRank = (id) => {
  const i = MOD_PRIORITY.indexOf(namespaceOf(id))
  return i < 0 ? MOD_PRIORITY.length : i
}

// ---------------------------------------------------------------------------
// Things: every item and fluid, in one index space (items first, then fluids)
// ---------------------------------------------------------------------------

console.log('Reading names and registries...')
const itemNamesRaw = readJson(path.join(PLANNER, 'item_names.json'))
const fluidNamesRaw = readJson(path.join(PLANNER, 'fluid_names.json'))

const itemIds = Object.keys(itemNamesRaw)
  .filter((id) => id !== 'minecraft:air')
  .sort()
const fluidIdSet = new Set(Object.keys(fluidNamesRaw))
const fluidIds = [...fluidIdSet]
  .filter((id) => {
    if (id === 'minecraft:empty') return false
    // Drop the "flowing" twin of each fluid; recipes use the still one.
    const [ns, p] = id.split(':')
    if (p.startsWith('flowing_') && fluidIdSet.has(`${ns}:${p.slice(8)}`)) return false
    if (p.endsWith('_flowing') && fluidIdSet.has(`${ns}:${p.slice(0, -8)}`)) return false
    return true
  })
  .sort()

const itemIndex = new Map(itemIds.map((id, i) => [id, i]))
const fluidIndex = new Map(fluidIds.map((id, i) => [id, itemIds.length + i]))
const thingCount = itemIds.length + fluidIds.length
const thingId = (idx) => (idx < itemIds.length ? itemIds[idx] : fluidIds[idx - itemIds.length])

const itemNames = itemIds.map((id) => stripFormatting(itemNamesRaw[id]))
const fluidNames = fluidIds.map((id) => stripFormatting(fluidNamesRaw[id]))

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

console.log('Reading tags...')
const tagIds = []
const tagMembers = []
const tagIndex = new Map() // "item|forge:ingots/iron" -> tag index

function sortMembers(members) {
  return [...new Set(members)].sort((a, b) => {
    const ia = thingId(a)
    const ib = thingId(b)
    return modRank(ia) - modRank(ib) || (ia < ib ? -1 : ia > ib ? 1 : 0)
  })
}

function loadTags(kind, index) {
  const dir = path.join(EXPORT, 'tags', 'minecraft', kind)
  if (!fs.existsSync(dir)) return
  walkJson(dir, (file, rel) => {
    const id = relToId(rel.replace(/^\//, ''))
    const members = readJson(file)
      .map((m) => index.get(m))
      .filter((m) => m !== undefined)
    tagIndex.set(`${kind}|${id}`, tagIds.length)
    tagIds.push(kind === 'fluid' ? `fluid:${id}` : id)
    tagMembers.push(sortMembers(members))
  })
}
loadTags('item', itemIndex)
loadTags('fluid', fluidIndex)
const realTagCount = tagIds.length

// Anonymous "any of these" ingredients become synthetic tags.
const anyIndex = new Map()
function anyOf(members) {
  const sorted = sortMembers(members)
  if (sorted.length === 0) return null
  if (sorted.length === 1) return sorted[0]
  const key = sorted.join(',')
  let idx = anyIndex.get(key)
  if (idx === undefined) {
    idx = tagIds.length
    anyIndex.set(key, idx)
    tagIds.push(`any:${anyIndex.size}`)
    tagMembers.push(sorted)
  }
  return -(idx + 1)
}

// A reference is a thing index (>= 0) or a tag, encoded as -(tagIndex + 1).
function tagRef(kind, id) {
  const idx = tagIndex.get(`${kind}|${id}`)
  if (idx === undefined) return null
  const members = tagMembers[idx]
  if (members.length === 0) return null
  if (members.length === 1) return members[0]
  return -(idx + 1)
}

const membersOfRef = (ref) => (ref === null ? [] : ref >= 0 ? [ref] : tagMembers[-ref - 1])

// ---------------------------------------------------------------------------
// Ingredient parsing
// ---------------------------------------------------------------------------

const TOOL_TAG = /^(forge|gtceu|c):tools(\/|$)/

function expectedCount(provider) {
  if (typeof provider === 'number') return provider
  if (!provider || typeof provider !== 'object') return 1
  const v = provider.value ?? provider
  if (typeof v === 'number') return v
  if (v && typeof v === 'object') {
    const min = v.min_inclusive ?? v.min ?? v.min_exclusive
    const max = v.max_inclusive ?? v.max ?? v.max_exclusive
    if (typeof min === 'number' && typeof max === 'number') return (min + max) / 2
    if (typeof v.n === 'number' && typeof v.p === 'number') return v.n * v.p
  }
  return 1
}

// Returns { ref, count, circuit?, tool? } or null when the ingredient cannot be satisfied.
function parseItemIngredient(o) {
  if (o == null) return null
  if (typeof o === 'string') {
    if (o.startsWith('#')) {
      const ref = tagRef('item', o.slice(1))
      return ref === null ? null : { ref, count: 1, tool: TOOL_TAG.test(o.slice(1)) }
    }
    const idx = itemIndex.get(o)
    return idx === undefined ? null : { ref: idx, count: 1 }
  }
  if (Array.isArray(o)) {
    const members = []
    let tool = o.length > 0
    for (const alt of o) {
      const parsed = parseItemIngredient(alt)
      if (!parsed || parsed.circuit !== undefined) continue
      members.push(...membersOfRef(parsed.ref))
      if (!parsed.tool) tool = false
    }
    const ref = anyOf(members)
    return ref === null ? null : { ref, count: 1, tool }
  }
  if (typeof o !== 'object') return null

  switch (o.type) {
    case 'gtceu:sized': {
      const inner = parseItemIngredient(o.ingredient)
      if (!inner) return null
      inner.count *= o.count ?? 1
      return inner
    }
    case 'gtceu:int_provider': {
      const inner = parseItemIngredient(o.ingredient ?? o.inner)
      if (!inner) return null
      inner.count *= expectedCount(o.count_provider)
      return inner
    }
    case 'gtceu:circuit':
      return { ref: null, count: 0, circuit: o.configuration ?? 0 }
    case 'forge:intersection': {
      let members = null
      for (const child of o.children ?? []) {
        const parsed = parseItemIngredient(child)
        const set = new Set(parsed ? membersOfRef(parsed.ref) : [])
        members = members === null ? [...set] : members.filter((m) => set.has(m))
      }
      const ref = anyOf(members ?? [])
      return ref === null ? null : { ref, count: 1 }
    }
    case 'forge:difference': {
      const base = parseItemIngredient(o.base)
      if (!base) return null
      const sub = parseItemIngredient(o.subtracted)
      const remove = new Set(sub ? membersOfRef(sub.ref) : [])
      const ref = anyOf(membersOfRef(base.ref).filter((m) => !remove.has(m)))
      return ref === null ? null : { ref, count: 1 }
    }
    case 'forge:compound': {
      return parseItemIngredient(o.children ?? o.ingredients ?? [])
    }
  }

  if (o.item !== undefined) {
    const id = typeof o.item === 'string' ? o.item : o.item?.id
    if (id === 'gtceu:programmed_circuit') {
      const m = /Configuration:(\d+)/.exec(typeof o.nbt === 'string' ? o.nbt : JSON.stringify(o.nbt ?? ''))
      if (m) return { ref: null, count: 0, circuit: Number(m[1]) }
    }
    const idx = itemIndex.get(id)
    return idx === undefined ? null : { ref: idx, count: o.count ?? 1 }
  }
  if (Array.isArray(o.items)) return parseItemIngredient(o.items.map((i) => (typeof i === 'string' ? { item: i } : i)))
  if (o.tag !== undefined) {
    const ref = tagRef('item', o.tag)
    return ref === null ? null : { ref, count: o.count ?? 1, tool: TOOL_TAG.test(o.tag) }
  }
  if (o.ingredient !== undefined) {
    const inner = parseItemIngredient(o.ingredient)
    if (inner) inner.count *= o.count ?? 1
    return inner
  }
  return null
}

// Fluid ingredient in any of the shapes mods use. Returns { ref, count } with count in mB.
function parseFluidIngredient(o) {
  if (o == null || typeof o !== 'object') return null
  if (o.count_provider !== undefined && o.inner !== undefined) {
    const inner = parseFluidIngredient(o.inner)
    if (!inner) return null
    inner.count = expectedCount(o.count_provider)
    return inner
  }
  const amount = o.amount ?? o.Amount ?? 1000
  if (Array.isArray(o.value)) {
    const members = []
    for (const v of o.value) {
      if (v.fluid !== undefined) {
        const idx = fluidIndex.get(v.fluid)
        if (idx !== undefined) members.push(idx)
      } else if (v.tag !== undefined) {
        const ref = tagRef('fluid', v.tag)
        members.push(...membersOfRef(ref))
      }
    }
    const ref = anyOf(members)
    return ref === null ? null : { ref, count: amount }
  }
  const fluidId = o.fluid ?? o.FluidName ?? o.fluid_name
  if (typeof fluidId === 'string') {
    const idx = fluidIndex.get(fluidId)
    return idx === undefined ? null : { ref: idx, count: amount }
  }
  const tag = o.fluidTag ?? o.fluid_tag ?? (o.tag !== undefined && o.amount !== undefined ? o.tag : undefined)
  if (typeof tag === 'string') {
    const ref = tagRef('fluid', tag)
    return ref === null ? null : { ref, count: amount }
  }
  return null
}

const isFluidShape = (o) =>
  o && typeof o === 'object' && !Array.isArray(o) && (o.fluid !== undefined || o.fluidTag !== undefined || o.fluid_tag !== undefined || o.FluidName !== undefined)

// Item or fluid result. Returns { thing, count, chance } or null.
function parseResult(o) {
  if (o == null) return null
  if (typeof o === 'string') {
    const idx = itemIndex.get(o)
    return idx === undefined ? null : { thing: idx, count: 1, chance: 1 }
  }
  if (typeof o !== 'object' || Array.isArray(o)) return null
  if (isFluidShape(o)) {
    const f = parseFluidIngredient(o)
    return f && f.ref >= 0 ? { thing: f.ref, count: f.count, chance: 1 } : null
  }
  const id = o.item ?? o.id
  if (typeof id !== 'string') return null
  const idx = itemIndex.get(id)
  if (idx === undefined) return null
  return { thing: idx, count: o.count ?? o.Count ?? 1, chance: typeof o.chance === 'number' ? o.chance : 1 }
}

// ---------------------------------------------------------------------------
// Recipe builders
// ---------------------------------------------------------------------------

const FULL = 10000

class RecipeDraft {
  constructor(type) {
    this.type = type
    this.inputs = new Map() // key -> [ref, amount, chance, boost]
    this.outputs = new Map()
    this.duration = 0
    this.eut = 0
    this.extra = {}
    this.broken = false
  }
  input(ref, amount, chance = FULL, boost = 0) {
    if (ref === null || ref === undefined) {
      this.broken = true
      return
    }
    if (!(amount > 0)) return
    const key = `${ref}|${chance}|${boost}`
    const entry = this.inputs.get(key)
    if (entry) entry[1] += amount
    else this.inputs.set(key, [ref, amount, chance, boost])
  }
  output(thing, amount, chance = FULL, boost = 0) {
    if (thing === null || thing === undefined || thing < 0) return
    if (!(amount > 0) || chance <= 0) return
    const key = `${thing}|${chance}|${boost}`
    const entry = this.outputs.get(key)
    if (entry) entry[1] += amount
    else this.outputs.set(key, [thing, amount, chance, boost])
  }
  itemInput(o, forceKeep = false) {
    const parsed = parseItemIngredient(o)
    if (!parsed) {
      this.broken = true
      return
    }
    if (parsed.circuit !== undefined) {
      this.extra.c = parsed.circuit
      return
    }
    this.input(parsed.ref, parsed.count, forceKeep || parsed.tool ? 0 : FULL)
  }
  anyInput(o) {
    if (isFluidShape(o)) {
      const f = parseFluidIngredient(o)
      if (!f) this.broken = true
      else this.input(f.ref, f.count)
    } else this.itemInput(o)
  }
  result(o) {
    const r = parseResult(o)
    if (r) this.output(r.thing, r.count, Math.round(Math.min(1, r.chance) * FULL))
  }
}

const scaled = (value, max) => Math.round((value / max) * FULL)

function buildGregTech(json) {
  const draft = new RecipeDraft(json.type)
  draft.duration = json.duration ?? 0

  const sides = [
    ['inputs', true],
    ['outputs', false],
  ]
  for (const [side, isInput] of sides) {
    const block = json[side] ?? {}
    for (const entry of block.item ?? []) {
      const max = entry.maxChance ?? FULL
      const chance = entry.chance === undefined ? FULL : scaled(entry.chance, max)
      const boost = entry.tierChanceBoost ? scaled(entry.tierChanceBoost, max) : 0
      const parsed = parseItemIngredient(entry.content)
      if (!parsed) {
        if (isInput) draft.broken = true
        continue
      }
      if (parsed.circuit !== undefined) {
        draft.extra.c = parsed.circuit
        continue
      }
      if (isInput) draft.input(parsed.ref, parsed.count, chance, boost)
      else if (parsed.ref >= 0) draft.output(parsed.ref, parsed.count, chance, boost)
      else draft.output(membersOfRef(parsed.ref)[0], parsed.count, chance, boost)
    }
    for (const entry of block.fluid ?? []) {
      const max = entry.maxChance ?? FULL
      const chance = entry.chance === undefined ? FULL : scaled(entry.chance, max)
      const boost = entry.tierChanceBoost ? scaled(entry.tierChanceBoost, max) : 0
      const parsed = parseFluidIngredient(entry.content)
      if (!parsed) {
        if (isInput) draft.broken = true
        continue
      }
      if (isInput) draft.input(parsed.ref, parsed.count, chance, boost)
      else draft.output(parsed.ref >= 0 ? parsed.ref : membersOfRef(parsed.ref)[0], parsed.count, chance, boost)
    }
  }

  const sum = (list) => (list ?? []).reduce((total, e) => total + (typeof e.content === 'number' ? e.content : 0), 0)
  const euIn = sum(json.tickInputs?.eu)
  const euOut = sum(json.tickOutputs?.eu)
  draft.eut = euIn > 0 ? euIn : euOut > 0 ? -euOut : 0
  const cwu = sum(json.tickInputs?.cwu)
  if (cwu > 0) draft.extra.cwu = cwu

  const data = json.data ?? {}
  if (data.ebf_temp) draft.extra.t = data.ebf_temp
  if (data.eu_to_start) draft.extra.eu0 = data.eu_to_start
  if (data.duration_is_total_cwu) draft.extra.tot = 1
  for (const cond of json.recipeConditions ?? []) {
    if (cond.type === 'cleanroom') draft.extra.cr = cond.cleanroom === 'sterile_cleanroom' ? 2 : 1
    else if (cond.type === 'eu_to_start') draft.extra.eu0 = cond.eu_to_start
    else if (cond.type === 'dimension') draft.extra.dim = String(cond.dimension)
    else if (cond.type === 'research') draft.extra.res = 1
  }
  if (typeof json.category === 'string' && json.category.endsWith('_recycling')) draft.extra.rc = 1
  return draft
}

function shapedInputs(draft, json) {
  const counts = new Map()
  for (const row of json.pattern ?? []) for (const ch of row) if (ch !== ' ') counts.set(ch, (counts.get(ch) ?? 0) + 1)
  for (const [ch, n] of counts) {
    const ingredient = json.key?.[ch]
    if (ingredient === undefined) {
      draft.broken = true
      continue
    }
    const parsed = parseItemIngredient(ingredient)
    if (!parsed || parsed.circuit !== undefined) {
      draft.broken = true
      continue
    }
    draft.input(parsed.ref, parsed.count * n, parsed.tool ? 0 : FULL)
  }
}

const CRAFTING = 'minecraft:crafting'
const COOK_DEFAULT = {
  'minecraft:smelting': 200,
  'minecraft:blasting': 100,
  'minecraft:smoking': 100,
  'minecraft:campfire_cooking': 600,
}

function buildGeneric(json) {
  const type = json.type

  if (Array.isArray(json.pattern) && json.key && json.result !== undefined) {
    const mechanical = type === 'create:mechanical_crafting'
    const draft = new RecipeDraft(mechanical ? type : CRAFTING)
    shapedInputs(draft, json)
    draft.result(json.result)
    return draft
  }

  if (type in COOK_DEFAULT) {
    const draft = new RecipeDraft(type)
    draft.itemInput(json.ingredient)
    draft.result(json.result)
    draft.duration = json.cookingtime ?? COOK_DEFAULT[type]
    return draft
  }

  if (type === 'minecraft:stonecutting') {
    const draft = new RecipeDraft(type)
    draft.itemInput(json.ingredient)
    const r = parseResult(json.result)
    if (r) draft.output(r.thing, json.count ?? r.count)
    return draft
  }

  if (type === 'minecraft:smithing_transform') {
    const draft = new RecipeDraft(type)
    draft.itemInput(json.template)
    draft.itemInput(json.base)
    draft.itemInput(json.addition)
    draft.result(json.result)
    return draft
  }

  if (type === 'create:sequenced_assembly') {
    const draft = new RecipeDraft(type)
    draft.itemInput(json.ingredient)
    const loops = json.loops ?? 1
    const transitional = parseItemIngredient(json.transitionalItem)
    for (let i = 0; i < loops; i++) {
      for (const step of json.sequence ?? []) {
        for (const ing of step.ingredients ?? []) {
          if (isFluidShape(ing)) {
            draft.anyInput(ing)
            continue
          }
          const parsed = parseItemIngredient(ing)
          if (!parsed) {
            draft.broken = true
            continue
          }
          if (transitional && parsed.ref === transitional.ref) continue
          draft.input(parsed.ref, parsed.count)
        }
      }
    }
    const results = (json.results ?? []).map(parseResult).filter(Boolean)
    const weight = results.reduce((total, r) => total + r.chance, 0) || 1
    for (const r of results) draft.output(r.thing, r.count, Math.round((r.chance / weight) * FULL))
    return draft
  }

  if (type === 'exnihilosequentia:sifting') {
    // One planner recipe per mesh tier.
    const drafts = []
    const byMesh = new Map()
    for (const roll of json.rolls ?? []) byMesh.set(roll.mesh, (byMesh.get(roll.mesh) ?? 0) + roll.chance)
    for (const [mesh, chance] of byMesh) {
      const draft = new RecipeDraft(type)
      draft.itemInput(json.input)
      const r = parseResult(json.result)
      if (r) {
        const whole = Math.floor(chance)
        if (whole > 0) draft.output(r.thing, r.count * whole)
        const rest = chance - whole
        if (rest > 0) draft.output(r.thing, r.count, Math.round(rest * FULL))
      }
      const meshItem = itemIndex.get(`exnihilosequentia:${mesh}_mesh`)
      if (meshItem !== undefined) draft.input(meshItem, 1, 0)
      draft.idSuffix = `#${mesh}`
      if (json.waterlogged) draft.extra.wet = 1
      drafts.push(draft)
    }
    return drafts
  }

  if (type === 'farmersdelight:cutting') {
    const draft = new RecipeDraft(type)
    for (const ing of json.ingredients ?? []) draft.itemInput(ing)
    if (json.tool) draft.itemInput(json.tool, true)
    for (const r of json.result ?? []) draft.result(r)
    return draft
  }

  // Everything else: collect whatever looks like inputs and outputs.
  const draft = new RecipeDraft(Array.isArray(json.ingredients) && json.result !== undefined && /shapeless|crafting|cardclear|nbt_wipe|book_recipe/.test(type) ? CRAFTING : type)
  const inputs = []
  for (const key of ['ingredients', 'ingredient', 'input', 'inputs', 'material', 'additives', 'higher_input']) {
    const value = json[key]
    if (value === undefined) continue
    if (Array.isArray(value)) inputs.push(...value)
    else inputs.push(value)
  }
  if (inputs.length === 0) return null
  inputs.forEach((ing, i) => {
    if (type === 'create:deploying' && i === 1 && json.keepHeldItem) draft.itemInput(ing, true)
    else draft.anyInput(ing)
  })
  for (const key of ['results', 'result', 'output', 'outputs', 'fluidResult', 'lower_input']) {
    const value = json[key]
    if (value === undefined) continue
    if (Array.isArray(value)) value.forEach((r) => draft.result(r))
    else draft.result(value)
  }
  if (type.startsWith('farmersdelight:') && json.container) draft.itemInput(json.container)
  draft.duration = json.processingTime ?? json.cookingtime ?? 0
  if (json.heatRequirement === 'heated') draft.extra.heat = 1
  else if (json.heatRequirement === 'superheated') draft.extra.heat = 2
  if (typeof json.energy === 'number') draft.extra.rf = json.energy
  if (/recycl/.test(type)) draft.extra.rc = 1
  return draft
}

const SKIP_TYPES = new Set([
  'almostunified:client_recipe_tracker',
  'minecraft:smithing_trim',
  'ae2:matter_cannon',
  'exnihilosequentia:heat',
  'thermal:tree_extractor',
  'thermal:rock_gen',
])

// ---------------------------------------------------------------------------
// Read every recipe
// ---------------------------------------------------------------------------

console.log('Reading recipes...')
const drafts = [] // { id, draft }
const stats = { files: 0, broken: 0, empty: 0, skipped: 0, kept: 0 }

// Reading ~77k small files is slow, so keep one combined copy per export.
function eachRecipeFile(onRecipe) {
  const cacheDir = path.join(ROOT, '.cache')
  const cacheFile = path.join(cacheDir, 'export-recipes.jsonl')
  const stampFile = path.join(cacheDir, 'export-recipes.stamp')
  const indexFile = path.join(EXPORT, 'index.json')
  const stamp = fs.existsSync(indexFile) ? `${EXPORT}|${fs.statSync(indexFile).mtimeMs}` : null
  if (stamp && fs.existsSync(cacheFile) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) {
    for (const line of fs.readFileSync(cacheFile, 'utf8').split('\n')) {
      if (!line) continue
      const tab = line.indexOf('\t')
      onRecipe(line.slice(0, tab), line.slice(tab + 1))
    }
    return
  }
  fs.mkdirSync(cacheDir, { recursive: true })
  const out = fs.openSync(cacheFile, 'w')
  walkJson(path.join(EXPORT, 'recipes'), (file, rel) => {
    const text = fs.readFileSync(file, 'utf8')
    let compact = text
    try {
      compact = JSON.stringify(JSON.parse(text))
    } catch {}
    fs.writeSync(out, `${rel}\t${compact}\n`)
    onRecipe(rel, compact)
  })
  fs.closeSync(out)
  if (stamp) fs.writeFileSync(stampFile, stamp)
}

eachRecipeFile((rel, text) => {
  stats.files++
  const id = relToId(rel.replace(/^\//, ''))
  let json
  try {
    json = JSON.parse(text)
  } catch {
    stats.skipped++
    return
  }
  const type = json.type
  if (typeof type !== 'string' || SKIP_TYPES.has(type)) {
    stats.skipped++
    return
  }
  const isGt = type.startsWith('gtceu:') && (json.inputs || json.outputs || json.tickInputs || json.tickOutputs)
  let built
  try {
    built = isGt ? buildGregTech(json) : buildGeneric(json)
  } catch {
    stats.skipped++
    return
  }
  if (!built) {
    stats.skipped++
    return
  }
  for (const draft of Array.isArray(built) ? built : [built]) {
    if (draft.broken) {
      stats.broken++
      continue
    }
    const generator = draft.eut < 0
    if (draft.outputs.size === 0 && !generator) {
      stats.empty++
      continue
    }
    if (draft.inputs.size === 0 && draft.outputs.size === 0) {
      stats.empty++
      continue
    }
    drafts.push({ id: id + (draft.idSuffix ?? ''), draft })
    stats.kept++
  }
})
console.log('  ', stats)

// ---------------------------------------------------------------------------
// Progression cost of every thing
// ---------------------------------------------------------------------------
// For each item and fluid: the lowest voltage tier at which it can be made from raw
// materials, and how many steps that takes. The planner uses it to offer the simplest
// recipe first and to pick the cheapest member of an "any of these" ingredient.

console.log('Working out progression costs...')
const VOLTAGES = [8, 32, 128, 512, 2048, 8192, 32768, 131072, 524288, 2097152, 8388608, 33554432, 134217728, 536870912, 2147483648]
const voltageTier = (eut) => {
  for (let t = 0; t < VOLTAGES.length; t++) if (eut <= VOLTAGES[t]) return t
  return VOLTAGES.length - 1
}
const UNREACHED = 255
const costTier = new Uint8Array(thingCount).fill(UNREACHED)
const costDepth = new Uint16Array(thingCount).fill(65535)
{
  const produced = new Uint8Array(thingCount)
  const usable = []
  for (const { draft } of drafts) {
    if (draft.eut < 0) continue
    const ins = [...draft.inputs.values()].filter((e) => e[2] > 0)
    const outs = [...draft.outputs.values()].filter((e) => e[2] >= FULL).map((e) => e[0])
    if (outs.length === 0) continue
    const inputThings = new Set(ins.flatMap((e) => membersOfRef(e[0])))
    const cleanOuts = outs.filter((o) => !inputThings.has(o))
    if (cleanOuts.length === 0) continue
    for (const o of cleanOuts) produced[o] = 1
    // Recycling (melting a finished part back down) only counts as a last resort.
    usable.push({ tier: draft.eut > 0 ? voltageTier(draft.eut) : 0, ins: ins.map((e) => e[0]), outs: cleanOuts, steps: draft.extra.rc ? 200 : 1 })
  }
  // Things nothing makes are raw materials.
  for (let i = 0; i < thingCount; i++) {
    if (!produced[i]) {
      costTier[i] = 0
      costDepth[i] = 0
    }
  }
  let changed = true
  let passes = 0
  while (changed && passes < 400) {
    changed = false
    passes++
    for (const recipe of usable) {
      let tier = recipe.tier
      let depth = 0
      let reachable = true
      for (const ref of recipe.ins) {
        let bestTier = UNREACHED
        let bestDepth = 65535
        for (const m of membersOfRef(ref)) {
          if (costTier[m] < bestTier || (costTier[m] === bestTier && costDepth[m] < bestDepth)) {
            bestTier = costTier[m]
            bestDepth = costDepth[m]
          }
        }
        if (bestTier === UNREACHED) {
          reachable = false
          break
        }
        if (bestTier > tier) tier = bestTier
        if (bestDepth > depth) depth = bestDepth
      }
      if (!reachable) continue
      depth = Math.min(65534, depth + recipe.steps)
      for (const out of recipe.outs) {
        if (tier < costTier[out] || (tier === costTier[out] && depth < costDepth[out])) {
          costTier[out] = tier
          costDepth[out] = depth
          changed = true
        }
      }
    }
  }
  const unreached = costTier.reduce((n, t) => n + (t === UNREACHED ? 1 : 0), 0)
  console.log(`   settled in ${passes} passes, ${unreached} things only reachable through loops`)
}

// Cheapest member first, so it becomes the default choice.
const memberOrder = (a, b) =>
  costTier[a] - costTier[b] || costDepth[a] - costDepth[b] || modRank(thingId(a)) - modRank(thingId(b)) || (thingId(a) < thingId(b) ? -1 : 1)
for (const members of tagMembers) members.sort(memberOrder)

// ---------------------------------------------------------------------------
// Recipe types and the machines that run them
// ---------------------------------------------------------------------------

console.log('Building recipe types...')
const gtTypes = new Map(readJson(path.join(PLANNER, 'recipe_types.json')).recipe_types.map((t) => [t.id, t]))
const machineDefs = readJson(path.join(PLANNER, 'machines.json')).machines

const FLAG_MULTI = 1
const FLAG_STEAM = 2
const FLAG_GENERATOR = 4

const machinesByType = new Map()
for (const def of machineDefs) {
  const thing = itemIndex.get(def.id)
  if (thing === undefined) continue
  let flags = 0
  if (def.multi) flags |= FLAG_MULTI
  if (/(^|:)(lp|hp)_steam_|:steam_/.test(def.id)) flags |= FLAG_STEAM
  if (def.generator) flags |= FLAG_GENERATOR
  for (const type of def.types) {
    if (!machinesByType.has(type)) machinesByType.set(type, [])
    machinesByType.get(type).push([thing, def.tier, flags])
  }
}
for (const list of machinesByType.values()) {
  list.sort((a, b) => (a[2] & FLAG_MULTI) - (b[2] & FLAG_MULTI) || ((b[2] & FLAG_STEAM) - (a[2] & FLAG_STEAM)) || a[1] - b[1] || a[0] - b[0])
}

// Hand-written details for the recipe types that are not GregTech machines.
// station: first id that exists in the pack is used as the icon.
const OTHER_TYPES = {
  'minecraft:crafting': { name: 'Crafting', station: ['minecraft:crafting_table'] },
  'minecraft:smelting': { name: 'Smelting', station: ['minecraft:furnace'], proxy: 'gtceu:electric_furnace' },
  'minecraft:blasting': { name: 'Blasting', station: ['minecraft:blast_furnace'], proxy: 'gtceu:electric_vanilla_blast_furnace' },
  'minecraft:smoking': { name: 'Smoking', station: ['minecraft:smoker'], proxy: 'gtceu:electric_smoking_furnace' },
  'minecraft:campfire_cooking': { name: 'Campfire cooking', station: ['minecraft:campfire'] },
  'minecraft:stonecutting': { name: 'Stonecutting', station: ['minecraft:stonecutter'] },
  'minecraft:smithing_transform': { name: 'Smithing', station: ['minecraft:smithing_table'] },
  'create:mixing': { name: 'Mixing', station: ['create:mechanical_mixer'] },
  'create:compacting': { name: 'Compacting', station: ['create:mechanical_press'] },
  'create:pressing': { name: 'Pressing', station: ['create:mechanical_press'] },
  'create:crushing': { name: 'Crushing', station: ['create:crushing_wheel'] },
  'create:milling': { name: 'Milling', station: ['create:millstone'] },
  'create:cutting': { name: 'Sawing', station: ['create:mechanical_saw'] },
  'create:deploying': { name: 'Deploying', station: ['create:deployer'] },
  'create:filling': { name: 'Filling', station: ['create:spout'] },
  'create:emptying': { name: 'Draining', station: ['create:item_drain'] },
  'create:splashing': { name: 'Bulk washing', station: ['create:encased_fan'] },
  'create:haunting': { name: 'Bulk haunting', station: ['create:encased_fan'] },
  'create:sandpaper_polishing': { name: 'Sandpaper polishing', station: ['create:sand_paper'] },
  'create:mechanical_crafting': { name: 'Mechanical crafting', station: ['create:mechanical_crafter'] },
  'create:sequenced_assembly': { name: 'Sequenced assembly', station: ['create:precision_mechanism', 'create:deployer'] },
  'create:item_application': { name: 'Manual application', station: ['create:andesite_casing'] },
  'vintage:polishing': { name: 'Belt grinding', station: ['vintage:belt_grinder'] },
  'vintage:hammering': { name: 'Helve hammering', station: ['vintage:helve_hammer'] },
  'vintage:turning': { name: 'Turning', station: ['vintage:lathe', 'vintage:lathe_rotating'] },
  'vintage:centrifugation': { name: 'Centrifugation', station: ['vintage:centrifuge'] },
  'vintage:vibrating': { name: 'Vibrating', station: ['vintage:vibrating_table'] },
  'vintage:coiling': { name: 'Coiling', station: ['vintage:spring_coiling_machine'] },
  'vintage:pressurizing': { name: 'Pressurizing', station: ['vintage:vacuum_chamber'] },
  'exnihilosequentia:sifting': { name: 'Sifting', station: ['exnihilosequentia:oak_sieve'] },
  'exnihilosequentia:crushing': { name: 'Hammering', station: ['exnihilosequentia:stone_hammer', 'exnihilosequentia:wooden_hammer'] },
  'exnihilosequentia:melting': { name: 'Crucible melting', station: ['exnihilosequentia:fired_crucible'] },
  'exnihilosequentia:harvest': { name: 'Crook harvesting', station: ['exnihilosequentia:wooden_crook', 'exnihilosequentia:stone_crook'] },
  'farmersdelight:cutting': { name: 'Cutting board', station: ['farmersdelight:cutting_board'] },
  'farmersdelight:cooking': { name: 'Cooking pot', station: ['farmersdelight:cooking_pot'] },
  'framedblocks:frame': { name: 'Framing saw', station: ['framedblocks:framing_saw'] },
  'thermal:bottler': { name: 'Fluid encapsulator', station: ['thermal:machine_bottler'] },
  'create_new_age:energising': { name: 'Energising', station: ['create_new_age:energiser_t1'] },
  'createdieselgenerators:basin_fermenting': { name: 'Basin fermenting', station: ['createdieselgenerators:basin_lid'] },
  'createdieselgenerators:distillation': { name: 'Distillation', station: ['createdieselgenerators:distillation_controller'] },
  'createdieselgenerators:wire_cutting': { name: 'Wire cutting', station: ['createdieselgenerators:wire_cutters'] },
  'systeams:boiling': { name: 'Steam boiling', station: ['systeams:boiler_pipe'] },
}

const prettify = (id) => {
  const p = id.slice(id.indexOf(':') + 1).replace(/[_/]/g, ' ')
  return p.charAt(0).toUpperCase() + p.slice(1)
}

const typeOrder = []
const typeIndexOf = new Map()
const usedTypes = new Map()
for (const { draft } of drafts) usedTypes.set(draft.type, (usedTypes.get(draft.type) ?? 0) + 1)

for (const typeId of [...usedTypes.keys()].sort()) {
  const gt = gtTypes.get(typeId)
  const other = OTHER_TYPES[typeId]
  const entry = { id: typeId, name: prettify(typeId), icon: -1, kind: 'other', machines: [] }
  if (gt) {
    entry.kind = 'gt'
    entry.name = stripFormatting(gt.name ?? entry.name)
    if (gt.group) entry.group = gt.group
    entry.machines = machinesByType.get(typeId) ?? []
    const icon = gt.icon ? itemIndex.get(gt.icon) : undefined
    entry.icon = icon ?? entry.machines[0]?.[0] ?? -1
  } else if (other) {
    entry.name = other.name
    for (const candidate of other.station) {
      const idx = itemIndex.get(candidate)
      if (idx !== undefined) {
        entry.icon = idx
        break
      }
    }
    if (typeId === 'minecraft:crafting') entry.kind = 'craft'
    if (other.proxy && machinesByType.has(other.proxy)) {
      // GregTech runs these vanilla recipes in its own electric machines.
      entry.machines = machinesByType.get(other.proxy)
      entry.proxy = 1
    }
  }
  typeIndexOf.set(typeId, typeOrder.length)
  typeOrder.push(entry)
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

const icons = new Array(thingCount).fill(-1)
let sheetCount = 0

async function buildIcons() {
  if (KEEP_ICONS) {
    // Reuse the atlas from the last full build; only valid while the item list is unchanged.
    const previous = readJson(path.join(OUT, 'things.json'))
    if (previous.icons.length === thingCount && previous.items.ids.length === itemIds.length && previous.atlas.cols === SHEET_COLS) {
      previous.icons.forEach((icon, i) => (icons[i] = icon))
      sheetCount = previous.atlas.sheets
      console.log('Keeping the existing icon atlas.')
      return
    }
    console.log('Item list or atlas layout changed, rebuilding icons.')
  }
  if (SKIP_ICONS || !fs.existsSync(ICON_DIR)) {
    console.log('No icon export found, skipping icons.')
    return
  }
  const files = new Set(fs.readdirSync(ICON_DIR).filter((f) => f.endsWith('.png')))
  if (files.size === 0) {
    console.log('Icon export folder is empty, skipping icons.')
    return
  }
  const { default: sharp } = await import('sharp')
  const escapeKey = (key) => key.replace(/:/g, '__').replace(/"/g, "'").replace(/\//g, '___')

  // thing index -> file name. Plain (no NBT) variants win; otherwise the first NBT variant.
  const chosen = new Map()
  const consider = (thing, file, plain) => {
    if (thing === undefined || !files.has(file)) return
    const current = chosen.get(thing)
    if (!current || (plain && !current.plain)) chosen.set(thing, { file, plain })
  }
  if (fs.existsSync(ICON_META)) {
    for (const meta of readJson(ICON_META).meta ?? []) {
      if (meta.type === 'fluid') consider(fluidIndex.get(meta.id), meta.image_file, true)
      else consider(itemIndex.get(meta.id), meta.image_file, meta.nbt === undefined)
    }
  }
  itemIds.forEach((id, i) => consider(i, `${escapeKey(id)}.png`, true))
  fluidIds.forEach((id, i) => consider(itemIds.length + i, `${escapeKey(`fluid__${id}`)}.png`, true))
  if (chosen.size < thingCount) {
    // Items that only exist with NBT in the creative tabs when there is no metadata file.
    const byPrefix = new Map()
    for (const f of files) {
      const m = /^(.*?__.*?)__[0-9a-f]{32}\.png$/.exec(f)
      if (m && !byPrefix.has(m[1])) byPrefix.set(m[1], f)
    }
    itemIds.forEach((id, i) => {
      if (!chosen.has(i)) {
        const f = byPrefix.get(escapeKey(id))
        if (f) chosen.set(i, { file: f, plain: false })
      }
    })
  }

  const order = [...chosen.keys()].sort((a, b) => a - b)
  console.log(`Packing ${order.length} icons...`)
  const iconsOut = path.join(OUT, 'icons')
  fs.rmSync(iconsOut, { recursive: true, force: true })
  for (const size of ICON_SIZES) fs.mkdirSync(path.join(iconsOut, String(size)), { recursive: true })

  // Half-size copy of an RGBA image: each pixel is the average of a 2x2 block, weighted by
  // alpha so transparent pixels do not darken the edges.
  const halve = (source, width, height) => {
    const w = width / 2
    const h = height / 2
    const out = Buffer.alloc(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0
        let g = 0
        let b = 0
        let a = 0
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const i = ((y * 2 + dy) * width + x * 2 + dx) * 4
            const alpha = source[i + 3]
            r += source[i] * alpha
            g += source[i + 1] * alpha
            b += source[i + 2] * alpha
            a += alpha
          }
        }
        const o = (y * w + x) * 4
        if (a > 0) {
          out[o] = Math.round(r / a)
          out[o + 1] = Math.round(g / a)
          out[o + 2] = Math.round(b / a)
          out[o + 3] = Math.round(a / 4)
        }
      }
    }
    return out
  }

  const sheetPx = SHEET_COLS * ICON_SIZE
  let slot = 0
  for (let start = 0; start < order.length; start += SHEET_TILES) {
    const chunk = order.slice(start, start + SHEET_TILES)
    const rows = Math.ceil(chunk.length / SHEET_COLS)
    const sheet = Buffer.alloc(sheetPx * rows * ICON_SIZE * 4)
    await Promise.all(
      chunk.map(async (thing, i) => {
        const { file } = chosen.get(thing)
        let raw
        try {
          raw = await sharp(path.join(ICON_DIR, file))
            .ensureAlpha()
            .resize(ICON_SIZE, ICON_SIZE, { kernel: 'nearest', fit: 'fill' })
            .raw()
            .toBuffer()
        } catch {
          return
        }
        const col = i % SHEET_COLS
        const row = Math.floor(i / SHEET_COLS)
        for (let y = 0; y < ICON_SIZE; y++) {
          raw.copy(sheet, ((row * ICON_SIZE + y) * sheetPx + col * ICON_SIZE) * 4, y * ICON_SIZE * 4, (y + 1) * ICON_SIZE * 4)
        }
        icons[thing] = start + i
      }),
    )
    const sheetHeight = rows * ICON_SIZE
    await sharp(sheet, { raw: { width: sheetPx, height: sheetHeight, channels: 4 } })
      .webp({ lossless: true, effort: 4 })
      .toFile(path.join(iconsOut, String(ICON_SIZE), `${sheetCount}.webp`))
    await sharp(halve(sheet, sheetPx, sheetHeight), { raw: { width: sheetPx / 2, height: sheetHeight / 2, channels: 4 } })
      .webp({ lossless: true, effort: 4 })
      .toFile(path.join(iconsOut, String(ICON_SIZE / 2), `${sheetCount}.webp`))
    sheetCount++
    slot += chunk.length
  }
  console.log(`  ${slot} icons in ${sheetCount} sheets`)
}

await buildIcons()

// ---------------------------------------------------------------------------
// Write the dataset
// ---------------------------------------------------------------------------

console.log('Writing dataset...')
fs.mkdirSync(OUT, { recursive: true })

const round = (n) => (Number.isInteger(n) ? n : Math.round(n * 1000) / 1000)
const packEntry = ([ref, amount, chance, boost]) => {
  if (boost) return [ref, round(amount), chance, boost]
  if (chance !== FULL) return [ref, round(amount), chance]
  if (amount !== 1) return [ref, round(amount)]
  return ref
}

drafts.sort((a, b) => typeIndexOf.get(a.draft.type) - typeIndexOf.get(b.draft.type) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

const usedTags = new Set()
const recipesOut = drafts.map(({ id, draft }) => {
  const ins = [...draft.inputs.values()]
  for (const entry of ins) if (entry[0] < 0) usedTags.add(-entry[0] - 1)
  const row = [typeIndexOf.get(draft.type), id, draft.duration, draft.eut, ins.map(packEntry), [...draft.outputs.values()].map(packEntry)]
  if (Object.keys(draft.extra).length > 0) row.push(draft.extra)
  return row
})

// Keep only the tags recipes use, and renumber them.
const tagRemap = new Map()
const tagsOut = { ids: [], members: [] }
for (const old of [...usedTags].sort((a, b) => a - b)) {
  tagRemap.set(old, tagsOut.ids.length)
  tagsOut.ids.push(tagIds[old])
  tagsOut.members.push(tagMembers[old])
}
const remapRef = (entry) => {
  if (typeof entry === 'number') return entry < 0 ? -(tagRemap.get(-entry - 1) + 1) : entry
  if (entry[0] < 0) entry[0] = -(tagRemap.get(-entry[0] - 1) + 1)
  return entry
}
for (const row of recipesOut) row[4] = row[4].map(remapRef)

let mods = {}
const modDetails = []
const usedNamespaces = new Set([...itemIds, ...fluidIds].map(namespaceOf))
try {
  for (const mod of readJson(path.join(EXPORT, 'mods.json'))) {
    mods[mod.id] = mod.name
    if (usedNamespaces.has(mod.id)) modDetails.push({ id: mod.id, name: mod.name, version: mod.version ?? '', license: mod.license ?? '' })
  }
} catch {}
mods.minecraft = 'Minecraft'
mods = Object.fromEntries(Object.entries(mods).filter(([id]) => usedNamespaces.has(id)))
// For the credits page: every mod whose items or fluids appear on the site, with the licence it declares.
modDetails.sort((a, b) => a.name.localeCompare(b.name))
fs.mkdirSync(OUT, { recursive: true })
fs.writeFileSync(path.join(OUT, 'mods.json'), JSON.stringify(modDetails, null, 1))

const things = {
  v: 1,
  generated: new Date().toISOString().slice(0, 10),
  items: { ids: itemIds, names: itemNames },
  fluids: { ids: fluidIds, names: fluidNames },
  icons,
  cost: { tier: [...costTier], depth: [...costDepth] },
  atlas: { size: ICON_SIZE, sizes: ICON_SIZES, cols: SHEET_COLS, sheets: sheetCount },
  tags: tagsOut,
  types: typeOrder,
  mods,
}
fs.writeFileSync(path.join(OUT, 'things.json'), JSON.stringify(things))
fs.writeFileSync(path.join(OUT, 'recipes.json'), JSON.stringify({ v: 1, recipes: recipesOut }))

const mb = (file) => (fs.statSync(path.join(OUT, file)).size / 1048576).toFixed(2)
console.log(`Done.
  items:    ${itemIds.length}
  fluids:   ${fluidIds.length}
  tags:     ${tagsOut.ids.length} used (${realTagCount} in pack)
  types:    ${typeOrder.length}
  recipes:  ${recipesOut.length}
  icons:    ${icons.filter((i) => i >= 0).length}
  things.json ${mb('things.json')} MB, recipes.json ${mb('recipes.json')} MB`)
