'use client'

import { create } from 'zustand'

// Which window is open. Not saved with the plan.

interface UiState {
  /** Item picker for adding a production target. */
  pickingItem: boolean
  /** Thing whose recipe is being chosen, or null. */
  pickingRecipeFor: number | null
  /** Ingredient with alternatives: tag reference being chosen, or null. */
  choosingOption: number | null

  openItemPicker: () => void
  openRecipePicker: (thing: number) => void
  openOptionPicker: (ref: number) => void
  close: () => void
}

export const useUi = create<UiState>((set) => ({
  pickingItem: false,
  pickingRecipeFor: null,
  choosingOption: null,
  openItemPicker: () => set({ pickingItem: true, pickingRecipeFor: null, choosingOption: null }),
  openRecipePicker: (thing) => set({ pickingRecipeFor: thing, pickingItem: false, choosingOption: null }),
  openOptionPicker: (ref) => set({ choosingOption: ref, pickingItem: false, pickingRecipeFor: null }),
  close: () => set({ pickingItem: false, pickingRecipeFor: null, choosingOption: null }),
}))
