import { ArrowLeft, Download, Folder, FolderOpen, GitBranch, Globe, KeyRound, Lock, Play, Undo2, Zap } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import type { LogLine } from '../builder/runner'
import { canPickFolder, childFolder, openRef, pickFolder, type FolderRef } from '../workspace/folder'
import { decode, pool } from '../workspace/files'
import { safeName, saveFile, zipProject } from '../lib/files'
import { isNative } from '../lib/platform'
import { errorText } from '../lib/util'
import type { Attachment } from '../providers/types'
import { useProjects, type Files, type Project } from '../store/projects'
import { resolveChat, useSettings } from '../store/settings'
import { publicVars } from '../lib/env'
import { envFor } from '../workspace/env'
import { AddressSheet, Browser } from './Browser'
import { VariablesSheet } from './Variables'
import { MenuButton } from './App'
import { Composer, ConnectFirst, Message, Asking, ModelPicker, Ran, Sheet, Spinner, useStickToEnd } from './bits'
import { CloneSheet } from './github'
import { Preview } from './Preview'

const Code = lazy(() => import('./CodePane'))
const Terminal = lazy(() => import('./Terminal'))
const GitPane = lazy(() => import('./GitPane'))

const IDEAS = ['A budget tracker with categories and a monthly chart', 'A landing page for a neighbourhood bakery', 'A flashcard app for learning vocabulary', 'A snake game with touch controls']
const DEVICE = isNative ? 'device' : 'computer'

