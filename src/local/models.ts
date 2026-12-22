import { create } from 'zustand'
import { working } from '../lib/background'
import { isNative, platform } from '../lib/platform'
import { errorText, isAbort, uid } from '../lib/util'
import { useSettings } from '../store/settings'
import { keepData } from '../store/db'
import { EVERYWHERE, varsOf } from '../workspace/env'
import { modelName, sizeText, sortFiles, type Choice, type RepoFile } from './links'

/** AI models that run on this device, without the internet once downloaded. */
export interface LocalModel {
  id: string
  name: string
  size: number
  /** Names of its files in this app's own storage. */
  files: string[]
  /** Can look at pictures. */
  eyes?: boolean
  /** Where it came from. */
  link?: string
}
export interface Download {
  id: string
  name: string
  parts: { url: string; size: number }[]
  eyes?: boolean
  link: string
}
interface Progress {
  loaded: number
  running: boolean
  error?: string
}

export const SUGGESTED: { name: string; about: string; size: string; repo: string; file: string }[] = [
  { name: 'Qwen3.5 0.8B', about: 'Smallest and quickest. For older phones: short answers, rewriting, translation.', size: '533 MB', repo: 'unsloth/Qwen3.5-0.8B-GGUF', file: 'Qwen3.5-0.8B-Q4_K_M.gguf' },
  { name: 'Qwen3.5 2B', about: 'A good start for most phones and tablets.', size: '1.28 GB', repo: 'unsloth/Qwen3.5-2B-GGUF', file: 'Qwen3.5-2B-Q4_K_M.gguf' },
  { name: 'Qwen3.5 4B', about: 'Better answers and small coding jobs. For newer phones with 8 GB of memory, and computers.', size: '2.74 GB', repo: 'unsloth/Qwen3.5-4B-GGUF', file: 'Qwen3.5-4B-Q4_K_M.gguf' },
  { name: 'Gemma 4 E2B', about: 'Google’s model made for phones. For devices with 8 GB of memory.', size: '2.84 GB', repo: 'ggml-org/gemma-4-E2B-it-GGUF', file: 'gemma-4-E2B-it-Q4_0.gguf' },
  { name: 'Qwen2.5 Coder 3B', about: 'Made for writing code. For newer phones and computers.', size: 'About 2 GB', repo: 'Qwen/Qwen2.5-Coder-3B-Instruct-GGUF', file: 'qwen2.5-coder-3b-instruct-q4_k_m.gguf' },
  { name: 'Qwen3.5 9B', about: 'The best of these for building apps. For computers with 16 GB of memory.', size: '5.68 GB', repo: 'unsloth/Qwen3.5-9B-GGUF', file: 'Qwen3.5-9B-Q4_K_M.gguf' },
]
export const pageOf = (repo: string, file: string) => `https://huggingface.co/${repo}/blob/main/${file}`

const isHF = (url: string) => /^https:\/\/huggingface\.co\//.test(url)
const token = () => varsOf(EVERYWHERE).HF_TOKEN || useSettings.getState().keys.huggingface
/** On computers downloads go through the app itself, so any website works. Elsewhere the site must allow it. */
function reach(url: string): { url: string; headers: Record<string, string> } {
  const headers: Record<string, string> = isHF(url) && token() ? { Authorization: `Bearer ${token()}` } : {}
  return platform === 'desktop' ? { url: `/__relay?url=${encodeURIComponent(url)}`, headers: { ...headers, 'x-asaf-relay': '1' } } : { url, headers }
}
async function get(url: string, extra: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
  const r = reach(url)
  let res: Response
  try {
    res = await fetch(r.url, { headers: { ...r.headers, ...extra }, signal })
  } catch (e) {
    if (signal?.aborted) throw e
    const site = new URL(url).hostname
    throw new Error(navigator.onLine === false ? 'There is no internet connection.' : `${site} could not be reached, or it does not let apps download from it. ${platform === 'desktop' ? '' : 'You can download the file with your browser and add it with “Add a file”.'}`)
  }
  if (res.status === 401 || res.status === 403) throw new Error(isHF(url) ? 'This model needs a Hugging Face account, or does not exist. Accept its terms on its page, then add your token under Environment variables as HF_TOKEN and try again.' : 'This link needs a sign-in, so Asaf cannot download it.')
  if (res.status === 404) throw new Error('Nothing was found at this link.')
  if (!res.ok) throw new Error(`The website answered with an error (${res.status}). Try again later.`)
  return res
}

