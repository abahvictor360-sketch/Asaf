import { create } from 'zustand'
import { askFirst, runLoop, type Ask, type Outcome } from '../agent/loop'
import { extPrompt, extTools } from '../extensions/extensions'
import { hideValues } from '../lib/env'
import { fieldsFor } from '../providers/media'
import { envFor, saveVars } from '../workspace/env'
import { makeMedia } from './media'
import { builderSystem, doing, runTool, TOOLS, type Place } from '../builder/tools'
import { desk, platform } from '../lib/platform'
import { errorText, uid } from '../lib/util'
import type { Studio } from '../builder/media'
import type { Attachment, ChatMessage, ModelInfo, ToolDef } from '../providers/types'
import { skillPrompt, skillTools } from '../skills/skills'
import { appFolder, dropAppFolder } from '../workspace/appfolder'
import { diffFiles, emptyScan, encode, scan, type Scan } from '../workspace/files'
import { NeedsPermission, openRef, reconnect, type Folder, type FolderRef } from '../workspace/folder'
import { openGit, type Git } from '../workspace/git'
import { runShell, type ShellHost } from '../workspace/shell'
import { db } from './db'
import { findProvider, mediaModels, useSettings } from './settings'

/** path -> contents. Binary files are stored as data: links. */
export type Files = Record<string, string>
type Changes = Record<string, string | null>

export interface Project {
  id: string
  name: string
  /** For projects in a real folder this is a live copy, and is not saved. */
  files: Files
  folder?: FolderRef
  messages: ChatMessage[]
  /** Fixed at the start, like a chat's. */
  system: string
  tools: ToolDef[]
  /** How changed files were before each recent request, newest last. */
  undo: Changes[]
  /** The person said commands may run without asking. */
  autoRun?: boolean
  /** The person said pictures and sound may be made without asking. */
  autoMedia?: boolean
  updatedAt: number
}

/** What is going on right now. Never saved. */
export interface Live {
  state: 'ready' | 'loading' | 'locked' | 'lost'
  error?: string
  skipped: Record<string, number>
  partial: boolean
  /** A command waiting for the person's yes or no. */
  asking?: Ask
  /** Address of a development server that is running. */
  server?: string
}
const FRESH: Live = { state: 'ready', skipped: {}, partial: false }

