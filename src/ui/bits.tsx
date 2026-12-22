import type { Ask } from '../agent/loop'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { ArrowUp, Check, ChevronDown, FileText, Film, KeyRound, Paperclip, Search, Square, X } from 'lucide-react'
import { Marked } from 'marked'
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toAttachment } from '../lib/files'
import { errorText } from '../lib/util'
import type { Attachment, ChatMessage, ModelInfo, ToolResult } from '../providers/types'
import { chatModels, findProvider, useSettings, type ModelRef } from '../store/settings'
import { useNav } from './nav'

export const Logo = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
    <rect width="512" height="512" rx="112" fill="#d6391c" />
    <g fill="none" stroke="#fff" strokeWidth="40" strokeLinecap="round"><path d="M256 112C236 214 196 318 132 398M256 112C276 214 316 318 380 398M256 112V398M170 292q86 34 172 0" /></g>
  </svg>
)
export const Spinner = () => <span className="spin" role="status" aria-label="Working" />

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    code({ text, lang }) {
      const l = lang?.split(/\s/)[0] ?? ''
      const body = l && hljs.getLanguage(l) ? hljs.highlight(text, { language: l }).value : esc(text)
      return `<div class="code"><div class="code-head"><span>${esc(l || 'text')}</span><button type="button" data-copy>Copy</button></div><pre><code>${body}</code></pre></div>`
    },
  },
})
DOMPurify.addHook('afterSanitizeAttributes', (n) => {
  if (n.tagName === 'A') {
    n.setAttribute('target', '_blank')
    n.setAttribute('rel', 'noopener noreferrer')
  }
  // Loading a picture from the web would tell that site what the reply put in its address.
  if (n.tagName === 'IMG' && !n.getAttribute('src')?.startsWith('data:image/')) {
    const a = document.createElement('a')
    a.href = n.getAttribute('src') ?? ''
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.textContent = n.getAttribute('alt') || 'Picture'
    n.replaceWith(a)
  }
})

export const Markdown = memo(({ text }: { text: string }) => {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false }), { FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'select'], FORBID_ATTR: ['style'] }).replace(/<table>/g, '<div class="table"><table>').replace(/<\/table>/g, '</table></div>'), [text])
  return (
    <div
      className="md"
      onClick={(e) => {
        const b = (e.target as Element).closest<HTMLElement>('[data-copy]')
        if (!b) return
        void navigator.clipboard.writeText(b.closest('.code')!.querySelector('code')!.textContent ?? '').then(() => {
          b.textContent = 'Copied'
          setTimeout(() => (b.textContent = 'Copy'), 1500)
        })
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
})

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return <button className="text" onClick={() => void navigator.clipboard.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)))}>{done ? <><Check size={14} /> Copied</> : 'Copy'}</button>
}

export function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} className="sheet" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="sheet-in">
        <header><h2>{title}</h2><button className="icon" aria-label="Close" onClick={() => ref.current?.close()}><X size={20} /></button></header>
        {children}
      </div>
    </dialog>
  )
}

export function ConnectFirst({ what, offline }: { what: string; offline?: boolean }) {
  return (
    <div className="empty">
      <KeyRound size={36} strokeWidth={1.5} />
      <h1>Add an API key to start</h1>
      <p>{what}{offline && ' Or download an offline model, which needs no key.'}</p>
      <button className="primary" onClick={() => useNav.getState().go('settings', 'keys')}>Open settings</button>
    </div>
  )
}

export function ModelPicker({ value, onChange }: { value?: ModelInfo; onChange(r: ModelRef): void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="pick" onClick={() => setOpen(true)} title="Choose a model">
        <span>{value ? value.name : 'Choose a model'}</span><ChevronDown size={16} />
      </button>
      {open && <ModelSheet value={value} onChange={onChange} onClose={() => setOpen(false)} />}
    </>
  )
}

