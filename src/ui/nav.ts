import { create } from 'zustand'

export type Tab = 'chat' | 'build' | 'create' | 'library' | 'settings'
export const useNav = create<{ tab: Tab; drawer: boolean; go(t: Tab): void; setDrawer(v: boolean): void }>((set) => ({
  tab: 'chat',
  drawer: false,
  go: (tab) => set({ tab, drawer: false }),
  setDrawer: (drawer) => set({ drawer }),
}))
