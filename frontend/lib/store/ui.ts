'use client'

import { create } from 'zustand'

/** Transient UI state that crosses routes (never persisted, never server data). */
interface UiState {
  /** layoutId of the card that opened the title modal, for the shared-element transition. */
  openedFrom: { slug: string; layoutId: string } | null
  setOpenedFrom: (value: { slug: string; layoutId: string } | null) => void
}

export const useUi = create<UiState>()((set) => ({
  openedFrom: null,
  setOpenedFrom: (openedFrom) => set({ openedFrom }),
}))
