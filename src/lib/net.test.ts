import { describe, expect, it } from 'vitest'
import { isRelayTarget, relay } from '../../shared/relay-hosts.js'
import { sse } from './sse'

describe('relay', () => {
  it('only forwards to known services', () => {
    for (const ok of ['https://api.deepseek.com/chat/completions', 'https://vidgen.x.ai/a.mp4', 'https://v3.fal.media/x.png', 'https://github.com/a/b.git/info/refs?service=git-upload-pack']) expect(isRelayTarget(ok)).toBe(true)
    for (const bad of ['http://api.deepseek.com/', 'https://api.deepseek.com.evil.com/', 'https://evil.com/?api.deepseek.com', 'https://notx.ai/', 'https://169.254.169.254/', 'https://api.deepseek.com:8443/', 'https://u:p@api.deepseek.com/', 'https://github.com/login', 'https://github.com/a/b/raw/main/x', 'nonsense']) expect(isRelayTarget(bad), bad).toBe(false)
  })
  it('passes the key on, drops cookies, and never forwards upstream cookies', async () => {
    let seen: Headers | undefined
    const res = await relay(new Request('https://me/api/proxy', { method: 'POST', body: '{}', headers: { authorization: 'Bearer k', cookie: 'a=b', 'x-asaf-relay': '1' } }), 'https://api.deepseek.com/x', (async (_u: string, i: RequestInit) => ((seen = new Headers(i.headers)), new Response('ok', { headers: { 'set-cookie': 's=1', 'content-type': 'text/plain' } }))) as typeof fetch)
    expect(seen!.get('authorization')).toBe('Bearer k')
    expect(seen!.has('cookie') || seen!.has('x-asaf-relay')).toBe(false)
    expect(res.headers.has('set-cookie')).toBe(false)
  })
})

it('reads events split at any byte', async () => {
  const bytes = new TextEncoder().encode('event: x\r\ndata: {"a":"é"}\r\n\r\n: ping\n\ndata: one\ndata: two\n\ndata: last')
  const body = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close() } })
  const out: string[] = []
  for await (const e of sse(new Response(body))) out.push(e)
  expect(out).toEqual(['{"a":"é"}', 'one\ntwo', 'last'])
})
