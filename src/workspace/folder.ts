import { registerPlugin } from '@capacitor/core'
import { base64ToBytes, blobToBase64 } from '../lib/util'
import { desk, isNative, platform } from '../lib/platform'
import { db } from '../store/db'

export interface Entry {
  name: string
  dir: boolean
  size: number
  mtime: number
}
export type Stat = Omit<Entry, 'name'>

/** A project's files, wherever they live. Paths are relative and use "/"; "" is the project itself. */
export interface Folder {
  list(dir: string): Promise<Entry[]>
  /** null when nothing is there. */
  stat(path: string): Promise<Stat | null>
  read(path: string): Promise<Uint8Array>
  /** Makes missing parent folders. */
  write(path: string, data: Uint8Array): Promise<void>
  mkdir(path: string): Promise<void>
  /** Deletes a file, or a folder and everything in it. */
  remove(path: string): Promise<void>
}

/** Which real folder a project works in. Projects without one are kept inside Asaf. */
export interface FolderRef {
  kind: 'desktop' | 'web' | 'phone'
  id: string
  name: string
  path?: string
}

export class NeedsPermission extends Error {}

export const canPickFolder = platform === 'desktop' || isNative || (typeof window !== 'undefined' && 'showDirectoryPicker' in window)

// ---- Phones and tablets: a small native plugin (android/…/FolderAccess.java, ios/…/FolderAccess.swift)
interface FolderAccessPlugin {
  pick(): Promise<{ id?: string; name?: string }>
  list(o: { id: string; path: string }): Promise<{ entries: Entry[] }>
  stat(o: { id: string; path: string }): Promise<{ stat?: Stat }>
  read(o: { id: string; path: string }): Promise<{ data: string }>
  write(o: { id: string; path: string; data: string }): Promise<void>
  mkdir(o: { id: string; path: string }): Promise<void>
  remove(o: { id: string; path: string }): Promise<void>
}
const FolderAccess = registerPlugin<FolderAccessPlugin>('FolderAccess')

// ---- Browsers with the File System Access API (Chrome, Edge)
type DirHandle = FileSystemDirectoryHandle & {
  queryPermission(o: { mode: 'readwrite' }): Promise<PermissionState>
  requestPermission(o: { mode: 'readwrite' }): Promise<PermissionState>
  values(): AsyncIterable<FileSystemHandle>
}

/** Ask for a folder. Returns null if the person changes their mind. */
export async function pickFolder(title: string): Promise<FolderRef | null> {
  if (platform === 'desktop') {
    const r = await desk<{ id: string; name: string; path: string } | null>('pick', title)
    return r && { kind: 'desktop', ...r }
  }
  if (isNative) {
    const r = await FolderAccess.pick()
    return r.id ? { kind: 'phone', id: r.id, name: r.name || 'Folder' } : null
  }
  try {
    const handle: DirHandle = await (window as any).showDirectoryPicker({ mode: 'readwrite' })
    const id = crypto.randomUUID()
    await (await db).put('kv', handle, `folder:${id}`)
    return { kind: 'web', id, name: handle.name }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null
    throw e
  }
}

/** Make an empty folder inside a picked one, for example to clone into. */
export async function childFolder(parent: FolderRef, name: string): Promise<FolderRef> {
  if (parent.kind === 'desktop') return { kind: 'desktop', ...(await desk<{ id: string; name: string; path: string }>('child', parent.id, name)) }
  const f = await openRef(parent)
  if ((await f.list('')).some((e) => e.name === name) && (await f.list(name)).length) throw new Error(`There is already a folder called ${name} here with files in it.`)
  await f.mkdir(name)
  if (parent.kind === 'phone') return { kind: 'phone', id: `${parent.id}/${name}`, name }
  const handle = await (await webHandle(parent.id)).getDirectoryHandle(name)
  const id = crypto.randomUUID()
  await (await db).put('kv', handle, `folder:${id}`)
  return { kind: 'web', id, name }
}

const webHandle = async (id: string) => {
  const h = (await (await db).get('kv', `folder:${id}`)) as DirHandle | undefined
  if (!h) throw new Error('Choose this folder again.')
  return h
}