export function BuildView() {
  const s = useSettings()
  const { list, current, create, ask } = useProjects()
  const project = list.find((p) => p.id === current)
  const model = resolveChat(s, s.buildModel ?? s.chatModel)
  const [place, setPlace] = useState<{ parent: FolderRef; sub?: string }>()
  const [cloning, setCloning] = useState(false)
  const [asking, setAsking] = useState(false)
  const [site, setSite] = useState<string>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const importer = useRef<HTMLInputElement>(null)
  if (project) return <Workspace key={project.id} p={project} />
  if (site) return <div className="page browse"><Browser start={site} lead={<MenuButton />} onClose={() => setSite(undefined)} closeLabel="Close" /></div>

  const attempt = async (what: string, fn: () => Promise<unknown>) => {
    setError('')
    setBusy(what)
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy('')
    }
  }
  const start = (text: string, files: Attachment[] = []) =>
    model &&
    void attempt('Setting up', async () => {
      const sub = place?.sub?.trim()
      const folder = place && (sub ? await childFolder(place.parent, safeName(sub)) : place.parent)
      const id = await create(text, folder)
      setPlace(undefined)
      void ask(id, text, files, model)
    })
  const choosePlace = () =>
    attempt('', async () => {
      const parent = await pickFolder('Choose where to keep the new app')
      if (!parent) return
      const filled = (await (await openRef(parent)).list('')).some((e) => !e.name.startsWith('.'))
      setPlace({ parent, sub: filled ? 'my-app' : undefined })
    })
  const openFolder = () =>
    attempt('Reading the folder', async () => {
      const folder = await pickFolder('Open a project folder')
      if (folder) await create(folder.name, folder)
    })
  // Firefox and Safari cannot work in a folder directly, so they get a copy.
  const importCopy = (picked: File[]) =>
    attempt('Copying the folder', async () => {
      const files: Files = {}
      const skip = /(^|\/)(node_modules|\.git|\.venv|__pycache__|\.next|\.DS_Store)(\/|$)/
      const use = picked.filter((f) => !skip.test(f.webkitRelativePath) && f.size < 3e6).slice(0, 8000)
      await pool(use, 8, async (f) => {
        const path = f.webkitRelativePath.split('/').slice(1).join('/')
        const text = await decode(path, new Uint8Array(await f.arrayBuffer()))
        if (text !== null) files[path] = text
      })
      await create(picked[0].webkitRelativePath.split('/')[0], undefined, (id) => useProjects.getState().apply(id, files))
    })

  return (
    <div className="page">
      <header className="top"><MenuButton /><h1>Build</h1></header>
      <div className="scroller"><div className="thread">
        <div className="hello"><h2>What should we build?</h2><p>Describe a new app, or open code you already have and ask for changes, fixes or an explanation.</p></div>
        <div className="starts">
          <button onClick={() => (canPickFolder ? void openFolder() : importer.current?.click())} disabled={!!busy}><FolderOpen size={22} /><span><strong>Open a folder</strong><small>{canPickFolder ? `Work on a project on this ${DEVICE}` : 'Bring in a copy of a project'}</small></span></button>
          <button onClick={() => setCloning(true)} disabled={!!busy}><GitBranch size={22} /><span><strong>Clone from GitHub</strong><small>Get a repository and work on it here</small></span></button>
          <button onClick={() => setAsking(true)}><Globe size={22} /><span><strong>Open a website</strong><small>Look at a live site, or one running on your {isNative ? 'network' : 'computer'}</small></span></button>
          <input ref={(el) => { importer.current = el; el?.setAttribute('webkitdirectory', '') }} type="file" hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) void importCopy(f) }} />
        </div>
        {busy && <p className="activity"><Spinner /> {busy}</p>}
        {error && <p className="err" role="alert">{error}</p>}
        {model ? <div className="ideas">{IDEAS.map((i) => <button key={i} disabled={!!busy} onClick={() => start(i)}>{i}</button>)}</div> : <ConnectFirst offline what="To have code written for you, add a key from a service with a chat model, such as Anthropic, OpenAI, Google, DeepSeek or OpenRouter. You can already open folders, edit code and use the terminal." />}
      </div></div>
      {model && (
        <>
          {canPickFolder && (
            <div className="place">
              <Folder size={16} />
              {place ? (
                <>
                  <span>Save in <strong>{place.parent.name}</strong></span>
                  {place.sub !== undefined && <label>New folder <input value={place.sub} spellCheck={false} autoCapitalize="off" onChange={(e) => setPlace({ ...place, sub: e.target.value })} /></label>}
                  <button className="text" onClick={() => setPlace(undefined)}>Keep inside Asaf</button>
                </>
              ) : (
                <><span>New apps are kept inside Asaf</span><button className="text" onClick={() => void choosePlace()}>Choose a folder</button></>
              )}
            </div>
          )}
          <Composer placeholder="I want an app that…" busy={!!busy} onStop={() => {}} onSend={start}><ModelPicker value={model} onChange={(buildModel) => s.update({ buildModel })} /></Composer>
        </>
      )}
      {asking && <AddressSheet onGo={(url) => (setAsking(false), setSite(url))} onClose={() => setAsking(false)} />}
      {cloning && <CloneSheet onClose={() => setCloning(false)} />}
    </div>
  )
}

const PANES = ['chat', 'preview', 'code', 'terminal', 'git'] as const
type Pane = (typeof PANES)[number]
const LABEL: Record<Pane, string> = { chat: 'Chat', preview: 'Preview', code: 'Code', terminal: 'Terminal', git: 'GitHub' }

