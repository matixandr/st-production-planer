'use client'

import { useVirtualizer } from '@tanstack/react-virtual'
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useData } from '@/components/data-context'
import { Modal } from '@/components/ui/modal'
import { Slot } from '@/components/ui/slot'
import type { Recipe } from '@/lib/data/dataset'
import { rankedRecipes } from '@/lib/planner/rank'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { RecipeRow } from './recipe-row'

const MAX_COLUMNS = 18
const CELL = 36
/** Space the grid needs besides its slots: inset border and scrollbar. */
const GRID_CHROME = 4 + 14
const NO_THINGS: number[] = []

interface GridRowProps {
  things: number[]
  index: number
  columns: number
  /** Distance from the top of the grid, in pixels. */
  start: number
  onPick: (thing: number) => void
}

/**
 * One row of slots. Memoized on the list and the row's place in it: scrolling re-renders the grid
 * for every scroll event, and this way only the rows that just came into view render; the ones
 * already on screen are skipped whole, without even comparing their slots.
 *
 * Placed with a transform rather than `top`, as TanStack Virtual suggests: a transform is applied
 * after layout, so changing it never lays the row out again. Rows have a fixed height and are keyed
 * by their index, so while scrolling only the row that comes into view is laid out, once.
 */
const GridRow = memo(function GridRow({ things, index, columns, start, onPick }: GridRowProps) {
  return (
    <div className="absolute top-0 left-0 flex" style={{ height: CELL, transform: `translateY(${start}px)` }}>
      {things.slice(index * columns, (index + 1) * columns).map((thing) => (
        <Slot key={thing} thing={thing} onPick={onPick} />
      ))}
    </div>
  )
})

/**
 * Virtualized grid of slots. Memoized: the item picker re-renders on every key press, but the list
 * it passes in only changes once the deferred search catches up. `onPick` must keep its identity
 * (useCallback): every slot gets that same function and calls it with its own thing.
 */
const ItemGrid = memo(function ItemGrid({ things, onPick }: { things: number[]; onPick: (thing: number) => void }) {
  const frame = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(MAX_COLUMNS)
  // As many columns as the window allows, so the grid also works on a phone.
  useEffect(() => {
    const el = frame.current
    if (!el) return
    const observer = new ResizeObserver(() => setColumns(Math.max(3, Math.min(MAX_COLUMNS, Math.floor((el.clientWidth - GRID_CHROME) / CELL)))))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const rows = Math.ceil(things.length / columns)
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual manages its own memoization
  const virtual = useVirtualizer({ count: rows, getScrollElement: () => scroller.current, estimateSize: () => CELL, overscan: 4 })
  return (
    <div ref={frame} className="w-full">
      <div ref={scroller} className="mc-inset h-[396px] max-h-[50vh] overflow-y-auto p-[2px]" style={{ width: columns * CELL + GRID_CHROME }}>
        <div className="relative" style={{ height: virtual.getTotalSize(), width: columns * CELL }}>
          {virtual.getVirtualItems().map((row) => (
            <GridRow key={row.key} things={things} index={row.index} columns={columns} start={row.start} onPick={onPick} />
          ))}
        </div>
      </div>
    </div>
  )
})

/**
 * The query the way Dataset.search reads it: lower case, words split on spaces. Two queries with
 * the same key have the same matches, so "steel plate " does not search (or redraw) again.
 */
const searchKey = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean).join(' ')

/** Search every item and fluid in the pack and pick one to produce. */
export function ItemPicker() {
  const data = useData()
  const open = useUi((s) => s.pickingItem)
  const close = useUi((s) => s.close)
  const addTarget = usePlanner((s) => s.addTarget)
  const [query, setQuery] = useState('')
  // The grid follows a deferred copy of the query, so typing stays responsive while a long list
  // is drawn. It can therefore lag a few keys behind what the box shows.
  const deferred = useDeferredValue(query)
  const key = searchKey(deferred)

  const craftable = useMemo(() => {
    const list: number[] = []
    for (let i = 0; i < data.thingCount; i++) if (data.producerCount(i) > 0) list.push(i)
    return list
  }, [data])
  const results = useMemo(() => (key ? data.search(key, 1800) : craftable), [data, key, craftable])

  const pick = useCallback(
    (thing: number) => {
      addTarget(data, thing)
      close()
      setQuery('')
    },
    [data, addTarget, close],
  )

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    // Enter picks the first match of what is typed now. `results` may still belong to an earlier
    // query (see `deferred`; for an empty one it is everything craftable), so search again unless
    // it is current. An empty box lists the pack in no useful order, so it picks nothing.
    const typed = searchKey(query)
    if (!typed) return
    const first = typed === key ? results[0] : data.search(typed, 1)[0]
    if (first !== undefined) pick(first)
  }

  return (
    <Modal open={open} title="Pick an item to produce" onClose={close} width="w-[720px]">
      <input
        className="mc-input"
        placeholder="Search by name or id, e.g. steel plate"
        aria-label="Search items"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {results.length > 0 ? (
        <ItemGrid things={results} onPick={pick} />
      ) : (
        <p className="mc-inset flex h-[396px] max-h-[50vh] items-center justify-center p-4 text-center text-white">
          <span className="mc-shadow">Nothing in the pack matches &quot;{deferred}&quot;. Try fewer words.</span>
        </p>
      )}
      <p className="text-ink-soft">
        {key ? `${results.length.toLocaleString('en-US')} matches. Enter picks the first one.` : `${craftable.length.toLocaleString('en-US')} things have a recipe.`}
      </p>
    </Modal>
  )
}

