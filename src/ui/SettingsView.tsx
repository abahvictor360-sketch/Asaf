import { ArrowLeft, Braces, Check, CloudOff, ExternalLink, Eye, EyeOff, GitBranch, KeyRound, MessageSquareText, Palette, Plug, Plus, RefreshCw, Sparkles, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { platform } from '../lib/platform'
import { hasRelay } from '../lib/transport'
import { PROVIDERS, customDef, type ProviderDef } from '../providers/registry'
import { keysEncrypted } from '../store/secrets'
import { isConnected, useSettings } from '../store/settings'
import { Sheet, Spinner } from './bits'
import { GithubSheet, useLinked } from './github'
import { ExtensionsSection } from './Extensions'
import { useNav, type SettingsPart } from './nav'
import { OfflineSection } from './OfflineModels'
import { SkillsSection } from './Skills'
import { VariablesSection } from './Variables'

const WHERE = {
  ios: 'Keys are kept in the Keychain on this device.',
  android: 'Keys are encrypted on this device.',
  desktop: 'Keys are encrypted on this computer.',
  web: 'Keys are kept in this browser without encryption. On a shared computer, use the desktop or phone app instead.',
}

const PARTS: [SettingsPart, string, LucideIcon][] = [
  ['keys', 'API keys', KeyRound],
  ['offline', 'Offline models', CloudOff],
  ['mcp', 'MCP servers', Plug],
  ['skills', 'Skills', Sparkles],
  ['variables', 'Environment variables', Braces],
  ['github', 'GitHub', GitBranch],
  ['instructions', 'Your instructions', MessageSquareText],
  ['look', 'Appearance', Palette],
]

const reachable = (p: ProviderDef) => hasRelay || !!p.browserOk

export function SettingsView() {
  const s = useSettings()
  const [open, setOpen] = useState<ProviderDef>()
  const [adding, setAdding] = useState(false)
  const [github, setGithub] = useState(false)
  const linked = useLinked()
  const { part, setPart, go } = useNav()
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => void scroller.current?.scrollTo(0, 0), [part])
  const all = [...s.custom.map(customDef), ...PROVIDERS]
  const on = all.filter((p) => isConnected(s.keys, p.id))
  const off = all.filter((p) => !isConnected(s.keys, p.id))
  const row = (p: ProviderDef) => {
    const c = s.catalogs[p.id]
    const n = (c?.chat.length ?? 0) + (c?.media.length ?? 0)
    return (
      <li key={p.id}><button onClick={() => setOpen(p)}>
        <span><strong>{p.name}</strong><small>{p.blurb}</small></span>
        {isConnected(s.keys, p.id) ? <em><Check size={16} /> {n} models</em> : reachable(p) ? <em className="add">Add key</em> : <em>Apps only</em>}
      </button></li>
    )
  }
  const parts: Record<SettingsPart, ReactNode> = {
    keys: (
        <section>
          <h2>API keys</h2>
          <p>Your key goes straight from this device to the service it belongs to, and that service bills you. {platform === 'desktop' && !keysEncrypted ? 'This computer has no system keyring, so keys are saved without encryption.' : WHERE[platform]}{platform === 'web' && hasRelay && ' Services that refuse calls from web pages are reached through this website’s relay, which does not store keys.'}{!hasRelay && ' Services marked “Apps only” refuse calls from web pages, so they need the Android or computer app.'}</p>
          {!!on.length && <ul className="providers on">{on.map(row)}</ul>}
          <ul className="providers">{off.map(row)}<li><button onClick={() => setAdding(true)}><span><strong>Another service</strong><small>Anything that speaks the OpenAI format, including Ollama and LM Studio</small></span><em className="add"><Plus size={16} /></em></button></li></ul>
        </section>
    ),
    offline: <OfflineSection />,
    mcp: <ExtensionsSection />,
    skills: <SkillsSection />,
    variables: <VariablesSection />,
    github: (
        <section>
          <h2>GitHub</h2>
          <p>Clone your repositories into Build, and push your work back.</p>
          <ul className="providers"><li><button onClick={() => setGithub(true)}><span><strong>GitHub account</strong><small>For private repositories and pushing changes</small></span>{linked ? <em><Check size={16} /> Linked</em> : <em className="add">Link</em>}</button></li></ul>
        </section>
    ),
    instructions: (
        <section>
          <h2>Your instructions</h2>
          <p>Included at the start of every new chat and app.</p>
          <textarea id="instructions" aria-label="Your instructions" rows={4} placeholder="For example: keep answers short, and explain technical words." value={s.instructions} onChange={(e) => s.update({ instructions: e.target.value })} />
        </section>
    ),
    look: (
        <section>
          <h2>Appearance</h2>
          <div className="seg left" role="group" aria-label="Appearance">{(['system', 'light', 'dark'] as const).map((t) => <button key={t} aria-pressed={s.theme === t} onClick={() => s.update({ theme: t })}>{{ system: 'Match device', light: 'Light', dark: 'Dark' }[t]}</button>)}</div>
        </section>
    ),
  }
  return (
    <div className="page split">
      {/* Takes the place of the main menu. On phones there is no room for it, and everything is on one page. */}
      <nav className="set-menu" aria-label="Settings">
        <button className="home" onClick={() => go('chat')}><ArrowLeft size={18} /> Home</button>
        <h2>Settings</h2>
        {PARTS.map(([id, label, Icon]) => <button key={id} aria-current={part === id ? 'page' : undefined} onClick={() => setPart(id)}><Icon size={18} /> {label}</button>)}
      </nav>
      <div className="page">
        <header className="top"><h1>Settings</h1></header>
        <div className="scroller" ref={scroller}><div className="settings">{PARTS.map(([id]) => <div key={id} data-on={part === id || undefined}>{parts[id]}</div>)}</div></div>
      </div>
      {open && <KeySheet p={open} onClose={() => setOpen(undefined)} />}
      {github && <GithubSheet onClose={() => setGithub(false)} />}
      {adding && <CustomSheet onClose={() => setAdding(false)} />}
    </div>
  )
}

