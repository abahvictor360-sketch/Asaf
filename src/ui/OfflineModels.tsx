import { Download as Get, ExternalLink, FilePlus2, Pause, Play, Trash2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { platform } from '../lib/platform'
import { errorText } from '../lib/util'
import { readLink, sizeText, type Choice } from '../local/links'
import { lookUp, pageOf, search, SUGGESTED, useLocal } from '../local/models'
import { useSettings } from '../store/settings'
import { CopyButton, Sheet, Spinner } from './bits'

/** What a link led to, waiting for the person's choice. */
interface Offer {
  title: string
  link: string
  files: (Choice & { best?: boolean })[]
  eyes?: Choice
}

export function OfflineSection() {
  const { local, downloads } = useSettings()
  const { progress, resume, pause, discard, remove, addFile } = useLocal()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [offer, setOffer] = useState<Offer>()
  const [hits, setHits] = useState<{ repo: string; downloads: number }[]>()
  const input = useRef<HTMLInputElement>(null)

  const attempt = async (what: string, fn: () => Promise<unknown>) => {
    setError('')
    setBusy(what)
    try {
      await fn()
    } catch (e) {
      setError(errorText(e))
    }
    setBusy('')
  }
  const openRepo = async (repo: string, link: string, want?: string, quant?: string) => {
    const found = await lookUp(repo, quant)
    const files = want ? [...found.files].map((f) => ({ ...f, best: f.file === want })).sort((a, b) => +b.best - +a.best) : found.files
    setOffer({ title: repo.split('/')[1], link, files, eyes: found.eyes })
  }
  const look = (raw: string) =>
    attempt('look', async () => {
      setHits(undefined)
      // Plain words are a search. Anything with a slash is meant as a link.
      if (!raw.includes('/')) return setHits(await search(raw))
      const l = readLink(raw)
      if (!('file' in l)) return openRepo(l.repo, `https://huggingface.co/${l.repo}`, undefined, l.quant)
      const link = l.repo ? raw.trim() : l.file.url
      if (l.repo) return openRepo(l.repo, link, l.file.file).catch(() => setOffer({ title: l.file.file, link, files: [l.file] }))
      setOffer({ title: l.file.file, link, files: [l.file] })
    })

  return (
    <section>
      <h2>Offline models</h2>
      <p>Download an AI model once and use it without the internet, a key or any charges. What you write never leaves this device. They are far smaller than the models you connect with a key, so expect simpler answers, and slower ones on phones.</p>

      {(!!local.length || !!downloads.length) && (
        <ul className="models" aria-label="Your offline models">
          {downloads.map((d) => {
            const p = progress[d.id]
            const total = d.parts.reduce((n, x) => n + x.size, 0)
            return (
              <li key={d.id}>
                <div><strong>{d.name}</strong><small aria-live="polite">{p?.running ? `Downloading: ${sizeText(p.loaded)} of ${sizeText(total)}` : 'Paused'}</small></div>
                <div className="row">
                  {p?.running ? <button className="icon" aria-label={`Pause ${d.name}`} title="Pause" onClick={() => pause(d.id)}><Pause size={17} /></button> : <button className="icon" aria-label={`Continue ${d.name}`} title="Continue" onClick={() => resume(d.id)}><Play size={17} /></button>}
                  <button className="icon" aria-label={`Cancel ${d.name}`} title="Cancel" onClick={() => confirm(`Cancel the download of ${d.name}?`) && void attempt('', () => discard(d.id))}><X size={18} /></button>
                </div>
                <progress max={total || 1} value={p?.loaded ?? 0} aria-label={`Download of ${d.name}`} />
                {p?.error && <p className="err" role="alert">{p.error}</p>}
              </li>
            )
          })}
          {local.map((m) => (
            <li key={m.id}>
              <div><strong>{m.name}</strong><small>{sizeText(m.size)}{m.eyes && ', understands pictures'}. Choose it from the model list in Chat or Build.</small></div>
              <button className="icon" aria-label={`Delete ${m.name}`} title="Delete" onClick={() => confirm(`Delete ${m.name} from this device? This frees ${sizeText(m.size)}.`) && void attempt('', () => remove(m.id))}><Trash2 size={17} /></button>
            </li>
          ))}
        </ul>
      )}

      <h3>Download from a link</h3>
      <form className="linkform" onSubmit={(e) => (e.preventDefault(), text.trim() && void look(text.trim()))}>
        <label className="field"><span>Model link, or a name to search for</span><input value={text} placeholder="https://huggingface.co/…" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" onChange={(e) => setText(e.target.value)} /></label>
        <button className="primary" disabled={!!busy || !text.trim()}>{busy === 'look' ? <><Spinner /> Looking</> : 'Find model'}</button>
      </form>
      {error && <p className="err" role="alert">{error}</p>}
      {hits && (hits.length ? <ul className="models" aria-label="Search results">{hits.map((h) => (
        <li key={h.repo}><div><strong>{h.repo.split('/')[1]}</strong><small>By {h.repo.split('/')[0]}, {h.downloads.toLocaleString()} downloads</small></div><button className="secondary" disabled={!!busy} onClick={() => void attempt(h.repo, () => openRepo(h.repo, `https://huggingface.co/${h.repo}`))}>{busy === h.repo ? <Spinner /> : 'Choose'}</button></li>
      ))}</ul> : <p className="quiet">No models found. Try fewer words.</p>)}
      <p className="quiet">Works with Hugging Face pages and any link to a .gguf file.</p>
      <button className="text" disabled={!!busy} onClick={() => input.current?.click()}>{busy === 'file' ? <><Spinner /> Copying the file</> : <><FilePlus2 size={15} /> Add a file from this {platform === 'desktop' ? 'computer' : 'device'}</>}</button>
      <input ref={input} type="file" hidden aria-label="Model file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void attempt('file', () => addFile(f)) }} />

      <h3>Models to try</h3>
      <ul className="models" aria-label="Models to try">
        {SUGGESTED.map((m) => {
          const link = pageOf(m.repo, m.file)
          const have = local.some((x) => x.link === link) || downloads.some((x) => x.link === link)
          return (
            <li key={m.file}>
              <div><strong>{m.name}</strong><small>{m.size}. {m.about}</small></div>
              <button className="secondary" aria-label={`Download ${m.name}`} disabled={have || !!busy} onClick={() => void attempt(m.file, () => openRepo(m.repo, link, m.file))}>{busy === m.file ? <Spinner /> : have ? 'Added' : <><Get size={15} /> Download</>}</button>
              <div className="link"><code title={link}>{link}</code><CopyButton text={link} /><a className="icon" href={link} target="_blank" rel="noopener noreferrer" aria-label={`Open the page of ${m.name}`} title="Open page"><ExternalLink size={15} /></a></div>
            </li>
          )
        })}
      </ul>
      {offer && <OfferSheet o={offer} onClose={() => setOffer(undefined)} />}
    </section>
  )
}

function OfferSheet({ o, onClose }: { o: Offer; onClose(): void }) {
  const start = useLocal((s) => s.start)
  const [pick, setPick] = useState(o.files[0])
  const [eyes, setEyes] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <Sheet title={o.title} onClose={onClose}>
      <form className="keyform" onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        setError('')
        try {
          await start(pick, eyes ? o.eyes : undefined, o.link)
          onClose()
        } catch (x) {
          setError(errorText(x))
          setBusy(false)
        }
      }}>
        {o.files.length > 1 && <p>The same model comes in several sizes. Larger files answer a little better, but need more memory and are slower.</p>}
        <div className="model-list files" role="radiogroup" aria-label="Version">{o.files.map((f) => (
          <button type="button" role="radio" aria-checked={pick === f} aria-pressed={pick === f} key={f.url} onClick={() => setPick(f)}><span>{f.file}</span><small>{[f.size && sizeText(f.size), f.best && o.files.length > 1 && 'recommended'].filter(Boolean).join(', ')}</small></button>
        ))}</div>
        {o.eyes && <label className="check"><input type="checkbox" checked={eyes} onChange={(e) => setEyes(e.target.checked)} /><span>Also understand pictures{o.eyes.size ? ` (${sizeText(o.eyes.size)} more)` : ''}</span></label>}
        <p className="quiet">Models are made by others and have their own terms. Download on Wi-Fi if your data is limited.</p>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="row"><button className="primary" disabled={busy}>{busy ? <><Spinner /> Starting</> : `Download${pick.size ? ` ${sizeText(pick.size + (eyes ? (o.eyes?.size ?? 0) : 0))}` : ''}`}</button></div>
      </form>
    </Sheet>
  )
}
