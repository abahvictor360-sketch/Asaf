import { send } from '../lib/transport'
import { useSettings } from '../store/settings'

/** Stored beside the API keys. */
export const GITHUB = 'github'
export const token = () => useSettings.getState().keys[GITHUB]
export const TOKEN_PAGE = 'https://github.com/settings/tokens/new?scopes=repo,workflow&description=Asaf'

export interface Repo {
  full_name: string
  private: boolean
  description: string | null
  clone_url: string
  default_branch: string
}

export async function github<T>(path: string, init: { method?: string; body?: unknown; key?: string } = {}): Promise<T> {
  const key = init.key ?? token()
  const res = await send(`https://api.github.com${path}`, { method: init.method ?? 'GET', headers: { accept: 'application/vnd.github+json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...(init.body ? { 'content-type': 'application/json' } : {}) }, ...(init.body ? { body: JSON.stringify(init.body) } : {}) }, { browserOk: true })
  const j: any = await res.json().catch(() => ({}))
  if (res.ok) return j
  if (res.status === 401) throw new Error('GitHub did not accept the token. It may have expired. Link GitHub again in Settings.')
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') throw new Error('GitHub is limiting requests. Link your GitHub account in Settings, or try again in an hour.')
  if (res.status === 404) throw new Error(key ? 'GitHub could not find this, or your token has no access to it.' : 'GitHub could not find this. If it is private, link your GitHub account in Settings.')
  throw new Error(`GitHub: ${[j.message, ...(j.errors ?? []).map((e: any) => e.message)].filter(Boolean).join('. ') || `error ${res.status}`}`)
}

/** "owner/name", or any GitHub address for it, with an optional branch and folder. */
export function parseRepo(raw: string): { owner: string; repo: string; ref?: string; path?: string } | null {
  const s = raw.trim().replace(/^git@github\.com:/, 'https://github.com/')
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?(?:(?:tree|blob)\/([^/\s]+)\/?(\S*?)\/?)?$/.exec(s)
  return m && { owner: m[1], repo: m[2], ...(m[3] ? { ref: m[3] } : {}), ...(m[4] ? { path: m[4] } : {}) }
}

/** Accept a GitHub short form or any https git address. */
export function cloneUrl(raw: string): { url: string; name: string } {
  const r = parseRepo(raw)
  if (r) return { url: `https://github.com/${r.owner}/${r.repo}.git`, name: r.repo }
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new Error('Enter a repository like owner/name, or its https address.')
  }
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('Use an https address without a password in it.')
  const name = u.pathname.split('/').filter(Boolean).pop()?.replace(/\.git$/, '')
  if (!name) throw new Error('This address has no repository name.')
  return { url: u.href, name }
}
