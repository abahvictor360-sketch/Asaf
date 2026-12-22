import { expect, it, vi } from 'vitest'
vi.mock('../store/settings', () => ({ useSettings: { getState: () => ({ keys: { 'env:all': '{"HF_TOKEN":"hf_shared","A":"1"}', 'env:p': '{"A":"2"}' } }) } }))
import { goodName, hideValues, parseEnv, publicVars } from '../lib/env'
import { envFor } from './env'

it('reads .env files', () => {
  expect(parseEnv('# note\nA=1\nexport B = "two\\nlines"\r\nC=\'x # y\'\nD=plain # comment\nE=\nF=a#b\nbad line\nG="say \\"hi\\""')).toEqual({ A: '1', B: 'two\nlines', C: 'x # y', D: 'plain', E: '', F: 'a#b', G: 'say "hi"' })
})
it('gives a project its own values over the shared ones', () => {
  expect(envFor('p')).toEqual({ HF_TOKEN: 'hf_shared', A: '2' })
})
it('hides values from models, longest first, and leaves public and short ones', () => {
  expect(hideValues('k=secret123456 s=secret1 n=1 u=https://x.example', { S: 'secret1', K: 'secret123456', N: '1', VITE_URL: 'https://x.example' })).toBe('k=[K hidden] s=[S hidden] n=1 u=https://x.example')
  expect(publicVars({ VITE_A: '1', KEY: '2' })).toEqual({ VITE_A: '1' })
  expect([goodName('A_1'), goodName('1A'), goodName('A-B')]).toEqual([true, false, false])
})