const PAGE = 40

interface RecipeChoiceProps {
  recipe: Recipe
  /** The thing being made, highlighted among the recipe's outputs. */
  thing: number
  /** This is the recipe the plan uses now. */
  current: boolean
  onChoose: (recipe: Recipe) => void
}

/**
 * One recipe in the picker. Memoized, so "Show more" and the Recycling toggle render only the rows
 * they add; rows already shown keep their props and are skipped. That needs `onChoose` to be one
 * stable function for every row, and `current` to be a yes or no, so that a new current recipe
 * re-renders just the two rows that gain and lose the highlight.
 *
 * `content-visibility: auto` lets the browser skip style, layout and paint of rows scrolled out of
 * the list, which was most of the cost of "Show more". Until a row is first drawn it counts as
 * 92px tall, the height of a row whose facts and slots fit on one line each; after that the
 * browser remembers its real height. `shrink-0` keeps the flex column from squeezing rows that
 * have not been drawn yet, which no longer have a content height to hold them open.
 */
const RecipeChoice = memo(function RecipeChoice({ recipe, thing, current, onChoose }: RecipeChoiceProps) {
  return (
    <li className="shrink-0 [contain-intrinsic-size:auto_92px] [content-visibility:auto]">
      <button
        type="button"
        className={`w-full cursor-pointer border-2 p-3 hover:border-white hover:bg-row-hover focus-visible:border-white focus-visible:outline-none ${
          current ? 'border-good bg-row-on' : 'border-panel-hi bg-row'
        }`}
        onClick={() => onChoose(recipe)}
      >
        <RecipeRow recipe={recipe} highlight={thing} />
      </button>
    </li>
  )
})

/** Every way to make a thing, simplest first. */
export function RecipePicker() {
  const data = useData()
  const thing = useUi((s) => s.pickingRecipeFor)
  const close = useUi((s) => s.close)
  const current = usePlanner((s) => (thing === null ? undefined : s.plan.makes[data.key(thing)]))
  const setRecipe = usePlanner((s) => s.setRecipe)
  const clearRecipe = usePlanner((s) => s.clearRecipe)
  const [showRecycling, setShowRecycling] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [shownFor, setShownFor] = useState<number | null>(null)
  if (thing !== shownFor) {
    // A different item: start again from the top of its list.
    setShownFor(thing)
    setLimit(PAGE)
    setShowRecycling(false)
  }

  const all = useMemo(() => (thing === null ? [] : rankedRecipes(data, thing)), [data, thing])
  const recycling = useMemo(() => all.filter((r) => r.extra.rc).length, [all])
  const list = useMemo(() => (showRecycling ? all : all.filter((r) => !r.extra.rc || r.id === current)), [all, showRecycling, current])
  const choose = useCallback(
    (recipe: Recipe) => {
      if (thing === null) return
      setRecipe(data, thing, recipe)
      close()
    },
    [data, thing, setRecipe, close],
  )

  return (
    <Modal open={thing !== null} title={thing === null ? '' : `How to make ${data.names[thing]}`} onClose={close} width="w-[820px]">
      {thing !== null ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-ink-soft">
              {list.length === 0 ? 'No recipe makes this.' : `${list.length} ${list.length === 1 ? 'recipe' : 'recipes'}, simplest first.`}
            </p>
            <div className="flex gap-2">
              {recycling > 0 ? (
                <button type="button" className="mc-btn mc-btn-sm" data-pressed={showRecycling} aria-pressed={showRecycling} onClick={() => setShowRecycling(!showRecycling)}>
                  Recycling ({recycling})
                </button>
              ) : null}
              {current ? (
                <button
                  type="button"
                  className="mc-btn mc-btn-sm"
                  onClick={() => {
                    clearRecipe(data, thing)
                    close()
                  }}
                >
                  Supply it instead
                </button>
              ) : null}
            </div>
          </div>
          <ul className="flex max-h-[60vh] min-h-[120px] flex-col gap-2 overflow-y-auto pr-1">
            {list.slice(0, limit).map((recipe) => (
              <RecipeChoice key={recipe.id} recipe={recipe} thing={thing} current={recipe.id === current} onChoose={choose} />
            ))}
            {list.length > limit ? (
              <li>
                <button type="button" className="mc-btn w-full" onClick={() => setLimit(limit + PAGE * 2)}>
                  Show more ({list.length - limit} left)
                </button>
              </li>
            ) : null}
          </ul>
        </>
      ) : null}
    </Modal>
  )
}

/** Choose which item fills an ingredient that accepts several. */
export function OptionPicker() {
  const data = useData()
  const ref = useUi((s) => s.choosingOption)
  const close = useUi((s) => s.close)
  const choose = usePlanner((s) => s.choose)
  const options = useMemo(() => (ref === null ? NO_THINGS : data.options(ref)), [data, ref])
  const label = ref === null ? null : data.tagLabel(ref)
  const onPick = useCallback(
    (thing: number) => {
      if (ref === null) return
      choose(data, data.tagIds[-ref - 1], data.key(thing))
      close()
    },
    [data, ref, choose, close],
  )
  return (
    <Modal open={ref !== null} title={label ? `Use which ${label}?` : 'Use which item?'} onClose={close} width="w-[720px]">
      {ref !== null ? (
        <>
          <p className="text-ink-soft">The recipe accepts any of these. Your pick is used everywhere this ingredient appears.</p>
          <ItemGrid things={options} onPick={onPick} />
        </>
      ) : null}
    </Modal>
  )
}
