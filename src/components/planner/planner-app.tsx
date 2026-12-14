'use client'

import { useEffect } from 'react'
import { DataProvider } from '@/components/data-context'
import { TooltipLayer } from '@/components/ui/tooltip'
import { decodePlan } from '@/lib/planner/share'
import { usePlanner } from '@/lib/planner/store'
import { useUi } from '@/lib/planner/ui-store'
import { Graph } from './graph'
import { Inspector } from './inspector'
import { ItemPicker, OptionPicker, RecipePicker } from './pickers'
import { Sidebar } from './sidebar'
import { SolutionProvider } from './solution-context'

/** The encoded plan after "#p=" in the address, if the link carries one. */
const linkedPlan = (): string | null => /^#p=(.+)$/.exec(window.location.hash)?.[1] ?? null

/**
 * Opens a plan passed in the link as soon as the page starts, while the data is still loading, so
 * the first thing on screen after the loading screen is that plan, not the one saved before (or
 * the empty start screen). An effect, because the page is also rendered ahead of time, where there
 * is no window. A link whose plan does not decode leaves the saved plan in place.
 */
function useSharedPlan() {
  const load = usePlanner((s) => s.load)
  useEffect(() => {
    const text = linkedPlan()
    const plan = text === null ? null : decodePlan(text)
    if (plan) load(plan)
  }, [load])
}

/**
 * Takes the plan out of the address once the planner is on screen. Not at start: Next.js patches
 * history.replaceState from an effect of its router, which runs after the effects of this page;
 * replacing the entry before that drops the router's state from it and breaks the Back button.
 */
function useCleanAddress() {
  useEffect(() => {
    if (linkedPlan() !== null) window.history.replaceState(null, '', window.location.pathname + window.location.search)
  }, [])
}

function Workspace() {
  useCleanAddress()
  const empty = usePlanner((s) => s.plan.targets.length === 0)
  const openItemPicker = useUi((s) => s.openItemPicker)
  return (
    <div className="flex h-full flex-col lg:flex-row">
      <Sidebar />
      <main className="starfield relative min-h-0 min-w-0 flex-1">
        {empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
            <p className="mc-shadow max-w-[34ch] text-mc-lg">What do you want to build?</p>
            <p className="mc-shadow max-w-[52ch] text-mc-gray">
              Pick an item and how much of it you need. The planner lays out the machines, the power they draw and everything you have to feed them.
            </p>
            <button type="button" className="mc-btn" onClick={openItemPicker}>
              Pick an item
            </button>
          </div>
        ) : (
          <Graph />
        )}
        <Inspector />
      </main>
      <ItemPicker />
      <RecipePicker />
      <OptionPicker />
      <TooltipLayer />
    </div>
  )
}

export function PlannerApp() {
  useSharedPlan()
  return (
    <DataProvider>
      <SolutionProvider>
        <Workspace />
      </SolutionProvider>
    </DataProvider>
  )
}
