import { working } from '../lib/background'
import { create } from 'zustand'
import { errorText, isAbort, sleep, uid } from '../lib/util'
import { HttpError, send } from '../lib/transport'
import { isNative, platform } from '../lib/platform'
import { isRelayTarget } from '../../shared/relay-hosts.js'
import { makeCtx } from '../providers'
import { MEDIA } from '../providers/media'
import { JobFailed, type MediaKind, type MediaModel, type MediaOutput, type MediaTask } from '../providers/types'
import { db } from './db'
import { findProvider, useSettings } from './settings'

export interface Asset {
  id: string
  kind: MediaKind
  type: string
  /** Set only when the file could not be saved on this device; such links usually expire. */
  url?: string
  text?: string
  prompt: string
  task: MediaTask
  provider: string
  model: string
  createdAt: number
  /** The job that made it. */
  job?: string
}

export interface Job {
  id: string
  task: MediaTask
  provider: string
  model: string
  prompt: string
  createdAt: number
  status: 'running' | 'failed'
  ref?: Record<string, string>
  progress?: number
  error?: string
}

interface MediaState {
  assets: Asset[]
  jobs: Job[]
  load(): Promise<void>
  run(task: MediaTask, model: MediaModel, prompt: string, inputs: File[], options: Record<string, string>, onStart?: (id: string) => void): Promise<void>
  cancel(id: string): void
  dismiss(id: string): void
  retryCheck(id: string): void
  /** Put something made on this device in the library. */
  add(asset: Asset, blob: Blob): Promise<void>
  remove(id: string): Promise<void>
}

const aborts = new Map<string, AbortController>()
const POLL_MS = 6000
/** Whoever asked for a job from outside the Create page, waiting for its results. */
const waiting = new Map<string, (made: Asset[]) => void>()