/** The files offered on a Hugging Face model page. */
export async function lookUp(repo: string, quant?: string) {
  const res = await get(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`)
  const list = ((await res.json()) as (RepoFile & { type: string })[]).filter((f) => f.type === 'file')
  const found = sortFiles(repo, list, quant)
  if (!found.files.length) throw new Error('This page has no files in the GGUF format. Search for the model’s name with “GGUF” after it to find a copy that works here.')
  return found
}
export async function search(q: string): Promise<{ repo: string; downloads: number }[]> {
  const res = await get(`https://huggingface.co/api/models?${new URLSearchParams({ search: q, filter: 'gguf', sort: 'downloads', direction: '-1', limit: '15' })}`)
  return ((await res.json()) as { id: string; downloads?: number }[]).map((m) => ({ repo: m.id, downloads: m.downloads ?? 0 }))
}

/** Look at the first bytes: is it a model, and how large is it? */
async function probe(url: string): Promise<number> {
  const stop = new AbortController()
  const res = await get(url, { Range: 'bytes=0-7' }, stop.signal)
  const reader = res.body!.getReader()
  const { value } = await reader.read()
  stop.abort()
  if (!value || new TextDecoder('latin1').decode(value.subarray(0, 4)) !== 'GGUF') throw new Error('The file at this link is not a GGUF model.')
  return Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1] ?? res.headers.get('content-length') ?? 0)
}
const partsOf = (url: string) => {
  const m = /-00001-of-(\d{5})(\.gguf(?:\?.*)?)$/i.exec(url)
  return m ? Array.from({ length: +m[1] }, (_, i) => `${url.slice(0, m.index)}-${String(i + 1).padStart(5, '0')}-of-${m[1]}${m[2]}`) : [url]
}
async function hasRoom(size: number) {
  const { quota = 0, usage = 0 } = (await navigator.storage?.estimate?.()) ?? {}
  if (quota && quota - usage < size) throw new Error(`This needs ${sizeText(size)}, but Asaf can only use ${sizeText(Math.max(0, quota - usage))} more on this device. Free up some space or choose a smaller model.`)
}

const aborts = new Map<string, AbortController>()
/** The engine is large, so it is only loaded by people who use offline models. */
export const engine = () => import('./engine')

interface Local {
  progress: Record<string, Progress>
  /** Begin a download. Resolves once it has started; progress is in `progress`. */
  start(file: Choice, eyes: Choice | undefined, link: string): Promise<void>
  resume(id: string): void
  pause(id: string): void
  /** Stop a download and delete what it saved. */
  discard(id: string): Promise<void>
  addFile(file: File): Promise<void>
  remove(id: string): Promise<void>
}
const saved = () => useSettings.getState()

