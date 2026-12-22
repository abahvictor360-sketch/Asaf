import { create } from 'zustand'
import { errorText } from '../lib/util'
import { loadCatalog, type Catalog } from '../providers'
import type { Download, LocalModel } from '../local/models'
import { customDef, LOCAL, PROVIDERS, type CustomProvider, type ProviderDef } from '../providers/registry'
import type { MediaModel, MediaTask, ModelInfo } from '../providers/types'
import { db } from './db'
import { loadKeys, saveKeys, type Keys } from './secrets'

export interface ModelRef {
  provider: string
  id: string
}

interface Saved {
  custom: CustomProvider[]
  catalogs: Record<string, Catalog>
  addedModels: ModelInfo[]
  addedMedia: MediaModel[]
  instructions: string
  theme: 'system' | 'light' | 'dark'
  chatModel?: ModelRef
  buildModel?: ModelRef
  mediaModel: Partial<Record<MediaTask, ModelRef>>
  /** Models on this device, and downloads that have not finished. */
  local: LocalModel[]
  downloads: Download[]
}

interface Settings extends Saved {
  ready: boolean
  keys: Keys
  status: Record<string, { busy?: boolean; error?: string }>
  load(): Promise<void>
  update(patch: Partial<Saved>): void
  /** Check a key with the provider and, if it works, save it. */
  connect(id: string, key: string): Promise<boolean>
  refresh(id: string): Promise<boolean>
  disconnect(id: string): Promise<void>
  /** Save a secret that is not an AI provider's, such as the GitHub token. */
  setKey(id: string, key: string | null): Promise<void>
  addCustom(name: string, baseUrl: string, key: string): Promise<boolean>
}

const DEFAULTS: Saved = { custom: [], catalogs: {}, addedModels: [], addedMedia: [], instructions: '', theme: 'system', mediaModel: {}, local: [], downloads: [] }

export const useSettings = create<Settings>((set, get) => {
  const persist = async () => {
    const s = get()
    const out = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k as keyof Saved]])) as unknown as Saved
    out.chatModel = s.chatModel
    out.buildModel = s.buildModel
    await (await db).put('kv', out, 'settings')
  }
  const check = async (def: ProviderDef, key: string) => {
    set((s) => ({ status: { ...s.status, [def.id]: { busy: true } } }))
    try {
      const catalog = await loadCatalog(def, key)
      set((s) => ({ catalogs: { ...s.catalogs, [def.id]: catalog }, status: { ...s.status, [def.id]: {} } }))
      return true
    } catch (e) {
      set((s) => ({ status: { ...s.status, [def.id]: { error: errorText(e) } } }))
      return false
    }
  }
  return {
    ...DEFAULTS,
    ready: false,
    keys: {},
    status: {},
    async load() {
      const saved = ((await (await db).get('kv', 'settings')) as Saved | undefined) ?? DEFAULTS
      let keys: Keys = {}
      try {
        keys = await loadKeys()
      } catch (e) {
        console.error('Could not read saved keys', e)
      }
      set({ ...DEFAULTS, ...saved, keys, ready: true })
    },
    update(patch) {
      set(patch)
      void persist()
    },
    async connect(id, key) {
      const def = findProvider(id)
      if (!def || !(await check(def, key.trim()))) return false
      const keys = { ...get().keys, [id]: key.trim() }
      await saveKeys(keys)
      set({ keys })
      await persist()
      return true
    },
    async refresh(id) {
      const def = findProvider(id)
      const ok = !!def && (await check(def, get().keys[id] ?? ''))
      if (ok) await persist()
      return ok
    },
    async disconnect(id) {
      const { [id]: _, ...keys } = get().keys
      const { [id]: __, ...catalogs } = get().catalogs
      await saveKeys(keys)
      set((s) => ({ keys, catalogs, custom: s.custom.filter((c) => c.id !== id), status: { ...s.status, [id]: {} } }))
      await persist()
    },
    async setKey(id, key) {
      const { [id]: _, ...rest } = get().keys
      const keys = key ? { ...rest, [id]: key } : rest
      await saveKeys(keys)
      set({ keys })
    },
    async addCustom(name, baseUrl, key) {
      const c: CustomProvider = { id: `custom-${crypto.randomUUID().slice(0, 8)}`, name, baseUrl }
      const ok = await check(customDef(c), key)
      if (!ok) {
        set((s) => ({ status: { ...s.status, custom: s.status[c.id] } }))
        return false
      }
      const keys = { ...get().keys, [c.id]: key }
      await saveKeys(keys)
      set((s) => ({ keys, custom: [...s.custom, c], status: { ...s.status, custom: {} } }))
      await persist()
      return true
    },
  }
})

export function findProvider(id: string): ProviderDef | undefined {
  if (id === LOCAL.id) return LOCAL
  const c = useSettings.getState().custom.find((x) => x.id === id)
  return PROVIDERS.find((p) => p.id === id) ?? (c && customDef(c))
}

export const isConnected = (keys: Keys, id: string) => id in keys

export function chatModels(s: Settings): ModelInfo[] {
  const listed = Object.entries(s.catalogs).flatMap(([id, c]) => (isConnected(s.keys, id) ? c.chat : []))
  return [...s.addedModels.filter((m) => isConnected(s.keys, m.provider)), ...listed, ...s.local.map((m) => ({ id: m.id, name: m.name, provider: LOCAL.id }))]
}

export function mediaModels(s: Settings, task: MediaTask): MediaModel[] {
  const listed = Object.entries(s.catalogs).flatMap(([id, c]) => (isConnected(s.keys, id) ? c.media : []))
  return [...s.addedMedia.filter((m) => isConnected(s.keys, m.provider)), ...listed].filter((m) => m.tasks.includes(task))
}

/** The chosen model if it is still available, otherwise a sensible first pick. */
export function resolveChat(s: Settings, ref?: ModelRef): ModelInfo | undefined {
  const all = chatModels(s)
  return (ref && all.find((m) => m.id === ref.id && m.provider === ref.provider)) || PREFERRED.map((re) => all.find((m) => re.test(m.id))).find(Boolean) || all[0]
}
const PREFERRED = [/^claude-opus-5/, /^gpt-6[.\d]*-(sol|terra)$/, /^gemini-pro-latest$/, /^deepseek-v\d.*pro/, /^grok-latest$/]
