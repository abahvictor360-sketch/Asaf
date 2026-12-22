import { ChevronDown, Upload, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { fieldsFor, OPEN_CATALOG } from '../providers/media'
import type { MediaModel, MediaTask } from '../providers/types'
import { loadBlob, useMedia, type Job } from '../store/media'
import { findProvider, isConnected, mediaModels, useSettings } from '../store/settings'
import { ConnectFirst, Sheet, Spinner } from './bits'
import { useEdits } from '../store/edits'
import { VideoEditView, VideoStart } from './VideoStudio'
import { AssetCard } from './LibraryView'
import { useHandoff } from './handoff'
import { useNav } from './nav'

interface TaskDef {
  id: MediaTask
  group: 'Pictures' | 'Video' | 'Audio'
  label: string
  prompt?: string
  file?: { accept: string; label: string; many?: boolean }
  optionalPrompt?: boolean
  action: string
}
export const TASKS: TaskDef[] = [
  { id: 'image', group: 'Pictures', label: 'Create picture', prompt: 'Describe the picture', action: 'Create picture' },
  { id: 'image-edit', group: 'Pictures', label: 'Edit picture', prompt: 'What should change?', file: { accept: 'image/*', label: 'Add pictures', many: true }, action: 'Edit picture' },
  { id: 'video', group: 'Video', label: 'Create video', prompt: 'Describe the scene, the movement and the sound', action: 'Create video' },
  { id: 'image-to-video', group: 'Video', label: 'Animate picture', prompt: 'How should the picture move?', file: { accept: 'image/*', label: 'Add a picture' }, action: 'Create video' },
  { id: 'video-edit', group: 'Video', label: 'Restyle video', prompt: 'What should change?', file: { accept: 'video/*', label: 'Add a video' }, action: 'Restyle video' },
  { id: 'speech', group: 'Audio', label: 'Speak text', prompt: 'Text to read aloud', action: 'Create speech' },
  { id: 'music', group: 'Audio', label: 'Create music', prompt: 'Describe the music: style, mood, instruments, lyrics', action: 'Create music' },
  { id: 'sound', group: 'Audio', label: 'Sound effect', prompt: 'Describe the sound', action: 'Create sound' },
  { id: 'voice-change', group: 'Audio', label: 'Change voice', file: { accept: 'audio/*', label: 'Add a recording' }, action: 'Change voice' },
  { id: 'clean-audio', group: 'Audio', label: 'Remove noise', file: { accept: 'audio/*', label: 'Add a recording' }, action: 'Clean up audio' },
  { id: 'transcribe', group: 'Audio', label: 'Transcribe', file: { accept: 'audio/*,video/mp4,video/webm', label: 'Add a recording' }, action: 'Transcribe' },
]

export function CreateView() {
  const { list, current } = useEdits()
  const edit = list.find((e) => e.id === current)
  return edit ? <VideoEditView key={edit.id} e={edit} /> : <Maker />
}

function Maker() {
  const s = useSettings()
  const media = useMedia()
  const { task, set: setHandoff } = useHandoff()
  const studio = task === 'studio'
  const def = TASKS.find((t) => t.id === task) ?? TASKS[0]
  const models = mediaModels(s, def.id)
  const ref = s.mediaModel[def.id]
  const model = models.find((m) => m.id === ref?.id && m.provider === ref.provider) ?? models[0]
  const [prompt, setPrompt] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [options, setOptions] = useState<Record<string, string>>({})
  const input = useRef<HTMLInputElement>(null)
  const incoming = useHandoff((h) => h.asset)

  useEffect(() => {
    if (!incoming) return
    void loadBlob(incoming.id).then((b) => b && setFiles([new File([b], `asaf.${b.type.split('/')[1]}`, { type: b.type })]))
    setHandoff({ asset: undefined })
  }, [incoming, setHandoff])
  const kind = def.file?.accept.split('/')[0]
  const usable = files.filter((f) => def.file && (f.type.startsWith(`${kind}/`) || (task === 'transcribe' && f.type.startsWith('video/')))).slice(0, def.file?.many ? 8 : 1)

  const fields = model ? fieldsFor(model, def.id) : []
  const values = Object.fromEntries(fields.map((f) => [f.key, f.options && !f.options.some((o) => o.value === options[f.key]) ? (f.default ?? '') : (options[f.key] ?? f.default ?? '')]))
  const anyMedia = Object.entries(s.catalogs).some(([id, c]) => isConnected(s.keys, id) && c.media.length)
  const ready = !!model && (!def.prompt || !!prompt.trim()) && (!def.file || !!usable.length)
  const recent = media.assets.slice(0, 6)

  return (
    <div className="page">
      <header className="top"><h1>Create</h1></header>
      <div className="scroller"><div className="create">
        <nav className="tasks" aria-label="What to create">
          {(['Pictures', 'Video', 'Audio'] as const).map((g) => (
            <div key={g}><h2>{g}</h2>{g === 'Video' && <button aria-pressed={studio} onClick={() => setHandoff({ task: 'studio' })}>Edit video</button>}{TASKS.filter((t) => t.group === g).map((t) => <button key={t.id} aria-pressed={t.id === task} onClick={() => setHandoff({ task: t.id })}>{t.label}</button>)}</div>
          ))}
        </nav>
        <div className="create-main">
          {studio ? <VideoStart key={files[0]?.name} initial={files.filter((f) => f.type.startsWith('video/'))} /> : !anyMedia ? (
            <ConnectFirst what="Pictures, video and audio need a key from a service that makes them: OpenAI, Google Gemini, OpenRouter, xAI, ElevenLabs, Runway, fal or Replicate." />
          ) : !model ? (
            <div className="empty"><h1>None of your services offer this</h1><p>{HELP[def.id]}</p><button className="primary" onClick={() => useNav.getState().go('settings')}>Add a key</button></div>
          ) : (
            <form className="maker" onSubmit={(e) => { e.preventDefault(); if (ready) void media.run(def.id, model, def.prompt ? prompt.trim() : '', usable, values) }}>
              {def.file && (
                <div className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), setFiles((x) => [...(def.file!.many ? x : []), ...e.dataTransfer.files]))}>
                  {usable.map((f, i) => <Thumb key={`${f.name}${i}`} file={f} onRemove={() => setFiles((x) => x.filter((y) => y !== f))} />)}
                  {(def.file.many || !usable.length) && <button type="button" onClick={() => input.current?.click()}><Upload size={20} />{def.file.label}</button>}
                  <input ref={input} type="file" accept={def.file.accept} multiple={def.file.many} hidden onChange={(e) => { const add = [...(e.target.files ?? [])]; setFiles((x) => [...(def.file!.many ? x : []), ...add]); e.target.value = '' }} />
                </div>
              )}
              {def.prompt && <label className="field"><span>{def.prompt}</span><textarea id="maker-prompt" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} /></label>}
              <div className="grid">
                <div className="field"><span>Model</span><MediaPicker task={def.id} models={models} value={model} /></div>
                {fields.map((f) => (
                  <label className="field" key={f.key} data-wide={f.type === 'json' || undefined}><span>{f.label}</span>
                    {f.type === 'select' ? <select value={values[f.key]} onChange={(e) => setOptions({ ...options, [f.key]: e.target.value })}>{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                      : <input value={values[f.key]} placeholder={f.placeholder} spellCheck={false} onChange={(e) => setOptions({ ...options, [f.key]: e.target.value })} />}
                  </label>
                ))}
              </div>
              <div className="maker-end"><button className="primary" disabled={!ready}>{def.action}</button><p className="quiet">Charged by {findProvider(model.provider)?.name} to your account.</p></div>
            </form>
          )}
          {!!media.jobs.length && <ul className="jobs">{media.jobs.map((j) => <JobRow key={j.id} j={j} />)}</ul>}
          {!!recent.length && <><h2 className="sub">Recent</h2><div className="assets">{recent.map((a) => <AssetCard key={a.id} a={a} />)}</div></>}
        </div>
      </div></div>
    </div>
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
      <button type="button" className="pick wide" onClick={() => setOpen(true)}><span>{value.name}</span><ChevronDown size={16} /></button>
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

function Thumb({ file, onRemove }: { file: File; onRemove(): void }) {
  const url = useMemo(() => URL.createObjectURL(file), [file])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return (
    <figure className="thumb">
      {file.type.startsWith('image/') ? <img src={url} alt={file.name} /> : file.type.startsWith('video/') ? <video src={url} muted playsInline controls /> : <audio src={url} controls />}
      <button type="button" className="icon" aria-label={`Remove ${file.name}`} onClick={onRemove}><X size={16} /></button>
    </figure>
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
