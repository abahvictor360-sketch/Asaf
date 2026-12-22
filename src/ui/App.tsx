import { App as Native } from '@capacitor/app'
import { Hammer, Images, Menu, MessageCircle, Plus, Settings as Gear, Sparkles, Trash2 } from 'lucide-react'
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { isNative } from '../lib/platform'
import { useChats } from '../store/chats'
import { keepData } from '../store/db'
import { useMedia } from '../store/media'
import { useEdits } from '../store/edits'
import { useSkills } from '../skills/skills'
import { useExtensions } from '../extensions/extensions'
import { useProjects } from '../store/projects'
import { useSettings } from '../store/settings'
import { ChatView } from './ChatView'
import { Logo, Spinner } from './bits'
import { useNav, type Tab } from './nav'

const BuildView = lazy(() => import('./BuildView').then((m) => ({ default: m.BuildView })))
const CreateView = lazy(() => import('./CreateView').then((m) => ({ default: m.CreateView })))
const LibraryView = lazy(() => import('./LibraryView').then((m) => ({ default: m.LibraryView })))
const SettingsView = lazy(() => import('./SettingsView').then((m) => ({ default: m.SettingsView })))

const TABS: [Tab, string, typeof Gear][] = [
  ['chat', 'Chat', MessageCircle],
  ['build', 'Build', Hammer],
  ['create', 'Create', Sparkles],
  ['library', 'Library', Images],
  ['settings', 'Settings', Gear],
]

export function App() {
  const [error, setError] = useState('')
  const ready = useSettings((s) => s.ready)
  const theme = useSettings((s) => s.theme)
  const { tab, drawer, go, setDrawer } = useNav()

  useEffect(() => {
    // Settings first: resuming a render needs the keys.
    void (async () => {
      await useSettings.getState().load()
      await Promise.all([useSkills.getState().load(), useExtensions.getState().load()])
      await Promise.all([useEdits.getState().load(), useChats.getState().load(), useProjects.getState().load(), useMedia.getState().load()])
      keepData()
    })().catch((e) => setError(`Asaf could not open its storage on this device. ${e?.message ?? e}`))
    if (!isNative) return
    const sub = Native.addListener('backButton', () => {
      const open = document.querySelector<HTMLDialogElement>('dialog[open]')
      const nav = useNav.getState()
      if (open) open.close()
      else if (nav.drawer) nav.setDrawer(false)
      else if (nav.tab === 'build' && useProjects.getState().current) useProjects.getState().open(null)
      else if (nav.tab === 'create' && useEdits.getState().current) useEdits.getState().open(null)
      else if (nav.tab !== 'chat') nav.go('chat')
      else void Native.minimizeApp()
    })
    return () => void sub.then((s) => s.remove())
  }, [])
  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
  }, [theme])

  if (error) return <p className="fatal">{error}</p>
  if (!ready) return <div className="boot"><Logo size={56} /></div>

  return (
    <div className="shell" data-drawer={drawer || undefined}>
      <aside className="side">
        <div className="brand"><Logo size={28} /> Asaf</div>
        <nav className="side-nav" aria-label="Main">
          {TABS.map(([id, label, Icon]) => (
            <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => go(id)}><Icon size={18} /> {label}</button>
          ))}
        </nav>
        <History tab={tab} />
      </aside>
      <button className="scrim" aria-label="Close menu" tabIndex={drawer ? 0 : -1} onClick={() => setDrawer(false)} />
      <main>
        <Boundary key={tab}>
          <Suspense fallback={<div className="boot"><Spinner /></div>}>
            {tab === 'chat' ? <ChatView /> : tab === 'build' ? <BuildView /> : tab === 'create' ? <CreateView /> : tab === 'library' ? <LibraryView /> : <SettingsView />}
          </Suspense>
        </Boundary>
      </main>
      <nav className="tabs" aria-label="Main">
        {TABS.map(([id, label, Icon]) => (
          <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => go(id)}><Icon size={21} />{label}</button>
        ))}
      </nav>
    </div>
  )
}

function History({ tab }: { tab: Tab }) {
  const chats = useChats()
  const projects = useProjects()
  const { go, setDrawer } = useNav()
  const build = tab === 'build'
  const list = build ? projects.list.map((p) => ({ id: p.id, title: p.name })) : chats.list.map((c) => ({ id: c.id, title: c.title }))
  const store = build ? projects : chats
  const pick = (id: string | null) => {
    if (!build) go('chat')
    store.open(id)
    setDrawer(false)
  }
  return (
    <div className="history">
      <div className="history-head"><h2>{build ? 'Apps' : 'Chats'}</h2><button className="icon" aria-label={build ? 'New app' : 'New chat'} title={build ? 'New app' : 'New chat'} onClick={() => pick(null)}><Plus size={18} /></button></div>
      {!list.length && <p className="quiet">{build ? 'Apps you build will be listed here.' : 'Your chats will be listed here.'}</p>}
      <ul>
        {list.map((x) => (
          <li key={x.id} data-on={(tab === 'build' || tab === 'chat') && store.current === x.id || undefined}>
            <button onClick={() => pick(x.id)}>{store.running[x.id] && <Spinner />}<span>{x.title}</span></button>
            <button className="icon" aria-label={`Delete ${x.title}`} onClick={() => confirm(build && projects.list.find((p) => p.id === x.id)?.folder ? `Remove “${x.title}” from Asaf? The folder and its files stay on your device.` : `Delete “${x.title}”? This cannot be undone.`) && void store.remove(x.id)}><Trash2 size={15} /></button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function MenuButton() {
  return <button className="icon menu" aria-label="Open history" onClick={() => useNav.getState().setDrawer(true)}><Menu size={20} /></button>
}

class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError = (error: Error) => ({ error })
  render() {
    if (!this.state.error) return this.props.children
    return <div className="empty"><h1>This screen stopped working</h1><p>{this.state.error.message}</p><button className="primary" onClick={() => this.setState({ error: undefined })}>Try again</button></div>
  }
}
