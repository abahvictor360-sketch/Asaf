import { Buffer } from 'buffer'
import type { GitHttpRequest, HttpClient } from 'isomorphic-git'
import { send } from '../lib/transport'
import { desk } from '../lib/platform'
import type { Folder, FolderRef } from './folder'
import { github, token } from './github'

export type ChangeKind = 'new' | 'changed' | 'deleted'
export interface GitInfo {
  repo: boolean
  branch?: string
  branches: string[]
  remote?: string
  changes: { path: string; kind: ChangeKind }[]
}
export interface Commit {
  id: string
  message: string
  author: string
  when: number
}

export interface Git {
  info(): Promise<GitInfo>
  init(): Promise<void>
  clone(url: string, onProgress?: (text: string) => void): Promise<void>
  /** Commits every change. Returns false if there was nothing to commit. */
  commit(message: string): Promise<boolean>
  push(): Promise<void>
  pull(): Promise<void>
  checkout(branch: string, create?: boolean): Promise<void>
  setRemote(url: string): Promise<void>
  log(): Promise<Commit[]>
  /** The file as last committed, or null if it is new. */
  committed(path: string): Promise<Uint8Array | null>
}

let who: { key: string; name: string; email: string } | undefined
/** Commits are signed with the linked GitHub account, using its no-reply address. */
async function identity() {
  const key = token()
  if (!key) return { name: 'Asaf user', email: 'user@asaf.invalid' }
  if (who?.key !== key) {
    const u = await github<{ login: string; id: number; name: string | null }>('/user')
    who = { key, name: u.name || u.login, email: `${u.id}+${u.login}@users.noreply.github.com` }
  }
  return { name: who.name, email: who.email }
}

export async function openGit(folder: Folder, ref?: FolderRef): Promise<Git> {
  if (ref?.kind === 'desktop' && (await desk<boolean>('hasGit'))) return systemGit(ref)
  return portableGit(folder)
}

const explain = (raw: string) => {
  if (/could not read Username|Authentication failed|terminal prompts disabled|HTTP 401|\b401\b/i.test(raw)) return 'GitHub needs you to sign in. Link your GitHub account in Settings, then try again.'
  if (/HTTP Error: 403|error: 403|Permission to .* denied|\b403\b/i.test(raw)) return 'Your GitHub account or token is not allowed to change this repository.'
  if (/\[rejected\]|non-fast-forward|not a simple fast-forward|fetch first/i.test(raw)) return 'GitHub has newer changes than this copy. Press Pull first, then push again.'
  if (/HTTP Error: 404|Repository not found/i.test(raw)) return 'This repository was not found. If it is private, link a GitHub account that can see it.'
  if (/CONFLICT|[Mm]erge conflict|MergeConflict|conflicts?\b.*merge/.test(raw)) return 'Your changes and the ones on GitHub touch the same lines, so they could not be combined automatically.'
  return raw
}