function Workspace({ p }: { p: Project }) {
  const env = JSON.stringify(publicVars(envFor(p.id)))
  const [vars, setVars] = useState(false)
  const s = useSettings()
  const store = useProjects()
  const live = store.live[p.id]
  const model = resolveChat(s, s.buildModel ?? s.chatModel)
  const busy = !!store.running[p.id]
  const [pane, setPane] = useState<Pane>('chat')
  // On wide screens chat stays on the left, so remember what the right side shows.
  const [right, setRight] = useState<Exclude<Pane, 'chat'>>('preview')
  const [logs, setLogs] = useState<LogLine[]>([])
  const [moving, setMoving] = useState(false)
  const [error, setError] = useState('')
  const stick = useStickToEnd(live?.asking ?? p.messages, p.id)
  const last = p.messages.at(-1)
  const errors = [...new Set(logs.filter((l) => l.level === 'error').map((l) => l.text))]
  const paused = !busy && last && (last.role === 'tool' || last.auto || !!last.error)
  const { sync } = store

  useEffect(() => {
    if (!p.folder) return
    const again = () => document.visibilityState === 'visible' && !useProjects.getState().running[p.id] && void sync(p.id)
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    return () => {
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', again)
    }
  }, [p.id, p.folder, sync])
  useEffect(() => {
    // A question must not sit unseen behind another tab.
    if (live?.asking) setPane('chat')
  }, [live?.asking])

  const show = useCallback((x: Pane) => {
    setPane(x)
    if (x !== 'chat') setRight(x)
  }, [])
  const attempt = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const usable = !live || live.state === 'ready'
  return (
    <div className="page work" data-pane={pane}>
      <header className="top">
        <button className="icon" aria-label="All apps" title="All apps" onClick={() => store.open(null)}><ArrowLeft size={20} /></button>
        <h1><input aria-label="App name" value={p.name} onChange={(e) => store.rename(p.id, e.target.value)} /></h1>
        <button className="icon" aria-label="Undo the last request's changes" title="Undo the last request's changes" disabled={busy || !p.undo.some((u) => Object.keys(u).length)} onClick={() => confirm('Put the files back to how they were before the last request that changed them?') && void attempt(() => store.undo(p.id))}><Undo2 size={19} /></button>
        <button className="icon" aria-label="Environment variables" title="Environment variables" onClick={() => setVars(true)}><KeyRound size={19} /></button>
        <button className="icon" aria-label="Export" title="Export" onClick={() => setMoving(true)}><Download size={19} /></button>
      </header>
      <div className="seg" role="group" aria-label="View">
        {PANES.map((x) => <button key={x} className={`seg-${x}`} aria-pressed={pane === x} data-wide={right === x || undefined} onClick={() => show(x)}>{LABEL[x]}</button>)}
      </div>
      <section className="work-chat">
        <div className="scroller" {...stick}><div className="thread">
          {!p.messages.length && usable && (
            <div className="hello small"><h2>{Object.keys(p.files).length ? 'Ready to work on this project' : 'This project is empty'}</h2><p>{Object.keys(p.files).length ? 'Ask what the code does, what is wrong with it, or for a change. You can attach pictures too.' : 'Describe what to build here.'}</p>
              {model && !!Object.keys(p.files).length && <div className="ideas">{['Explain this project to me', 'Find bugs and fix them', 'Review this code and suggest improvements'].map((t) => <button key={t} onClick={() => void store.ask(p.id, t, [], model)}>{t}</button>)}</div>}
            </div>
          )}
          {p.messages.map((m, i) => {
            const runs = m.toolCalls?.filter((c) => c.name === 'run_command' && typeof c.args.command === 'string') ?? []
            if (m.role === 'tool' || m.auto || (m.role === 'assistant' && m !== last && !m.text && !m.reasoning && !m.changed?.length && !runs.length && !m.error)) return null
            return (
              <Message key={m.id} m={m} live={busy && m === last}>
                {runs.map((c) => <Ran key={c.id} command={String(c.args.command)} result={p.messages[i + 1]?.toolResults?.find((r) => r.callId === c.id)} />)}
                {!!m.changed?.length && <p className="changed">Changed {m.changed.map((f, n) => <span key={f}>{n > 0 && ', '}<code>{f}</code></span>)}</p>}
              </Message>
            )
          })}
          {live?.asking ? <Asking a={live.asking} /> : busy && <p className="activity" aria-live="polite"><Spinner /> {store.activity[p.id] || 'Working'}</p>}
          {paused && model && <button className="secondary" onClick={() => void store.resume(p.id, model)}><Play size={15} /> Continue</button>}
          {error && <p className="err" role="alert">{error}</p>}
        </div></div>
        {!busy && !!errors.length && model && !live?.server && (
          <div className="fix"><p><strong>{errors.length === 1 ? 'The app has an error' : `The app has ${errors.length} errors`}</strong> {errors[0]}</p><button className="secondary" onClick={() => void store.ask(p.id, `The preview shows these errors. Please fix them:\n\n${errors.slice(0, 10).join('\n')}`, [], model)}>Fix it</button></div>
        )}
        {p.autoRun && <p className="auto"><Zap size={15} /> Commands run without asking. <button className="text" onClick={() => store.setAutoRun(p.id, false)}>Ask me again</button></p>}
        {p.autoMedia && <p className="auto"><Zap size={15} /> Pictures and sound are made without asking. <button className="text" onClick={() => store.setAutoMedia(p.id, false)}>Ask me again</button></p>}
        {model ? <Composer placeholder="Ask for a change" busy={busy} onStop={() => store.stop(p.id)} onSend={(t, f) => void store.ask(p.id, t, f, model)}><ModelPicker value={model} onChange={(buildModel) => s.update({ buildModel })} /></Composer> : <p className="note">Add an API key in Settings to have code written for you.</p>}
      </section>
      <section className="work-right">
        {!usable ? (
          <div className="empty small">
            {live.state === 'loading' ? <><Spinner /><p>Reading the folder</p></> : live.state === 'locked' ? <><Lock size={28} /><p>Your browser needs your permission again to use “{p.folder?.name}”.</p><button className="primary" onClick={() => void attempt(() => store.unlock(p.id))}>Reconnect folder</button></> : <><p className="err">{live.error}</p><button className="secondary" onClick={() => void store.sync(p.id)}>Try again</button></>}
          </div>
        ) : (
          <>
            <div hidden={right !== 'preview'} className="fill"><Preview files={p.files} env={env} busy={busy} server={live?.server} onServer={(server) => store.setLive(p.id, { server })} onLogs={setLogs} /></div>
            <Suspense fallback={<div className="boot"><Spinner /></div>}>
              {right === 'code' && <Code p={p} busy={busy} />}
              {right === 'terminal' && <Terminal p={p} />}
              {right === 'git' && <GitPane p={p} busy={busy} />}
            </Suspense>
          </>
        )}
      </section>
      {vars && <VariablesSheet p={p} onClose={() => setVars(false)} />}
      {moving && <ExportSheet p={p} busy={busy} onClose={() => setMoving(false)} />}
    </div>
  )
}

