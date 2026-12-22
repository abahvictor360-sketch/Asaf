import { sse } from '../../lib/sse'
import type { ChatMessage, ChatRequest, ChatResult, Ctx, ToolCall } from '../types'
import { fileText } from './anthropic'

export async function geminiChat(req: ChatRequest, ctx: Ctx): Promise<ChatResult> {
  const res = await ctx.fetch(`${ctx.baseUrl}/models/${req.model.id}:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ctx.key },
    signal: req.signal,
    body: JSON.stringify({
      ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
      contents: toGemini(req.messages, ctx.id),
      ...(/gemini-(2\.5|[3-9]|flash|pro)/.test(req.model.id) ? { generationConfig: { thinkingConfig: { includeThoughts: true } } } : {}),
      ...(req.tools ? { tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] } : {}),
    }),
  })
  let text = ''
  let reasoning = ''
  let finish = ''
  const raw: any[] = []
  const toolCalls: ToolCall[] = []
  for await (const data of sse(res)) {
    const ev = JSON.parse(data)
    if (ev.error) throw new Error(ev.error.message)
    if (ev.promptFeedback?.blockReason) finish = 'SAFETY'
    const cand = ev.candidates?.[0]
    for (const p of cand?.content?.parts ?? []) {
      raw.push(p) // thought signatures must go back exactly as they came
      if (p.functionCall) {
        toolCalls.push({ id: p.functionCall.id ?? crypto.randomUUID(), name: p.functionCall.name, args: p.functionCall.args ?? {} })
        req.onTool(p.functionCall.name, JSON.stringify(p.functionCall.args ?? {}).length)
      } else if (p.text && p.thought) {
        reasoning += p.text
        req.onReasoning(p.text)
      } else if (p.text) {
        text += p.text
        req.onText(p.text)
      }
    }
    if (cand?.finishReason) finish = cand.finishReason
  }
  if (!finish) throw new Error('The connection to Google closed before the reply finished.')
  if (finish === 'MALFORMED_FUNCTION_CALL') throw new Error('Gemini wrote an unreadable file change. Try again.')
  const refused = /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/.test(finish)
  return { text, reasoning, toolCalls: refused || finish === 'MAX_TOKENS' ? [] : toolCalls, raw, stop: refused ? 'refusal' : finish === 'MAX_TOKENS' ? 'length' : toolCalls.length ? 'tools' : 'done' }
}

export function toGemini(messages: ChatMessage[], provider: string): unknown[] {
  const out: unknown[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      const parts: unknown[] = (m.attachments ?? []).map((a) => (a.type.startsWith('text/') ? { text: fileText(a) } : { inlineData: { mimeType: a.type, data: a.data } }))
      if (m.text) parts.push({ text: m.text })
      out.push({ role: 'user', parts })
    } else if (m.role === 'tool') {
      out.push({ role: 'user', parts: (m.toolResults ?? []).map((r) => ({ functionResponse: { name: r.name, response: r.isError ? { error: r.output } : { result: r.output } } })) })
    } else if (m.raw?.format === 'gemini' && m.raw.provider === provider) {
      if ((m.raw.data as unknown[]).length) out.push({ role: 'model', parts: m.raw.data })
    } else {
      const parts: unknown[] = m.text ? [{ text: m.text }] : []
      for (const c of m.toolCalls ?? []) parts.push({ functionCall: { name: c.name, args: c.args }, thoughtSignature: 'skip_thought_signature_validator' })
      if (parts.length) out.push({ role: 'model', parts })
    }
  }
  return out
}
