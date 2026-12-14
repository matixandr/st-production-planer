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

/** Opens a plan passed in the link ("#p=...") and then cleans the address bar. */
function useSharedPlan() {
  const load = usePlanner((s) => s.load)
  useEffect(() => {
    const match = /^#p=(.+)$/.exec(window.location.hash)
    if (!match) return
    const plan = decodePlan(match[1])
    if (plan) load(plan)
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
  }, [load])
}

function Workspace() {
  useSharedPlan()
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
  return (
    <DataProvider>
      <SolutionProvider>
        <Workspace />
      </SolutionProvider>
    </DataProvider>
  )
}
