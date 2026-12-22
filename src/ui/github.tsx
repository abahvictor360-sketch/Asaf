import { Check, ExternalLink, Lock } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorText } from '../lib/util'
import { useProjects } from '../store/projects'
import { useSettings } from '../store/settings'
import { childFolder, canPickFolder, pickFolder, type FolderRef } from '../workspace/folder'
import { cloneUrl, GITHUB, github, TOKEN_PAGE, type Repo } from '../workspace/github'
import { Sheet, Spinner } from './bits'

export const useLinked = () => !!useSettings((s) => s.keys[GITHUB])

export function GithubSheet({ onClose }: { onClose(): void }) {
  const { keys, setKey } = useSettings()
  const [value, setValue] = useState('')
  const [who, setWho] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const linked = !!keys[GITHUB]
  useEffect(() => {
    if (linked) github<{ login: string }>('/user').then((u) => setWho(u.login), (e) => setError(errorText(e)))
  }, [linked])
  const link = async () => {
    setBusy(true)
    setError('')
    try {
      await github('/user', { key: value.trim() })
      await setKey(GITHUB, value.trim())
      setValue('')
    } catch (e) {
      setError(errorText(e))
    }
    setBusy(false)
  }
  return (
    <Sheet title="GitHub" onClose={onClose}>
      <form className="keyform" onSubmit={(e) => (e.preventDefault(), void link())}>
        {linked ? <p className="good"><Check size={17} /> Linked{who && ` as ${who}`}. You can clone, push and pull your repositories.</p> : (
          <ol className="steps">
            <li>Open GitHub’s token page and press <strong>Generate token</strong>. The right boxes are already ticked. <a className="text" href={TOKEN_PAGE} target="_blank" rel="noopener noreferrer">Open GitHub <ExternalLink size={14} /></a></li>
            <li>Copy the token and paste it here.</li>
          </ol>
        )}
        <label className="field"><span>{linked ? 'Replace token' : 'Token'}</span><input type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} placeholder="ghp_…" /></label>
        {error && <p className="err" role="alert">{error}</p>}
        <p className="quiet">The token is kept like your API keys and is only sent to GitHub. AI models never see it.</p>
        <div className="row"><button className="primary" disabled={!value.trim() || busy}>{busy ? <><Spinner /> Checking</> : linked ? 'Replace' : 'Link GitHub'}</button>
          {linked && <button type="button" className="text danger" onClick={() => confirm('Remove your GitHub token from this device?') && void setKey(GITHUB, null).then(onClose)}>Unlink</button>}</div>
      </form>
    </Sheet>
  )
}

export function CloneSheet({ onClose }: { onClose(): void }) {
  const linked = useLinked()
  const [q, setQ] = useState('')
  const [repos, setRepos] = useState<Repo[]>()
  const [parent, setParent] = useState<FolderRef>()
  const [linking, setLinking] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (linked) github<Repo[]>('/user/repos?sort=pushed&per_page=100').then(setRepos, (e) => setError(errorText(e)))
  }, [linked])
  const clone = async (address: string) => {
    setError('')
    setBusy('Starting')
    try {
      const { url, name } = cloneUrl(address)
      const { create, git } = useProjects.getState()
      const folder = parent && (await childFolder(parent, name))
      await create(name, folder, async (id) => (await git(id)).clone(url, setBusy))
      onClose()
    } catch (e) {
      setError(errorText(e))
    }
    setBusy('')
  }
  const hits = repos?.filter((r) => r.full_name.toLowerCase().includes(q.trim().toLowerCase())) ?? []
  if (linking) return <GithubSheet onClose={() => setLinking(false)} />
  return (
    <Sheet title="Clone from GitHub" onClose={onClose}>
      <form className="keyform" onSubmit={(e) => (e.preventDefault(), void clone(q))}>
        <label className="field"><span>Repository</span><input value={q} disabled={!!busy} onChange={(e) => setQ(e.target.value)} placeholder="owner/name or an address" autoCapitalize="off" autoCorrect="off" spellCheck={false} /></label>
        {canPickFolder && <div className="row spread"><span>{parent ? <>Into a new folder in <strong>{parent.name}</strong></> : 'Kept inside Asaf'}</span><button type="button" className="text" disabled={!!busy} onClick={() => pickFolder('Choose where to put it').then((f) => f && setParent(f), (e) => setError(errorText(e)))}>{parent ? 'Change folder' : 'Choose a folder'}</button></div>}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="row"><button className="primary" disabled={!q.trim() || !!busy}>{busy ? <><Spinner /> {busy}</> : 'Clone'}</button></div>
        {linked ? !!hits.length && <div className="model-list"><h3>Your repositories</h3>{hits.slice(0, 50).map((r) => <button type="button" key={r.full_name} disabled={!!busy} onClick={() => setQ(r.full_name)}><span>{r.full_name} {r.private && <Lock size={13} aria-label="Private" />}</span>{r.description && <small>{r.description}</small>}</button>)}</div>
          : <p className="quiet">Public repositories work straight away. To see your own and push changes, <button type="button" className="text" onClick={() => setLinking(true)}>link GitHub</button></p>}
      </form>
    </Sheet>
  )
}
