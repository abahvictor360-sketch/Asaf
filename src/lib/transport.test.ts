import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => (vi.unstubAllEnvs(), vi.unstubAllGlobals(), vi.resetModules()))

it('never hands a key to a web host that has no relay', async () => {
  const sent: string[] = []
  vi.stubGlobal('fetch', async (u: string) => (sent.push(u), new Response('', { headers: { 'x-asaf-relay': '1' } })))
  const key = { headers: { authorization: 'Bearer k' } }
  const url = 'https://api.deepseek.com/models'

  vi.stubEnv('BASE_URL', '/Asaf/app/')
  const pages = await import('./transport')
  expect(pages.hasRelay).toBe(false)
  await expect(pages.send(url, key, { browserOk: false })).rejects.toThrow('Use the desktop or phone app')
  expect(sent).toEqual([])

  vi.resetModules()
  vi.stubEnv('BASE_URL', '/')
  await (await import('./transport')).send(url, key, { browserOk: false })
  expect(sent).toHaveLength(1)
})
