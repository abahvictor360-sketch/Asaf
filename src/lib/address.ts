const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[\w-]+\.local)$/i

/** On this device or its own network, where sites are usually served without encryption. */
export const isNear = (host: string) => LOCAL.test(host)

/** What someone typed in an address bar, as a full address. Words become a search. */
export function toAddress(typed: string): string {
  const t = typed.trim()
  if (/^:?\d{2,5}(\/|$)/.test(t)) return new URL(`http://localhost:${t.replace(/^:/, '')}`).href
  const search = `https://duckduckgo.com/?q=${encodeURIComponent(t)}`
  if (/\s/.test(t) || !t) return search
  const scheme = /^([a-z][a-z\d+.-]*):(?!\d)/i.exec(t)?.[1].toLowerCase()
  if (scheme && scheme !== 'http' && scheme !== 'https') return search
  try {
    const u = new URL(scheme ? t : `https://${t}`)
    if (!scheme && isNear(u.hostname)) return new URL(`http://${t}`).href
    return scheme || u.hostname.includes('.') ? u.href : search
  } catch {
    return search
  }
}
