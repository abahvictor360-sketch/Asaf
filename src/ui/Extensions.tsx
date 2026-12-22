import { ExternalLink, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { SUGGESTED, useExtensions, type NewExtension, type Suggestion } from '../extensions/extensions'
import { platform } from '../lib/platform'
import { errorText } from '../lib/util'
import { Sheet, Spinner } from './bits'

export function ExtensionsSection() {
  const { list, update, remove } = useExtensions()
  const [adding, setAdding] = useState(false)
  return (
    <section>
      <h2>Extensions</h2>
      <p>Extensions give every model new abilities, such as explaining a project, looking up documentation or using another app. Any MCP server works, the kind made for Claude, ChatGPT and others. New chats, tasks and projects use the ones that are on.</p>
      {!!list.length && (
        <ul className="skills">{list.map((x) => (
          <li key={x.id}>
            <label><input type="checkbox" aria-label={x.name} checked={x.on} onChange={() => update(x.id, { on: !x.on })} /><span><strong>{x.name}</strong><small>{x.tools.length} {x.tools.length === 1 ? 'tool' : 'tools'}: {x.tools.map((t) => t.name).join(', ')}</small>{x.trusted && <small>Runs without asking</small>}</span></label>
            {x.trusted && <button className="text" onClick={() => update(x.id, { trusted: false })}>Ask me again</button>}
            <button className="icon" aria-label={`Remove ${x.name}`} title="Remove" onClick={() => confirm(`Remove the extension ${x.name}?`) && void remove(x.id)}><Trash2 size={16} /></button>
          </li>
        ))}</ul>
      )}
      <button className="secondary" onClick={() => setAdding(true)}><Plus size={16} /> Add extension</button>
      {adding && <AddSheet onClose={() => setAdding(false)} />}
    </section>
  )
}

function AddSheet({ onClose }: { onClose(): void }) {
  const { list, add } = useExtensions()
  const [kind, setKind] = useState<'url' | 'command'>('url')
  const [x, setX] = useState<NewExtension>({ name: '' })
  const [from, setFrom] = useState<Suggestion>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const set = (p: Partial<NewExtension>) => setX((o) => ({ ...o, ...p }))
  const install = async (n: NewExtension) => {
    setBusy(n.name)
    setError('')
    try {
      await add(n)
      onClose()
    } catch (e) {
      setError(errorText(e))
    }
    setBusy('')
  }
  const pick = (s: Suggestion) => {
    if (!s.needsKey) return void install({ name: s.name, url: s.url, command: s.command })
    setFrom(s)
    setKind('url')
    setX({ name: s.name, url: s.url, header: s.header })
  }
  return (
    <Sheet title="Add extension" onClose={onClose}>
      <form className="keyform" onSubmit={(e) => (e.preventDefault(), void install({ name: x.name.trim(), header: x.header?.trim() || undefined, secret: x.secret?.trim(), ...(kind === 'url' ? { url: x.url?.trim() } : { command: x.command?.trim() }) }))}>
        <p className="quiet">An extension sees what models send to it. Add only ones you trust.</p>
        {!from && <div className="starts one">{SUGGESTED.filter((s) => !list.some((e) => e.name === s.name)).map((s) => <button type="button" key={s.name} disabled={!!busy} onClick={() => pick(s)}><span><strong>{s.name}</strong><small>{s.blurb}</small></span>{busy === s.name && <Spinner />}</button>)}</div>}
        {!from && <h3>Another one</h3>}
        {platform === 'desktop' && !from && <div className="seg left" role="group" aria-label="Kind">{(['url', 'command'] as const).map((k) => <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{k === 'url' ? 'On the internet' : 'On this computer'}</button>)}</div>}
        {!from && <label className="field"><span>Name</span><input required value={x.name} onChange={(e) => set({ name: e.target.value })} /></label>}
        {from ? null : kind === 'url' ? <label className="field"><span>Address</span><input required type="url" value={x.url ?? ''} placeholder="https://example.com/mcp" autoCapitalize="off" spellCheck={false} onChange={(e) => set({ url: e.target.value })} /></label> : <label className="field"><span>Command</span><input required value={x.command ?? ''} placeholder="npx -y some-mcp-server" autoCapitalize="off" spellCheck={false} onChange={(e) => set({ command: e.target.value })} /></label>}
        <label className="field"><span>{from ? `${from.name} key` : 'Key, if it needs one'}</span><input type="password" required={from?.needsKey} autoComplete="off" value={x.secret ?? ''} onChange={(e) => set({ secret: e.target.value })} /></label>
        {!from && !!x.secret && <label className="field"><span>{kind === 'url' ? 'Header the key goes in' : 'Variable the key goes in'}</span><input required={kind === 'command'} value={x.header ?? ''} placeholder={kind === 'url' ? 'Authorization' : 'API_KEY'} autoCapitalize="off" spellCheck={false} onChange={(e) => set({ header: e.target.value })} /></label>}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="row"><button className="primary" disabled={!!busy}>{busy ? <><Spinner /> Connecting</> : 'Connect'}</button>{from?.keyUrl && <a className="text" href={from.keyUrl} target="_blank" rel="noopener noreferrer">Get a key <ExternalLink size={14} /></a>}{from && <button type="button" className="text" onClick={() => (setFrom(undefined), setX({ name: '' }), setError(''))}>Back</button>}</div>
      </form>
    </Sheet>
  )
}
