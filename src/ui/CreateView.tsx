import { Captions, ChevronDown, Clapperboard, Film, Image, Mic, Music, Pencil, Plus, RotateCcw, SlidersHorizontal, Sparkles, Speech, Volume2, Wand, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { errorText } from '../lib/util'
import { fieldsFor, OPEN_CATALOG } from '../providers/media'
import type { Field, MediaModel, MediaTask } from '../providers/types'
import { useCreations, type Turn } from '../store/creations'
import { useEdits } from '../store/edits'
import { loadBlob, useMedia, type Job } from '../store/media'
import { findProvider, isConnected, mediaModels, useSettings } from '../store/settings'
import { MenuButton } from './App'
import { Composer, Sheet, Spinner, useStickToEnd } from './bits'
import { useHandoff, type Task } from './handoff'
import { AssetCard } from './LibraryView'
import { useNav } from './nav'
import { VideoEditView, VideoStart } from './VideoStudio'

interface TaskDef {
  id: Task
  group: 'Pictures' | 'Video' | 'Audio'
  label: string
  /** For the button in the box. */
  short: string
  about: string
  icon: LucideIcon
  /** What the box asks for. Without it, no words are needed. */
  ask?: string
  /** Must have a file of this kind. */
  needs?: 'image' | 'video' | 'audio'
}
const TASKS: TaskDef[] = [
  { id: 'image', group: 'Pictures', label: 'Create picture', short: 'Picture', about: 'From a description', icon: Image, ask: 'Describe the picture' },
  { id: 'image-edit', group: 'Pictures', label: 'Edit picture', short: 'Edit', about: 'Change a picture, or use pictures as a reference', icon: Pencil, ask: 'Say what to change, or what to make from it', needs: 'image' },
  { id: 'image-to-video', group: 'Video', label: 'Animate picture', short: 'Animate', about: 'Turn a picture into a video', icon: Sparkles, ask: 'Say how it should move', needs: 'image' },
  { id: 'video', group: 'Video', label: 'Create video', short: 'Video', about: 'From a description', icon: Film, ask: 'Describe the scene, the movement and the sound' },
  { id: 'studio', group: 'Video', label: 'Edit video', short: 'Edit video', about: 'Cut, crop and caption your own clips', icon: Clapperboard },
  { id: 'video-edit', group: 'Video', label: 'Restyle video', short: 'Restyle', about: 'Change how a video looks', icon: Wand, ask: 'Say what to change', needs: 'video' },
  { id: 'speech', group: 'Audio', label: 'Speak text', short: 'Speech', about: 'Read words aloud', icon: Speech, ask: 'Type the words to read aloud' },
  { id: 'music', group: 'Audio', label: 'Create music', short: 'Music', about: 'From a style, mood or lyrics', icon: Music, ask: 'Describe the music: style, mood, instruments, lyrics' },
  { id: 'sound', group: 'Audio', label: 'Sound effect', short: 'Sound', about: 'From a description', icon: Volume2, ask: 'Describe the sound' },
  { id: 'voice-change', group: 'Audio', label: 'Change voice', short: 'Voice', about: 'Say it in another voice', icon: Mic, needs: 'audio' },
  { id: 'clean-audio', group: 'Audio', label: 'Remove noise', short: 'Clean up', about: 'Clean up a recording', icon: Wand, needs: 'audio' },
  { id: 'transcribe', group: 'Audio', label: 'Transcribe', short: 'Transcribe', about: 'Turn a recording into text', icon: Captions, needs: 'audio' },
]
const defOf = (id: Task) => TASKS.find((t) => t.id === id)!
const START: Task[] = ['image', 'image-edit', 'image-to-video', 'video', 'studio', 'music']
const GENTLE = 'Bring this picture to life with natural, gentle movement.'
const FILE = { image: 'a picture', video: 'a video', audio: 'a recording' }
const typeOf = (f: File) => f.type.split('/')[0]

/** What will really be done, given what is attached: a picture turns "create" into "edit" or "animate". */
export function taskFor(mode: MediaTask, files: File[]): MediaTask {
  const has = (t: string) => files.some((f) => typeOf(f) === t)
  if (mode === 'image' && has('image')) return 'image-edit'
  if ((mode === 'video' || mode === 'image-to-video') && has('video')) return 'video-edit'
  if ((mode === 'video' || mode === 'video-edit') && has('image') && !has('video')) return 'image-to-video'
  return mode
}
const usable = (task: MediaTask, files: File[]) => {
  const kind = defOf(task).needs
  const ok = files.filter((f) => typeOf(f) === kind || (task === 'transcribe' && typeOf(f) === 'video'))
  return ok.slice(0, task === 'image-edit' ? 8 : 1)
}
const accepts = (mode: MediaTask) => (/image/.test(mode) && mode !== 'image-to-video' ? 'image/*' : /video/.test(mode) ? 'image/*,video/*' : mode === 'transcribe' ? 'audio/*,video/mp4,video/webm' : 'audio/*')

export function CreateView() {
  const edits = useEdits()
  const edit = edits.list.find((e) => e.id === edits.current)
  const task = useHandoff((h) => h.task)
  const creation = useCreations((c) => c.current)
  if (edit) return <VideoEditView key={edit.id} e={edit} />
  return task === 'studio' && !creation ? <Studio /> : <Maker />
}

function Studio() {
  const [first, setFirst] = useState<File[]>()
  const { asset, set } = useHandoff()
  useEffect(() => {
    if (!asset) return void setFirst((x) => x ?? [])
    void loadBlob(asset.id).then((b) => setFirst(b ? [new File([b], `asaf.${b.type.split('/')[1]}`, { type: b.type })] : []))
    set({ asset: undefined })
  }, [asset, set])
  return (
    <div className="page studio">
      <header className="top"><MenuButton /><h1>Edit video</h1></header>
      {first && <VideoStart key={first.length} initial={first}><ModePicker mode="studio" shown="studio" /></VideoStart>}
    </div>
  )
}

function Maker() {
  const s = useSettings()
  const media = useMedia()
  const { list, current, open, ask, again } = useCreations()
  const c = list.find((x) => x.id === current)
  const { task, asset, set: setHandoff } = useHandoff()
  const mode: MediaTask = task === 'studio' ? 'image' : task
  const [files, setFiles] = useState<File[]>([])
  const [options, setOptions] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const pickFile = () => box.current?.querySelector<HTMLInputElement>('input[type=file]')?.click()

  useEffect(() => {
    if (!asset) return
    // Something made earlier, to edit or animate. It replaces what was attached.
    void loadBlob(asset.id).then((b) => {
      if (b) setFiles([new File([b], `asaf.${b.type.split('/')[1]}`, { type: b.type })])
      box.current?.querySelector('textarea')?.focus()
    })
    setHandoff({ asset: undefined })
  }, [asset, setHandoff])

  const doing = taskFor(mode, files)
  const def = defOf(doing)
  const inputs = usable(doing, files)
  const models = mediaModels(s, doing)
  const ref = s.mediaModel[doing]
  const model = models.find((m) => m.id === ref?.id && m.provider === ref.provider) ?? models[0]
  const fields = model ? fieldsFor(model, doing) : []
  const values = Object.fromEntries(fields.map((f) => [f.key, f.options && !f.options.some((o) => o.value === options[f.key]) ? (f.default ?? '') : (options[f.key] ?? f.default ?? '')]))
  const missing = def.needs && !inputs.length ? `Add ${FILE[def.needs]} with the paperclip.` : ''
  const mine = new Set(list.flatMap((x) => x.turns.map((t) => t.job)))
  // Work started before this screen had conversations, or by a project in Build.
  const others = media.jobs.filter((j) => !mine.has(j.id))
  const state = c?.turns.map((t) => media.jobs.find((j) => j.id === t.job)?.status ?? media.assets.filter((a) => a.job === t.job).length).join()
  const stick = useStickToEnd(state, current)

  const attempt = async (fn: () => Promise<unknown>) => {
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const go = (text: string) => {
    if (!model) return
    const prompt = def.ask ? text || (doing === 'image-to-video' ? GENTLE : '') : ''
    setFiles([])
    // After animating or editing something, the next request starts from the plain kind again.
    if (doing !== mode || def.needs === 'image') setHandoff({ task: /video/.test(doing) ? 'video' : 'image' })
    void attempt(() => ask(doing, model, prompt, inputs, values, text.slice(0, 60) || def.label))
  }

  return (
    <div className="page">
      <header className="top">
        <MenuButton />
        <h1>{c?.title ?? 'Create'}</h1>
        {c && <button className="icon" aria-label="New creation" title="New creation" onClick={() => (setError(''), open(null))}><Plus size={20} /></button>}
      </header>
      <div className="scroller" {...stick}><div className="thread">
        {!c && (
          <div className="hello">
            <h2>What would you like to make?</h2>
            <p>Describe it below. Add pictures with the paperclip to use them as a reference, change them or bring them to life.{model && ` ${findProvider(model.provider)?.name} charges your account for what you make.`}</p>
            <div className="starts kinds">
              {START.map((id) => {
                const t = defOf(id)
                return <button key={id} aria-pressed={id === task} onClick={() => (setHandoff({ task: id }), t.needs === 'image' && !files.some((f) => typeOf(f) === 'image') && pickFile())}><t.icon size={22} /><span><strong>{t.label}</strong><small>{t.about}</small></span></button>
              })}
            </div>
          </div>
        )}
        {c?.turns.map((t) => <TurnView key={t.id} t={t} onAgain={() => void attempt(() => again(c.id, t))} />)}
        {!c && !!others.length && <ul className="jobs">{others.map((j) => <JobRow key={j.id} j={j} />)}</ul>}
        {error && <p className="err" role="alert">{error}</p>}
      </div></div>
      {!model && <div className="fix need"><p><strong>{def.label} needs another service</strong> None of your keys can do this. {HELP[doing]}</p><button className="secondary" onClick={() => useNav.getState().go('settings', 'keys')}>Add a key</button></div>}
      <div ref={box} className="dock">
        <Composer placeholder={def.ask ?? (missing || 'Press send to start')} busy={false} onStop={() => {}} raw={() => true} accept={accepts(mode)} raws={files} onRaws={(x) => { setError(''); setFiles(x) }}
          ready={(text) => !!model && !missing && (!def.ask || !!text || doing === 'image-to-video')} note={files.length > inputs.length ? leftOut(doing, inputs.length) : def.ask ? missing : ''} onSend={go}>
          <ModePicker mode={mode} shown={doing} />
          {model && <MediaPicker task={doing} models={models} value={model} />}
          {!!fields.length && <Options fields={fields} values={values} onChange={(k, v) => setOptions({ ...options, [k]: v })} />}
        </Composer>
      </div>
    </div>
  )
}

const leftOut = (task: MediaTask, used: number) => (!used ? `${defOf(task).label} does not use the files you added.` : task === 'image-to-video' ? 'Only the first picture is used. The video starts from it.' : `Only the first ${used === 1 ? 'file is' : `${used} files are`} used.`)

function TurnView({ t, onAgain }: { t: Turn; onAgain(): void }) {
  const job = useMedia((m) => m.jobs.find((j) => j.id === t.job))
  const all = useMedia((m) => m.assets)
  const { cancel, retryCheck } = useMedia.getState()
  const made = all.filter((a) => a.job === t.job).reverse()
  return (
    <>
      <article className="msg user">
        {!!t.refs.length && <div className="refs">{t.refs.map((r) => <RefView key={r.blob} blob={r.blob} type={r.type} name={r.name} />)}</div>}
        <p>{t.prompt || defOf(t.task).label}</p>
      </article>
      <article className="msg">
        {job?.status === 'running' ? (
          <p className="activity" aria-live="polite"><Spinner /> <span>{job.progress ? `${job.progress}% done. ` : ''}{/video/.test(t.task) ? 'Making your video. This can take a few minutes, and you can leave this screen.' : 'Working on it'}</span> <button className="text" title="Stops waiting for it. The service may still charge." onClick={() => cancel(job.id)}>Cancel</button></p>
        ) : job ? <p className="err" role="alert">{job.error}</p>
          : !made.length ? <p className="quiet">Nothing here. It was cancelled, or deleted from your library.</p>
          : <div className="made" data-many={made.length > 1 || undefined}>{made.map((a) => <AssetCard key={a.id} a={a} />)}</div>}
        {job?.status !== 'running' && (
          <footer>
            <span>{t.model.name} · {findProvider(t.model.provider)?.name ?? t.model.provider}</span>
            {job?.ref && <button className="text" onClick={() => retryCheck(job.id)}>Check again</button>}
            <button className="text" onClick={onAgain}><RotateCcw size={14} /> {job || !made.length ? 'Try again' : 'Make another'}</button>
          </footer>
        )}
      </article>
    </>
  )
}

function RefView({ blob, type, name }: { blob: string; type: string; name: string }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    let url = ''
    let gone = false
    void loadBlob(blob).then((b) => b && !gone && setSrc((url = URL.createObjectURL(b))))
    return () => {
      gone = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [blob])
  return type.startsWith('image/') ? <img src={src} alt={name} /> : type.startsWith('video/') ? <video src={src} controls playsInline preload="metadata" /> : <audio src={src} controls />
}

function ModePicker({ mode, shown }: { mode: Task; shown: Task }) {
  const [open, setOpen] = useState(false)
  const set = useHandoff((h) => h.set)
  const now = defOf(shown)
  return (
    <>
      <button type="button" className="pick" title="Choose what to make" onClick={() => setOpen(true)}><now.icon size={17} /><span className="keep">{now.short}</span><ChevronDown size={16} /></button>
      {open && (
        <Sheet title="What to make" onClose={() => setOpen(false)}>
          <div className="model-list">
            {(['Pictures', 'Video', 'Audio'] as const).map((g) => (
              <section key={g}><h3>{g}</h3>{TASKS.filter((t) => t.group === g).map((t) => <button key={t.id} aria-pressed={t.id === mode} onClick={() => { if (t.id === 'studio') useCreations.getState().open(null); set({ task: t.id }); setOpen(false) }}><span>{t.label}</span><small>{t.about}</small></button>)}</section>
            ))}
          </div>
        </Sheet>
      )}
    </>
  )
}

function Options({ fields, values, onChange }: { fields: Field[]; values: Record<string, string>; onChange(key: string, value: string): void }) {
  const [open, setOpen] = useState(false)
  // The choices that matter at a glance, such as the shape and length.
  const now = fields.filter((f) => f.options).slice(0, 2).map((f) => f.options!.find((o) => o.value === values[f.key])?.label).filter(Boolean).join(', ')
  return (
    <>
      <button type="button" className="pick opts" aria-label="Options" title="Options" onClick={() => setOpen(true)}><SlidersHorizontal size={17} /><span>{now}</span></button>
      {open && (
        <Sheet title="Options" onClose={() => setOpen(false)}>
          <div className="keyform">
            {fields.map((f) => (
              <label className="field" key={f.key}><span>{f.label}</span>
                {f.type === 'select' ? <select value={values[f.key]} onChange={(e) => onChange(f.key, e.target.value)}>{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                  : <input value={values[f.key]} placeholder={f.placeholder} spellCheck={false} onChange={(e) => onChange(f.key, e.target.value)} />}
              </label>
            ))}
            <div className="row"><button type="button" className="primary" onClick={() => setOpen(false)}>Done</button></div>
          </div>
        </Sheet>
      )}
    </>
  )
}

const HELP: Record<MediaTask, string> = {
  image: 'Try OpenAI, Google Gemini, OpenRouter, xAI, Runway, fal or Replicate.',
  'image-edit': 'Try OpenAI, Google Gemini, OpenRouter, xAI, fal or Replicate.',
  video: 'Try Google Gemini, xAI, Runway, OpenRouter, fal or Replicate.',
  'image-to-video': 'Try Google Gemini, xAI, Runway, OpenRouter, fal or Replicate.',
  'video-edit': 'Try Runway, xAI, OpenRouter, fal or Replicate.',
  speech: 'Try ElevenLabs, OpenAI, Google Gemini, xAI or OpenRouter.',
  music: 'Try ElevenLabs, fal or Replicate.',
  sound: 'Try ElevenLabs, fal or Replicate.',
  'voice-change': 'Try ElevenLabs, fal or Replicate.',
  'clean-audio': 'Try ElevenLabs, fal or Replicate.',
  transcribe: 'Try OpenAI, ElevenLabs, xAI, OpenRouter, fal or Replicate.',
}

function MediaPicker({ task, models, value }: { task: MediaTask; models: MediaModel[]; value: MediaModel }) {
  const s = useSettings()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const hits = models.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(q.toLowerCase()))
  const typed = q.trim()
  const custom = OPEN_CATALOG.filter((p) => isConnected(s.keys, p) && typed.includes('/') && !models.some((m) => m.id === typed))
  const choose = (m: MediaModel) => {
    s.update({ mediaModel: { ...s.mediaModel, [task]: { provider: m.provider, id: m.id } } })
    setOpen(false)
  }
  return (
    <>
      <button type="button" className="pick" title="Choose a model" onClick={() => setOpen(true)}><span>{value.name}</span><ChevronDown size={16} /></button>
      {open && (
        <Sheet title="Choose a model" onClose={() => setOpen(false)}>
          <label className="search"><input placeholder="Search, or type a fal or Replicate model ID" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <div className="model-list">
            {[...new Set(hits.map((m) => m.provider))].map((p) => (
              <section key={p}><h3>{findProvider(p)?.name}</h3>{hits.filter((m) => m.provider === p).slice(0, 60).map((m) => <button key={m.id} aria-pressed={m === value} onClick={() => choose(m)}><span>{m.name}</span>{m.name !== m.id && <small>{m.id}</small>}</button>)}</section>
            ))}
            {custom.map((p) => (
              <section key={p}><button onClick={() => { const like = s.catalogs[p]?.media.find((m) => m.tasks.includes('image-edit')); const m: MediaModel = { id: typed, name: typed, provider: p, tasks: [task], fields: like?.fields }; s.update({ addedMedia: [m, ...s.addedMedia] }); choose(m) }}><span>Use “{typed}” with {findProvider(p)?.name}</span></button></section>
            ))}
          </div>
        </Sheet>
      )}
    </>
  )
}

function JobRow({ j }: { j: Job }) {
  const { cancel, dismiss, retryCheck } = useMedia()
  const label = TASKS.find((t) => t.id === j.task)?.label
  return (
    <li>
      {j.status === 'running' && <Spinner />}
      <div><strong>{label}</strong> <span className="quiet">{j.prompt.slice(0, 90)}</span>
        {j.status === 'running' ? <p className="quiet">{j.progress ? `${j.progress}% done. ` : ''}{/video/.test(j.task) ? 'Video can take a few minutes. You can leave this screen.' : 'Working on it.'}</p> : <p className="err">{j.error}</p>}
      </div>
      {j.status === 'running' ? <button className="text" title="Stops waiting for it. The provider may still charge." onClick={() => cancel(j.id)}>Cancel</button> : <>{j.ref && <button className="text" onClick={() => retryCheck(j.id)}>Check again</button>}<button className="text" onClick={() => dismiss(j.id)}>Dismiss</button></>}
    </li>
  )
}
