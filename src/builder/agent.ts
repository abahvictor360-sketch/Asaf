import { uid } from '../lib/util'
import type { ChatMessage, ModelInfo, ToolResult } from '../providers/types'
import { sendable, streamTurn } from '../store/chats'
import type { Files, Project } from '../store/projects'
import { runTool, TOOLS } from './tools'

interface Host {
  model: ModelInfo
  signal: AbortSignal
  get(): Project | undefined
  setMessages(fn: (m: ChatMessage[]) => ChatMessage[]): void
  setFiles(f: Files): void
  setActivity(text: string): void
}

/** Pauses here so a stuck model cannot spend without limit. The person can press Continue. */
const MAX_STEPS = 50

const DOING: Record<string, string> = { write_file: 'Writing', edit_file: 'Editing', read_file: 'Reading', delete_file: 'Deleting', list_files: 'Looking through files', check_preview: 'Testing the app' }

export async function runAgent(h: Host): Promise<void> {
  for (let step = 0; step < MAX_STEPS; step++) {
    const project = h.get()
    if (!project) return
    h.setActivity('Thinking')
    const msg: ChatMessage = { id: uid(), role: 'assistant', text: '', reasoning: '', provider: h.model.provider, model: h.model.id }
    const messages = closeOpenCalls(project.messages).filter(sendable)
    h.setMessages((m) => [...m, msg])
    const update = (next: ChatMessage) => h.setMessages((m) => m.map((x) => (x.id === msg.id ? next : x)))
    const { msg: done, result } = await streamTurn(
      { model: h.model, system: project.system, messages, tools: TOOLS, signal: h.signal, onTool: (name, chars) => h.setActivity(chars > 400 ? `${DOING[name] ?? 'Working'}… ${Math.round(chars / 100) / 10}k characters` : (DOING[name] ?? 'Working')) },
      msg,
      update,
    )
    if (!result || !result.toolCalls.length) return

    const results: ToolResult[] = []
    const changed: string[] = []
    for (const call of result.toolCalls) {
      const current = h.get()
      if (!current) return
      if (h.signal.aborted) {
        results.push({ callId: call.id, name: call.name, output: 'The user stopped the work before this ran.', isError: true })
        continue
      }
      h.setActivity(`${DOING[call.name] ?? 'Working'}${typeof call.args.path === 'string' ? ` ${call.args.path}` : ''}`)
      const r = await runTool(call, current.files)
      if (r.files) h.setFiles(r.files)
      if (r.path && !changed.includes(r.path)) changed.push(r.path)
      results.push(r.result)
    }
    update({ ...done, changed })
    h.setMessages((m) => [...m, { id: uid(), role: 'tool', text: '', toolResults: results }])
    if (h.signal.aborted) return
  }
  h.setMessages((m) => [...m, { id: uid(), role: 'assistant', text: '', error: `Paused after ${MAX_STEPS} steps to protect your API credit. Press Continue to keep going.` }])
}

/** Every tool call must have an answer. Closing the app mid-run can leave one without. */
export function closeOpenCalls(messages: ChatMessage[]): ChatMessage[] {
  return messages.flatMap((m, i) => {
    if (!m.toolCalls?.length || messages[i + 1]?.role === 'tool') return [m]
    return [m, { id: `${m.id}-closed`, role: 'tool' as const, text: '', toolResults: m.toolCalls.map((c) => ({ callId: c.id, name: c.name, output: 'Interrupted before this ran.', isError: true })) }]
  })
}