/** The git installed on the computer. */
export function systemGit(ref: FolderRef): Git {
  const run = async (args: string[], allow: number[] = [0]) => {
    const r = await desk<{ code: number | null; output: string }>('git', ref.id, args, token())
    if (!allow.includes(r.code ?? -1)) throw new Error(explain(r.output.trim()) || 'Git could not finish.')
    return r
  }
  const branch = async () => (await run(['symbolic-ref', '--short', '-q', 'HEAD'], [0, 1])).output.trim()
  return {
    async info() {
      // Only a repository that starts here counts; a parent folder's repository is not this project's.
      const top = await run(['rev-parse', '--show-prefix'], [0, 128])
      if (top.code !== 0 || top.output.trim()) return { repo: false, branches: [], changes: [] }
      const [b, branches, remote, status] = await Promise.all([branch(), run(['for-each-ref', '--format=%(refname:short)', 'refs/heads']), run(['remote', 'get-url', 'origin'], [0, 2, 128]), run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])])
      return {
        repo: true,
        branch: b || undefined,
        branches: branches.output.split('\n').filter(Boolean),
        remote: remote.code === 0 ? remote.output.trim() : undefined,
        changes: status.output.split('\0').filter((l) => l.length > 3).map((l) => ({ path: l.slice(3), kind: l.startsWith('??') || l[0] === 'A' ? 'new' : l.slice(0, 2).includes('D') ? 'deleted' : 'changed' })),
      }
    },
    init: async () => void (await run(['init', '-b', 'main'])),
    clone: async (url) => void (await run(['clone', '--', url, '.'])),
    async commit(message) {
      await run(['add', '-A'])
      if ((await run(['diff', '--cached', '--quiet'], [0, 1])).code === 0) return false
      const set = (await run(['config', 'user.email'], [0, 1])).output.trim()
      const me = set ? null : await identity()
      await run([...(me ? ['-c', `user.name=${me.name}`, '-c', `user.email=${me.email}`] : []), 'commit', '-m', message])
      return true
    },
    push: async () => void (await run(['push', '-u', 'origin', 'HEAD'])),
    async pull() {
      try {
        await run(['pull', '--no-rebase', '--no-edit', 'origin', await branch()])
      } catch (e) {
        await run(['merge', '--abort'], [0, 1, 128])
        throw e
      }
    },
    checkout: async (name, create) => void (await run(['checkout', ...(create ? ['-b'] : []), name, ...(create ? [] : ['--'])])),
    async setRemote(url) {
      await run(['remote', 'remove', 'origin'], [0, 1, 2, 128])
      await run(['remote', 'add', 'origin', url])
    },
    async log() {
      const r = await run(['log', '-20', '--format=%h%x00%s%x00%an%x00%ct'], [0, 128])
      return r.code ? [] : r.output.trim().split('\n').filter(Boolean).map((l) => l.split('\0')).map(([id, message, author, when]) => ({ id, message, author, when: +when * 1000 }))
    },
    async committed(path) {
      const r = await run(['show', `HEAD:${path}`], [0, 128])
      return r.code ? null : new TextEncoder().encode(r.output)
    },
  }
}

/** Git written in JavaScript, for phones, browsers, and computers without git. */
export async function portableGit(folder: Folder): Promise<Git> {
  ;(globalThis as any).Buffer ??= Buffer
  const git = await import('isomorphic-git')
  const fs = gitFs(folder)
  const dir = '/'
  const cache = {}
  const base = { fs, dir, cache }
  const net = {
    http,
    onAuth: (url: string) => (/^https:\/\/github\.com\//.test(url) && token() ? { username: 'x-access-token', password: token() } : { cancel: true }),
    onAuthFailure: () => ({ cancel: true }),
  }
  const friendly = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await p
    } catch (e: any) {
      throw new Error(e?.code === 'UserCanceledError' ? explain('401') : explain(e?.message ?? String(e)))
    }
  }
  const status = async () =>
    (await git.statusMatrix(base)).filter(([, h, w, s]) => !(h === 1 && w === 1 && s === 1) && !(h === 0 && w === 0))
  const current = async () => (await git.currentBranch(base)) || undefined
  return {
    async info() {
      if (!(await folder.stat('.git/HEAD').catch(() => null))) return { repo: false, branches: [], changes: [] }
      const [branch, branches, remotes, rows] = await Promise.all([current(), git.listBranches(base), git.listRemotes(base), status()])
      return { repo: true, branch, branches, remote: remotes.find((r) => r.remote === 'origin')?.url, changes: rows.map(([path, h, w]) => ({ path, kind: h === 0 ? 'new' : w === 0 ? 'deleted' : 'changed' })) }
    },
    init: () => git.init({ ...base, defaultBranch: 'main' }),
    clone: (url, onProgress) => friendly(git.clone({ ...base, ...net, url, singleBranch: true, depth: 1, onProgress: (p) => onProgress?.(p.total ? `${p.phase} ${Math.round((p.loaded / p.total) * 100)}%` : p.phase) })),
    async commit(message) {
      const rows = await status()
      if (!rows.length) return false
      for (const [filepath, , w] of rows) await (w === 0 ? git.remove({ ...base, filepath }) : git.add({ ...base, filepath }))
      await git.commit({ ...base, message, author: await identity() })
      return true
    },
    async push() {
      const r = await friendly(git.push({ ...base, ...net, remote: 'origin', ref: await current() }))
      if (!r.ok) throw new Error(explain(r.error ?? 'GitHub refused the push.'))
    },
    pull: async () => friendly(git.pull({ ...base, ...net, author: await identity(), ref: await current(), singleBranch: true })),
    async checkout(ref, create) {
      if (create) await git.branch({ ...base, ref, checkout: true })
      else await friendly(git.checkout({ ...base, ref }))
    },
    setRemote: (url) => git.addRemote({ ...base, remote: 'origin', url, force: true }),
    async log() {
      try {
        return (await git.log({ ...base, depth: 20 })).map((c) => ({ id: c.oid.slice(0, 7), message: c.commit.message.split('\n')[0], author: c.commit.author.name, when: c.commit.author.timestamp * 1000 }))
      } catch {
        return []
      }
    },
    async committed(filepath) {
      try {
        const oid = await git.resolveRef({ ...base, ref: 'HEAD' })
        return (await git.readBlob({ ...base, oid, filepath })).blob
      } catch {
        return null
      }
    },
  }
}

