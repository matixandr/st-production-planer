'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { loadDataset, type Dataset } from '@/lib/data/dataset'

const DataContext = createContext<Dataset | null>(null)

export function useData(): Dataset {
  const data = useContext(DataContext)
  if (!data) throw new Error('useData must be used inside DataProvider')
  return data
}

type LoadState = { status: 'loading'; step: string } | { status: 'ready'; data: Dataset } | { status: 'failed'; message: string }

export function DataProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LoadState>({ status: 'loading', step: 'Loading items' })

  useEffect(() => {
    let cancelled = false
    loadDataset((step) => {
      if (!cancelled) setState({ status: 'loading', step })
    })
      .then((data) => {
        if (!cancelled) setState({ status: 'ready', data })
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: 'failed', message: error instanceof Error ? error.message : String(error) })
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (state.status === 'ready') return <DataContext.Provider value={state.data}>{children}</DataContext.Provider>

  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 px-6 text-center">
      <h1 className="mc-shadow text-mc-lg">Star Technology Planner</h1>
      {state.status === 'loading' ? (
        <>
          <p className="mc-shadow text-mc-gray">{state.step}...</p>
          <div className="h-[12px] w-[364px] max-w-full border-2 border-white bg-black p-[2px]" role="progressbar" aria-label={state.step}>
            <div className="loading-bar h-full bg-mc-green" />
          </div>
        </>
      ) : (
        <>
          <p className="mc-shadow text-mc-red">The recipe data did not load.</p>
          <p className="mc-shadow max-w-[60ch] text-mc-gray">{state.message}</p>
          <button className="mc-btn" onClick={() => window.location.reload()}>
            Try again
          </button>
        </>
      )}
    </div>
  )
}
