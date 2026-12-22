import { expect, it, vi } from 'vitest'
vi.mock('../agent/loop', () => ({ defineTool: () => ({}) }))
import { optionsFor } from './media'
const f = (key: string, values: string[], d?: string) => ({ key, label: key, type: 'select' as const, options: values.map((value) => ({ value, label: value })), default: d ?? values[0] })
it('picks the size closest to the wanted shape', () => {
  const fields = [f('size', ['auto', '1024x1024', '1536x1024', '1024x1536']), f('quality', ['auto', 'high'])]
  expect(optionsFor(fields, 'wide')).toEqual({ size: '1536x1024', quality: 'auto' })
  expect(optionsFor(fields, 'tall').size).toBe('1024x1536')
  expect(optionsFor([f('aspect', ['16:9', '21:9', '1:1'])], 'wide').aspect).toBe('16:9')
  expect(optionsFor(fields, 'square', true).size).toBe('auto')
})