const http: HttpClient = {
  async request({ url, method, headers, body }: GitHttpRequest) {
    let data: Uint8Array | undefined
    if (body) {
      const parts: Uint8Array[] = []
      for await (const p of body as AsyncIterable<Uint8Array>) parts.push(p)
      data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
      let at = 0
      for (const p of parts) (data.set(p, at), (at += p.length))
    }
    const res = await send(url, { method, headers, body: data as Uint8Array<ArrayBuffer> | undefined }, { browserOk: false })
    const bytes = new Uint8Array(await res.arrayBuffer())
    return { url, method, statusCode: res.status, statusMessage: res.statusText, headers: Object.fromEntries(res.headers), body: [bytes] as unknown as GitHttpRequest['body'] }
  },
}

/** Presents a Folder as the file system isomorphic-git expects. */
function gitFs(folder: Folder) {
  const clean = (p: string) => p.split('/').filter((x) => x && x !== '.').join('/')
  const fail = (code: string, path: string) => Object.assign(new Error(`${code}: ${path}`), { code })
  const must = async (path: string) => (await folder.stat(clean(path))) ?? Promise.reject(fail('ENOENT', path))
  const stat = async (path: string) => {
    const s = await must(path)
    return { type: s.dir ? 'dir' : 'file', mode: s.dir ? 0o40000 : 0o100644, size: s.size, ino: 0, mtimeMs: s.mtime, ctimeMs: s.mtime, uid: 1, gid: 1, dev: 1, isFile: () => !s.dir, isDirectory: () => s.dir, isSymbolicLink: () => false }
  }
  return {
    promises: {
      async readFile(path: string, opt?: string | { encoding?: string }) {
        if ((await must(path)).dir) throw fail('EISDIR', path)
        const data = await folder.read(clean(path))
        return (typeof opt === 'string' ? opt : opt?.encoding) ? new TextDecoder().decode(data) : Buffer.from(data)
      },
      writeFile: (path: string, data: string | Uint8Array) => folder.write(clean(path), typeof data === 'string' ? new TextEncoder().encode(data) : data),
      async unlink(path: string) {
        await must(path)
        await folder.remove(clean(path))
      },
      async readdir(path: string) {
        if (!(await must(path)).dir) throw fail('ENOTDIR', path)
        return (await folder.list(clean(path))).map((e) => e.name)
      },
      async mkdir(path: string) {
        if (await folder.stat(clean(path))) throw fail('EEXIST', path)
        await folder.mkdir(clean(path))
      },
      async rmdir(path: string) {
        if ((await folder.list(clean(path))).length) throw fail('ENOTEMPTY', path)
        await folder.remove(clean(path))
      },
      stat,
      lstat: stat,
      readlink: async (path: string) => Promise.reject(fail('EINVAL', path)),
      // Links are saved as plain files holding their target, as git does where links are unavailable.
      symlink: (target: string, path: string) => folder.write(clean(path), new TextEncoder().encode(target)),
    },
  }
}

