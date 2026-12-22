import { expect, it, vi } from 'vitest'
vi.mock('./runner', () => ({ checkPreview: async () => 'No errors.' }))
vi.mock('../store/chats', () => ({}))
import { closeOpenCalls } from './agent'
import { resolve } from './bundle'
import { cleanPath, runTool } from './tools'

const call = (name: string, args: Record<string, unknown>) => ({ id: '1', name, args })

it('edits only an exact, unique match', async () => {
  const files = { 'a.js': 'let x = 1; let y = 1' }
  expect((await runTool(call('edit_file', { path: 'a.js', old_text: '1', new_text: '2' }), files)).result.isError).toBe(true)
  expect((await runTool(call('edit_file', { path: './a.js', old_text: 'x = 1', new_text: 'x = $&' }), files)).files).toEqual({ 'a.js': 'let x = $&; let y = 1' })
})
it('rejects bad input without touching files', async () => {
  for (const c of [call('write_file', { path: 'a' }), call('write_file', { __invalid: '{' }), call('write_file', { path: '../x', content: '' }), call('nope', {})]) {
    const r = await runTool(c, {})
    expect(r.result.isError).toBe(true)
    expect(r.files).toBeUndefined()
  }
})
it('tidies paths', () => expect(cleanPath('/src\\./App.jsx')).toBe('src/App.jsx'))
it('finds modules the way bundlers do', () => {
  const f = { 'src/App.tsx': '', 'src/lib/index.ts': '', 'public/logo.svg': '' }
  expect(resolve(f, './App', 'src/main.tsx')).toBe('src/App.tsx')
  expect(resolve(f, '@/lib', 'src/main.tsx')).toBe('src/lib/index.ts')
  expect(resolve(f, '/logo.svg', 'index.html')).toBe('public/logo.svg')
  expect(resolve(f, 'https://x/y.js', 'index.html')).toBe(null)
})
it('answers tool calls left open when the app closed', () => {
  const m = [{ id: 'a', role: 'assistant' as const, text: '', toolCalls: [call('x', {})] }]
  expect(closeOpenCalls(m)[1]).toMatchObject({ role: 'tool', toolResults: [{ callId: '1', isError: true }] })
})