export const useMedia = create<MediaState>((set, get) => {
  const patchJob = async (id: string, p: Partial<Job>) => {
    set((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }))
    const j = get().jobs.find((x) => x.id === id)
    if (j) await (await db).put('jobs', j)
  }
  const drop = async (id: string) => {
    set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }))
    await (await db).delete('jobs', id)
  }
  const ctxFor = (provider: string) => {
    const def = findProvider(provider)
    const key = useSettings.getState().keys[provider]
    if (!def || key === undefined) throw new Error('This provider is no longer connected.')
    return makeCtx(def, key)
  }
  const finish = async (job: Job, outputs: MediaOutput[]) => {
    const store = await db
    const made: Asset[] = []
    for (const o of outputs) {
      const id = uid()
      const blob = o.blob ?? (o.url ? await download(o.url) : null)
      const asset: Asset = { id, kind: o.kind, type: blob?.type ?? '', prompt: job.prompt, task: job.task, provider: job.provider, model: job.model, job: job.id, createdAt: Date.now(), ...(o.text != null ? { text: o.text } : {}), ...(!blob && o.url ? { url: o.url } : {}) }
      if (blob) await store.put('blobs', blob, id)
      await store.put('assets', asset)
      set((s) => ({ assets: [asset, ...s.assets] }))
      made.push(asset)
    }
    waiting.get(job.id)?.(made)
    await drop(job.id)
  }
  const poll = async (job: Job, signal: AbortSignal) => {
    const adapter = MEDIA[job.provider]
    for (let misses = 0; ; ) {
      try {
        const r = await adapter.poll!(job.ref!, ctxFor(job.provider))
        if ('outputs' in r) return finish(job, r.outputs)
        misses = 0
        if (r.progress != null) await patchJob(job.id, { progress: Math.round(r.progress) })
      } catch (e) {
        // A dropped connection should not lose a render that is still going.
        const final = e instanceof JobFailed || (e instanceof HttpError && e.status < 500 && e.status !== 429 && e.status !== 408)
        if (final || ++misses > 20) throw e
      }
      await sleep(POLL_MS, signal)
    }
  }
  const guard = async (id: string, work: (signal: AbortSignal) => Promise<unknown>) => {
    const abort = new AbortController()
    const done = working()
    aborts.set(id, abort)
    try {
      await work(abort.signal)
    } catch (e) {
      if (isAbort(e) || abort.signal.aborted) await drop(id)
      else await patchJob(id, { status: 'failed', error: errorText(e) })
    } finally {
      aborts.delete(id)
      done()
    }
  }
  return {
    assets: [],
    jobs: [],
    async load() {
      const store = await db
      const [assets, jobs] = await Promise.all([store.getAll('assets'), store.getAll('jobs')])
      set({ assets: assets.sort((a, b) => b.createdAt - a.createdAt), jobs: jobs.sort((a, b) => b.createdAt - a.createdAt) })
      for (const j of jobs) {
        if (j.status !== 'running') continue
        if (j.ref) void guard(j.id, (signal) => poll(j, signal))
        else void patchJob(j.id, { status: 'failed', error: 'Asaf was closed before this finished. Your provider may still have charged for it.' })
      }
    },
    async run(task, model, prompt, inputs, options, onStart) {
      const job: Job = { id: uid(), task, provider: model.provider, model: model.id, prompt, createdAt: Date.now(), status: 'running' }
      set((s) => ({ jobs: [job, ...s.jobs] }))
      await (await db).put('jobs', job)
      onStart?.(job.id)
      await guard(job.id, async (signal) => {
        const r = await MEDIA[model.provider].start({ task, model, prompt, inputs, options, signal }, ctxFor(model.provider))
        if ('outputs' in r) return finish(job, r.outputs)
        job.ref = r.ref
        await patchJob(job.id, { ref: r.ref })
        await sleep(2000, signal)
        return poll(job, signal)
      })
    },
    cancel: (id) => aborts.get(id)?.abort(new DOMException('Cancelled', 'AbortError')),
    dismiss: (id) => void drop(id),
    retryCheck(id) {
      const job = get().jobs.find((j) => j.id === id)
      if (!job?.ref) return
      void patchJob(id, { status: 'running', error: undefined }).then(() => guard(id, (signal) => poll(job, signal)))
    },
    async add(asset, blob) {
      const store = await db
      await store.put('blobs', blob, asset.id)
      await store.put('assets', asset)
      set((s) => ({ assets: [asset, ...s.assets] }))
    },
    async remove(id) {
      set((s) => ({ assets: s.assets.filter((a) => a.id !== id) }))
      const store = await db
      await Promise.all([store.delete('assets', id), store.delete('blobs', id)])
    },
  }
})

/** Result links expire, so save the file now. Returns null when the file host refuses this page. */
async function download(url: string): Promise<Blob | null> {
  const direct = () => send(url, {}, { browserOk: true })
  const other = () => send(url, {}, { browserOk: false })
  const tries = platform === 'desktop' ? [direct] : isNative ? [other] : isRelayTarget(url) ? [direct, other] : [direct]
  for (const t of tries) {
    try {
      const res = await t()
      if (res.ok) return await res.blob()
    } catch {
      /* try the next route */
    }
  }
  return null
}

export const loadBlob = async (id: string) => (await db).get('blobs', id)

/** Make one file and hand it back. It is kept in the library as well. */
export async function makeMedia(task: MediaTask, model: MediaModel, prompt: string, inputs: File[], options: Record<string, string>, signal: AbortSignal): Promise<Blob> {
  const media = useMedia.getState()
  let id = ''
  let made: Asset[] = []
  const stop = () => media.cancel(id)
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', stop)
    await media.run(task, model, prompt, inputs, options, (job) => {
      id = job
      waiting.set(job, (x) => (made = x))
    })
  } finally {
    waiting.delete(id)
    signal.removeEventListener('abort', stop)
  }
  signal.throwIfAborted()
  const failed = useMedia.getState().jobs.find((j) => j.id === id)
  if (failed) {
    media.dismiss(id)
    throw new Error(failed.error ?? 'The service could not make this.')
  }
  const file = made.find((a) => a.kind !== 'text' && !a.url)
  const blob = file && (await loadBlob(file.id))
  if (!blob) throw new Error(made[0]?.text ? `The service answered with words instead: ${made[0].text.slice(0, 400)}` : 'The file was made, but this device could not download it. It is in the Library as a link.')
  return blob
}
