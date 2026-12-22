import { Client, SSEClientTransport, StreamableHTTPClientTransport, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client'
import { desk, isNative } from '../lib/platform'
import { send } from '../lib/transport'
import type { Extension, RemoteTool } from './extensions'
import { listen, Login, loginId } from './signin'
import { useSettings } from '../store/settings'

/** Extensions speak the Model Context Protocol, the same one Claude, ChatGPT and others use. */
const clients = new Map<string, Promise<Client>>()

/** A program on this computer, reached through the desktop app. */
class ProgramTransport implements Transport {
  onclose?: () => void
  onerror?: (e: Error) => void
  onmessage?: (m: JSONRPCMessage) => void
  private key = ''
  private off?: () => void
  private noise = ''
  constructor(private command: string, private env: Record<string, string>) {}
  async start() {
    this.off = window.asafDesktop!.onWs((e) => {
      if (e.key !== this.key || !this.key) return
      if (e.type === 'line') {
        try {
          this.onmessage?.(JSON.parse(e.data!))
        } catch {
          // Some programs print other things too.
        }
      } else if (e.type === 'noise') this.noise = (this.noise + e.data).slice(-600)
      else if (e.type === 'exit') {
        this.onerror?.(new Error(this.noise.trim() || 'The program stopped.'))
        void this.close()
      }
    })
    this.key = await desk<string>('extStart', this.command, this.env)
  }
  async send(m: JSONRPCMessage) {
    if (!this.key) throw new Error('The program is not running.')
    await desk('extSend', this.key, JSON.stringify(m))
  }
  async close() {
    const { key } = this
    this.key = ''
    this.off?.()
    if (key) await desk('extStop', key)
    this.onclose?.()
  }
  get said() {
    return this.noise.trim()
  }
}

/** Present while someone is there to sign in. */
interface Setup {
  onSignIn(page: string): void
  signal: AbortSignal
}
const values = (x: Extension, secret: string): Record<string, string> => {
  const all: Record<string, string> = x.vars ? JSON.parse(secret || '{}') : secret ? { [x.header || (x.command ? '' : 'Authorization')]: secret } : {}
  return Object.fromEntries(Object.entries(all).filter(([k, v]) => k && v).map(([k, v]) => [k, !x.command && k.toLowerCase() === 'authorization' && !/\s/.test(v) ? `Bearer ${v}` : v]))
}
const fresh = (x: Extension) => {
  // Asks the server which version of the protocol it speaks, so old and new ones both work.
  const client = new Client({ name: 'Asaf', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } })
  client.onclose = () => clients.delete(x.id)
  return client
}

async function open(x: Extension, secret: string, setup?: Setup): Promise<Client> {
  const given = values(x, secret)
  if (x.command) {
    const t = new ProgramTransport(x.command, given)
    const client = fresh(x)
    try {
      await client.connect(t, { timeout: 120_000 })
    } catch (e) {
      throw new Error(`The program did not start properly. ${t.said || (e as Error).message}`)
    }
    return client
  }
  const keyed = Object.keys(given).some((k) => k.toLowerCase() === 'authorization')
  let refused = 0
  const reach = async (url: string | URL, init?: RequestInit) => {
    const streams = (init?.method ?? 'GET') === 'GET' && /event-stream/.test(new Headers(init?.headers).get('accept') ?? '')
    // Native networking answers in one piece, so it cannot hold a listening stream open.
    if (isNative && streams) return new Response(null, { status: 405 })
    const res = await send(String(url), init ?? {}, { browserOk: !isNative })
    if (String(url) === x.url) refused = res.ok ? 0 : res.status
    return res
  }
  const options = (login?: Login) => ({ requestInit: { headers: given }, fetch: reach, ...(login ? { authProvider: login } : {}) })
  const connect = async (login?: Login) => {
    const client = fresh(x)
    const t = new StreamableHTTPClientTransport(new URL(x.url!), options(login))
    try {
      await client.connect(t, { timeout: 30_000 })
      return client
    } catch (e) {
      if (![400, 404, 405].includes(refused)) throw e
      // Older servers use another way to talk, which needs a stream.
      const old = fresh(x)
      const fetch = (url: string | URL, init?: RequestInit) => send(String(url), init ?? {}, { browserOk: true })
      await old.connect(new SSEClientTransport(new URL(x.url!), { ...options(login), fetch }), { timeout: 30_000 }).catch(() => {
        throw e
      })
      return old
    }
  }
  try {
    return await connect(!keyed && useSettings.getState().keys[loginId(x.id)] ? new Login(x.id) : undefined)
  } catch (e) {
    if (refused !== 401 || keyed) throw e
    if (!setup) throw new Error(`You need to sign in to ${x.name} again. In Settings, under MCP servers, press Reconnect next to it.`)
  }
  return signIn(x, setup, options, connect)
}

async function signIn(x: Extension, { onSignIn, signal }: Setup, options: (l: Login) => object, connect: (l: Login) => Promise<Client>): Promise<Client> {
  const back = await listen()
  try {
    const login = new Login(x.id, back)
    const t = new StreamableHTTPClientTransport(new URL(x.url!), options(login))
    // Asking without a sign-in makes the library work out where to sign in.
    await fresh(x).connect(t, { timeout: 30_000 }).catch((e) => {
      if (!login.page) throw new Error(`This server needs a key, or a sign-in that Asaf could not start. ${(e as Error).message}`)
    })
    signal.throwIfAborted()
    onSignIn(login.page!)
    const p = await Promise.race([back.answer, new Promise<never>((_, no) => signal.addEventListener('abort', () => no(signal.reason), { once: true }))])
    if (p.get('error') || !p.get('code')) throw new Error(`You were not signed in. ${p.get('error_description') ?? p.get('error') ?? ''}`)
    await t.finishAuth(p)
    return await connect(login)
  } finally {
    back.stop()
  }
}

export function clientFor(x: Extension, secret: string, setup?: Setup): Promise<Client> {
  let c = clients.get(x.id)
  if (!c) {
    c = open(x, secret, setup)
    clients.set(x.id, c)
    c.catch(() => clients.delete(x.id))
  }
  return c
}
export async function disconnect(id: string) {
  const c = clients.get(id)
  clients.delete(id)
  await (await c?.catch(() => undefined))?.close().catch(() => {})
}

export async function listTools(c: Client): Promise<RemoteTool[]> {
  const out: RemoteTool[] = []
  let cursor: string | undefined
  do {
    const r = await c.listTools(cursor ? { cursor } : undefined)
    for (const t of r.tools) out.push({ name: t.name, description: t.description ?? t.title ?? t.name, schema: t.inputSchema as Record<string, unknown>, reads: t.annotations?.readOnlyHint === true })
    cursor = r.nextCursor
  } while (cursor && out.length < 200)
  return out
}
