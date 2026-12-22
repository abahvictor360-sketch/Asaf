import { create } from 'zustand'
import type { MediaTask } from '../providers/types'
import type { Asset } from '../store/media'

/** 'studio' is Asaf's own video editor; the rest are done by a service. */
export type Task = MediaTask | 'studio'

/** Carries "edit this" from the library into the Create screen. */
export const useHandoff = create<{ task: Task; asset?: Asset; set(p: { task?: Task; asset?: Asset }): void }>((set) => ({ task: 'image', set: (p) => set(p) }))
