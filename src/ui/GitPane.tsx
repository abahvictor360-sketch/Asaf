import { ArrowDown, ArrowUp, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { errorText } from '../lib/util'
import { safeName } from '../lib/files'
import { useProjects, type Project } from '../store/projects'
import type { Commit, Git, GitInfo } from '../workspace/git'
import { cloneUrl, github, type Repo } from '../workspace/github'
import { Spinner } from './bits'
import { GithubSheet, useLinked } from './github'

const IGNORE = 'node_modules/\ndist/\nbuild/\n.venv/\n__pycache__/\n.env\n.env.*\n!.env.example\n.DS_Store\n'

export default function GitPane({ p, busy }: { p: Project; busy: boolean }) {
  const store = useProjects()
  const linked = useLinked()
  const [info, setInfo] = useState<GitInfo>()
  const [log, setLog] = useState<Commit[]>([])
  const [message, setMessage] = useState('')
  const [work, setWork] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [linking, setLinking] = useState(false)
  const [diff, setDiff] = useState<{ path: string; text: string }>()

  const refresh = useCallback(async () => {
    try {
      const g = await useProjects.getState().git(p.id)
      const i = await g.info()
      setInfo(i)
      setLog(i.repo ? await g.log() : [])
    } catch (e) {
      setError(errorText(e))
    }
  }, [p.id])
  useEffect(() => {
    if (busy) return
    const t = setTimeout(() => void refresh(), 500)
    return () => clearTimeout(t)
  }, [p.files, busy, refresh])

  const act = async (what: string, fn: (g: Git) => Promise<string | void>) => {
    setError('')
    setNote('')
    setWork(what)
    try {
      setNote((await fn(await store.git(p.id))) ?? '')
    } catch (e) {
      setError(errorText(e))
    }
    await refresh()
    setWork('')
  }
  const showDiff = async (path: string) => {
    if (diff?.path === path) return setDiff(undefined)
    const { createTwoFilesPatch } = await import('diff')
    const now = store.list.find((x) => x.id === p.id)?.files[path]
    const old = await (await store.git(p.id)).committed(path)
    const text = now?.startsWith('data:') || (now === undefined && !old) ? 'This file cannot be shown as text.' : createTwoFilesPatch('', '', old ? new TextDecoder().decode(old) : '', now ?? '').split('\n').slice(4).join('\n')
    setDiff({ path, text })
  }
  const off = busy || !!work
  if (!info) return <div className="boot">{error ? <p className="err">{error}</p> : <Spinner />}</div>
  return (
    <div className="git scroller"><div className="git-in">
      {!linked && <div className="callout"><p>Link your GitHub account to push your work and to use private repositories.</p><button className="secondary" onClick={() => setLinking(true)}>Link GitHub</button></div>}
      {info.repo && info.remote && (
        <>
          <div className="row spread">
            <label className="branch">Branch <select value={info.branch ?? ''} disabled={off} onChange={(e) => {
              const v = e.target.value
              if (v !== '+') return void act('Switching', (g) => g.checkout(v))
              const n = prompt('Name for the new branch')?.trim().replace(/\s+/g, '-')
              if (n) void act('Making the branch', (g) => g.checkout(n, true))
            }}>{!info.branches.includes(info.branch ?? '') && <option value={info.branch ?? ''}>{info.branch ?? 'None'}</option>}{info.branches.map((b) => <option key={b}>{b}</option>)}<option value="+">New branch…</option></select></label>
            <div className="row">
              <button className="text" disabled={off} onClick={() => void act('Pulling', async (g) => { await g.pull(); return 'You have the latest version.' })}><ArrowDown size={15} /> Pull</button>
              <button className="text" disabled={off} onClick={() => void act('Pushing', async (g) => { await g.push(); return 'Pushed to GitHub.' })}><ArrowUp size={15} /> Push</button>
              <button className="icon" aria-label="Check again" title="Check again" disabled={off} onClick={() => void act('Checking', async () => {})}><RefreshCw size={16} /></button>
            </div>
          </div>
          <a className="quiet" href={info.remote.replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, '')} target="_blank" rel="noopener noreferrer">{info.remote.replace(/^https:\/\/(github\.com\/)?|^git@github\.com:|\.git$/g, '')}</a>
        </>
      )}
      {work && <p className="activity"><Spinner /> {work}</p>}
      {note && <p className="good" role="status">{note}</p>}
      {error && <p className="err" role="alert">{error}</p>}
      {(!info.repo || !info.remote) && <Publish p={p} off={off || !linked} act={act} info={info} />}
      {info.repo && (
        <section>
          <h2>{info.changes.length ? `${info.changes.length} changed ${info.changes.length === 1 ? 'file' : 'files'}` : 'No changes since the last commit'}</h2>
          <ul className="changes">{info.changes.slice(0, 300).map((c) => <li key={c.path}><button onClick={() => void showDiff(c.path)} aria-expanded={diff?.path === c.path}><span>{c.path}</span><em data-kind={c.kind}>{c.kind}</em></button>{diff?.path === c.path && <pre className="diff">{diff.text.split('\n').slice(0, 1500).map((l, i) => <span key={i} data-k={l[0] === '+' ? 'add' : l[0] === '-' ? 'cut' : l[0] === '@' ? 'at' : undefined}>{l + '\n'}</span>)}</pre>}</li>)}</ul>
          {!!info.changes.length && (
            <form className="commit" onSubmit={(e) => { e.preventDefault(); void act(info.remote ? 'Pushing' : 'Committing', async (g) => { await g.commit(message.trim()); setMessage(''); if (info.remote) { await g.push(); return 'Committed and pushed to GitHub.' } return 'Committed.' }) }}>
              <input aria-label="What changed" placeholder="What changed?" value={message} onChange={(e) => setMessage(e.target.value)} />
              <div className="row"><button className="primary" disabled={off || !message.trim() || (!!info.remote && !linked)}>{info.remote ? 'Commit and push' : 'Commit'}</button>
                {info.remote && <button type="button" className="text" disabled={off || !message.trim()} onClick={() => void act('Committing', async (g) => { await g.commit(message.trim()); setMessage(''); return 'Committed on this device.' })}>Commit only</button>}</div>
            </form>
          )}
        </section>
      )}
      {!!log.length && <section><h2>Recent commits</h2><ul className="log">{log.map((c) => <li key={c.id}><span>{c.message}</span><small>{c.author}, {new Date(c.when).toLocaleDateString()}</small></li>)}</ul></section>}
      {linking && <GithubSheet onClose={() => setLinking(false)} />}
    </div></div>
  )
}

