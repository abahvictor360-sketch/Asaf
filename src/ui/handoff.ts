import { create } from 'zustand'
import type { MediaTask } from '../providers/types'
import type { Asset } from '../store/media'

/** Carries "edit this" from the library into the Create screen. */
export const useHandoff = create<{ task: MediaTask; asset?: Asset; set(p: { task?: MediaTask; asset?: Asset }): void }>((set) => ({ task: 'image', set: (p) => set(p) }))
