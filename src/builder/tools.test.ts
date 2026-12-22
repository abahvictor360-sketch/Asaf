import { expect, it, vi } from 'vitest'
import { closeOpenCalls } from '../agent/loop'
import { diffFiles } from '../workspace/files'
import type { Files } from '../store/projects'
import { hasPage, resolve } from './bundle'
import { cleanPath, runTool, type Project } from './tools'

vi.mock('../store/db', () => ({ db: Promise.resolve({}) }))

const call = (name: string, args: Record<string, unknown>) => ({ id: '1', name, args })
function project(files: Files): Project & { now: Files } {
  const p = {
    now: files,
    files: () => p.now,
    skipped: () => ({ 'big.zip': 9e6 }),
    partial: () => false,
    async apply(c: Record<string, string | null>) {
      p.now = Object.fromEntries(Object.entries({ ...p.now, ...c }).filter((e): e is [string, string] => e[1] !== null))
    },
    exec: async () => ({ output: '' }),
    ask: () => {},
    signal: new AbortController().signal, env: () => ({}), studio: {} as Project['studio'],
    skillNote: '',
  }
  return p
}

it('edits only when the text is unique', async () => {
  const p = project({ 'a.js': 'x x y' })
  await expect(runTool(call('edit_file', { path: 'a.js', old_text: 'x', new_text: 'z' }), p)).rejects.toThrow('2 times')
  await runTool(call('edit_file', { path: 'a.js', old_text: 'y', new_text: '$&' }), p)
  expect(p.now['a.js']).toBe('x x $&')
})
it('keeps Windows line endings', async () => {
  const p = project({ 'a.txt': 'one\r\ntwo\r\n' })
  await runTool(call('edit_file', { path: 'a.txt', old_text: 'one\ntwo', new_text: 'one\n2' }), p)
  expect(p.now['a.txt']).toBe('one\r\n2\r\n')
})
it('moves and deletes whole folders', async () => {
  const p = project({ 'src/a.js': '1', 'src/b/c.js': '2', 'z.js': '3' })
  await runTool(call('move_file', { from: 'src', to: 'app' }), p)
  expect(Object.keys(p.now).sort()).toEqual(['app/a.js', 'app/b/c.js', 'z.js'])
  await runTool(call('delete_file', { path: 'app' }), p)
  expect(Object.keys(p.now)).toEqual(['z.js'])
})
it('keeps secrets, git internals and unread files away from the model', async () => {
  const p = project({ '.env': 'KEY=1', '.env.example': 'KEY=', 'config/server.pem': 'x' })
  for (const path of ['.env', 'config/server.pem', 'big.zip', '../x']) await expect(runTool(call('read_file', { path }), p), path).rejects.toThrow()
  expect((await runTool(call('read_file', { path: '.env.example' }), p)).output).toBe('KEY=')
  expect((await runTool(call('search_files', { text: 'KEY' }), p)).output).not.toContain('.env:')
  await expect(runTool(call('write_file', { path: '.git/config', content: '' }), p)).rejects.toThrow('Git')
  await expect(runTool(call('write_file', { path: 'big.zip', content: '' }), p)).rejects.toThrow('left alone')
})
it('tidies paths', () => expect(cleanPath('/src\\./App.jsx')).toBe('src/App.jsx'))
it('finds modules the way bundlers do', () => {
  const f = { 'src/App.tsx': '', 'src/lib/index.ts': '', 'public/logo.svg': '' }
  expect(resolve(f, './App', 'src/main.tsx')).toBe('src/App.tsx')
  expect(resolve(f, '@/lib', 'src/main.tsx')).toBe('src/lib/index.ts')
  expect(resolve(f, '/logo.svg', 'index.html')).toBe('public/logo.svg')
  expect(resolve(f, 'https://x/y.js', 'index.html')).toBe(null)
  expect(hasPage({ 'main.py': '' })).toBeUndefined()
})
it('answers tool calls left open when the app closed', () => {
  const m = [{ id: 'a', role: 'assistant' as const, text: '', toolCalls: [call('x', {})] }]
  expect(closeOpenCalls(m)[1]).toMatchObject({ role: 'tool', toolResults: [{ callId: '1', isError: true }] })
})
it('works out what changed', () => expect(diffFiles({ a: '1', b: '2' }, { b: '3', c: '4' })).toEqual({ a: null, b: '3', c: '4' }))
