import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { goodName, isPublic, parseEnv } from '../lib/env'
import { errorText } from '../lib/util'
import type { Project } from '../store/projects'
import { useSettings } from '../store/settings'
import { EVERYWHERE, saveVars, varsOf, type Vars } from '../workspace/env'
import { Sheet } from './bits'

const HF = 'HF_TOKEN'

export function VariablesSection() {
  const keys = useSettings((s) => s.keys)
  const [open, setOpen] = useState(false)
  const names = Object.keys(varsOf(EVERYWHERE, keys))
  return (
    <section>
      <h2>Environment variables</h2>
      <p>Keys and settings that programs in all your projects can read, such as a Hugging Face token. They stay on this device, and AI models only see their names.</p>
      <ul className="providers"><li><button onClick={() => setOpen(true)}><span><strong>For every project</strong><small>{names.length ? names.join(', ') : 'None yet'}</small></span><em className="add">{names.length ? 'Edit' : 'Add'}</em></button></li></ul>
      {open && <Sheet title="Variables for every project" onClose={() => setOpen(false)}><Editor where={EVERYWHERE} /></Sheet>}
    </section>
  )
}

export function VariablesSheet({ p, onClose }: { p: Project; onClose(): void }) {
  const shared = Object.keys(varsOf(EVERYWHERE, useSettings((s) => s.keys)))
  return (
    <Sheet title="Environment variables" onClose={onClose}>
      <Editor where={p.id} files={p.files} note={shared.length ? `This project also gets the ones from Settings: ${shared.join(', ')}.` : undefined} />
    </Sheet>
  )
}

function Editor({ where, files = {}, note }: { where: string; files?: Record<string, string>; note?: string }) {
  const vars = varsOf(where, useSettings((s) => s.keys))
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [shown, setShown] = useState('')
  const [bulk, setBulk] = useState<string>()
  const [error, setError] = useState('')
  const save = async (v: Vars) => {
    setError('')
    try {
      await saveVars(where, v)
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    }
  }
  const add = async () => {
    const n = name.trim()
    // People often paste NAME=value into the first box.
    const pasted = parseEnv(n)
    if (Object.keys(pasted).length && !value) return void ((await save({ ...vars, ...pasted })) && setName(''))
    if (!goodName(n)) return setError('Use only letters, numbers and _ in the name, and do not start with a number.')
    if (await save({ ...vars, [n]: value })) {
      setName('')
      setValue('')
    }
  }
  const env = Object.keys(files).filter((f) => /(^|\/)\.env(\.local|\.development)?$/.test(f) && !files[f].startsWith('data:'))
  const list = Object.keys(vars).sort()
  return (
    <div className="keyform">
      <p>The terminal and every command get these. In code, read them with <code>process.env.NAME</code> or <code>os.environ["NAME"]</code>. Changes reach a terminal when it is restarted.</p>
      {!!list.length && (
        <ul className="skills vars">{list.map((n) => (
          <li key={n}>
            <div><strong>{n}</strong><small>{shown === n ? vars[n] || '(empty)' : '••••••••'}</small>{isPublic(n) && <small>Web pages can show this one to visitors, so do not keep a secret in it.</small>}</div>
            <button className="icon" aria-label={shown === n ? `Hide ${n}` : `Show ${n}`} onClick={() => setShown(shown === n ? '' : n)}>{shown === n ? <EyeOff size={17} /> : <Eye size={17} />}</button>
            <button className="icon" aria-label={`Remove ${n}`} title="Remove" onClick={() => { const { [n]: _, ...rest } = vars; if (confirm(`Remove ${n}?`)) void save(rest) }}><Trash2 size={16} /></button>
          </li>
        ))}</ul>
      )}
      {bulk === undefined ? (
        <form className="varform" onSubmit={(e) => (e.preventDefault(), void add())}>
          <label className="field"><span>Name</span><input required value={name} placeholder="API_URL" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>Value</span><input type="password" value={value} autoComplete="off" onChange={(e) => setValue(e.target.value)} /></label>
          <button className="primary"><Plus size={16} /> {vars[name.trim()] !== undefined ? 'Replace' : 'Add'}</button>
        </form>
      ) : (
        <form className="keyform" onSubmit={async (e) => {
          e.preventDefault()
          const found = parseEnv(bulk)
          if (!Object.keys(found).length) return setError('No NAME=value lines were found.')
          if (await save({ ...vars, ...found })) setBulk(undefined)
        }}>
          <label className="field"><span>One NAME=value on each line</span><textarea rows={6} value={bulk} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => setBulk(e.target.value)} /></label>
          <div className="row"><button className="primary">Add all</button><button type="button" className="text" onClick={() => setBulk(undefined)}>Cancel</button></div>
        </form>
      )}
      {error && <p className="err" role="alert">{error}</p>}
      {bulk === undefined && (
        <div className="row">
          {!(HF in vars) && <button className="text" onClick={() => setName(HF)}>Hugging Face token</button>}
          <button className="text" onClick={() => setBulk('')}>Paste several</button>
          {env.map((f) => <button key={f} className="text" onClick={() => void save({ ...vars, ...parseEnv(files[f]) })}>Copy from {f}</button>)}
        </div>
      )}
      {name === HF && <p className="quiet">Asaf also uses this to download offline models that need you to sign in. <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer">Get a token</a></p>}
      {note && <p className="quiet">{note}</p>}
    </div>
  )
}
