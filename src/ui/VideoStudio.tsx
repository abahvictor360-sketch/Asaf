import { ArrowLeft, Clapperboard, Play, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { errorText } from '../lib/util'
import type { Attachment } from '../providers/types'
import { useEdits, type VideoEdit } from '../store/edits'
import { useMedia } from '../store/media'
import { resolveChat, useSettings } from '../store/settings'
import { speechService } from '../video/speech'
import { Composer, ConnectFirst, Message, ModelPicker, Spinner, useStickToEnd } from './bits'
import { AssetCard } from './LibraryView'

const isFootage = (f: File) => /^(video|audio)\//.test(f.type) || /\.(mov|mp4|m4v|webm|mkv|mp3|m4a|wav|aac)$/i.test(f.name)
const IDEAS = ['Cut out the pauses and mistakes', 'Make a 30 second vertical video for Reels and TikTok', 'Add captions and brighten it a little', 'Pick the best moments and join them together']

/** The start screen, inside Create. */
export function VideoStart({ initial }: { initial: File[] }) {
  const s = useSettings()
  const { list, open, start, remove } = useEdits()
  const model = resolveChat(s, s.chatModel)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [idea, setIdea] = useState('')
  if (!model) return <ConnectFirst what="Asaf edits video on this device, guided by a chat model that can see pictures, such as Claude, GPT or Gemini. Add a key for one of them." />
  const go = async (text: string, _a: Attachment[], files: File[]) => {
    if (!files.some((f) => !/^audio\//.test(f.type))) return setError('Add a video first, with the paperclip.')
    setError('')
    setBusy(true)
    try {
      await start(files, text || 'Edit this into a good finished video.', model)
    } catch (e) {
      setError(errorText(e))
    }
    setBusy(false)
  }
  return (
    <div className="studio">
      <div><h2 className="big">Edit a video by asking</h2><p className="quiet">Add clips straight from your phone or camera and say what you want. The model looks at still frames; the full video stays on this device. {speechService() ? 'To hear what is said, the sound is sent to a service you have connected.' : 'To caption or cut by what is said, also add a key from OpenAI, Groq, Google Gemini or ElevenLabs.'}</p></div>
      <div className="ideas">{IDEAS.map((i) => <button key={i} onClick={() => setIdea(i)}>{i}</button>)}</div>
      {error && <p className="err" role="alert">{error}</p>}
      <Composer key={idea} initial={idea} initialRaw={initial} raw={isFootage} accept="video/*,audio/*" big="Add videos" placeholder="What should the finished video be like?" busy={busy} onStop={() => {}} onSend={(t, a, r) => void go(t, a, r)}><ModelPicker value={model} onChange={(chatModel) => s.update({ chatModel })} /></Composer>
      {!!list.length && <><h2 className="sub">Earlier edits</h2><ul className="edits">{list.map((e) => <li key={e.id}><button onClick={() => open(e.id)}><Clapperboard size={18} /><span><strong>{e.name}</strong><small>{e.sources.length} {e.sources.length === 1 ? 'file' : 'files'}, {new Date(e.updatedAt).toLocaleDateString()}</small></span></button><button className="icon" aria-label={`Delete ${e.name}`} onClick={() => confirm('Delete this edit and its copy of the raw footage? Finished videos stay in your library.') && void remove(e.id)}><Trash2 size={16} /></button></li>)}</ul></>}
    </div>
  )
}

export function VideoEditView({ e }: { e: VideoEdit }) {
  const s = useSettings()
  const { running, activity, open, ask, resume, stop } = useEdits()
  const assets = useMedia((m) => m.assets)
  const model = resolveChat(s, s.chatModel)
  const busy = !!running[e.id]
  const [error, setError] = useState('')
  const stick = useStickToEnd(e.messages, e.id)
  const last = e.messages.at(-1)
  const paused = !busy && last && (last.role === 'tool' || last.auto || !!last.error)
  return (
    <div className="page">
      <header className="top tight"><button className="icon" aria-label="All edits" title="All edits" onClick={() => open(null)}><ArrowLeft size={20} /></button><h1>{e.name}</h1></header>
      <div className="scroller" {...stick}><div className="thread">
        {e.messages.map((m) => {
          const made = m.changed?.map((id) => assets.find((a) => a.id === id)).filter((a) => !!a) ?? []
          if (m.role === 'tool' || m.auto || (m.role === 'assistant' && m !== last && !m.text && !m.reasoning && !made.length && !m.error)) return null
          if (m.role === 'user') {
            const lines = m.text.split('\n')
            const src = lines.filter((l) => /^Source \d+: /.test(l))
            return <Message key={m.id} m={{ ...m, text: lines.filter((l) => !src.includes(l)).join('\n').trim() }}>{!!src.length && <div className="chips">{src.map((l) => <span className="chip" key={l}><Clapperboard size={15} /><span>{l.replace(/^Source \d+: /, '')}</span></span>)}</div>}</Message>
          }
          return <Message key={m.id} m={m} live={busy && m === last}>{made.map((a) => <div className="made" key={a.id}><AssetCard a={a} /></div>)}</Message>
        })}
        {busy && <p className="activity" aria-live="polite"><Spinner /> {activity[e.id] || 'Working'}</p>}
        {paused && model && <button className="secondary" onClick={() => void resume(e.id, model)}><Play size={15} /> Continue</button>}
        {error && <p className="err" role="alert">{error}</p>}
      </div></div>
      {model ? <Composer raw={isFootage} accept="video/*,audio/*,image/*" placeholder="Ask for a change" busy={busy} onStop={() => stop(e.id)} onSend={(t, a, r) => { setError(''); ask(e.id, t || 'Use these too.', r, a, model).catch((x) => setError(errorText(x))) }}><ModelPicker value={model} onChange={(chatModel) => s.update({ chatModel })} /></Composer> : <p className="note">Add an API key in Settings to continue this edit.</p>}
    </div>
  )
}
