import { create } from 'zustand'
import { runAgent } from '../builder/agent'
import { BUILDER_SYSTEM } from '../builder/tools'
import { uid } from '../lib/util'
import type { Attachment, ChatMessage, ModelInfo } from '../providers/types'
import { db } from './db'
import { useSettings } from './settings'

/** path -> contents. Binary files are stored as data: links. */
export type Files = Record<string, string>

export interface Project {
  id: string
  name: string
  files: Files
  messages: ChatMessage[]
  system: string
  /** Files as they were before recent requests, newest last. */
  history: Files[]
  updatedAt: number
}

interface Projects {
  list: Project[]
  current: string | null
  running: Record<string, AbortController>
  /** What the builder is doing right now, e.g. "Writing app.js". */
  activity: Record<string, string>
  load(): Promise<void>
  open(id: string | null): void
  create(name: string): string
  ask(id: string, text: string, attachments: Attachment[], model: ModelInfo): Promise<void>
  resume(id: string, model: ModelInfo): Promise<void>
  stop(id: string): void
  undo(id: string): void
  setFile(id: string, path: string, content: string | null): void
  rename(id: string, name: string): void
  remove(id: string): Promise<void>
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()

export const useProjects = create<Projects>((set, get) => {
  const find = (id: string) => get().list.find((p) => p.id === id)
  const save = (id: string, wait = 400) => {
    clearTimeout(saveTimers.get(id))
    saveTimers.set(
      id,
      setTimeout(async () => {
        const p = find(id)
        if (p) await (await db).put('projects', p)
      }, wait),
    )
  }
  const patch = (id: string, fn: (p: Project) => Partial<Project>) => {
    set((s) => ({ list: s.list.map((p) => (p.id === id ? { ...p, ...fn(p), updatedAt: Date.now() } : p)) }))
    save(id)
  }
  const work = async (id: string, model: ModelInfo) => {
    const abort = new AbortController()
    set((s) => ({ running: { ...s.running, [id]: abort } }))
    try {
      await runAgent({
        model,
        signal: abort.signal,
        get: () => find(id),
        setMessages: (fn) => patch(id, (p) => ({ messages: fn(p.messages) })),
        setFiles: (files) => patch(id, () => ({ files })),
        setActivity: (a) => set((s) => ({ activity: { ...s.activity, [id]: a } })),
      })
    } finally {
      set((s) => {
        const { [id]: _, ...running } = s.running
        return { running, activity: { ...s.activity, [id]: '' } }
      })
      save(id, 0)
    }
  }
  return {
    list: [],
    current: null,
    running: {},
    activity: {},
    async load() {
      set({ list: (await (await db).getAll('projects')).sort((a, b) => b.updatedAt - a.updatedAt) })
    },
    open: (current) => set({ current }),
    create(name) {
      const extra = useSettings.getState().instructions
      const p: Project = { id: uid(), name: name.replace(/\s+/g, ' ').slice(0, 60) || 'New app', files: {}, messages: [], system: BUILDER_SYSTEM + (extra ? `\n\nThe user's standing instructions:\n${extra}` : ''), history: [], updatedAt: Date.now() }
      set((s) => ({ list: [p, ...s.list], current: p.id }))
      save(p.id, 0)
      return p.id
    },
    async ask(id, text, attachments, model) {
      if (get().running[id]) return
      patch(id, (p) => ({ messages: [...p.messages, { id: uid(), role: 'user', text, attachments }], history: [...p.history, p.files].slice(-10) }))
      await work(id, model)
    },
    async resume(id, model) {
      if (!get().running[id]) await work(id, model)
    },
    stop: (id) => get().running[id]?.abort(),
    undo(id) {
      if (get().running[id]) return
      patch(id, (p) => {
        const files = p.history.at(-1)
        if (!files) return {}
        // Tell the model too, or it would keep working from the files it remembers.
        const note: ChatMessage = { id: uid(), role: 'user', text: 'I undid your last set of changes. The project files are back to how they were before that request. Read files again before editing them.' }
        return { files, history: p.history.slice(0, -1), messages: [...p.messages, note] }
      })
    },
    setFile(id, path, content) {
      patch(id, (p) => {
        const files = { ...p.files }
        if (content === null) delete files[path]
        else files[path] = content
        return { files }
      })
    },
    rename: (id, name) => patch(id, () => ({ name })),
    async remove(id) {
      get().running[id]?.abort()
      clearTimeout(saveTimers.get(id))
      set((s) => ({ list: s.list.filter((p) => p.id !== id), current: s.current === id ? null : s.current }))
      await (await db).delete('projects', id)
    },
  }
})
