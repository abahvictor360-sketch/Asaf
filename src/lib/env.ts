export const goodName = (n: string) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)

/** Reads the usual .env format. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|`([^`]*)`|([^\r\n]*))/gm
  for (const m of text.matchAll(re)) out[m[1]] = m[2] !== undefined ? m[2].replace(/\\([nrt"\\$])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' })[c as 'n'] ?? c) : (m[3] ?? m[4] ?? m[5].replace(/(^|\s)#.*$/, '').trim())
  return out
}

/** Takes values out of text on its way to a model. Very short values are left, as they match ordinary words. */
export function hideValues(text: string, v: Record<string, string>): string {
  const all = Object.entries(v).filter(([n, x]) => x.length >= 6 && !isPublic(n)).sort((a, b) => b[1].length - a[1].length)
  for (const [name, value] of all) text = text.split(value).join(`[${name} hidden]`)
  return text
}

/** Build tools put variables with these names into the web page itself, so they are not secret. */
export const isPublic = (n: string) => /^(VITE_|NEXT_PUBLIC_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_)/.test(n)
export const publicVars = (v: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(v).filter(([n]) => isPublic(n)))
