import { extForType, blobToDataUrl } from '../lib/util'
import { loadBlob, useMedia, type Asset } from '../store/media'
import { AssetPreview } from './LibraryView'
import { Sheet } from './bits'
import { ChevronDown, ChevronLeft, ChevronRight, FilePlus2, Images, Trash2, Upload } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { cleanPath } from '../builder/tools'
import { errorText } from '../lib/util'
import { safeName } from '../lib/files'
import { useProjects, type Project } from '../store/projects'
import { decode } from '../workspace/files'
import Editor from './Editor'

interface Node {
  name: string
  path: string
  kids?: Node[]
}
function tree(paths: string[]): Node[] {
  const root: Node = { name: '', path: '', kids: [] }
  const dirs = new Map<string, Node>([['', root]])
  for (const path of paths) {
    let at = root
    const parts = path.split('/')
    parts.forEach((name, i) => {
      const here = parts.slice(0, i + 1).join('/')
      if (i === parts.length - 1) return void at.kids!.push({ name, path })
      let d = dirs.get(here)
      if (!d) {
        dirs.set(here, (d = { name, path: here, kids: [] }))
        at.kids!.push(d)
      }
      at = d
    })
  }
  const sort = (n: Node) => {
    n.kids!.sort((a, b) => +!!b.kids - +!!a.kids || a.name.localeCompare(b.name))
    n.kids!.forEach((k) => k.kids && sort(k))
  }
  sort(root)
  return root.kids!
}

