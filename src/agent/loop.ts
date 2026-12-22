import { hidden, notifyAway, whenVisible, working } from '../lib/background'
import { errorText, uid } from '../lib/util'
import type { Attachment, ChatMessage, ModelInfo, ToolCall, ToolDef, ToolResult } from '../providers/types'
import { sendable, streamTurn } from './turn'

export interface Outcome {
  output: string
  isError?: boolean
  /** Shown to the model straight after the tool result, since not every service accepts pictures inside one. */
  images?: Attachment[]
  changed?: string[]
}

export interface LoopHost {
  model: ModelInfo
  signal: AbortSignal
  system: string
  tools?: ToolDef[]
  /** undefined once the conversation is deleted. */
  messages(): ChatMessage[] | undefined
  set(fn: (m: ChatMessage[]) => ChatMessage[]): void
  activity(text: string): void
  /** What a tool is doing, in plain words. */
  doing(name: string, args?: Record<string, unknown>): string
  run(call: ToolCall): Promise<Outcome>
}

/** A question that must be answered before a tool goes on. */
export interface Ask {
  title: string
  /** Exactly what will happen. */
  command: string
  why?: string
  yes: string
  /** Label of the button that stops these questions. Left out when each one must be asked. */
  always?: string
  answer(a: 'yes' | 'always' | 'no'): void
}
/** Show a question through `set` and wait for the answer. Stopping the work counts as no. */
export const askFirst = (set: (a?: Ask) => void, q: Omit<Ask, 'answer'>, signal: AbortSignal) =>
  new Promise<'yes' | 'always' | 'no'>((ok) => {
    const answer = (a: 'yes' | 'always' | 'no') => {
      signal.removeEventListener('abort', no)
      set(undefined)
      ok(a)
    }
    const no = () => answer('no')
    if (signal.aborted) return ok('no')
    signal.addEventListener('abort', no)
    set({ ...q, answer })
    notifyAway('Asaf has a question', q.title)
  })

/** Pauses here so a stuck model cannot spend without limit. The person can press Continue. */
const MAX_STEPS = 60

export async function runLoop(h: LoopHost): Promise<void> {
  const done = working()
  try {
    await steps(h)
  } finally {
    done()
  }
}

async function steps(h: LoopHost): Promise<void> {
  let retries = 0
  for (let step = 0; step < MAX_STEPS; step++) {
    const before = h.messages()
    if (!before) return
    h.activity('Thinking')
    const msg: ChatMessage = { id: uid(), role: 'assistant', text: '', reasoning: '', provider: h.model.provider, model: h.model.id }
    const messages = closeOpenCalls(before).filter(sendable)
    h.set((m) => [...m, msg])
    const update = (next: ChatMessage) => h.set((m) => m.map((x) => (x.id === msg.id ? next : x)))
    let away = hidden()
    const left = () => (away ||= hidden())
    globalThis.document?.addEventListener('visibilitychange', left)
    const { msg: done, result, dropped } = await streamTurn(
      { model: h.model, system: h.system, messages, tools: h.tools, signal: h.signal, onStatus: h.activity, onTool: (name, chars) => h.activity(chars > 400 ? `${h.doing(name)}… ${Math.round(chars / 100) / 10}k characters` : h.doing(name)) },
      msg,
      update,
    )
    globalThis.document?.removeEventListener('visibilitychange', left)
    if (dropped && away && retries++ < 5 && h.messages()) {
      // The phone or browser paused the app in the middle. Carry on once it is open again.
      h.set((m) => m.filter((x) => x.id !== msg.id))
      await whenVisible(h.signal).catch(() => {})
      if (h.signal.aborted) return
      step--
      continue
    }
    if (!result?.toolCalls.length) return

    const results: ToolResult[] = []
    const changed: string[] = []
    const images: Attachment[] = []
    for (const call of result.toolCalls) {
      if (!h.messages()) return
      if (h.signal.aborted) {
        results.push({ callId: call.id, name: call.name, output: 'The user stopped the work before this ran.', isError: true })
        continue
      }
      h.activity(h.doing(call.name, call.args))
      let r: Outcome
      try {
        checkArgs(call, h.tools)
        r = await h.run(call)
      } catch (e) {
        r = { output: errorText(e), isError: true }
      }
      for (const c of r.changed ?? []) if (!changed.includes(c)) changed.push(c)
      images.push(...(r.images ?? []))
      results.push({ callId: call.id, name: call.name, output: r.output, ...(r.isError ? { isError: true } : {}) })
    }
    update({ ...done, changed })
    h.set((m) => [...m, { id: uid(), role: 'tool', text: '', toolResults: results }, ...(images.length ? [{ id: uid(), role: 'user' as const, auto: true, text: `The pictures you asked for: ${images.map((i) => i.name).join(', ')}`, attachments: images }] : [])])
    if (h.signal.aborted) return
  }
  h.set((m) => [...m, { id: uid(), role: 'assistant', text: '', error: `Paused after ${MAX_STEPS} steps to protect your API credit. Press Continue to keep going.` }])
}

function checkArgs(call: ToolCall, tools: ToolDef[] = []) {
  if ('__invalid' in call.args) throw new Error('The tool input was not valid JSON. Send the call again.')
  const tool = tools.find((t) => t.name === call.name)
  if (!tool) throw new Error(`There is no tool called ${call.name}.`)
  for (const [k, p] of Object.entries(tool.parameters.properties)) {
    const v = call.args[k]
    // Some models send null, or nothing at all, for inputs they leave out.
    if (v == null) {
      if (tool.parameters.required.includes(k)) throw new Error(`"${k}" is missing.`)
      delete call.args[k]
    } else if (p.type === 'string' && typeof v !== 'string') throw new Error(`"${k}" must be text.`)
    else if (p.type === 'number' && typeof v !== 'number') {
      if (typeof v !== 'string' || !Number.isFinite(+v)) throw new Error(`"${k}" must be a number.`)
      call.args[k] = +v
    }
  }
}

/** Every tool call must have an answer. Closing the app mid-run can leave one without. */
export function closeOpenCalls(messages: ChatMessage[]): ChatMessage[] {
  return messages.flatMap((m, i) => {
    if (!m.toolCalls?.length || messages[i + 1]?.role === 'tool') return [m]
    return [m, { id: `${m.id}-closed`, role: 'tool' as const, text: '', toolResults: m.toolCalls.map((c) => ({ callId: c.id, name: c.name, output: 'Interrupted before this ran.', isError: true })) }]
  })
}

/** Declare a tool. Inputs named with a trailing "?" are optional. */
export function defineTool(name: string, description: string, props: Record<string, string | { type: string; description: string; [k: string]: unknown }> = {}): ToolDef {
  const entries = Object.entries(props).map(([k, v]) => [k.replace('?', ''), typeof v === 'string' ? { type: 'string', description: v } : v] as const)
  return { name, description, parameters: { type: 'object', properties: Object.fromEntries(entries), required: Object.keys(props).filter((k) => !k.endsWith('?')), additionalProperties: false } }
}
export const num = (description: string) => ({ type: 'number', description })
