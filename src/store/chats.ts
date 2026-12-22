import { create } from 'zustand'
import { runLoop } from '../agent/loop'
import { uid } from '../lib/util'
import type { Attachment, ChatMessage, ModelInfo, ToolDef } from '../providers/types'
import { runSkillTool, skillDoing, skillPrompt, skillTools } from '../skills/skills'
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
  updatedAt: number
}

interface Chats {
  list: Conversation[]
  current: string | null
  running: Record<string, AbortController>
  load(): Promise<void>
  open(id: string | null): void
  send(text: string, attachments: Attachment[], model: ModelInfo): Promise<void>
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
    await runLoop({
      model,
      signal: abort.signal,
      system: convo.system,
      tools: convo.tools,
      messages: () => get().list.find((c) => c.id === id)?.messages,
      set: (fn) => patch(id, (c) => ({ ...c, messages: fn(c.messages) })),
      activity: () => {},
      doing: skillDoing,
      run: (call) => runSkillTool(call, 'You are in a plain chat, so scripts cannot be run here. Follow the instructions yourself, or suggest the Build tab if a script is essential.'),
    })
    set((s) => {
      const { [id]: _, ...running } = s.running
      return { running }
    })
    patch(id, (c) => ({ ...c, updatedAt: Date.now() }))
    await save(id)
  }
  return {
    list: [],
    current: null,
    running: {},
    async load() {
      set({ list: (await (await db).getAll('chats')).sort((a, b) => b.updatedAt - a.updatedAt) })
    },
    open: (current) => set({ current }),
    async send(text, attachments, model) {
      let id = get().current
      if (!id || !get().list.some((c) => c.id === id)) {
        id = uid()
        const title = (text || attachments[0]?.name || 'New chat').replace(/\s+/g, ' ').slice(0, 60)
        const convo: Conversation = { id, title, system: [useSettings.getState().instructions, skillPrompt()].filter(Boolean).join('\n\n'), ...(skillTools().length ? { tools: skillTools() } : {}), messages: [], updatedAt: Date.now() }
        set((s) => ({ list: [convo, ...s.list], current: id }))
      }
      if (get().running[id]) return
      patch(id, (c) => ({ ...c, messages: [...c.messages, { id: uid(), role: 'user', text, attachments }] }))
      await save(id)
      await reply(id, model)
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
