import { describe, expect, it } from 'vitest'
import { toAnthropic } from './chat/anthropic'
import { geminiChat, toGemini } from './chat/gemini'
import { openaiChat, toOpenAI } from './chat/openai'
import { responsesChat, toResponses } from './chat/responses'
import type { ChatMessage, ChatRequest, Ctx } from './types'

const stream = (events: unknown[]) => new Response(events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\r\n\r\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })

function setup(id: string, events: unknown[]) {
  const sent: { url: string; init: RequestInit; body: any }[] = []
  const fetch: Ctx['fetch'] = async (url, init = {}) => (sent.push({ url, init, body: JSON.parse(init.body as string) }), stream(events))
  const ctx: Ctx = { id, name: id, key: 'k', baseUrl: 'https://x.test', fetch, rawFetch: fetch }
  let text = ''
  const req: ChatRequest = { model: { id: 'm', name: 'm', provider: id }, system: 'sys', messages: [{ id: '1', role: 'user', text: 'hi' }], signal: new AbortController().signal, onText: (d) => (text += d), onReasoning: () => {}, onTool: () => {} }
  return { sent, ctx, req, text: () => text }
}

const history: ChatMessage[] = [
  { id: '1', role: 'user', text: 'build', attachments: [{ id: 'a', name: 'p.png', type: 'image/png', data: 'AAAA' }, { id: 'b', name: 'n.txt', type: 'text/plain', data: 'note' }] },
  { id: '2', role: 'assistant', text: 'ok', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'a' } }] },
  { id: '3', role: 'tool', text: '', toolResults: [{ callId: 'c1', name: 'read_file', output: 'body' }] },
]

describe('OpenAI-compatible chat', () => {
  it('joins text, reasoning and tool calls split across chunks', async () => {
    const t = setup('deepseek', [
      { choices: [{ delta: { reasoning_content: 'hmm' } }] },
      { choices: [{ delta: { content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'write_file', arguments: '{"path":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] }, finish_reason: 'tool_calls' }] },
      '[DONE]',
    ])
    const r = await openaiChat(t.req, t.ctx)
    expect(r).toMatchObject({ text: 'Hello', reasoning: 'hmm', stop: 'tools', toolCalls: [{ id: 'c', name: 'write_file', args: { path: 'a' } }] })
    expect(t.text()).toBe('Hello')
  })
  it('never runs tool calls from a reply that was cut off', async () => {
    const t = setup('x', [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'write_file', arguments: '{"pa' } }] }, finish_reason: 'length' }] }])
    expect(await openaiChat(t.req, t.ctx)).toMatchObject({ stop: 'length', toolCalls: [] })
  })
  it('reports errors sent inside the stream', async () => {
    const t = setup('x', [{ error: { message: 'overloaded' } }])
    await expect(openaiChat(t.req, t.ctx)).rejects.toThrow('overloaded')
  })
  it('sends DeepSeek its earlier reasoning, but not to other providers', () => {
    const m: ChatMessage[] = [{ ...history[1], raw: { format: 'openai', provider: 'deepseek', data: { reasoning: 'why', details: [] } } }]
    expect(toOpenAI('', m, 'deepseek')[0]).toHaveProperty('reasoning_content', 'why')
    expect(toOpenAI('', m, 'groq')[0]).not.toHaveProperty('reasoning_content')
  })
})

describe('OpenAI Responses', () => {
  it('uses the finished response for tool calls and replays it unchanged', async () => {
    const output = [{ type: 'reasoning', id: 'r', encrypted_content: 'z' }, { type: 'function_call', call_id: 'c', name: 'list_files', arguments: '{}' }]
    const t = setup('openai', [{ type: 'response.output_text.delta', delta: 'a' }, { type: 'response.completed', response: { status: 'completed', output } }])
    const r = await responsesChat(t.req, t.ctx)
    expect(r).toMatchObject({ stop: 'tools', toolCalls: [{ id: 'c', name: 'list_files' }] })
    expect(t.sent[0].body).toMatchObject({ store: false, instructions: 'sys' })
    expect(toResponses([{ id: '1', role: 'assistant', text: 'a', raw: { format: 'responses', provider: 'openai', data: output } }], 'openai')).toEqual(output)
  })
  it('fails if the stream ends early', async () => {
    const t = setup('openai', [{ type: 'response.output_text.delta', delta: 'a' }])
    await expect(responsesChat(t.req, t.ctx)).rejects.toThrow('closed before')
  })
})

describe('Gemini', () => {
  it('keeps thought signatures and hides thoughts from the answer', async () => {
    const t = setup('google', [{ candidates: [{ content: { parts: [{ text: 'plan', thought: true }, { text: 'Hi' }] } }] }, { candidates: [{ content: { parts: [{ functionCall: { name: 'list_files', args: {} }, thoughtSignature: 'S' }] }, finishReason: 'STOP' }] }])
    const r = await geminiChat(t.req, t.ctx)
    expect(r).toMatchObject({ text: 'Hi', reasoning: 'plan', stop: 'tools' })
    expect((r.raw as any[])[2].thoughtSignature).toBe('S')
    expect(t.sent[0].url).toContain(':streamGenerateContent?alt=sse')
  })
})

describe('switching provider mid-conversation', () => {
  it('converts tool history to each format', () => {
    expect(toAnthropic(history, 'anthropic')).toMatchObject([
      { role: 'user', content: [{ type: 'image' }, { type: 'text' }, { type: 'text', text: 'build' }] },
      { role: 'assistant', content: [{ type: 'text' }, { type: 'tool_use', id: 'c1' }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1' }] },
    ])
    expect(toResponses(history, 'openai').slice(1)).toMatchObject([{ role: 'assistant' }, { type: 'function_call', call_id: 'c1' }, { type: 'function_call_output', call_id: 'c1' }])
    expect(toGemini(history, 'google').slice(1)).toMatchObject([{ role: 'model' }, { role: 'user', parts: [{ functionResponse: { name: 'read_file' } }] }])
    expect(toOpenAI('', history, 'x').slice(1)).toMatchObject([{ role: 'assistant', tool_calls: [{ id: 'c1' }] }, { role: 'tool', tool_call_id: 'c1' }])
  })
})