interface Projects {
  list: Project[]
  current: string | null
  running: Record<string, AbortController>
  /** What the builder is doing right now, e.g. "Writing app.js". */
  activity: Record<string, string>
  live: Record<string, Live>
  load(): Promise<void>
  open(id: string | null): void
  /** `fill` puts the first files in, for example by cloning. If it fails the project is dropped. */
  create(name: string, folder?: FolderRef, fill?: (id: string) => Promise<void>): Promise<string>
  /** Read the folder again. Called when something outside Asaf may have changed it. */
  sync(id: string): Promise<void>
  unlock(id: string): Promise<void>
  ask(id: string, text: string, attachments: Attachment[], model: ModelInfo): Promise<void>
  resume(id: string, model: ModelInfo): Promise<void>
  stop(id: string): void
  undo(id: string): Promise<void>
  apply(id: string, changes: Changes): Promise<void>
  moveTo(id: string, folder: FolderRef): Promise<void>
  git(id: string): Promise<Git>
  shell(id: string): ShellHost
  setLive(id: string, p: Partial<Live>): void
  setAutoRun(id: string, on: boolean): void
  setAutoMedia(id: string, on: boolean): void
  rename(id: string, name: string): void
  remove(id: string): Promise<void>
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** Per project: the open folder, the last scan, and writes on their way to disk. */
interface Desk {
  folder?: Promise<Folder & { settle?(): void }>
  scan: Scan
  waiting: Map<string, string | null>
  writing: Promise<void>
  shell?: ShellHost
}
const desks = new Map<string, Desk>()
const deskOf = (id: string) => {
  let d = desks.get(id)
  if (!d) desks.set(id, (d = { scan: emptyScan(), waiting: new Map(), writing: Promise.resolve() }))
  return d
}
export const serverIn = (text: string) => /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}[^\s'"\x1b]*/.exec(text)?.[0].replace(/0\.0\.0\.0|\[::1?\]|127\.0\.0\.1/, 'localhost')

export const useProjects = create<Projects>((set, get) => {
  const find = (id: string) => get().list.find((p) => p.id === id)
  const save = (id: string, wait = 400) => {
    clearTimeout(saveTimers.get(id))
    saveTimers.set(
      id,
      setTimeout(async () => {
        const p = find(id)
        if (p) await (await db).put('projects', p.folder ? { ...p, files: {} } : p)
      }, wait),
    )
  }
  const patch = (id: string, fn: (p: Project) => Partial<Project>) => {
    set((s) => ({ list: s.list.map((p) => (p.id === id ? { ...p, ...fn(p), updatedAt: Date.now() } : p)) }))
    save(id)
  }
  const setLive = (id: string, p: Partial<Live>) => set((s) => ({ live: { ...s.live, [id]: { ...(s.live[id] ?? FRESH), ...p } } }))
  const merge = (files: Files, c: Changes) => {
    const next = { ...files }
    for (const [p, v] of Object.entries(c)) {
      if (v === null) delete next[p]
      else next[p] = v
    }
    return next
  }
  const folderOf = (id: string) => {
    const d = deskOf(id)
    const p = find(id)!
    d.folder ??= p.folder ? openRef(p.folder) : appFolder(id, () => find(id)?.files ?? {}, (c) => patch(id, (x) => ({ files: merge(x.files, c) })))
    d.folder.catch(() => (d.folder = undefined))
    return d.folder
  }
  /** Send waiting changes to disk, in order. */
  const flush = (id: string): Promise<void> => {
    const d = deskOf(id)
    return (d.writing = d.writing
      .catch(() => {})
      .then(async () => {
        if (!d.waiting.size) return
        const batch = [...d.waiting]
        d.waiting.clear()
        const f = await folderOf(id)
        for (const [path, c] of batch) {
          delete d.scan.seen[path]
          if (c === null) await f.remove(path)
          else await f.write(path, encode(c))
        }
      }))
  }
  const apply = async (id: string, changes: Changes) => {
    const p = find(id)
    if (!p) return
    patch(id, (x) => ({ files: merge(x.files, changes) }))
    if (!p.folder) return
    const d = deskOf(id)
    for (const [k, v] of Object.entries(changes)) d.waiting.set(k, v)
    try {
      await flush(id)
    } catch (e) {
      // Show what is really on disk rather than what was meant to be.
      void sync(id)
      throw new Error(`Could not save to the folder: ${errorText(e)}`)
    }
  }
  /** Remember how files were, so the whole request can be undone. */
  const remember = (id: string, before: Files, changes: Changes) =>
    patch(id, (p) => {
      if (!p.undo.length) return {}
      const last = { ...p.undo.at(-1)! }
      let size = 0
      for (const k of Object.keys(changes)) if (!Object.hasOwn(last, k) && (size += before[k]?.length ?? 0) < 20e6) last[k] = before[k] ?? null
      return { undo: [...p.undo.slice(0, -1), last] }
    })
  const sync = async (id: string) => {
    const p = find(id)
    if (!p?.folder) return
    const d = deskOf(id)
    if (!Object.keys(p.files).length) setLive(id, { state: 'loading' })
    try {
      await flush(id)
      const f = await folderOf(id)
      const next = await scan(f, { ...d.scan, files: find(id)?.files ?? {} })
      // Typing while the scan ran must win over what the scan saw.
      for (const [k, v] of d.waiting) {
        delete next.seen[k]
        if (v === null) delete next.files[k]
        else next.files[k] = v
      }
      d.scan = next
      if (Object.keys(diffFiles(find(id)?.files ?? {}, next.files)).length) set((s) => ({ list: s.list.map((x) => (x.id === id ? { ...x, files: next.files } : x)) }))
      setLive(id, { state: 'ready', error: undefined, skipped: next.skipped, partial: next.partial })
    } catch (e) {
      d.folder = undefined
      setLive(id, e instanceof NeedsPermission ? { state: 'locked' } : { state: 'lost', error: errorText(e) })
    }
  }
  const allowed = async (id: string, command: string, why: string | undefined, publishes: boolean, signal: AbortSignal) => {
    const a = await askFirst((asking) => setLive(id, { asking }), { title: 'Run this command?', command, why, yes: 'Run once', ...(publishes ? {} : { always: 'Always run here' }) }, signal)
    if (a === 'always') patch(id, () => ({ autoRun: true }))
    return a !== 'no'
  }
  const onComputer = (p: Project) => platform === 'desktop' && p.folder?.kind === 'desktop'

  const exec = async (id: string, command: string, o: { why?: string; background?: boolean; timeout?: number }, signal: AbortSignal): Promise<Outcome> => {
    const p = find(id)!
    const real = onComputer(p)
    // Sending work to GitHub always needs a yes. On a computer, so does everything until told otherwise.
    const publishes = /\bgit\b[^|;&\n]*\bpush\b|\bgh\s|\b(npm|yarn|pnpm)\s+publish\b/.test(command)
    if ((publishes || (real && !p.autoRun)) && !(await allowed(id, command, o.why, publishes, signal))) {
      return { output: signal.aborted ? 'The user stopped the work.' : 'The user said no to this command. Do not try it again another way; continue without it or ask what they would prefer.', isError: true }
    }
    await flush(id)
    const before = find(id)?.files ?? {}
    let output: string
    let bad = false
    if (real) {
      const key = uid()
      const stop = () => void desk('kill', key)
      signal.addEventListener('abort', stop)
      try {
        const r = await desk<{ output: string; code: number | null; timedOut?: boolean; running?: boolean }>('exec', p.folder!.id, command, { timeout: o.background ? 8000 : o.timeout, background: o.background, key, vars: envFor(id) })
        const clean = r.output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g, '')
        output = `${clean.length > 40_000 ? `${clean.slice(0, 15_000)}\n… (cut) …\n${clean.slice(-25_000)}` : clean}\n${r.running ? '(still running in the background)' : r.timedOut ? `(stopped after ${o.timeout! / 1000} seconds)` : `(exit code ${r.code})`}`
        bad = !!r.timedOut || !!r.code
        const server = r.running && serverIn(clean)
        if (server) setLive(id, { server })
      } finally {
        signal.removeEventListener('abort', stop)
      }
      await sync(id)
    } else {
      const r = await runShell(shell(id), command, signal)
      output = `${r.output.slice(0, 40_000)}\n(exit code ${r.code})`
      bad = r.code !== 0
    }
    const changes = diffFiles(before, find(id)?.files ?? {})
    remember(id, before, changes)
    const names = Object.keys(changes)
    return { output: output.trim(), isError: bad, changed: names.length > 12 ? [`${names.length} files`] : names }
  }

  const shell = (id: string): ShellHost => {
    const d = deskOf(id)
    return (d.shell ??= {
      files: () => find(id)?.files ?? {},
      async apply(changes, folders) {
        await apply(id, changes)
        if (!folders.length || !find(id)?.folder) return
        const f = await folderOf(id)
        for (const x of folders) await f.mkdir(x)
      },
      git: () => git(id),
      env: () => envFor(id),
      reload: () => sync(id),
    })
  }
  const git = async (id: string): Promise<Git> => {
    await flush(id)
    const f = await folderOf(id)
    const g = await openGit(f, find(id)?.folder)
    // Clone, pull and switching branches change files behind our back.
    const after =
      <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
      async (...a: A) => {
        try {
          return await fn(...a)
        } finally {
          f.settle?.()
          await sync(id)
        }
      }
    return { ...g, clone: after(g.clone), pull: after(g.pull), checkout: after(g.checkout) }
  }

  const studio = (id: string, signal: AbortSignal): Studio => ({
    pick(task) {
      const s = useSettings.getState()
      const all = mediaModels(s, task)
      const ref = s.mediaModel[task]
      const model = all.find((m) => m.id === ref?.id && m.provider === ref.provider) ?? all[0]
      return model && { model, service: findProvider(model.provider)?.name ?? model.provider, fields: fieldsFor(model, task) }
    },
    make: makeMedia,
    async agree(q, costly) {
      if (!costly && find(id)?.autoMedia) return true
      const a = await askFirst((asking) => setLive(id, { asking }), { ...q, ...(costly ? {} : { always: 'Always make pictures and sound here' }) }, signal)
      if (a === 'always') patch(id, () => ({ autoMedia: true }))
      return a !== 'no'
    },
    attached: () => (find(id)?.messages ?? []).flatMap((m) => (m.role === 'user' && !m.auto ? (m.attachments ?? []) : [])).filter((x) => x.type.startsWith('image/')),
  })

  const work = async (id: string, model: ModelInfo) => {
    const abort = new AbortController()
    set((s) => ({ running: { ...s.running, [id]: abort } }))
    try {
      await sync(id)
      const live = get().live[id] ?? FRESH
      if (live.state !== 'ready') throw new Error(live.error ?? 'Asaf cannot open this folder right now.')
      const p = find(id)!
      await runLoop({
        model,
        signal: abort.signal,
        system: p.system,
        tools: p.tools,
        messages: () => find(id)?.messages,
        set: (fn) => patch(id, (x) => ({ messages: fn(x.messages) })),
        activity: (a) => set((s) => ({ activity: { ...s.activity, [id]: a } })),
        doing,
        async run(call) {
          const vars = envFor(id)
          const r = await runTool(call, {
            files: () => find(id)?.files ?? {},
            skipped: () => get().live[id]?.skipped ?? {},
            partial: () => !!get().live[id]?.partial,
            async apply(changes) {
              remember(id, find(id)?.files ?? {}, changes)
              await apply(id, changes)
            },
            env: () => vars,
            studio: studio(id, abort.signal),
            ask: (asking) => setLive(id, { asking }),
            signal: abort.signal,
            exec: (command, o) => exec(id, command, o, abort.signal),
            skillNote: onComputer(p) ? 'The skill’s files, including any scripts, are in this folder: {dir}. Run scripts from there with run_command.' : 'While run_command works, the skill’s files are in the project at .asaf-skills/{name}/ and disappear afterwards. Run its scripts from the project folder, for example: python .asaf-skills/{name}/scripts/example.py. Only Python and browser-style JavaScript can run.',
          })
          return { ...r, output: hideValues(r.output, vars) }
        },
      })
    } catch (e) {
      patch(id, (p) => ({ messages: [...p.messages, { id: uid(), role: 'assistant', text: '', error: errorText(e) }] }))
    } finally {
      set((s) => {
        const { [id]: _, ...running } = s.running
        return { running, activity: { ...s.activity, [id]: '' } }
      })
      save(id, 0)
    }
  }

  const describe = async (folder: FolderRef | undefined, opened: boolean) => {
    let place: Place = folder ? { kind: 'folder', name: folder.name } : { kind: 'app' }
    if (folder?.kind === 'desktop') {
      const i = await desk<{ path: string; platform: string; shell: string }>('info', folder.id)
      place = { kind: 'computer', os: i.platform, shell: i.shell, path: i.path }
    }
    const extra = useSettings.getState().instructions
    return { system: [builderSystem(place, opened), extra && `The user's standing instructions:\n${extra}`, skillPrompt(), extPrompt()].filter(Boolean).join('\n\n'), tools: [...TOOLS, ...skillTools(), ...extTools()] }
  }

  return {
    list: [],
    current: null,
    running: {},
    activity: {},
    live: {},
    async load() {
      const saved = (await (await db).getAll('projects')) as (Project & { history?: unknown })[]
      const list: Project[] = []
      for (const { history: _, ...p } of saved) {
        if (p.tools) list.push(p)
        // From before folders and the terminal. The model's own record of a turn is tied to the old setup, so drop it.
        else list.push({ ...p, ...(await describe(undefined, true)), undo: [], messages: p.messages.map(({ raw: _raw, ...m }) => m) })
      }
      set({ list: list.sort((a, b) => b.updatedAt - a.updatedAt) })
    },
    open(current) {
      set({ current })
      if (current) void sync(current)
    },
    async create(name, folder, fill) {
      const same = folder && get().list.find((p) => p.folder?.kind === folder.kind && p.folder.id === folder.id)
      if (same) {
        get().open(same.id)
        return same.id
      }
      const id = uid()
      const p: Project = { id, name: name.replace(/\s+/g, ' ').slice(0, 60) || 'New app', files: {}, ...(folder ? { folder } : {}), messages: [], system: '', tools: [], undo: [], updatedAt: Date.now() }
      set((s) => ({ list: [p, ...s.list] }))
      try {
        await fill?.(id)
      } catch (e) {
        await get().remove(id)
        throw e
      }
      await sync(id)
      const described = await describe(folder, Object.keys(find(id)!.files).length > 0)
      patch(id, () => described)
      set({ current: id })
      return id
    },
    sync,
    async unlock(id) {
      const p = find(id)
      if (p?.folder) await reconnect(p.folder)
      await sync(id)
    },
    async ask(id, text, attachments, model) {
      if (get().running[id]) return
      patch(id, (p) => ({ messages: [...p.messages, { id: uid(), role: 'user', text, attachments }], undo: [...p.undo, {}].slice(-10) }))
      await work(id, model)
    },
    async resume(id, model) {
      if (!get().running[id]) await work(id, model)
    },
    stop: (id) => get().running[id]?.abort(),
    async undo(id) {
      if (get().running[id]) return
      const p = find(id)
      const last = p?.undo.findLast((u) => Object.keys(u).length)
      if (!p || !last) return
      patch(id, (x) => ({
        undo: x.undo.slice(0, x.undo.indexOf(last)),
        // Tell the model too, or it would keep working from the files it remembers.
        messages: [...x.messages, { id: uid(), role: 'user', text: 'I undid your last set of changes. The project files are back to how they were before that request. Read files again before editing them.' }],
      }))
      await apply(id, last)
    },
    apply,
    async moveTo(id, folder) {
      const p = find(id)!
      const from = await folderOf(id)
      const to = await openRef(folder)
      if ((await to.list('')).length) throw new Error('This folder already has files in it. Choose an empty one, or make a new folder.')
      const copy = async (dir: string) => {
        for (const e of await from.list(dir)) {
          const path = dir ? `${dir}/${e.name}` : e.name
          if (e.dir) await copy(path)
          else await to.write(path, await from.read(path))
        }
      }
      await copy('')
      desks.delete(id)
      // Commands and paths work differently now, so the model gets fresh instructions.
      const described = await describe(folder, true)
      patch(id, () => ({ folder, ...described, messages: p.messages.map(({ raw: _, ...m }) => m) }))
      await sync(id)
      await dropAppFolder(id)
    },
    git,
    shell,
    setLive,
    setAutoMedia: (id, on) => patch(id, () => ({ autoMedia: on })),
    setAutoRun: (id, on) => patch(id, () => ({ autoRun: on })),
    rename: (id, name) => patch(id, () => ({ name })),
    async remove(id) {
      get().running[id]?.abort()
      clearTimeout(saveTimers.get(id))
      const p = find(id)
      await saveVars(id, {})
      set((s) => ({ list: s.list.filter((x) => x.id !== id), current: s.current === id ? null : s.current }))
      desks.delete(id)
      const store = await db
      await store.delete('projects', id)
      // The folder on the device is the person's own and is never deleted.
      if (p?.folder?.kind === 'web') await store.delete('kv', `folder:${p.folder.id}`)
      if (!p?.folder) await dropAppFolder(id)
    },
  }
})
