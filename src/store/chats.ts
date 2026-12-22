import { create } from 'zustand'
import { runLoop, type Ask } from '../agent/loop'
import { extDoing, extPrompt, extTools, isExtTool, runExtTool } from '../extensions/extensions'
import { desk, platform } from '../lib/platform'
import { uid } from '../lib/util'
import type { Attachment, ChatMessage, ModelInfo, ToolDef } from '../providers/types'
import { runSkillTool, skillDoing, skillPrompt, skillTools } from '../skills/skills'
import { deviceTools, runTask, taskDoing, taskSystem, type Place } from '../tasks/tasks'
import type { FolderRef } from '../workspace/folder'
import { db } from './db'
import { useSettings } from './settings'

export interface Conversation {
  id: string
  title: string
  /** Fixed when the chat starts, so changing instructions later never rewrites earlier turns. */
  system: string
  /** Also fixed: the tools for the skills that were on. */
  tools?: ToolDef[]
  messages: ChatMessage[]
  /** Set for tasks, which may act on this device. */
  task?: Place
  /** The person said not to ask again during this task. */
  free?: boolean
  updatedAt: number
}

interface Chats {
  list: Conversation[]
  current: string | null
  running: Record<string, AbortController>
  activity: Record<string, string>
  asking: Record<string, Ask | undefined>
  load(): Promise<void>
  open(id: string | null): void
  send(text: string, attachments: Attachment[], model: ModelInfo, task?: { folder?: FolderRef }): Promise<void>
  /** Carry on after a stop, a pause or a lost connection. */
  resume(model: ModelInfo): Promise<void>
  setFree(id: string, free: boolean): void
  retry(model: ModelInfo): Promise<void>
  stop(id: string): void
  remove(id: string): Promise<void>
}

export const useChats = create<Chats>((set, get) => {
  const patch = (id: string, fn: (c: Conversation) => Conversation) => set((s) => ({ list: s.list.map((c) => (c.id === id ? fn(c) : c)) }))
  const save = async (id: string) => {
    const c = get().list.find((x) => x.id === id)
    if (c) await (await db).put('chats', c)
  }
  const reply = async (id: string, model: ModelInfo) => {
    const abort = new AbortController()
    set((s) => ({ running: { ...s.running, [id]: abort } }))
    const convo = get().list.find((c) => c.id === id)!
    const ask = (a?: Ask) => set((s) => ({ asking: { ...s.asking, [id]: a } }))
    await runLoop({
      model,
      signal: abort.signal,
      system: convo.system,
      tools: convo.tools,
      messages: () => get().list.find((c) => c.id === id)?.messages,
      set: (fn) => patch(id, (c) => ({ ...c, messages: fn(c.messages) })),
      activity: (a) => set((s) => ({ activity: { ...s.activity, [id]: a } })),
      doing: convo.task ? taskDoing : (n, a) => (isExtTool(n) ? extDoing(n) : skillDoing(n, a)),
      run: (call) =>
        convo.task
          ? runTask(call, { place: convo.task, signal: abort.signal, ask, free: () => !!get().list.find((c) => c.id === id)?.free, setFree: () => patch(id, (c) => ({ ...c, free: true })) })
          : isExtTool(call.name)
            ? runExtTool(call, ask, abort.signal)
            : runSkillTool(call, 'You are in a plain chat, so scripts cannot be run here. Follow the instructions yourself, or suggest the Build tab if a script is essential.'),
    })
    set((s) => {
      const { [id]: _, ...running } = s.running
      return { running, activity: { ...s.activity, [id]: '' } }
    })
    patch(id, (c) => ({ ...c, updatedAt: Date.now() }))
    await save(id)
  }
  return {
    list: [],
    current: null,
    running: {},
    activity: {},
    asking: {},
    async load() {
      set({ list: (await (await db).getAll('chats')).sort((a, b) => b.updatedAt - a.updatedAt) })
    },
    open: (current) => set({ current }),
    async send(text, attachments, model, task) {
      let id = get().current
      if (!id || !get().list.some((c) => c.id === id)) {
        id = uid()
        const title = (text || attachments[0]?.name || 'New chat').replace(/\s+/g, ' ').slice(0, 60)
        let place: Place | undefined
        if (task) {
          let { folder } = task
          // Without a folder, tasks on a computer start in the person's home folder, once they agree.
          if (platform === 'desktop') folder ??= { kind: 'desktop', ...(await desk<{ id: string; name: string; path: string }>('home')) }
          place = { folder, ...(platform === 'desktop' ? { info: await desk<NonNullable<Place['info']>>('info', folder!.id) } : {}) }
        }
        const own = useSettings.getState().instructions
        const system = [place && taskSystem(place), place && own ? `The user's standing instructions:\n${own}` : own, skillPrompt(), extPrompt()].filter(Boolean).join('\n\n')
        const tools = [...(place ? deviceTools(place) : []), ...skillTools(), ...extTools()]
        const convo: Conversation = { id, title, system, ...(tools.length ? { tools } : {}), ...(place ? { task: place } : {}), messages: [], updatedAt: Date.now() }
        set((s) => ({ list: [convo, ...s.list], current: id }))
      }
      if (get().running[id]) return
      patch(id, (c) => ({ ...c, messages: [...c.messages, { id: uid(), role: 'user', text, attachments }] }))
      await save(id)
      await reply(id, model)
    },
    async resume(model) {
      const id = get().current
      if (id && !get().running[id]) await reply(id, model)
    },
    setFree(id, free) {
      patch(id, (c) => ({ ...c, free }))
      void save(id)
    },
    async retry(model) {
      const id = get().current
      if (!id || get().running[id]) return
      patch(id, (c) => ({ ...c, messages: c.messages.slice(0, c.messages.findLastIndex((m) => m.role === 'user' && !m.auto) + 1) }))
      await reply(id, model)
    },
    stop: (id) => get().running[id]?.abort(),
    async remove(id) {
      get().running[id]?.abort()
      set((s) => ({ list: s.list.filter((c) => c.id !== id), current: s.current === id ? null : s.current }))
      await (await db).delete('chats', id)
    },
  }
})
