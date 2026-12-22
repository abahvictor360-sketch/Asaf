import { expect, it } from 'vitest'
import { readLink, sortFiles } from './links'

it('reads the links people copy', () => {
  const file = { repo: 'a/b-GGUF', file: { url: 'https://huggingface.co/a/b-GGUF/resolve/main/b-Q4_K_M.gguf', file: 'b-Q4_K_M.gguf' } }
  expect(readLink('https://huggingface.co/a/b-GGUF/blob/main/b-Q4_K_M.gguf')).toEqual(file)
  expect(readLink(' https://huggingface.co/a/b-GGUF/resolve/main/b-Q4_K_M.gguf?download=true ')).toEqual(file)
  expect(readLink('https://huggingface.co/a/b-GGUF?show_file_info=b-Q4_K_M.gguf')).toEqual(file)
  for (const l of ['https://huggingface.co/a/b-GGUF', 'https://huggingface.co/a/b-GGUF/tree/main', 'hf.co/a/b-GGUF', 'a/b-GGUF']) expect(readLink(l)).toEqual({ repo: 'a/b-GGUF' })
  expect(readLink('ollama run hf.co/a/b-GGUF:Q8_0')).toEqual({ repo: 'a/b-GGUF', quant: 'Q8_0' })
  expect(readLink('https://example.com/x/my%20model.gguf?k=1')).toEqual({ file: { url: 'https://example.com/x/my%20model.gguf?k=1', file: 'my model.gguf' } })
  for (const bad of ['hello there', 'http://example.com/a.gguf', 'https://example.com/a.zip', 'https://huggingface.co/a/b/blob/main/model.safetensors', 'https://huggingface.co/datasets/a/b']) expect(() => readLink(bad)).toThrow()
})
it('chooses a good file and finds the picture part', () => {
  const r = sortFiles('a/b', [{ path: 'b-Q8_0.gguf', size: 8 }, { path: 'b-Q4_K_M.gguf', size: 4 }, { path: 'mmproj-F16.gguf', size: 3 }, { path: 'mmproj-Q8_0.gguf', size: 2 }, { path: 'README.md', size: 1 }, { path: 'big/b-F16-00001-of-00002.gguf', size: 10 }, { path: 'big/b-F16-00002-of-00002.gguf', size: 6 }])
  expect(r.files.map((f) => [f.file, f.size, !!f.best])).toEqual([['b-Q4_K_M.gguf', 4, true], ['b-Q8_0.gguf', 8, false], ['b-F16-00001-of-00002.gguf', 16, false]])
  expect(r.eyes?.file).toBe('mmproj-Q8_0.gguf')
  expect(sortFiles('a/b', [{ path: 'b-Q8_0.gguf', size: 8 }, { path: 'b-Q4_K_M.gguf', size: 4 }], 'q8_0').files[0].file).toBe('b-Q8_0.gguf')
})
