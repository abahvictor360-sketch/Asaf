import { expect, test } from 'vitest'
import type { RemoteTool } from './extensions'
import { toolNames } from './names'

const tool = (name: string): RemoteTool => ({ name, description: '', schema: {}, reads: false })

test('tool names fit every model and stay unique', () => {
  const long = 'a'.repeat(80)
  const names = toolNames([
    { id: '1', name: 'My great extension, with a long name', tools: [tool('get.page'), tool(`${long}1`), tool(`${long}2`)] },
    { id: '2', name: 'My great extension, with a long name', tools: [tool('get page')] },
  ])
  expect(names.size).toBe(4)
  for (const n of names.keys()) expect(n).toMatch(/^x_[\w-]{1,62}$/)
  expect([...names.values()].at(-1)).toEqual({ ext: '2', tool: 'get page' })
})
