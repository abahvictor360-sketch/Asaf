import { sse } from '../../lib/sse'
import type { ChatMessage, ChatRequest, ChatResult, Ctx, ToolCall } from '../types'
import { fileText } from './anthropic'
import { parseArgs } from './openai'

const REASONS = (id: string) => /^(o\d|gpt-[5-9])/.test(id) && !id.includes('chat')

/** OpenAI's Responses API. Conversations are not stored on OpenAI's side (store: false). */
export async function responsesChat(req: ChatRequest, ctx: Ctx): Promise<ChatResult> {
  const res = await ctx.fetch(`${ctx.baseUrl}/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.key}` },
    signal: req.signal,
    body: JSON.stringify({
      model: req.model.id,
      ...(req.system ? { instructions: req.system } : {}),
      input: toResponses(req.messages, ctx.id),
      stream: true,
      store: false,
      ...(REASONS(req.model.id) ? { include: ['reasoning.encrypted_content'] } : {}),
      ...(req.tools ? { tools: req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false })) } : {}),
    }),
  })
  let text = ''
  let reasoning = ''
  let tool = ''
  let chars = 0
  let final: any
  for await (const data of sse(res)) {
    if (data === '[DONE]') break
    const ev = JSON.parse(data)
    switch (ev.type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        text += ev.delta
        req.onText(ev.delta)
        break
      case 'response.reasoning_summary_text.delta':
        reasoning += ev.delta
        req.onReasoning(ev.delta)
        break
      case 'response.output_item.added':
        if (ev.item?.type === 'function_call') req.onTool((tool = ev.item.name), (chars = 0))
        break
      case 'response.function_call_arguments.delta':
        req.onTool(tool, (chars += ev.delta.length))
        break
      case 'response.completed':
      case 'response.incomplete':
        final = ev.response
        break
      case 'response.failed':
        throw new Error(ev.response?.error?.message ?? 'OpenAI could not finish this reply.')
      case 'error':
        throw new Error(ev.message ?? ev.error?.message ?? 'OpenAI could not finish this reply.')
    }
  }
  if (!final) throw new Error('The connection to OpenAI closed before the reply finished.')
  const output: any[] = final.output ?? []
  const complete = final.status === 'completed'
  const toolCalls: ToolCall[] = complete ? output.filter((o) => o.type === 'function_call').map((o) => ({ id: o.call_id, name: o.name, args: parseArgs(o.arguments) })) : []
  const refused = output.some((o) => o.type === 'message' && o.content?.some((c: any) => c.type === 'refusal'))
  return { text, reasoning, toolCalls, raw: complete ? output : null, stop: !complete ? (final.incomplete_details?.reason === 'content_filter' ? 'refusal' : 'length') : toolCalls.length ? 'tools' : refused ? 'refusal' : 'done' }
}

export function toResponses(messages: ChatMessage[], provider: string): unknown[] {
  const out: unknown[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      const content: unknown[] = (m.attachments ?? []).map((a) =>
        a.type.startsWith('image/')
          ? { type: 'input_image', image_url: `data:${a.type};base64,${a.data}` }
          : a.type === 'application/pdf'
            ? { type: 'input_file', filename: a.name, file_data: `data:application/pdf;base64,${a.data}` }
            : { type: 'input_text', text: fileText(a) },
      )
      if (m.text) content.push({ type: 'input_text', text: m.text })
      out.push({ role: 'user', content })
    } else if (m.role === 'tool') {
      for (const r of m.toolResults ?? []) out.push({ type: 'function_call_output', call_id: r.callId, output: r.output })
    } else if (m.raw?.format === 'responses' && m.raw.provider === provider && Array.isArray(m.raw.data)) {
      out.push(...m.raw.data)
    } else {
      if (m.text) out.push({ role: 'assistant', content: [{ type: 'output_text', text: m.text }] })
      for (const c of m.toolCalls ?? []) out.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) })
    }
  }
  return out
}
