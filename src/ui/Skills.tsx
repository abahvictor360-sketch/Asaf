import { FileArchive, Folder, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { isNative } from '../lib/platform'
import { errorText } from '../lib/util'
import { skillsFromFiles, skillsFromRepo, useSkills, type Found, type Skill } from '../skills/skills'
import { Sheet, Spinner } from './bits'

/** Folded by where they came from, since Asaf comes with many. */
export function SkillsSection() {
  const { list, toggle, remove } = useSkills()
  const [adding, setAdding] = useState(false)
  const [find, setFind] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const want = find.trim().toLowerCase()
  const on = list.filter((s) => s.on)
  const hits = want ? list.filter((s) => `${s.name} ${s.description} ${s.source}`.toLowerCase().includes(want)) : []
  const sources = [...new Set(list.map((s) => s.source))]
  const flip = async (s: Skill) => {
    setBusy(s.id)
    setError('')
    try {
      await toggle(s.id)
    } catch (e) {
      setError(errorText(e))
    }
    setBusy('')
  }
  const rows = (some: Skill[]) => (
    <ul className="skills">{some.map((s) => (
      <li key={s.id}>
        <label><input type="checkbox" aria-label={s.name} title={s.description} checked={s.on} disabled={busy === s.id} onChange={() => void flip(s)} /><span><strong>{s.name}</strong><small>{s.description}</small>{s.files && <small>From {s.source}</small>}{s.repo && !s.files && <small>Downloads when you turn it on</small>}</span></label>
        {s.files && <button className="icon" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => confirm(`Remove the skill ${s.name}?`) && remove(s.id)}><Trash2 size={16} /></button>}
      </li>
    ))}</ul>
  )
  return (
    <section>
      <h2>Skills</h2>
      <p>Skills teach a model how to do a job your way. Skills made for Claude, ChatGPT and other assistants work here with every model. New chats, tasks, projects and video edits use the ones that are on. Each one adds a little to the cost of a request.</p>
      <input type="search" aria-label="Find a skill" placeholder={`Find among ${list.length} skills`} value={find} onChange={(e) => setFind(e.target.value)} />
      {error && <p className="err" role="alert">{error}</p>}
      {want ? (hits.length ? rows(hits) : <p className="quiet">No skill matches that.</p>) : (
        <div className="packs">
          <details open><summary>Turned on <em>{on.length}</em></summary>{on.length ? rows(on) : <p className="quiet">None are on.</p>}</details>
          {sources.map((src) => { const some = list.filter((s) => s.source === src && !s.on); return some.length ? <details key={src}><summary>{src} <em>{some.length}</em></summary>{rows(some)}</details> : null })}
        </div>
      )}
      <div className="row"><button className="secondary" onClick={() => setAdding(true)}><Plus size={16} /> Add skills</button><a className="text" href={`${import.meta.env.BASE_URL}skills/LICENSES.txt`} target="_blank" rel="noopener noreferrer">Licences</a></div>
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
