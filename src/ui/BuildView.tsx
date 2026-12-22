import { ArrowLeft, Download, ExternalLink, FilePlus2, Play, RefreshCw, Trash2, Undo2 } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { bundle } from '../builder/bundle'
import { connectPreview, PREVIEW_ALLOW, SANDBOX, type LogLine } from '../builder/runner'
import { cleanPath } from '../builder/tools'
import { safeName, saveFile, zipProject } from '../lib/files'
import { blobToDataUrl, errorText } from '../lib/util'
import type { Attachment } from '../providers/types'
import { useProjects, type Files, type Project } from '../store/projects'
import { resolveChat, useSettings } from '../store/settings'
import { MenuButton } from './App'
import { Composer, ConnectFirst, Message, ModelPicker, Spinner, useStickToEnd } from './bits'

const Editor = lazy(() => import('./Editor'))

const IDEAS = ['A budget tracker with categories and a monthly chart', 'A landing page for a neighbourhood bakery', 'A flashcard app for learning vocabulary', 'A snake game with touch controls']

export function BuildView() {
  const s = useSettings()
  const { list, current, create, ask } = useProjects()
  const project = list.find((p) => p.id === current)
  const model = resolveChat(s, s.buildModel ?? s.chatModel)
  if (project) return <Workspace key={project.id} p={project} />
  const start = (text: string, files: Attachment[] = []) => model && void ask(create(text), text, files, model)
  return (
    <div className="page">
      <header className="top"><MenuButton /><h1>Build an app</h1></header>
      {!model ? (
        <ConnectFirst what="Describe an app and Asaf writes the code, runs it and fixes its mistakes. It needs a key from a service with a chat model, such as Anthropic, OpenAI, Google, DeepSeek or OpenRouter." />
      ) : (
        <>
          <div className="scroller"><div className="thread">
            <div className="hello"><h2>Describe the app you want</h2><p>You will see it running here as it is written. Then keep asking for changes, edit the code yourself, or export it.</p></div>
            <div className="ideas">{IDEAS.map((i) => <button key={i} onClick={() => start(i)}>{i}</button>)}</div>
          </div></div>
          <Composer placeholder="I want an app that…" busy={false} onStop={() => {}} onSend={start}><ModelPicker value={model} onChange={(buildModel) => s.update({ buildModel })} /></Composer>
        </>
      )}
    </div>
  )
}

