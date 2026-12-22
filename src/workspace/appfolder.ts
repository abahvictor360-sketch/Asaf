import { db } from '../store/db'
import type { Files } from '../store/projects'
import { decode, encode } from './files'
import { mapFolder, type Folder } from './folder'

const range = (id: string) => IDBKeyRange.bound([id, ''], [id, '\uffff'])

/** Projects kept inside Asaf: files live in the project itself, .git data in its own store. */
export async function appFolder(id: string, files: () => Files, apply: (c: Record<string, string | null>) => void): Promise<Folder & { settle(): void }> {
  const store = await db
  const [keys, values] = await Promise.all([store.getAllKeys('gitdata', range(id)), store.getAll('gitdata', range(id))])
  const git = new Map(keys.map((k, i) => [k[1], { data: values[i], mtime: 1 }]))
  const cache = new Map<string, { content: string; data: Uint8Array; mtime: number }>()
  // Git writes hundreds of files at once; gather them so the screen updates in steps.
  const waiting = new Map<string, string | null>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = () => {
    clearTimeout(timer)
    timer = undefined
    if (waiting.size) apply(Object.fromEntries(waiting))
    waiting.clear()
  }
  const later = (path: string, c: string | null) => {
    waiting.set(path, c)
    timer ??= setTimeout(settle, 100)
  }
  const content = (path: string) => (waiting.has(path) ? (waiting.get(path) ?? undefined) : Object.hasOwn(files(), path) ? files()[path] : undefined)
  const f = mapFolder({
    keys: function* () {
      yield* git.keys()
      for (const p of Object.keys(files())) if (waiting.get(p) !== null) yield p
      for (const [p, c] of waiting) if (c !== null && !Object.hasOwn(files(), p)) yield p
    },
    get(path) {
      if (path.startsWith('.git/')) return git.get(path)
      const c = content(path)
      if (c === undefined) return undefined
      let hit = cache.get(path)
      if (hit?.content !== c) cache.set(path, (hit = { content: c, data: encode(c), mtime: Date.now() }))
      return hit
    },
    async set(path, data) {
      if (path.startsWith('.git/')) {
        const copy = new Uint8Array(data)
        git.set(path, { data: copy, mtime: Date.now() })
        await store.put('gitdata', copy, [id, path])
      } else later(path, (await decode(path, data)) ?? `data:application/octet-stream;base64,${btoa(Array.from(data, (b) => String.fromCharCode(b)).join(''))}`)
    },
    async delete(path) {
      if (path.startsWith('.git/')) {
        git.delete(path)
        await store.delete('gitdata', [id, path])
      } else later(path, null)
    },
  })
  return { ...f, settle }
}

export const dropAppFolder = async (id: string) => (await db).delete('gitdata', range(id))
