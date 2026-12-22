import { Download, Music, Pencil, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { safeName, saveFile } from '../lib/files'
import { errorText, extForType } from '../lib/util'
import type { MediaKind } from '../providers/types'
import { useCreations } from '../store/creations'
import { useEdits } from '../store/edits'
import { loadBlob, useMedia, type Asset } from '../store/media'
import { CopyButton, Spinner } from './bits'
import { useHandoff, type Task } from './handoff'
import { useNav } from './nav'

const FILTERS: [MediaKind | 'all', string][] = [['all', 'All'], ['image', 'Pictures'], ['video', 'Videos'], ['audio', 'Audio'], ['text', 'Transcripts']]

export function LibraryView() {
  const assets = useMedia((m) => m.assets)
  const [kind, setKind] = useState<MediaKind | 'all'>('all')
  const [shown, setShown] = useState(48)
  const list = assets.filter((a) => kind === 'all' || a.kind === kind)
  return (
    <div className="page">
      <header className="top"><h1>Library</h1></header>
      <div className="scroller"><div className="library">
        {!assets.length ? <div className="empty"><h1>Nothing here yet</h1><p>Every picture, video and sound you create is saved on this device and shown here.</p><button className="primary" onClick={() => useNav.getState().go('create')}>Create something</button></div> : (
          <>
            <div className="seg left" role="group" aria-label="Show">{FILTERS.map(([k, l]) => <button key={k} aria-pressed={k === kind} onClick={() => setKind(k)}>{l}</button>)}</div>
            <div className="assets">{list.slice(0, shown).map((a) => <AssetCard key={a.id} a={a} />)}</div>
            {!list.length && <p className="quiet">None yet.</p>}
            {list.length > shown && <button className="secondary" onClick={() => setShown(shown + 48)}>Show more</button>}
          </>
        )}
      </div></div>
    </div>
  )
}

/** The address to show something from the library with. */
function useSrc(a: Asset) {
  const [src, setSrc] = useState(a.url)
  useEffect(() => {
    if (a.url || a.kind === 'text') return
    let url = ''
    let gone = false
    void loadBlob(a.id).then((b) => {
      if (b && !gone) setSrc((url = URL.createObjectURL(b)))
    })
    return () => {
      gone = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [a])
  return src
}

/** A small, silent look at something in the library. */
export function AssetPreview({ a }: { a: Asset }) {
  const src = useSrc(a)
  return a.kind === 'image' ? <img src={src} alt="" loading="lazy" /> : a.kind === 'video' ? <video src={src} muted playsInline preload="metadata" /> : <span className="hold"><Music size={24} /></span>
}

export function AssetCard({ a }: { a: Asset }) {
  const src = useSrc(a)
  const [error, setError] = useState('')
  const edit: Task | null = a.url ? null : a.kind === 'image' ? 'image-edit' : a.kind === 'video' ? 'studio' : null
  const use = (task: Task) => {
    useEdits.getState().open(null)
    // From the library it starts something new. In Create it carries on the conversation.
    if (useNav.getState().tab !== 'create' || task === 'studio') useCreations.getState().open(null)
    useHandoff.getState().set({ task, asset: a })
    useNav.getState().go('create')
  }
  const save = async () => {
    try {
      if (a.url) return void window.open(a.url, '_blank')
      const b = a.kind === 'text' ? new Blob([a.text ?? ''], { type: 'text/plain' }) : await loadBlob(a.id)
      if (b) await saveFile(`${safeName(a.prompt || a.task)}-${a.id.slice(0, 4)}.${extForType(b.type)}`, b)
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <figure className="asset" data-kind={a.kind}>
      {a.kind === 'text' ? <p className="transcript">{a.text}</p> : !src ? <div className="hold"><Spinner /></div> : a.kind === 'image' ? <img src={src} alt={a.prompt} loading="lazy" /> : a.kind === 'video' ? <video src={src} controls playsInline preload="metadata" /> : <audio src={src} controls />}
      <figcaption>
        {a.prompt && <p title={a.prompt}>{a.prompt}</p>}
        <small>{a.model}</small>
        {a.url && <p className="err">Kept as a link only. Save it soon, because the provider may delete it.</p>}
        {error && <p className="err">{error}</p>}
        <div className="row">
          {a.kind === 'text' && <CopyButton text={a.text ?? ''} />}
          {edit && <button className="text" onClick={() => use(edit)}><Pencil size={14} /> Edit</button>}
          {a.kind === 'image' && !a.url && <button className="text" onClick={() => use('image-to-video')}><Sparkles size={14} /> Animate</button>}
          <button className="icon" aria-label="Save" title="Save" onClick={() => void save()}><Download size={17} /></button>
          <button className="icon" aria-label="Delete" title="Delete" onClick={() => confirm('Delete this from your library? This cannot be undone.') && void useMedia.getState().remove(a.id)}><Trash2 size={17} /></button>
        </div>
      </figcaption>
    </figure>
  )
}
