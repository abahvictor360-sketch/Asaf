import { create } from 'zustand'

export type Tab = 'chat' | 'build' | 'create' | 'library' | 'settings'
export type SettingsPart = 'keys' | 'offline' | 'mcp' | 'skills' | 'variables' | 'github' | 'instructions' | 'look'
export const useNav = create<{ tab: Tab; drawer: boolean; part: SettingsPart; go(t: Tab, part?: SettingsPart): void; setPart(p: SettingsPart): void; setDrawer(v: boolean): void }>((set) => ({
  tab: 'chat',
  drawer: false,
  part: 'keys',
  go: (tab, part) => set({ tab, drawer: false, ...(part ? { part } : {}) }),
  setPart: (part) => set({ part }),
  setDrawer: (drawer) => set({ drawer }),
}))