function Publish({ p, off, act, info }: { p: Project; off: boolean; act(what: string, fn: (g: Git) => Promise<string | void>): Promise<void>; info: GitInfo }) {
  const [mode, setMode] = useState<'new' | 'old'>('new')
  const [name, setName] = useState(safeName(p.name).toLowerCase().slice(0, 60))
  const [secret, setSecret] = useState(true)
  const [url, setUrl] = useState('')
  const publish = () =>
    act('Saving to GitHub', async (g) => {
      const target = mode === 'old' ? cloneUrl(url).url : undefined
      if (!Object.hasOwn(p.files, '.gitignore')) await useProjects.getState().apply(p.id, { '.gitignore': IGNORE })
      if (!info.repo) await g.init()
      await g.commit('First version')
      const remote = target ?? (await github<Repo>('/user/repos', { method: 'POST', body: { name: name.trim(), private: secret } })).clone_url
      await g.setRemote(remote)
      await g.push()
      return 'Your project is on GitHub.'
    })
  return (
    <form className="keyform" onSubmit={(e) => (e.preventDefault(), void publish())}>
      <h2>Save this project to GitHub</h2>
      <div className="seg left" role="group" aria-label="Repository">{(['new', 'old'] as const).map((m) => <button type="button" key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m === 'new' ? 'New repository' : 'Existing, empty one'}</button>)}</div>
      {mode === 'new' ? (
        <>
          <label className="field"><span>Repository name</span><input required value={name} pattern="[\w.\-]+" title="Letters, numbers, dots, dashes and underscores" autoCapitalize="off" spellCheck={false} onChange={(e) => setName(e.target.value)} /></label>
          <label className="check"><input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} /> Private: only you and people you invite can see it</label>
        </>
      ) : (
        <label className="field"><span>Repository</span><input required value={url} placeholder="owner/name" autoCapitalize="off" spellCheck={false} onChange={(e) => setUrl(e.target.value)} /></label>
      )}
      <div className="row"><button className="primary" disabled={off || !Object.keys(p.files).length}>Save to GitHub</button></div>
    </form>
  )
}