function ExportSheet({ p, busy, onClose }: { p: Project; busy: boolean; onClose(): void }) {
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const go = async (fn: () => Promise<unknown>) => {
    setError('')
    setWorking(true)
    try {
      if ((await fn()) !== false) onClose()
    } catch (e) {
      setError(errorText(e))
    }
    setWorking(false)
  }
  const empty = !Object.keys(p.files).length
  return (
    <Sheet title="Export" onClose={onClose}>
      <div className="keyform">
        {p.folder && <p>This project is in the folder <strong>{p.folder.path ?? p.folder.name}</strong>. Everything is saved there as it changes.</p>}
        <div className="starts one">
          {!p.folder && canPickFolder && <button disabled={busy || working} onClick={() => void go(async () => { const f = await pickFolder('Choose an empty folder'); if (!f) return false; await useProjects.getState().moveTo(p.id, f) })}><FolderOpen size={22} /><span><strong>Move to a folder on this {DEVICE}</strong><small>Asaf keeps working in it from then on</small></span></button>}
          <button disabled={empty || working} onClick={() => void go(async () => saveFile(`${safeName(p.name)}.zip`, await zipProject(p.files)))}><Download size={22} /><span><strong>Save as a zip file</strong><small>To send or open somewhere else</small></span></button>
        </div>
        {working && <p className="activity"><Spinner /> Working</p>}
        {error && <p className="err" role="alert">{error}</p>}
      </div>
    </Sheet>
  )
}