function ModelSheet({ value, onChange, onClose }: { value?: ModelInfo; onChange(r: ModelRef): void; onClose(): void }) {
  const s = useSettings()
  const [q, setQ] = useState('')
  const all = chatModels(s)
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = all.filter((m) => words.every((w) => `${m.name} ${m.id} ${findProvider(m.provider)?.name}`.toLowerCase().includes(w)))
  const groups = [...new Set(hits.map((m) => m.provider))]
  const providers = [...new Set(all.map((m) => m.provider))].filter((p) => p !== 'local')
  const choose = (m: ModelRef) => {
    onChange(m)
    onClose()
  }
  const typed = q.trim()
  return (
    <Sheet title="Choose a model" onClose={onClose}>
      <label className="search"><Search size={17} /><input autoFocus={matchMedia('(pointer: fine)').matches} placeholder="Search models" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <div className="model-list">
        {groups.map((g) => {
          const items = hits.filter((m) => m.provider === g)
          return (
            <section key={g}>
              <h3>{findProvider(g)?.name}</h3>
              {items.slice(0, q ? 60 : 25).map((m) => (
                <button key={m.id} aria-pressed={value?.id === m.id && value.provider === g} onClick={() => choose({ provider: g, id: m.id })}><span>{m.name}</span>{m.name !== m.id && m.provider !== 'local' && <small>{m.id}</small>}</button>
              ))}
              {items.length > (q ? 60 : 25) && <p className="quiet">{items.length - (q ? 60 : 25)} more. Search to find them.</p>}
            </section>
          )
        })}
        {typed && !all.some((m) => m.id === typed) && (
          <section>
            <h3>Use “{typed}” as a model ID</h3>
            {providers.map((p) => (
              <button key={p} onClick={() => { s.update({ addedModels: [{ id: typed, name: typed, provider: p }, ...s.addedModels] }); choose({ provider: p, id: typed }) }}><span>with {findProvider(p)?.name}</span></button>
            ))}
          </section>
        )}
      </div>
    </Sheet>
  )
}

interface ComposerProps {
  placeholder: string
  busy: boolean
  onSend(text: string, files: Attachment[], raw: File[]): void
  onStop(): void
  children?: ReactNode
  /** Files to pass on untouched, such as video footage. */
  raw?(f: File): boolean
  accept?: string
  initial?: string
  initialRaw?: File[]
  /** Set both to keep the untouched files outside the box. */
  raws?: File[]
  onRaws?(files: File[]): void
  /** Whether this can be sent, when that takes more than having something to send. */
  ready?(text: string): boolean
  note?: string
  /** Label for a large "add files" button, shown until something is added. */
  big?: string
}
export function Composer({ placeholder, busy, onSend, onStop, children, raw, accept, initial = '', initialRaw = [], big, raws: outer, onRaws, ready, note }: ComposerProps) {
  const [text, setText] = useState(initial)
  const [inner, setInner] = useState<File[]>(initialRaw)
  const raws = outer ?? inner
  const setRaws = onRaws ?? setInner
  const can = ready ? ready(text.trim()) : !!(text.trim() || raws.length)
  const [files, setFiles] = useState<Attachment[]>([])
  const [error, setError] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = box.current!
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [text])
  const add = async (list: Iterable<File>) => {
    setError('')
    const all = [...list]
    const whole = all.filter((f) => raw?.(f))
    if (whole.length) setRaws([...raws, ...whole])
    for (const f of all) {
      if (whole.includes(f)) continue
      try {
        const a = await toAttachment(f)
        setFiles((x) => [...x, a])
      } catch (e) {
        setError(errorText(e))
      }
    }
  }
  const go = () => {
    if (busy || (!can && !files.length)) return
    onSend(text.trim(), files, raws)
    setRaws([])
    setText('')
    setFiles([])
  }
  return (
    <form
      className="composer"
      onSubmit={(e) => (e.preventDefault(), go())}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => (e.preventDefault(), void add(e.dataTransfer.files))}
    >
      {error && <p className="err" role="alert">{error}</p>}
      {big && !raws.length && <button type="button" className="bigadd" onClick={() => input.current?.click()}><Paperclip size={20} /> {big}</button>}
      {!!(files.length + raws.length) && <div className="chips">{raws.map((f, i) => <span className="chip" key={i}>{f.type.startsWith('image/') ? <Thumb file={f} /> : <Film size={16} />}<span>{f.name}</span><button type="button" aria-label={`Remove ${f.name}`} onClick={() => setRaws(raws.filter((y) => y !== f))}><X size={14} /></button></span>)}{files.map((a) => <Chip key={a.id} a={a} onRemove={() => setFiles((x) => x.filter((f) => f !== a))} />)}</div>}
      {note && <p className="hint">{note}</p>}
      <textarea
        ref={box}
        id="composer"
        aria-label={placeholder}
        rows={1}
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault()
            void add(e.clipboardData.files)
          }
        }}
        onKeyDown={(e) => {
          // On touch keyboards Enter makes a new line; the send button sends.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) {
            e.preventDefault()
            go()
          }
        }}
      />
      <div className="composer-row">
        <button type="button" className="icon" aria-label="Attach files" title="Attach files" onClick={() => input.current?.click()}><Paperclip size={19} /></button>
        <input ref={input} type="file" accept={accept} multiple hidden onChange={(e) => (void add([...(e.target.files ?? [])]), (e.target.value = ''))} />
        {children}
        {busy ? <button type="button" className="send" aria-label="Stop" title="Stop" onClick={onStop}><Square size={15} fill="currentColor" /></button> : <button className="send" aria-label="Send" title="Send" disabled={!can && !files.length}><ArrowUp size={20} /></button>}
      </div>
    </form>
  )
}

