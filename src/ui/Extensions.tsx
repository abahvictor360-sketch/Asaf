import { ExternalLink, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { readConfig } from '../extensions/config'
import { SUGGESTED, useExtensions, type Extension, type NewExtension, type Suggestion } from '../extensions/extensions'
import { platform } from '../lib/platform'
import { errorText } from '../lib/util'
import { Sheet, Spinner } from './bits'

const KEYLESS = { name: '' }

export function ExtensionsSection() {
  const { list, update, remove, refresh } = useExtensions()
  const [adding, setAdding] = useState<'known' | 'own'>()
  const [again, setAgain] = useState<Extension>()
  return (
    <section>
      <h2>MCP servers</h2>
      <p>MCP servers extend what every model can do, such as working in Notion, looking up documentation or using your company’s own tools. Add a well-known one or your own. New chats, tasks and projects use the ones that are on.</p>
      {!!list.length && (
        <ul className="skills">{list.map((x) => (
          <li key={x.id}>
            <label><input type="checkbox" aria-label={x.name} checked={x.on} onChange={() => update(x.id, { on: !x.on })} /><span><strong>{x.name}</strong><small>{x.tools.length} {x.tools.length === 1 ? 'tool' : 'tools'}: {x.tools.map((t) => t.name).join(', ')}</small>{x.trusted && <small>Runs without asking</small>}</span></label>
            {x.trusted && <button className="text" onClick={() => update(x.id, { trusted: false })}>Ask me again</button>}
            <button className="icon" aria-label={`Reconnect ${x.name}`} title="Reconnect" onClick={() => setAgain(x)}><RefreshCw size={16} /></button>
            <button className="icon" aria-label={`Remove ${x.name}`} title="Remove" onClick={() => confirm(`Remove ${x.name}?`) && void remove(x.id)}><Trash2 size={16} /></button>
          </li>
        ))}</ul>
      )}
      <div className="row"><button className="secondary" onClick={() => setAdding('known')}><Plus size={16} /> Add MCP server</button><button className="secondary" onClick={() => setAdding('own')}><Plus size={16} /> Add custom MCP server</button></div>
      {adding && <AddSheet own={adding === 'own'} onClose={() => setAdding(undefined)} />}
      {again && <AgainSheet x={again} run={(page, signal) => refresh(again.id, page, signal)} onClose={() => setAgain(undefined)} />}
    </section>
  )
}

/** Runs a connection that may stop halfway for the person to sign in. */
function useConnecting(onDone: () => void) {
  const [busy, setBusy] = useState('')
  const [page, setPage] = useState('')
  const [error, setError] = useState('')
  const abort = useRef<AbortController>(null)
  useEffect(() => () => abort.current?.abort(), [])
  const run = async (name: string, work: (onSignIn: (page: string) => void, signal: AbortSignal) => Promise<void>) => {
    abort.current?.abort()
    const { signal } = (abort.current = new AbortController())
    setBusy(name)
    setPage('')
    setError('')
    try {
      await work(setPage, signal)
      if (!signal.aborted) onDone()
    } catch (e) {
      if (signal.aborted) return
      setError(errorText(e))
    }
    setBusy('')
    setPage('')
  }
  const stop = () => {
    abort.current?.abort()
    setBusy('')
    setPage('')
  }
  return { busy, page, error, setError, run, stop }
}

function SignIn({ name, page, onStop }: { name: string; page: string; onStop(): void }) {
  const [went, setWent] = useState(false)
  return (
    <div className="keyform">
      <p>{name} wants you to sign in. Your browser opens its page, and you allow Asaf there. Asaf never sees your password.</p>
      <div className="row"><a className={went ? 'secondary' : 'primary'} href={page} target="_blank" rel="noopener noreferrer" onClick={() => setWent(true)}>{went ? 'Open it again' : `Sign in to ${name}`} <ExternalLink size={15} /></a><button type="button" className="text" onClick={onStop}>Cancel</button></div>
      {went && <p className="activity" aria-live="polite"><Spinner /> Waiting for you to sign in</p>}
    </div>
  )
}

function AgainSheet({ x, run, onClose }: { x: Extension; run(onSignIn: (page: string) => void, signal: AbortSignal): Promise<void>; onClose(): void }) {
  const c = useConnecting(onClose)
  const start = useRef(() => void c.run(x.name, run))
  useEffect(() => start.current(), [])
  return (
    <Sheet title={`Reconnect ${x.name}`} onClose={onClose}>
      {c.page ? <SignIn name={x.name} page={c.page} onStop={onClose} /> : c.error ? <><p className="err" role="alert">{c.error}</p><p className="quiet">If its key has changed, remove it and add it again.</p></> : <p className="activity"><Spinner /> Connecting</p>}
    </Sheet>
  )
}

type Kind = 'url' | 'command' | 'paste'
const KINDS: [Kind, string][] = [['url', 'Address'], ...(platform === 'desktop' ? [['command', 'Program'] as [Kind, string]] : []), ['paste', 'Setup text']]

function AddSheet({ own, onClose }: { own: boolean; onClose(): void }) {
  const { list, add } = useExtensions()
  const [kind, setKind] = useState<Kind>('url')
  const [x, setX] = useState<NewExtension>(KEYLESS)
  /** A suggestion, or a server read from setup text. */
  const [from, setFrom] = useState<Suggestion | NewExtension>()
  const [text, setText] = useState('')
  const [found, setFound] = useState<NewExtension[]>([])
  const c = useConnecting(onClose)
  const set = (p: Partial<NewExtension>) => setX((o) => ({ ...o, ...p }))
  const install = (n: NewExtension) => void c.run(n.name, (page, signal) => add(n, page, signal))
  const choose = (s: Suggestion | NewExtension) => {
    c.setError('')
    setFrom(s)
    setKind(s.command ? 'command' : 'url')
    setX({ name: s.name, url: s.url, command: s.command, header: s.header, vars: s.vars })
  }
  const pick = (s: Suggestion) => (s.needsKey ? choose(s) : install({ name: s.name, url: s.url, command: s.command }))
  const back = () => {
    setFrom(undefined)
    setX(KEYLESS)
    setFound([])
    c.setError('')
  }
  const submit = () => {
    if (kind === 'paste') {
      c.setError('')
      try {
        const all = readConfig(text)
        if (all.length === 1) choose(all[0])
        else setFound(all)
      } catch (e) {
        c.setError(errorText(e))
      }
      return
    }
    install({ name: x.name.trim(), header: x.header?.trim() || undefined, secret: x.secret?.trim(), vars: x.vars, ...(kind === 'url' ? { url: x.url?.trim() } : { command: x.command?.trim() }) })
  }
  const known = from && 'blurb' in from ? from : undefined
  const vars = Object.keys(x.vars ?? {})
  if (c.page) return <Sheet title="Sign in" onClose={onClose}><SignIn name={c.busy} page={c.page} onStop={c.stop} /></Sheet>
  return (
    <Sheet title={own ? 'Add custom MCP server' : 'Add MCP server'} onClose={onClose}>
      <form className="keyform" onSubmit={(e) => (e.preventDefault(), submit())}>
        <p className="quiet">A server sees what models send to it. Add only ones you trust.</p>
        {!from && !own && <div className="starts one">{SUGGESTED.filter((s) => !list.some((e) => e.name === s.name)).map((s) => <button type="button" key={s.name} disabled={!!c.busy} onClick={() => pick(s)}><span><strong>{s.name}</strong><small>{s.blurb}</small></span>{c.busy === s.name && <Spinner />}</button>)}</div>}
        {!from && !!found.length && <><h3>Which one?</h3><div className="starts one">{found.map((s) => <button type="button" key={s.name} onClick={() => choose(s)}><span><strong>{s.name}</strong><small>{s.url ?? s.command}</small></span></button>)}</div></>}
        {own && !from && !found.length && <div className="seg left" role="group" aria-label="How to add it">{KINDS.map(([k, l]) => <button type="button" key={k} aria-pressed={kind === k} onClick={() => (setKind(k), c.setError(''))}>{l}</button>)}</div>}
        {own && !from && !found.length && kind === 'paste' && <label className="field"><span>Setup text from the server’s page</span><textarea required rows={7} className="code" value={text} placeholder={'{\n  "mcpServers": { … }\n}'} autoCapitalize="off" spellCheck={false} onChange={(e) => setText(e.target.value)} /></label>}
        {(own && kind !== 'paste' && !found.length) || from ? <>
          {!known && <label className="field"><span>Name</span><input required value={x.name} onChange={(e) => set({ name: e.target.value })} /></label>}
          {known ? null : kind === 'url' ? <label className="field"><span>Address</span><input required type="url" value={x.url ?? ''} placeholder="https://example.com/mcp" autoCapitalize="off" spellCheck={false} onChange={(e) => set({ url: e.target.value })} /></label> : <label className="field"><span>Command</span><input required value={x.command ?? ''} placeholder="npx -y some-mcp-server" autoCapitalize="off" spellCheck={false} onChange={(e) => set({ command: e.target.value })} /></label>}
          {vars.map((k) => <label className="field" key={k}><span>{k}</span><input type={/key|token|secret|pass|auth/i.test(k) ? 'password' : 'text'} autoComplete="off" autoCapitalize="off" spellCheck={false} value={x.vars![k]} onChange={(e) => set({ vars: { ...x.vars, [k]: e.target.value } })} /></label>)}
          {!vars.length && <label className="field"><span>{known ? `${known.name} key` : 'Key, if it needs one'}</span><input type="password" required={known?.needsKey} autoComplete="off" value={x.secret ?? ''} onChange={(e) => set({ secret: e.target.value })} /></label>}
          {!known && kind === 'url' && !vars.length && !x.secret && <p className="quiet">If it wants you to sign in, Asaf will show you where.</p>}
          {!known && !!x.secret && <label className="field"><span>{kind === 'url' ? 'Header the key goes in' : 'Variable the key goes in'}</span><input required={kind === 'command'} value={x.header ?? ''} placeholder={kind === 'url' ? 'Authorization' : 'API_KEY'} autoCapitalize="off" spellCheck={false} onChange={(e) => set({ header: e.target.value })} /></label>}
        </> : null}
        {c.error && <p className="err" role="alert">{c.error}</p>}
        <div className="row">{(from || (own && !found.length)) && <button className="primary" disabled={!!c.busy}>{c.busy ? <><Spinner /> Connecting</> : kind === 'paste' && !from ? 'Next' : 'Connect'}</button>}{known?.keyUrl && <a className="text" href={known.keyUrl} target="_blank" rel="noopener noreferrer">Get a key <ExternalLink size={14} /></a>}{(from || !!found.length) && <button type="button" className="text" onClick={back}>Back</button>}</div>
      </form>
    </Sheet>
  )
}
