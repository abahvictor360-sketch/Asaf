import ignore from 'ignore'
import { base64ToBytes, blobToDataUrl } from '../lib/util'
import type { Files } from '../store/projects'
import type { Folder } from './folder'

const NEVER = new Set(['node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.svelte-kit', '.gradle', '.turbo', '.cache', '.parcel-cache', 'Pods', 'DerivedData', '.terraform', '.mypy_cache', '.pytest_cache', '.tox'])
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf' }
const OPAQUE = /\.(zip|gz|tgz|7z|rar|jar|apk|exe|dll|so|dylib|class|o|a|bin|dat|db|sqlite|mov|psd|iso|dmg|wasm|pyc|parquet)$/i
const MAX_TEXT = 1_000_000
const MAX_MEDIA = 12_000_000
const MAX_TOTAL = 60_000_000
const MAX_FILES = 8000

export interface Scan {
  files: Files
  /** Files that exist but were left unread because they are large or not text. */
  skipped: Record<string, number>
  /** Size and time of each file when last read, to spot changes made elsewhere. */
  seen: Record<string, string>
  /** The folder has more files than Asaf will load. */
  partial: boolean
}
export const emptyScan = (): Scan => ({ files: {}, skipped: {}, seen: {}, partial: false })

export async function decode(path: string, data: Uint8Array): Promise<string | null> {
  const type = MIME[path.split('.').pop()!.toLowerCase()]
  if (!type) {
    if (data.subarray(0, 8000).includes(0)) return null
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
      // "data:" marks binary files in a project, so a text file starting that way must stay unread.
      return text.startsWith('data:') ? null : text
    } catch {
      return null
    }
  }
  return blobToDataUrl(new Blob([data as Uint8Array<ArrayBuffer>], { type }))
}

export function encode(content: string): Uint8Array {
  const bin = /^data:[^,]*;base64,(.*)$/s.exec(content)
  return bin ? base64ToBytes(bin[1]) : new TextEncoder().encode(content)
}

/** Read a folder, reusing what is already known to be unchanged. */
export async function scan(folder: Folder, prev: Scan = emptyScan()): Promise<Scan> {
  const next = emptyScan()
  const rules = ignore()
  try {
    if (await folder.stat('.gitignore')) rules.add(new TextDecoder().decode(await folder.read('.gitignore')))
  } catch {
    /* unreadable rules are no rules */
  }
  const found: { path: string; size: number; mtime: number }[] = []
  let level = ['']
  while (level.length && !next.partial) {
    const deeper: string[] = []
    await pool(level, 12, async (dir) => {
      for (const e of await folder.list(dir)) {
        const path = dir ? `${dir}/${e.name}` : e.name
        if (e.dir) {
          if (!NEVER.has(e.name) && !rules.ignores(path + '/')) deeper.push(path)
        } else if (e.name !== '.DS_Store') found.push({ path, size: e.size, mtime: e.mtime })
      }
    })
    if (found.length > MAX_FILES) next.partial = true
    level = deeper
  }
  let total = 0
  await pool(found.sort((a, b) => a.path.localeCompare(b.path)).slice(0, MAX_FILES), 12, async ({ path, size, mtime }) => {
    const stamp = `${size}:${mtime}`
    const media = !!MIME[path.split('.').pop()!.toLowerCase()]
    total += size
    if (size > (media ? MAX_MEDIA : MAX_TEXT) || OPAQUE.test(path) || total > MAX_TOTAL) {
      total -= size
      next.skipped[path] = size
      return
    }
    next.seen[path] = stamp
    if (prev.seen[path] === stamp && Object.hasOwn(prev.files, path)) next.files[path] = prev.files[path]
    else {
      const text = await decode(path, await folder.read(path))
      if (text === null) {
        delete next.seen[path]
        next.skipped[path] = size
      } else next.files[path] = text === prev.files[path] ? prev.files[path] : text
    }
  })
  return next
}

/** What changed from one set of files to another: new contents, or null for deleted. */
export function diffFiles(from: Files, to: Files): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const p of Object.keys(to)) if (from[p] !== to[p]) out[p] = to[p]
  for (const p of Object.keys(from)) if (!Object.hasOwn(to, p)) out[p] = null
  return out
}

export async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const queue = items[Symbol.iterator]()
  await Promise.all(
    Array.from({ length: n }, async () => {
      for (const x of queue) await fn(x)
    }),
  )
}
