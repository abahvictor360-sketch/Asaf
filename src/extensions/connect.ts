import { Client, StreamableHTTPClientTransport, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client'
import { desk, isNative } from '../lib/platform'
import { send } from '../lib/transport'
import type { Extension, RemoteTool } from './extensions'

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

function open(x: Extension, secret: string): Promise<Client> {
  return (async () => {
    // Asks the server which version of the protocol it speaks, so old and new ones both work.
    const client = new Client({ name: 'Asaf', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } })
    client.onclose = () => clients.delete(x.id)
    if (x.command) {
      const t = new ProgramTransport(x.command, secret && x.header ? { [x.header]: secret } : {})
      try {
        await client.connect(t, { timeout: 120_000 })
      } catch (e) {
        throw new Error(`The program did not start properly. ${t.said || (e as Error).message}`)
      }
      return client
    }
    const header = x.header || 'Authorization'
    const t = new StreamableHTTPClientTransport(new URL(x.url!), {
      requestInit: secret ? { headers: { [header]: header === 'Authorization' && !/\s/.test(secret) ? `Bearer ${secret}` : secret } } : undefined,
      fetch: (url, init) => {
        // Native networking answers in one piece, so it cannot hold a listening stream open.
        if (isNative && (init?.method ?? 'GET') === 'GET') return Promise.resolve(new Response(null, { status: 405 }))
        return send(String(url), init ?? {}, { browserOk: !isNative })
      },
    })
    await client.connect(t, { timeout: 30_000 })
    return client
  })()
}

export function clientFor(x: Extension, secret: string): Promise<Client> {
  let c = clients.get(x.id)
  if (!c) {
    c = open(x, secret)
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