/** Browsers forget folder permission when the page closes. Call from a click to ask again. */
export async function reconnect(ref: FolderRef): Promise<void> {
  if (ref.kind === 'web' && (await (await webHandle(ref.id)).requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('Asaf needs permission to use this folder.')
}

export async function openRef(ref: FolderRef): Promise<Folder> {
  if (ref.kind === 'desktop')
    return {
      list: (d) => desk('list', ref.id, d || '.'),
      stat: (p) => desk('stat', ref.id, p || '.'),
      read: (p) => desk('read', ref.id, p),
      write: (p, data) => desk('write', ref.id, p, data),
      mkdir: (p) => desk('mkdir', ref.id, p || '.'),
      remove: (p) => desk('remove', ref.id, p),
    }
  if (ref.kind === 'phone') {
    // A folder made inside a picked one is addressed through it: "<picked id>/<sub folder>".
    const [id, ...sub] = ref.id.split('/')
    const at = (path: string) => ({ id, path: [...sub, ...(path ? [path] : [])].join('/') })
    return {
      list: async (d) => (await FolderAccess.list(at(d))).entries,
      stat: async (p) => (await FolderAccess.stat(at(p))).stat ?? null,
      read: async (p) => base64ToBytes((await FolderAccess.read(at(p))).data),
      write: async (p, data) => FolderAccess.write({ ...at(p), data: await blobToBase64(new Blob([data as Uint8Array<ArrayBuffer>])) }),
      mkdir: (p) => FolderAccess.mkdir(at(p)),
      remove: (p) => FolderAccess.remove(at(p)),
    }
  }
  const handle = await webHandle(ref.id)
  if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') throw new NeedsPermission('Asaf needs permission to use this folder again.')
  return webFolder(handle)
}

export function webFolder(root: DirHandle): Folder {
  const dirAt = async (path: string, create = false) => {
    let d = root
    for (const part of path.split('/')) if (part) d = (await d.getDirectoryHandle(part, { create })) as DirHandle
    return d
  }
  const split = (path: string) => [path.slice(0, Math.max(0, path.lastIndexOf('/'))), path.slice(path.lastIndexOf('/') + 1)] as const
  const missing = (e: unknown) => ['NotFoundError', 'TypeMismatchError'].includes((e as Error).name)
  return {
    async list(dir) {
      const all: Promise<Entry>[] = []
      for await (const h of (await dirAt(dir)).values())
        all.push(h.kind === 'directory' ? Promise.resolve({ name: h.name, dir: true, size: 0, mtime: 0 }) : (h as FileSystemFileHandle).getFile().then((f) => ({ name: h.name, dir: false, size: f.size, mtime: f.lastModified })))
      return Promise.all(all)
    },
    async stat(path) {
      if (!path) return { dir: true, size: 0, mtime: 0 }
      const [dir, name] = split(path)
      try {
        const d = await dirAt(dir)
        try {
          const f = await (await d.getFileHandle(name)).getFile()
          return { dir: false, size: f.size, mtime: f.lastModified }
        } catch (e) {
          if ((e as Error).name !== 'TypeMismatchError') throw e
          return { dir: true, size: 0, mtime: 0 }
        }
      } catch (e) {
        if (missing(e)) return null
        throw e
      }
    },
    async read(path) {
      const [dir, name] = split(path)
      return new Uint8Array(await (await (await (await dirAt(dir)).getFileHandle(name)).getFile()).arrayBuffer())
    },
    async write(path, data) {
      const [dir, name] = split(path)
      const w = await (await (await dirAt(dir, true)).getFileHandle(name, { create: true })).createWritable()
      await w.write(data as Uint8Array<ArrayBuffer>)
      await w.close()
    },
    async mkdir(path) {
      await dirAt(path, true)
    },
    async remove(path) {
      const [dir, name] = split(path)
      try {
        await (await dirAt(dir)).removeEntry(name, { recursive: true })
      } catch (e) {
        if (!missing(e)) throw e
      }
    },
  }
}

/** A folder over a plain map of paths, used for projects kept inside Asaf and their .git data. */
export function mapFolder(m: { keys(): Iterable<string>; get(path: string): { data: Uint8Array; mtime: number } | undefined; set(path: string, data: Uint8Array): Promise<void>; delete(path: string): Promise<void> }): Folder {
  const dirs = new Set<string>([''])
  const isDir = (p: string) => {
    if (dirs.has(p)) return true
    for (const k of m.keys()) if (k.startsWith(p + '/')) return true
    return false
  }
  const file = (name: string, f: { data: Uint8Array; mtime: number }): Entry => ({ name, dir: false, size: f.data.length, mtime: f.mtime })
  return {
    async list(dir) {
      const out = new Map<string, Entry>()
      const pre = dir ? dir + '/' : ''
      const add = (path: string, isFile: boolean) => {
        const [name, ...rest] = path.slice(pre.length).split('/')
        if (!out.has(name)) out.set(name, rest.length || !isFile ? { name, dir: true, size: 0, mtime: 0 } : file(name, m.get(path)!))
      }
      for (const k of m.keys()) if (k.startsWith(pre)) add(k, true)
      for (const d of dirs) if (d && d !== dir && d.startsWith(pre)) add(d, false)
      if (!out.size && !isDir(dir)) throw new Error(`${dir} does not exist.`)
      return [...out.values()]
    },
    async stat(path) {
      const f = m.get(path)
      if (f) return { dir: false, size: f.data.length, mtime: f.mtime }
      return isDir(path) ? { dir: true, size: 0, mtime: 0 } : null
    },
    async read(path) {
      const f = m.get(path)
      if (!f) throw new Error(`${path} does not exist.`)
      return f.data
    },
    write: (path, data) => m.set(path, data),
    async mkdir(path) {
      path.split('/').forEach((_, i, a) => dirs.add(a.slice(0, i + 1).join('/')))
    },
    async remove(path) {
      for (const d of dirs) if (d && (d === path || d.startsWith(path + '/'))) dirs.delete(d)
      for (const k of [...m.keys()]) if (k === path || k.startsWith(path + '/')) await m.delete(k)
    },
  }
}
