import type { NewExtension } from './extensions'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const texts = (v: unknown) => (isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blank(String(x))])) : {})
/** Sample values such as YOUR_API_KEY or <token> are for the person to fill in. */
const blank = (v: string) => (/^(bearer |token )?\s*(<.*>|\$?\{.*\}|\$[A-Z_]+|\[.*\]|x{3,}|\.{3}|(your|my)[-_ ].*|.*[-_ ]here)$/i.test(v.trim()) ? '' : v)
const quote = (s: string) => (/^[\w@%+=:,./\\-]+$/.test(s) ? s : `"${s.replace(/(["\\$`])/g, '\\$1')}"`)

/**
 * Reads the setup text MCP servers publish for Claude, Cursor, VS Code and others:
 * {"mcpServers": {"name": {"command": "npx", "args": [], "env": {}}}}, or one server on its own, or just an address.
 */
export function readConfig(text: string): NewExtension[] {
  let t = text.trim().replace(/^```\w*\n?|```$/g, '').trim()
  if (/^https?:\/\/\S+$/.test(t)) return [{ name: nameOf(t), url: t }]
  if (/^"[^"]+"\s*:/.test(t)) t = `{${t}}`
  let data: unknown
  try {
    // Trailing commas and comments are common in copied text.
    data = JSON.parse(t.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'))
  } catch {
    throw new Error('This is not MCP setup text. Copy the whole block that starts with { from the server’s page, or paste its address.')
  }
  if (!isObj(data)) throw new Error('No MCP server was found in this text.')
  const inner = isObj(data.mcp) ? data.mcp : data
  const all = isObj(inner.mcpServers) ? inner.mcpServers : isObj(inner.servers) ? inner.servers : inner
  const list: [string, Json][] = isServer(all) ? [[String(all.name ?? ''), all]] : Object.entries(all).filter((e): e is [string, Json] => isServer(e[1]))
  if (!list.length) throw new Error('No MCP server was found in this text.')
  return list.map(([name, x]) => {
    const url = x.url ?? x.serverUrl ?? x.httpUrl
    if (typeof url === 'string') return { name: name || nameOf(url), url, vars: texts(x.headers ?? (isObj(x.requestInit) ? x.requestInit.headers : undefined)) }
    const parts = [String(x.command), ...(Array.isArray(x.args) ? x.args.map(String) : [])]
    // mcp-remote is a go-between for apps that cannot reach addresses themselves. Asaf can, on phones too.
    const at = parts.findIndex((p) => /^mcp-remote(@|$)/.test(p))
    const far = at > 0 ? parts.slice(at).find((p) => /^https?:\/\//.test(p)) : undefined
    if (far && !parts.includes('--header')) return { name: name || nameOf(far), url: far }
    return { name: name || parts.at(-1)!, command: Array.isArray(x.args) ? parts.map(quote).join(' ') : parts[0], vars: texts(x.env) }
  })
}
const isServer = (v: unknown): v is Json => isObj(v) && [v.url, v.serverUrl, v.httpUrl, v.command].some((x) => typeof x === 'string')
const nameOf = (url: string) => {
  const parts = new URL(url).hostname.split('.').filter((p) => !/^(mcp|www|api|com|org|net|io|dev|app|ai|co)$/.test(p))
  const n = parts.at(-1) ?? new URL(url).hostname
  return n[0].toUpperCase() + n.slice(1)
}