export const useLocal = create<Local>((set, get_) => {
  const note = (id: string, p: Partial<Progress>) => set((s) => ({ progress: { ...s.progress, [id]: { ...(s.progress[id] ?? { loaded: 0, running: false }), ...p } } }))
  const run = async (d: Download) => {
    if (aborts.has(d.id)) return
    const abort = new AbortController()
    aborts.set(d.id, abort)
    const done = working()
    note(d.id, { running: true, error: undefined })
    try {
      const { cache, warm } = await engine()
      const files: string[] = []
      let before = 0
      for (const p of d.parts) {
        const r = reach(p.url)
        await cache.download(r.url, { headers: r.headers, signal: abort.signal, progressCallback: ({ loaded }) => note(d.id, { loaded: before + loaded }) })
        before += p.size
        note(d.id, { loaded: before })
        files.push(await cache.getNameFromURL(r.url))
      }
      // Fetch the engine too, so the first offline chat finds everything it needs.
      await warm()
      const size = d.parts.reduce((n, p) => n + p.size, 0)
      const model: LocalModel = { id: d.id, name: d.name, size, files, link: d.link, ...(d.eyes ? { eyes: true } : {}) }
      saved().update({ local: [...saved().local, model], downloads: saved().downloads.filter((x) => x.id !== d.id) })
    } catch (e) {
      note(d.id, { error: isAbort(e) || abort.signal.aborted ? undefined : (e as Error)?.name === 'QuotaExceededError' ? 'This device has run out of space.' : errorText(e) })
    } finally {
      aborts.delete(d.id)
      note(d.id, { running: false })
      done()
    }
  }
  return {
    progress: {},
    async start(file, eyes, link) {
      const parts: Download['parts'] = []
      for (const url of [...partsOf(file.url), ...(eyes ? [eyes.url] : [])]) parts.push({ url, size: await probe(url) })
      const name = modelName(file.file)
      if (saved().local.some((m) => m.link === link && m.name === name && !!m.eyes === !!eyes) || saved().downloads.some((d) => d.parts[0].url === parts[0].url)) throw new Error('You already have this model.')
      await hasRoom(parts.reduce((n, p) => n + p.size, 0))
      keepData()
      const d: Download = { id: uid(), name, parts, link, ...(eyes ? { eyes: true } : {}) }
      saved().update({ downloads: [...saved().downloads, d] })
      void run(d)
    },
    resume(id) {
      const d = saved().downloads.find((x) => x.id === id)
      if (d) void run(d)
    },
    pause: (id) => aborts.get(id)?.abort(),
    async discard(id) {
      const d = saved().downloads.find((x) => x.id === id)
      get_().pause(id)
      while (aborts.has(id)) await new Promise((r) => setTimeout(r, 50))
      saved().update({ downloads: saved().downloads.filter((x) => x.id !== id) })
      if (d) await forget(await Promise.all(d.parts.map(async (p) => (await engine()).cache.getNameFromURL(reach(p.url).url))))
    },
    async addFile(file) {
      if (new TextDecoder('latin1').decode(await file.slice(0, 4).arrayBuffer()) !== 'GGUF') throw new Error('Asaf runs models in the GGUF format. This file is something else.')
      if (/-\d{5}-of-\d{5}\.gguf$/i.test(file.name)) throw new Error('This model is split into several files. Paste its link instead, or use a single-file version.')
      await hasRoom(file.size)
      keepData()
      const id = uid()
      const done = working()
      try {
        const { cache, warm } = await engine()
        const name = `added_${id}.gguf`
        await cache.write(name, file.stream(), { originalURL: `added:${id}`, originalSize: file.size, etag: '' })
        await warm()
        saved().update({ local: [...saved().local, { id, name: modelName(file.name), size: file.size, files: [name] }] })
      } finally {
        done()
      }
    },
    async remove(id) {
      const m = saved().local.find((x) => x.id === id)
      if (!m) return
      saved().update({ local: saved().local.filter((x) => x.id !== id) })
      const e = await engine()
      await e.unload(id)
      await forget(m.files)
    },
  }
})

/** Delete files from storage, unless another model or download uses them too. */
async function forget(names: string[]) {
  const { cache } = await engine()
  const used = new Set(saved().local.flatMap((m) => m.files))
  for (const n of names) if (!used.has(n)) await cache.drop(n)
}

/** How much text a model can hold at once here. Phones have far less memory. */
export const roomFor = () => (isNative || matchMedia('(pointer: coarse)').matches ? 8192 : 16384)
