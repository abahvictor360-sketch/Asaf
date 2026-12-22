import { create } from 'zustand'
import { errorText, isAbort, uid } from '../lib/util'
import { runChat } from '../providers'
import type { Attachment, ChatMessage, ChatRequest, ChatResult, ModelInfo } from '../providers/types'
import { db } from './db'
import { findProvider, useSettings } from './settings'

export interface Conversation {
  id: string
  title: string
  /** Fixed when the chat starts, so changing instructions later never rewrites earlier turns. */
  system: string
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
    const msg: ChatMessage = { id: uid(), role: 'assistant', text: '', reasoning: '', provider: model.provider, model: model.id }
    patch(id, (c) => ({ ...c, messages: [...c.messages, msg] }))
    const update = (m: ChatMessage) => patch(id, (c) => ({ ...c, messages: [...c.messages.slice(0, -1), m] }))
    await streamTurn({ model, system: convo.system, messages: convo.messages.filter(sendable), signal: abort.signal }, msg, update)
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
        const convo: Conversation = { id, title, system: useSettings.getState().instructions, messages: [], updatedAt: Date.now() }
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
      patch(id, (c) => ({ ...c, messages: c.messages.slice(0, c.messages.findLastIndex((m) => m.role === 'user') + 1) }))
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

/** Turns that failed with nothing to show are kept on screen but not sent back. */
export const sendable = (m: ChatMessage) => m.role !== 'assistant' || !!m.text || !!m.toolCalls?.length || !!m.raw

const STOP_NOTE: Partial<Record<ChatResult['stop'], string>> = {
  length: 'The reply hit the model’s length limit and was cut short. Ask it to continue.',
  refusal: 'The model declined to answer this.',
}

/** Run one model turn, painting it into `msg` as it streams. Never throws: failures land in msg.error. */
export async function streamTurn(
  req: Omit<ChatRequest, 'onText' | 'onReasoning' | 'onTool'> & Partial<Pick<ChatRequest, 'onTool'>>,
  msg: ChatMessage,
  update: (m: ChatMessage) => void,
): Promise<{ msg: ChatMessage; result?: ChatResult }> {
  const def = findProvider(req.model.provider)
  let frame = 0
  const paint = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0
      update({ ...msg })
    })
  }
  try {
    if (!def) throw new Error('This provider is no longer connected.')
    const result = await runChat(def, useSettings.getState().keys[def.id] ?? '', {
      ...req,
      onText: (d) => ((msg.text += d), paint()),
      onReasoning: (d) => ((msg.reasoning = (msg.reasoning ?? '') + d), paint()),
      onTool: req.onTool ?? (() => {}),
    })
    cancelAnimationFrame(frame)
    // A declined turn has no usable provider record to replay.
    const keepRaw = result.raw && result.stop !== 'refusal' && result.stop !== 'length'
    msg = { ...msg, text: result.text, reasoning: result.reasoning || msg.reasoning, ...(result.toolCalls.length ? { toolCalls: result.toolCalls } : {}), ...(keepRaw ? { raw: { format: def.chat!, provider: def.id, data: result.raw } } : {}), error: STOP_NOTE[result.stop] ?? (result.text || result.toolCalls.length ? undefined : 'The model sent an empty reply.') }
    update(msg)
    return { msg, result }
  } catch (e) {
    cancelAnimationFrame(frame)
    msg = { ...msg, error: isAbort(e) || req.signal.aborted ? 'Stopped.' : errorText(e) }
    update(msg)
    return { msg }
  }
}