function KeyInput({ value, onChange, label }: { value: string; onChange(v: string): void; label: string }) {
  const [show, setShow] = useState(false)
  return (
    <label className="field"><span>{label}</span>
      <span className="secret"><input id="api-key" type={show ? 'text' : 'password'} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="icon" aria-label={show ? 'Hide key' : 'Show key'} onClick={() => setShow(!show)}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button></span>
    </label>
  )
}

function KeySheet({ p, onClose }: { p: ProviderDef; onClose(): void }) {
  const s = useSettings()
  const [key, setKey] = useState('')
  const connected = isConnected(s.keys, p.id)
  const st = s.status[p.id]
  const c = s.catalogs[p.id]
  if (!reachable(p) && !connected) return <Sheet title={p.name} onClose={onClose}><div className="keyform"><p>{p.name} refuses calls from web pages, so it does not work in the browser version. Use Asaf on Android or a computer for it.</p><p className="quiet">OpenRouter works here, and offers models from many companies with one key.</p></div></Sheet>
  return (
    <Sheet title={p.name} onClose={onClose}>
      <form className="keyform" onSubmit={async (e) => { e.preventDefault(); if (key.trim() && (await s.connect(p.id, key))) setKey('') }}>
        {connected ? <p className="good"><Check size={17} /> Connected{s.keys[p.id] && ` with the key ending in ${s.keys[p.id].slice(-4)}`}. {[c?.chat.length && `${c.chat.length} chat models`, c?.media.length && `${c.media.length} media models`].filter(Boolean).join(' and ')} available.</p> : <p>{p.blurb}.</p>}
        {!p.custom && <KeyInput label={connected ? 'Replace key' : 'API key'} value={key} onChange={setKey} />}
        {st?.error && <p className="err" role="alert">{st.error}</p>}
        {p.id === 'fal' && !connected && <p className="quiet">fal has no way to test a key for free, so it is first checked when you create something.</p>}
        <div className="row">
          {!p.custom && <button className="primary" disabled={!key.trim() || st?.busy}>{st?.busy ? <><Spinner /> Checking</> : 'Check and save'}</button>}
          {p.keyUrl && <a className="text" href={p.keyUrl} target="_blank" rel="noopener noreferrer">Get a key <ExternalLink size={14} /></a>}
          {connected && <button type="button" className="text" disabled={st?.busy} onClick={() => void s.refresh(p.id)}><RefreshCw size={14} /> Update models</button>}
          {connected && <button type="button" className="text danger" onClick={() => { if (confirm(`Remove your ${p.name} key from this device?`)) void s.disconnect(p.id).then(onClose) }}>Remove key</button>}
        </div>
      </form>
    </Sheet>
  )
}

function CustomSheet({ onClose }: { onClose(): void }) {
  const s = useSettings()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const st = s.status.custom
  return (
    <Sheet title="Another service" onClose={onClose}>
      <form className="keyform" onSubmit={async (e) => { e.preventDefault(); setBusy(true); const ok = await s.addCustom(name.trim(), url.trim(), key.trim()); setBusy(false); if (ok) onClose() }}>
        <label className="field"><span>Name</span><input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Ollama" /></label>
        <label className="field"><span>Address</span><input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:11434/v1" autoCapitalize="off" spellCheck={false} /></label>
        <KeyInput label="API key, if it needs one" value={key} onChange={setKey} />
        {st?.error && <p className="err" role="alert">{st.error}</p>}
        <div className="row"><button className="primary" disabled={busy}>{busy ? <><Spinner /> Checking</> : 'Check and save'}</button></div>
      </form>
    </Sheet>
  )
}