function Thumb({ file }: { file: File }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img src={src} alt="" />
}

const Chip = ({ a, onRemove }: { a: Attachment; onRemove?(): void }) => (
  <span className="chip">
    {a.type.startsWith('image/') ? <img src={`data:${a.type};base64,${a.data}`} alt="" /> : <FileText size={16} />}
    <span>{a.name}</span>
    {onRemove && <button type="button" aria-label={`Remove ${a.name}`} onClick={onRemove}><X size={14} /></button>}
  </span>
)

export function Message({ m, live, children }: { m: ChatMessage; live?: boolean; children?: ReactNode }) {
  if (m.role === 'user')
    return (
      <article className="msg user">
        {!!m.attachments?.length && <div className="chips">{m.attachments.map((a) => <Chip key={a.id} a={a} />)}</div>}
        {m.text && <p>{m.text}</p>}
        {children}
      </article>
    )
  return (
    <article className="msg">
      {m.reasoning?.trim() && <details className="think"><summary>{live && !m.text ? 'Thinking' : 'Thoughts'}</summary><Markdown text={m.reasoning} /></details>}
      {m.text && <Markdown text={m.text} />}
      {live && !m.text && !m.toolCalls && <p className="waiting"><Spinner /></p>}
      {m.error && <p className="err" role="alert">{m.error}</p>}
      {children}
    </article>
  )
}

/** Keeps the newest message in view, unless the person has scrolled up to read. */
export function useStickToEnd(dep: unknown, reset: unknown) {
  const ref = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const last = useRef(0)
  useEffect(() => {
    stuck.current = true
  }, [reset])
  useEffect(() => {
    const el = ref.current
    if (el && stuck.current) el.scrollTop = el.scrollHeight
  }, [dep, reset])
  // Pictures and videos take up room only once they have loaded.
  useEffect(() => {
    const el = ref.current
    if (!el?.firstElementChild) return
    const grown = new ResizeObserver(() => stuck.current && (el.scrollTop = el.scrollHeight))
    grown.observe(el.firstElementChild)
    return () => grown.disconnect()
  }, [reset])
  const onScroll = () => {
    const el = ref.current!
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    // Only moving up lets go. Being short of the end can also mean that something just loaded below.
    if (atEnd) stuck.current = true
    else if (el.scrollTop < last.current) stuck.current = false
    last.current = el.scrollTop
  }
  return { ref, onScroll }
}

export function Asking({ a }: { a: Ask }) {
  return (
    <div className="asking" role="alertdialog" aria-label={a.title}>
      <p><strong>{a.title}</strong>{a.why && ` ${a.why}`}</p>
      <pre>{a.command}</pre>
      <div className="row">
        <button className="primary" onClick={() => a.answer('yes')}>{a.yes}</button>
        {a.always && <button className="secondary" onClick={() => a.answer('always')}>{a.always}</button>}
        <button className="text" onClick={() => a.answer('no')}>{a.yes === 'Run once' ? 'Don’t run' : 'Don’t allow'}</button>
      </div>
    </div>
  )
}

export function Ran({ command, result }: { command: string; result?: ToolResult }) {
  return (
    <details className="ran" data-bad={result?.isError || undefined}>
      <summary><code>{command}</code></summary>
      <pre>{result ? result.output || '(no output)' : 'Running…'}</pre>
    </details>
  )
}
