import { create } from 'zustand'
import { uid } from '../lib/util'
import type { MediaModel, MediaTask } from '../providers/types'
import { db } from './db'
import { useMedia } from './media'

/** A picture, video or sound given with a request. The file itself is in this device's storage. */
export interface Ref {
  blob: string
  name: string
  type: string
}
/** One request. What came of it is found by its job: still running, failed, or in the library. */
export interface Turn {
  id: string
  job: string
  task: MediaTask
  prompt: string
  refs: Ref[]
  model: MediaModel
  options: Record<string, string>
}
export interface Creation {
  id: string
  title: string
  turns: Turn[]
  updatedAt: number
}

interface Creations {
  list: Creation[]
  current: string | null
  load(): Promise<void>
  open(id: string | null): void
  /** Start making something, in the open conversation or a new one. */
  ask(task: MediaTask, model: MediaModel, prompt: string, files: File[], options: Record<string, string>, title: string): Promise<void>
  again(id: string, turn: Turn): Promise<void>
  remove(id: string): Promise<void>
}

export const filesOf = async (refs: Ref[]) => {
  const store = await db
  const files = await Promise.all(refs.map(async (r) => [r, await store.get('blobs', r.blob)] as const))
  return files.flatMap(([r, b]) => (b ? [new File([b], r.name, { type: r.type })] : []))
}

export const useCreations = create<Creations>((set, get) => {
  const save = async (c: Creation) => {
    set((s) => ({ list: [c, ...s.list.filter((x) => x.id !== c.id)] }))
    await (await db).put('creations', c)
  }
  const add = (id: string, title: string, turn: Omit<Turn, 'id' | 'job'>, files: File[]) =>
    new Promise<void>((started, failed) => {
      void useMedia
        .getState()
        .run(turn.task, turn.model, turn.prompt, files, turn.options, (job) => {
          const old = get().list.find((c) => c.id === id)
          save({ id, title: old?.title ?? title, turns: [...(old?.turns ?? []), { ...turn, id: uid(), job }], updatedAt: Date.now() }).then(started, failed)
        })
        .catch(failed)
    })
  return {
    list: [],
    current: null,
    async load() {
      set({ list: (await (await db).getAll('creations')).sort((a, b) => b.updatedAt - a.updatedAt) })
    },
    open: (current) => set({ current }),
    async ask(task, model, prompt, files, options, title) {
      const store = await db
      const refs: Ref[] = files.map((f) => ({ blob: `ref-${uid()}`, name: f.name, type: f.type }))
      await Promise.all(refs.map((r, i) => store.put('blobs', new Blob([files[i]], { type: files[i].type }), r.blob)))
      const id = get().current ?? uid()
      await add(id, title, { task, model, prompt, refs, options }, files)
      set({ current: id })
    },
    async again(id, turn) {
      const { task, model, prompt, refs, options } = turn
      const files = await filesOf(refs)
      if (files.length < refs.length) throw new Error('The files for this request are no longer on this device. Add them again.')
      await add(id, '', { task, model, prompt, refs, options }, files)
    },
    async remove(id) {
      const c = get().list.find((x) => x.id === id)
      set((s) => ({ list: s.list.filter((x) => x.id !== id), current: s.current === id ? null : s.current }))
      const store = await db
      const media = useMedia.getState()
      for (const t of c?.turns ?? []) {
        const job = media.jobs.find((j) => j.id === t.job)
        if (job) (job.status === 'running' ? media.cancel : media.dismiss)(job.id)
      }
      await Promise.all([store.delete('creations', id), ...(c?.turns ?? []).flatMap((t) => t.refs.map((r) => store.delete('blobs', r.blob)))])
    },
  }
})
