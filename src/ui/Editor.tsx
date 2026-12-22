import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { basicSetup, EditorView } from 'codemirror'
import { useEffect, useRef } from 'react'

const langFor = (path: string) => {
  const ext = path.split('.').pop()!
  if (/^(m?jsx?|tsx?)$/.test(ext)) return javascript({ jsx: true, typescript: ext.startsWith('ts') })
  const langs: Record<string, () => Extension> = { html, svg: html, css, json, md: markdown }
  return langs[ext]?.() ?? []
}

export default function Editor({ path, value, readOnly, onChange }: { path: string; value: string; readOnly: boolean; onChange(v: string): void }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const lock = useRef(new Compartment())
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    const dark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches)
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        // Keep the file's own line endings.
        extensions: [EditorState.lineSeparator.of(value.includes('\r\n') ? '\r\n' : '\n'), basicSetup, langFor(path), EditorView.lineWrapping, dark ? oneDark : [], lock.current.of(EditorState.readOnly.of(readOnly)), EditorView.updateListener.of((u) => u.docChanged && u.transactions.some((t) => t.isUserEvent('input') || t.isUserEvent('delete') || t.isUserEvent('undo') || t.isUserEvent('redo') || t.isUserEvent('move')) && change.current(u.state.sliceDoc()))],
      }),
    })
    view.current = v
    return () => v.destroy()
  }, [])
  useEffect(() => {
    view.current?.dispatch({ effects: lock.current.reconfigure(EditorState.readOnly.of(readOnly)) })
  }, [readOnly])
  useEffect(() => {
    const v = view.current
    if (v && v.state.sliceDoc() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value])
  return <div className="editor" ref={host} />
}
