import { sse } from '../../lib/sse'
import type { ChatMessage, ChatRequest, ChatResult, Ctx } from '../types'
import { fileText } from './anthropic'

/** Broken JSON becomes a marker the tool runner reports back to the model. */
export function parseArgs(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : { __invalid: json }
  } catch {
    return { __invalid: json }
  }
}

/** The chat/completions format shared by OpenRouter, DeepSeek, xAI, Mistral, Groq and most others. */
export async function openaiChat(req: ChatRequest, ctx: Ctx): Promise<ChatResult> {
  const res = await ctx.fetch(`${ctx.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ctx.key ? { Authorization: `Bearer ${ctx.key}` } : {}) },
    signal: req.signal,
    body: JSON.stringify({
      model: req.model.id,
      messages: toOpenAI(req.system, req.messages, ctx.id),
      stream: true,
      ...(req.tools ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    }),
  })
  const events = async function* () {
    for await (const data of sse(res)) {
      if (data === '[DONE]') break
      yield JSON.parse(data)
    }
  }
  return readStream(events(), req, ctx.name)
}

/** Put a reply together from its pieces. */
export async function readStream(events: AsyncIterable<any>, req: Pick<ChatRequest, 'onText' | 'onReasoning' | 'onTool'>, name: string): Promise<ChatResult> {
  let text = ''
  let reasoning = ''
  let finish = ''
  let citations: string[] = []
  const details: any[] = []
  const calls: { id: string; name: string; args: string }[] = []
  for await (const ev of events) {
    if (ev.error) throw new Error(ev.error.message ?? JSON.stringify(ev.error))
    if (Array.isArray(ev.citations)) citations = ev.citations
    const choice = ev.choices?.[0]
    if (!choice) continue
    const d = choice.delta ?? {}
    // Mistral sends reasoning as typed chunks inside content.
    const parts = Array.isArray(d.content) ? d.content : d.content ? [{ type: 'text', text: d.content }] : []
    for (const p of parts) {
      if (p.type === 'thinking') {
        const t = (p.thinking ?? []).map((x: any) => x.text ?? '').join('')
        reasoning += t
        req.onReasoning(t)
      } else if (p.text) {
        text += p.text
        req.onText(p.text)
      }
    }
    const r = d.reasoning_content ?? d.reasoning
    if (typeof r === 'string' && r) {
      reasoning += r
      req.onReasoning(r)
    }
    if (Array.isArray(d.reasoning_details)) mergeDetails(details, d.reasoning_details)
    for (const c of d.tool_calls ?? []) {
      // Some servers omit the index and send each call whole.
      const i = c.index ?? (c.id ? calls.length : Math.max(calls.length - 1, 0))
      const slot = (calls[i] ??= { id: '', name: '', args: '' })
      if (c.id) slot.id = c.id
      if (c.function?.name && !slot.name) slot.name = c.function.name
      const a = c.function?.arguments
      if (a) slot.args += typeof a === 'string' ? a : JSON.stringify(a)
      req.onTool(slot.name, slot.args.length)
    }
    if (choice.finish_reason) finish = choice.finish_reason
  }
  if (!finish && !text && !calls.length) throw new Error(`The connection to ${name} closed before the reply finished.`)
  if (citations.length) {
    const s = `\n\n**Sources**\n${citations.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
    text += s
    req.onText(s)
  }
  const cut = finish === 'length'
  const toolCalls = cut ? [] : calls.filter((c) => c?.name).map((c) => ({ id: c.id || crypto.randomUUID(), name: c.name, args: parseArgs(c.args) }))
  return {
    text,
    reasoning,
    toolCalls,
    raw: { reasoning, details },
    stop: toolCalls.length ? 'tools' : cut ? 'length' : finish === 'content_filter' ? 'refusal' : 'done',
  }
}

/** OpenRouter streams reasoning blocks in fragments that must be sent back whole. */
function mergeDetails(all: any[], next: any[]) {
  for (const n of next) {
    const prev = all.find((p) => p.type === n.type && p.index === n.index)
    if (!prev || n.index == null) {
      all.push({ ...n })
      continue
    }
    for (const k of ['text', 'summary', 'data'] as const) if (typeof n[k] === 'string') prev[k] = (prev[k] ?? '') + n[k]
    if (n.signature) prev.signature = n.signature
    if (n.id) prev.id = n.id
  }
}

export function toOpenAI(system: string, messages: ChatMessage[], provider: string): unknown[] {
  const out: unknown[] = system ? [{ role: 'system', content: system }] : []
  for (const m of messages) {
    if (m.role === 'user') {
      if (!m.attachments?.length) {
        out.push({ role: 'user', content: m.text })
        continue
      }
      const files = m.attachments
      if (files.some((a) => a.type === 'application/pdf') && provider !== 'openrouter') throw new Error('This provider does not read PDF files here. Try OpenAI, Anthropic, Google or OpenRouter.')
      const content: unknown[] = files.map((a) =>
        a.type.startsWith('image/')
          ? { type: 'image_url', image_url: { url: `data:${a.type};base64,${a.data}` } }
          : a.type === 'application/pdf'
            ? { type: 'file', file: { filename: a.name, file_data: `data:application/pdf;base64,${a.data}` } }
            : { type: 'text', text: fileText(a) },
      )
      if (m.text) content.push({ type: 'text', text: m.text })
      out.push({ role: 'user', content })
    } else if (m.role === 'tool') {
      for (const r of m.toolResults ?? []) out.push({ role: 'tool', tool_call_id: r.callId, content: r.output })
    } else {
      if (!m.text && !m.toolCalls?.length) continue
      const own = m.raw?.format === 'openai' && m.raw.provider === provider ? (m.raw.data as { reasoning: string; details: any[] }) : null
      out.push({
        role: 'assistant',
        content: m.text || (m.toolCalls?.length ? null : ''),
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
        // DeepSeek and Kimi reject tool turns that drop their earlier reasoning.
        ...(own && (provider === 'deepseek' || provider === 'moonshot') ? { reasoning_content: own.reasoning } : {}),
        ...(own?.details?.length && provider === 'openrouter' ? { reasoning_details: own.details } : {}),
      })
    }
  }
  return out
}
