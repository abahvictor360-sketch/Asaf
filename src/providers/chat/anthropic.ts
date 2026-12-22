import Anthropic from '@anthropic-ai/sdk'
import type { BetaContentBlockParam, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages'
import { describeHttpError, HttpError } from '../../lib/transport'
import type { ChatMessage, ChatRequest, ChatResult, Ctx, ModelInfo } from '../types'

export function anthropicClient(ctx: Ctx) {
  return new Anthropic({
    apiKey: ctx.key,
    baseURL: ctx.baseUrl,
    // The key belongs to the person using this device, and never leaves it except to call Anthropic.
    dangerouslyAllowBrowser: true,
    fetch: (url, init) => ctx.rawFetch(String(url instanceof Request ? url.url : url), init as RequestInit),
  })
}

/** Turn the SDK's errors into the same wording as every other provider. */
async function readable<T>(ctx: Ctx, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof Anthropic.APIUserAbortError) throw e
    if (e instanceof Anthropic.APIConnectionError && e.cause instanceof Error) throw e.cause
    if (e instanceof Anthropic.APIError && e.error) throw new HttpError(describeHttpError(ctx.name, e.status ?? 500, JSON.stringify(e.error)), e.status ?? 500)
    throw e
  }
}

export const anthropicModels = (ctx: Ctx) => readable(ctx, () => listModels(ctx))
export const anthropicChat = (req: ChatRequest, ctx: Ctx) => readable(ctx, () => chat(req, ctx))

async function listModels(ctx: Ctx): Promise<ModelInfo[]> {
  const out: ModelInfo[] = []
  for await (const m of anthropicClient(ctx).models.list({ limit: 100 })) {
    out.push({ id: m.id, name: m.display_name, provider: ctx.id, created: Date.parse(m.created_at) / 1000, maxOutput: m.max_tokens ?? undefined })
  }
  return out
}

const ADAPTIVE = /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-(opus|sonnet)-4-[678]/
// Models whose safety checks can decline a request; Anthropic then retries it on another Claude model.
const FALLBACK = /^claude-fable-5-[12]|^claude-opus-5|^claude-sonnet-5-[56]/

async function chat(req: ChatRequest, ctx: Ctx): Promise<ChatResult> {
  const id = req.model.id
  const stream = anthropicClient(ctx).beta.messages.stream(
    {
      model: id,
      max_tokens: Math.min(req.model.maxOutput ?? 64_000, 64_000),
      ...(req.system ? { system: req.system } : {}),
      messages: toAnthropic(req.messages, ctx.id),
      cache_control: { type: 'ephemeral' },
      ...(ADAPTIVE.test(id) ? { thinking: { type: 'adaptive' as const, display: 'summarized' as const } } : {}),
      ...(FALLBACK.test(id) ? { fallbacks: 'default' as const, betas: ['server-side-fallback-2026-07-01'] } : {}),
      ...(req.tools ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters, eager_input_streaming: true })) } : {}),
    },
    { signal: req.signal },
  )
  let tool = ''
  let chars = 0
  for await (const ev of stream) {
    if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use') {
      tool = ev.content_block.name
      chars = 0
      req.onTool(tool, 0)
    } else if (ev.type === 'content_block_delta') {
      if (ev.delta.type === 'text_delta') req.onText(ev.delta.text)
      else if (ev.delta.type === 'thinking_delta') req.onReasoning(ev.delta.thinking)
      else if (ev.delta.type === 'input_json_delta') req.onTool(tool, (chars += ev.delta.partial_json.length))
    }
  }
  const msg = await stream.finalMessage()
  const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  const reasoning = msg.content.map((b) => (b.type === 'thinking' ? b.thinking : '')).join('\n')
  return {
    text,
    reasoning,
    // Only a tool_use stop guarantees the calls are complete.
    toolCalls: msg.stop_reason === 'tool_use' ? msg.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, args: (b.input ?? {}) as Record<string, unknown> }] : [])) : [],
    raw: msg.content,
    stop: msg.stop_reason === 'tool_use' ? 'tools' : msg.stop_reason === 'max_tokens' ? 'length' : msg.stop_reason === 'refusal' ? 'refusal' : 'done',
  }
}

export function toAnthropic(messages: ChatMessage[], provider: string): BetaMessageParam[] {
  const out: BetaMessageParam[] = []
  for (const m of messages) {
    if (m.role === 'user') {
      const content: BetaContentBlockParam[] = []
      for (const a of m.attachments ?? []) {
        if (a.type.startsWith('image/')) content.push({ type: 'image', source: { type: 'base64', media_type: a.type as 'image/png', data: a.data } })
        else if (a.type === 'application/pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data } })
        else content.push({ type: 'text', text: fileText(a) })
      }
      if (m.text) content.push({ type: 'text', text: m.text })
      out.push({ role: 'user', content })
    } else if (m.role === 'tool') {
      out.push({ role: 'user', content: (m.toolResults ?? []).map((r) => ({ type: 'tool_result', tool_use_id: r.callId, content: r.output, ...(r.isError ? { is_error: true } : {}) })) })
    } else if (m.raw?.format === 'anthropic' && m.raw.provider === provider) {
      out.push({ role: 'assistant', content: m.raw.data as BetaContentBlockParam[] })
    } else {
      const content: BetaContentBlockParam[] = []
      if (m.text) content.push({ type: 'text', text: m.text })
      for (const c of m.toolCalls ?? []) content.push({ type: 'tool_use', id: c.id.replace(/[^a-zA-Z0-9_-]/g, '_'), name: c.name, input: c.args })
      if (content.length) out.push({ role: 'assistant', content })
    }
  }
  return out
}

export const fileText = (a: { name: string; data: string }) => `<file name="${a.name}">\n${a.data}\n</file>`