export default function CodePane({ p, busy }: { p: Project; busy: boolean }) {
  const { apply, live } = useProjects()
  const skipped = live[p.id]?.skipped ?? {}
  // Only names matter here, so typing in a file does not rebuild the tree.
  const names = [...Object.keys(p.files), ...Object.keys(skipped)].sort().join('\n')
  const nodes = useMemo(() => tree(names ? names.split('\n') : []), [names])
  const [sel, setSel] = useState<string>()
  const [open, setOpen] = useState<Set<string>>(() => new Set(['src']))
  const [error, setError] = useState('')
  const [picking, setPicking] = useState(false)
  const upload = useRef<HTMLInputElement>(null)
  const path = sel !== undefined && (Object.hasOwn(p.files, sel) || sel in skipped) ? sel : undefined
  const save = (c: Record<string, string | null>) => {
    setError('')
    apply(p.id, c).catch((e) => setError(errorText(e)))
  }
  const here = path?.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
  const make = () => {
    const n = prompt('File name. Use / for folders, for example src/helpers.js', here)
    if (!n || n === here) return
    try {
      const c = cleanPath(n)
      if (Object.hasOwn(p.files, c) || c in skipped) throw new Error(`${c} already exists.`)
      save({ [c]: '' })
      setSel(c)
    } catch (e) {
      setError(errorText(e))
    }
  }
  const row = (n: Node, depth: number): React.ReactNode => (
    <li key={n.path}>
      <button style={{ paddingLeft: 10 + depth * 14 }} aria-expanded={n.kids && open.has(n.path)} aria-current={n.path === path || undefined} onClick={() => (n.kids ? setOpen((o) => { const x = new Set(o); if (!x.delete(n.path)) x.add(n.path); return x }) : setSel(n.path))}>
        {n.kids ? open.has(n.path) ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : <i />}<span>{n.name}</span>
      </button>
      {n.kids && open.has(n.path) && <ul>{n.kids.map((k) => row(k, depth + 1))}</ul>}
    </li>
  )
  const content = path === undefined ? undefined : p.files[path]
  return (
    <div className="codepane" data-open={path !== undefined || undefined}>
      <div className="tree">
        <div className="bar"><span>Files</span>
          <button className="icon" aria-label="New file" title="New file" disabled={busy} onClick={make}><FilePlus2 size={17} /></button>
          <button className="icon" aria-label="Add files from this device" title="Add files from this device" disabled={busy} onClick={() => upload.current?.click()}><Upload size={17} /></button>
          <button className="icon" aria-label="Add from your library" title="Add from your library" disabled={busy} onClick={() => setPicking(true)}><Images size={17} /></button>
          <input ref={upload} type="file" multiple hidden onChange={async (e) => {
            const picked = [...(e.target.files ?? [])]
            e.target.value = ''
            const add: Record<string, string> = {}
            for (const f of picked) {
              const text = f.size > 12e6 ? null : await decode(f.name, new Uint8Array(await f.arrayBuffer()))
              if (text === null) setError(`${f.name} is larger than 12 MB or not a kind of file Asaf can hold.`)
              else add[cleanPath(here + f.name)] = text
            }
            const over = Object.keys(add).filter((x) => Object.hasOwn(p.files, x))
            if (Object.keys(add).length && (!over.length || confirm(`Replace ${over.join(', ')}?`))) save(add)
          }} />
        </div>
        {nodes.length ? <ul>{nodes.map((n) => row(n, 0))}</ul> : <p className="quiet">No files yet.</p>}
        {live[p.id]?.partial && <p className="quiet">This project is very large, so not every file is listed.</p>}
      </div>
      {picking && <PickSheet onClose={() => setPicking(false)} onPick={async (a) => {
        setPicking(false)
        const blob = await loadBlob(a.id)
        if (!blob || blob.size > 12e6) return setError(blob ? 'This file is larger than 12 MB.' : 'This file was not saved on this device.')
        const base = `${here || `${a.kind === 'image' ? 'images' : a.kind}/`}${safeName(a.prompt).slice(0, 30).replace(/-$/, '')}`
        let at = `${base}.${extForType(blob.type)}`
        for (let i = 2; Object.hasOwn(p.files, at); i++) at = `${base}-${i}.${extForType(blob.type)}`
        save({ [at]: await blobToDataUrl(blob) })
        setSel(at)
      }} />}
      <div className="edit">
        {error && <p className="err" role="alert">{error}</p>}
        {path === undefined ? <div className="empty small"><p>Choose a file to see or edit it.</p></div> : (
          <>
            <div className="bar">
              <button className="icon back" aria-label="All files" onClick={() => setSel(undefined)}><ChevronLeft size={19} /></button>
              <span>{path}</span>
              <button className="icon" aria-label={`Delete ${path}`} title="Delete file" disabled={busy || content === undefined} onClick={() => confirm(`Delete ${path}?`) && save({ [path]: null })}><Trash2 size={17} /></button>
            </div>
            {content === undefined ? <div className="empty small"><p>This file is too large, or is not text, so it is left as it is.</p></div>
              : content.startsWith('data:image') ? <div className="empty small"><img src={content} alt={path} /></div>
              : content.startsWith('data:video') ? <div className="empty small"><video src={content} controls playsInline /></div>
              : content.startsWith('data:audio') ? <div className="empty small"><audio src={content} controls /></div>
              : content.startsWith('data:') ? <div className="empty small"><p>This file cannot be shown as text.</p></div>
              : <Editor key={path} path={path} value={content} readOnly={busy} onChange={(v) => save({ [path]: v })} />}
          </>
        )}
      </div>
    </div>
  )
}

function PickSheet({ onClose, onPick }: { onClose(): void; onPick(a: Asset): void }) {
  const list = useMedia((m) => m.assets).filter((a) => a.kind !== 'text' && !a.url)
  return (
    <Sheet title="Add from your library" onClose={onClose}>
      {list.length ? <div className="picks">{list.slice(0, 60).map((a) => <button key={a.id} onClick={() => onPick(a)}><AssetPreview a={a} /><small>{a.prompt || 'Untitled'}</small></button>)}</div> : <p>Pictures, video and sound you make in Create appear here. You can also ask for them in this project’s chat.</p>}
    </Sheet>
  )
}
