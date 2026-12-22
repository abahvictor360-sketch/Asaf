import { expect, it } from 'vitest'
import type { ChatMessage } from '../providers/types'
import { trim, withoutSkills } from './trim'
const m = (id: string, role: ChatMessage['role'], text: string, more = {}): ChatMessage => ({ id, role, text, ...more })

it('drops old questions with their answers first', () => {
  const long = 'x'.repeat(6000)
  const all = [m('1', 'user', long), m('2', 'assistant', long), m('3', 'user', 'now?')]
  const r = trim('s', [], all, 4096)
  expect(r.messages.map((x) => x.id)).toEqual(['3'])
  expect(r.left).toBeGreaterThan(3000)
  expect(trim('s', [], all, 8192).messages).toHaveLength(3)
})
it('shortens long results, and says so when nothing fits', () => {
  const r = trim('s', [], [m('1', 'user', 'read it'), m('2', 'tool', '', { toolResults: [{ callId: 'a', name: 'r', output: 'y'.repeat(60_000) }] })], 4096)
  expect(r.messages[1].toolResults![0].output).toContain('(shortened)')
  expect(() => trim('s', [], [m('1', 'user', 'x'.repeat(60_000))], 4096)).toThrow(/too long/)
  expect(() => trim('x'.repeat(60_000), [], [m('1', 'user', 'hi')], 4096)).toThrow(/instructions/)
})
it('takes the skill list out of the instructions', () => {
  expect(withoutSkills('A\n\nThe user has installed these skills. When x.\n- a: b\n- c: d\n\nB')).toBe('A\n\nB')
})
