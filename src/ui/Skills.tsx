import { FileArchive, Folder, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { isNative } from '../lib/platform'
import { errorText } from '../lib/util'
import { skillsFromFiles, skillsFromRepo, useSkills, type Found } from '../skills/skills'
import { Sheet, Spinner } from './bits'

export function SkillsSection() {
  const { list, toggle, remove } = useSkills()
  const [adding, setAdding] = useState(false)
  return (
    <section>
      <h2>Skills</h2>
      <p>Skills teach a model how to do a job your way. Skills made for Claude, ChatGPT and other assistants work here with every model. New chats, projects and video edits use the ones that are on.</p>
      {!!list.length && (
        <ul className="skills">{list.map((s) => (
          <li key={s.id}>
            <label><input type="checkbox" checked={s.on} onChange={() => toggle(s.id)} /><span><strong>{s.name}</strong><small>{s.description}</small><small>From {s.source}</small></span></label>
            <button className="icon" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => confirm(`Remove the skill ${s.name}?`) && remove(s.id)}><Trash2 size={16} /></button>
          </li>
        ))}</ul>
      )}
      <button className="secondary" onClick={() => setAdding(true)}><Plus size={16} /> Add skills</button>
      {adding && <AddSheet onClose={() => setAdding(false)} />}
    </section>
  )
}

function AddSheet({ onClose }: { onClose(): void }) {
  const [url, setUrl] = useState('')
  const [found, setFound] = useState<Found[]>()
  const [pick, setPick] = useState<Set<Found>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    }
    setBusy(false)
  }
  const look = (fn: () => Promise<Found[]>) =>
    attempt(async () => {
      const f = await fn()
      setFound(f)
      setPick(new Set(f.length === 1 ? f : []))
    })
  const chosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = [...(e.target.files ?? [])]
    e.target.value = ''
    if (f.length) void look(() => skillsFromFiles(f))
  }
  return (
    <Sheet title="Add skills" onClose={onClose}>
      {!found ? (
        <form className="keyform" onSubmit={(e) => (e.preventDefault(), void look(() => skillsFromRepo(url)))}>
          <label className="field"><span>From a GitHub repository</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="owner/name, or the address of a folder in it" autoCapitalize="off" autoCorrect="off" spellCheck={false} /></label>
          <div className="row"><button className="primary" disabled={!url.trim() || busy}>{busy ? <><Spinner /> Looking</> : 'Find skills'}</button>
            {['anthropics/skills', 'openai/skills'].map((r) => <button type="button" key={r} className="text" disabled={busy} onClick={() => (setUrl(r), void look(() => skillsFromRepo(r)))}>{r}</button>)}</div>
          <div className="starts one">
            <button type="button" disabled={busy} onClick={() => file.current?.click()}><FileArchive size={22} /><span><strong>From a file</strong><small>A .zip, .skill or SKILL.md file</small></span></button>
            {!isNative && <button type="button" disabled={busy} onClick={() => folder.current?.click()}><Folder size={22} /><span><strong>From a folder</strong><small>One skill, or a folder of several</small></span></button>}
          </div>
          <input ref={file} type="file" accept={isNative ? undefined : '.zip,.skill,.md'} hidden onChange={chosen} />
          <input ref={(el) => { folder.current = el; el?.setAttribute('webkitdirectory', '') }} type="file" hidden onChange={chosen} />
          {error && <p className="err" role="alert">{error}</p>}
        </form>
      ) : (
        <div className="keyform">
          <p className="quiet">Skills are instructions your models will follow, and some include scripts. Install only ones you trust.</p>
          <ul className="skills">{found.map((f, i) => <li key={i}><label><input type="checkbox" checked={pick.has(f)} onChange={() => setPick((p) => { const x = new Set(p); if (!x.delete(f)) x.add(f); return x })} /><span><strong>{f.name}</strong><small>{f.description}</small></span></label></li>)}</ul>
          {error && <p className="err" role="alert">{error}</p>}
          <div className="row stay"><button className="primary" disabled={!pick.size || busy} onClick={() => void attempt(async () => { await useSkills.getState().install([...pick]); onClose() })}>{busy ? <><Spinner /> Installing</> : `Install ${pick.size || ''}`}</button><button className="text" disabled={busy} onClick={() => (setFound(undefined), setError(''))}>Back</button></div>
        </div>
      )}
    </Sheet>
  )
}