function Workspace({ p }: { p: Project }) {
  const s = useSettings()
  const store = useProjects()
  const model = resolveChat(s, s.buildModel ?? s.chatModel)
  const busy = !!store.running[p.id]
  const [pane, setPane] = useState<'chat' | 'preview' | 'code'>('chat')
  const [logs, setLogs] = useState<LogLine[]>([])
  const [error, setError] = useState('')
  const stick = useStickToEnd(p.messages, p.id)
  const last = p.messages.at(-1)
  const errors = [...new Set(logs.filter((l) => l.level === 'error').map((l) => l.text))]
  const right = pane === 'code' ? 'code' : 'preview'
  const paused = !busy && last && (last.role === 'tool' || !!last.error)

  const exportZip = async () => {
    try {
      await saveFile(`${safeName(p.name)}.zip`, await zipProject(p.files))
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <div className="page work" data-pane={pane}>
      <header className="top">
        <button className="icon" aria-label="All apps" title="All apps" onClick={() => store.open(null)}><ArrowLeft size={20} /></button>
        <h1><input aria-label="App name" value={p.name} onChange={(e) => store.rename(p.id, e.target.value)} /></h1>
        <button className="icon" aria-label="Undo the last request's changes" title="Undo the last request's changes" disabled={busy || !p.history.length} onClick={() => confirm('Put all files back to how they were before your last request?') && store.undo(p.id)}><Undo2 size={19} /></button>
        <button className="icon" aria-label="Export as zip" title="Export as zip" disabled={!Object.keys(p.files).length} onClick={() => void exportZip()}><Download size={19} /></button>
      </header>
      <div className="seg" role="group" aria-label="View">
        {(['chat', 'preview', 'code'] as const).map((x) => <button key={x} className={`seg-${x}`} aria-pressed={x === 'chat' ? pane === 'chat' : right === x && pane !== 'chat' ? true : undefined} data-wide={right === x || undefined} onClick={() => setPane(x)}>{{ chat: 'Chat', preview: 'Preview', code: 'Code' }[x]}</button>)}
      </div>
      <section className="work-chat">
        <div className="scroller" {...stick}><div className="thread">
          {p.messages.map((m) =>
            m.role === 'tool' || (m.role === 'assistant' && m !== last && !m.text && !m.reasoning && !m.changed?.length) ? null : (
              <Message key={m.id} m={m} live={busy && m === last}>
                {!!m.changed?.length && <p className="changed">Changed {m.changed.map((f, i) => <span key={f}>{i > 0 && ', '}<code>{f}</code></span>)}</p>}
              </Message>
            ),
          )}
          {busy && <p className="activity" aria-live="polite"><Spinner /> {store.activity[p.id] || 'Working'}</p>}
          {paused && model && <button className="secondary" onClick={() => void store.resume(p.id, model)}><Play size={15} /> Continue</button>}
          {error && <p className="err">{error}</p>}
        </div></div>
        {!busy && !!errors.length && model && (
          <div className="fix"><p><strong>{errors.length === 1 ? 'The app has an error' : `The app has ${errors.length} errors`}</strong> {errors[0]}</p><button className="secondary" onClick={() => void store.ask(p.id, `The preview shows these errors. Please fix them:\n\n${errors.slice(0, 10).join('\n')}`, [], model)}>Fix it</button></div>
        )}
        {model ? <Composer placeholder="Ask for a change" busy={busy} onStop={() => store.stop(p.id)} onSend={(t, f) => void store.ask(p.id, t, f, model)}><ModelPicker value={model} onChange={(buildModel) => s.update({ buildModel })} /></Composer> : <p className="note">Add an API key in Settings to keep building.</p>}
      </section>
      <section className="work-right">
        <div hidden={right !== 'preview'} className="fill"><Preview files={p.files} busy={busy} onLogs={setLogs} /></div>
        {right === 'code' && <Suspense fallback={<div className="boot"><Spinner /></div>}><Code p={p} busy={busy} /></Suspense>}
      </section>
    </div>
  )
}

function Preview({ files, busy, onLogs }: { files: Files; busy: boolean; onLogs(fn: (l: LogLine[]) => LogLine[]): void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [page, setPage] = useState<string>()
  const [run, setRun] = useState(0)
  const [full, setFull] = useState(false)
  const empty = !Object.keys(files).length

  useEffect(() => {
    if (empty) return
    let off = () => {}
    let dead = false
    // While the builder is writing, wait for a pause so half-finished files do not flash errors.
    const t = setTimeout(async () => {
      const { html, errors } = await bundle(files, page)
      if (dead || !frame.current) return
      onLogs(() => errors.map((text) => ({ level: 'error', text })))
      off = connectPreview(frame.current, html, { log: (l) => onLogs((x) => (x.length < 200 ? [...x, l] : x)), navigate: setPage })
    }, busy ? 1500 : 300)
    return () => {
      dead = true
      clearTimeout(t)
      off()
    }
  }, [files, page, run, busy, empty, onLogs])

  return (
    <div className="preview" data-full={full || undefined}>
      <div className="bar">
        <span>{page ?? 'index.html'}</span>
        <button className="icon" aria-label="Restart the app" title="Restart the app" onClick={() => (setPage(undefined), setRun((x) => x + 1))}><RefreshCw size={17} /></button>
        <button className="icon" aria-label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen' : 'Full screen'} onClick={() => setFull(!full)}><ExternalLink size={17} /></button>
      </div>
      {empty ? <div className="empty small">{busy ? <><Spinner /><p>Your app will appear here once the first files are written.</p></> : <p>Nothing to show yet. Ask for something in the chat.</p>}</div> : <iframe ref={frame} title="App preview" sandbox={SANDBOX} allow={PREVIEW_ALLOW} />}
    </div>
  )
}

function Code({ p, busy }: { p: Project; busy: boolean }) {
  const { setFile } = useProjects()
  const paths = Object.keys(p.files).sort()
  const [sel, setSel] = useState<string>()
  const [error, setError] = useState('')
  const path = sel && sel in p.files ? sel : (paths.find((x) => x === 'index.html') ?? paths[0])
  const upload = useRef<HTMLInputElement>(null)
  const act = (fn: () => void) => {
    try {
      setError('')
      fn()
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <div className="codepane">
      <div className="files">
        <div className="bar">
          <select aria-label="File" value={path ?? ''} onChange={(e) => setSel(e.target.value)}>{paths.map((x) => <option key={x}>{x}</option>)}</select>
          <button className="icon" aria-label="New file" title="New file" disabled={busy} onClick={() => act(() => { const n = prompt('File name, for example src/helpers.js'); if (!n) return; const c = cleanPath(n); if (c in p.files) throw new Error(`${c} already exists.`); setFile(p.id, c, ''); setSel(c) })}><FilePlus2 size={17} /></button>
          <button className="text" disabled={busy} onClick={() => upload.current?.click()}>Add files</button>
          <input ref={upload} type="file" multiple hidden onChange={async (e) => {
            const picked = [...(e.target.files ?? [])]
            e.target.value = ''
            for (const f of picked) {
              if (f.size > 8e6) { setError(`${f.name} is larger than 8 MB.`); continue }
              const isText = /^text\/|json|javascript|svg|xml/.test(f.type) || /\.(jsx?|tsx?|md|csv|css|html)$/.test(f.name)
              setFile(p.id, cleanPath(f.name), isText ? await f.text() : await blobToDataUrl(f))
            }
          }} />
          {path && <button className="icon" aria-label={`Delete ${path}`} title="Delete file" disabled={busy} onClick={() => confirm(`Delete ${path}?`) && setFile(p.id, path, null)}><Trash2 size={17} /></button>}
        </div>
        {error && <p className="err">{error}</p>}
      </div>
      {!path ? <div className="empty small"><p>No files yet.</p></div> : p.files[path].startsWith('data:image') ? <div className="empty small"><img src={p.files[path]} alt={path} /></div> : p.files[path].startsWith('data:') ? <div className="empty small"><p>This file cannot be shown as text.</p></div> : <Editor key={path} path={path} value={p.files[path]} readOnly={busy} onChange={(v) => setFile(p.id, path, v)} />}
    </div>
  )
}
