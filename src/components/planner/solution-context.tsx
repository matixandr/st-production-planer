'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useData } from '@/components/data-context'
import { solve, type SolvedNode, type Solution, type Terminal } from '@/lib/planner/solve'
import { usePlanner } from '@/lib/planner/store'

interface SolutionLookup {
  solution: Solution
  node: Map<string, SolvedNode>
  terminal: Map<string, Terminal>
}

const SolutionContext = createContext<SolutionLookup | null>(null)

/** Solves the current plan once and shares the result with everything on screen. */
export function SolutionProvider({ children }: { children: ReactNode }) {
  const data = useData()
  const plan = usePlanner((s) => s.plan)
  // Dragging nodes only changes positions; that must not trigger a re-solve.
  const { targets, makes, nodes, choices } = plan
  const value = useMemo<SolutionLookup>(() => {
    const solution = solve(data, { name: '', targets, makes, nodes, choices, positions: {} })
    return {
      solution,
      node: new Map(solution.nodes.map((n) => [n.key, n])),
      terminal: new Map(solution.terminals.map((t) => [t.key, t])),
    }
  }, [data, targets, makes, nodes, choices])
  return <SolutionContext.Provider value={value}>{children}</SolutionContext.Provider>
}

export function useSolution(): SolutionLookup {
  const value = useContext(SolutionContext)
  if (!value) throw new Error('useSolution must be used inside SolutionProvider')
  return value
}
