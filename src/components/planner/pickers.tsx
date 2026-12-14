'use client'

import { useVirtualizer } from '@tanstack/react-virtual'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useData } from '@/components/data-context'
import { Modal } from '@/components/ui/modal'
import { Slot } from '@/components/ui/slot'
import { rankedRecipes } from '@/lib/planner/rank'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { RecipeRow } from './recipe-row'

const MAX_COLUMNS = 18
const CELL = 36
/** Space the grid needs besides its slots: inset border and scrollbar. */
const GRID_CHROME = 4 + 14

function ItemGrid({ things, onPick }: { things: number[]; onPick: (thing: number) => void }) {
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
            <div key={row.key} className="absolute left-0 flex" style={{ top: row.start, height: CELL }}>
              {things.slice(row.index * columns, (row.index + 1) * columns).map((thing) => (
                <Slot key={thing} thing={thing} onClick={() => onPick(thing)} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** Search every item and fluid in the pack and pick one to produce. */
export function ItemPicker() {
  const data = useData()
  const open = useUi((s) => s.pickingItem)
  const close = useUi((s) => s.close)
  const addTarget = usePlanner((s) => s.addTarget)
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)

  const craftable = useMemo(() => {
    const list: number[] = []
    for (let i = 0; i < data.thingCount; i++) if (data.producerCount(i) > 0) list.push(i)
    return list
  }, [data])
  const results = useMemo(() => (deferred.trim() ? data.search(deferred, 1800) : craftable), [data, deferred, craftable])

  return (
    <Modal open={open} title="Pick an item to produce" onClose={close} width="w-[720px]">
      <input
        className="mc-input"
        placeholder="Search by name or id, e.g. steel plate"
        aria-label="Search items"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && results.length > 0) {
            addTarget(data, results[0])
            close()
            setQuery('')
          }
        }}
      />
      {results.length > 0 ? (
        <ItemGrid
          things={results}
          onPick={(thing) => {
            addTarget(data, thing)
            close()
            setQuery('')
          }}
        />
      ) : (
        <p className="mc-inset flex h-[396px] max-h-[50vh] items-center justify-center p-4 text-center text-white">
          <span className="mc-shadow">Nothing in the pack matches &quot;{deferred}&quot;. Try fewer words.</span>
        </p>
      )}
      <p className="text-ink-soft">
        {deferred.trim() ? `${results.length.toLocaleString('en-US')} matches. Enter picks the first one.` : `${craftable.length.toLocaleString('en-US')} things have a recipe.`}
      </p>
    </Modal>
  )
}

const PAGE = 40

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
  const recycling = all.filter((r) => r.extra.rc).length
  const list = showRecycling ? all : all.filter((r) => !r.extra.rc || r.id === current)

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
              <li key={recipe.id}>
                <button
                  type="button"
                  className={`w-full cursor-pointer border-2 p-3 hover:border-white hover:bg-[#d6d6d6] focus-visible:border-white focus-visible:outline-none ${
                    recipe.id === current ? 'border-[#007f00] bg-[#b9d6b9]' : 'border-panel-lo bg-[#b7b7b7]'
                  }`}
                  onClick={() => {
                    setRecipe(data, thing, recipe)
                    close()
                  }}
                >
                  <RecipeRow recipe={recipe} highlight={thing} />
                </button>
              </li>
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
  const options = ref === null ? [] : data.options(ref)
  const label = ref === null ? null : data.tagLabel(ref)
  return (
    <Modal open={ref !== null} title={label ? `Use which ${label}?` : 'Use which item?'} onClose={close} width="w-[720px]">
      {ref !== null ? (
        <>
          <p className="text-ink-soft">The recipe accepts any of these. Your pick is used everywhere this ingredient appears.</p>
          <ItemGrid
            things={options}
            onPick={(thing) => {
              choose(data, data.tagIds[-ref - 1], data.key(thing))
              close()
            }}
          />
        </>
      ) : null}
    </Modal>
  )
}
