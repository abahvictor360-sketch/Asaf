import type { ChatMessage, ToolDef } from '../providers/types'

/** Roughly how many tokens a text takes. Errs on the high side. */
const cost = (s: string) => Math.ceil(s.length / 3)
const costOf = (m: ChatMessage): number =>
  8 + cost(m.text) + (m.toolCalls ?? []).reduce((n, c) => n + 20 + cost(JSON.stringify(c.args)), 0) + (m.toolResults ?? []).reduce((n, r) => n + 12 + cost(r.output), 0) + (m.attachments ?? []).reduce((n, a) => n + (a.type.startsWith('image/') ? 1100 : cost(a.data)), 0)
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max * 0.7)}\n… (shortened) …\n${s.slice(-max * 0.3)}` : s)

/** Fit a conversation in a small model's memory: old messages go first, then long results are shortened. */
export function trim(system: string, tools: ToolDef[], all: ChatMessage[], room: number): { messages: ChatMessage[]; left: number } {
  const fixed = cost(system) + cost(JSON.stringify(tools)) + 64
  const answer = Math.min(1500, Math.floor(room / 4))
  const space = room - fixed - answer
  const total = (l: ChatMessage[]) => l.reduce((n, m) => n + costOf(m), 0)
  let messages = all
  while (total(messages) > space) {
    // Start at a later question, so an answer is never left without what it answers.
    const next = messages.findIndex((m, i) => i > 0 && m.role === 'user' && !m.auto)
    if (next < 0) break
    messages = messages.slice(next)
  }
  for (const max of [4000, 1200, 400]) {
    if (total(messages) <= space) break
    messages = messages.map((m, i) => (i === messages.length - 1 && m.role === 'tool' && max === 400 ? m : { ...m, ...(m.toolResults ? { toolResults: m.toolResults.map((r) => ({ ...r, output: cut(r.output, max) })) } : {}), ...(m.toolCalls ? { toolCalls: m.toolCalls.map((c) => ({ ...c, args: Object.fromEntries(Object.entries(c.args).map(([k, v]) => [k, typeof v === 'string' ? cut(v, max) : v])) })) } : {}) }))
  }
  const used = total(messages)
  if (used > space + answer - 200) throw new Error(fixed > room - answer ? 'The instructions for this kind of work do not fit in this offline model’s memory on this device. Turn off some skills and extensions in Settings, or use a connected model.' : 'This is too long for an offline model on this device. Send less at once, or start a new chat.')
  return { messages, left: Math.max(200, room - fixed - used) }
}

/** The list of skills that `skillPrompt` adds. */
export const withoutSkills = (system: string) => system.replace(/(\n\n)?The user has installed these skills\.[^\n]*(\n- [^\n]*)*/, '').trim()
