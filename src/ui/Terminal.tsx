import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { CornerDownLeft, RotateCcw, Square } from 'lucide-react'
import { useEffect, useReducer, useRef, useState } from 'react'
import { desk, platform } from '../lib/platform'
import { errorText } from '../lib/util'
import { envFor } from '../workspace/env'
import { serverIn, useProjects, type Project } from '../store/projects'
import { promptFor, runShell } from '../workspace/shell'

export default function Terminal({ p }: { p: Project }) {
  return platform === 'desktop' && p.folder?.kind === 'desktop' ? <Computer p={p} /> : <Device p={p} />
}

// ---- The computer's own shell

interface Session {
  term: XTerm
  fit: FitAddon
  el: HTMLDivElement
  key: Promise<string>
  ended?: boolean
}
// Sessions outlive the tab, so a running server is not lost by looking at the chat.
const sessions = new Map<string, Session>()
const THEME = { background: '#1d1b1a', foreground: '#ece8e3', cursor: '#ff8468', selectionBackground: '#5a504a' }

function startSession(id: string, folder: string): Session {
  const el = document.createElement('div')
  el.className = 'xterm-host'
  const term = new XTerm({ fontFamily: '"JetBrains Mono Variable", monospace', fontSize: 13.5, theme: THEME, cursorBlink: true, scrollback: 5000 })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank')))
  const s: Session = { term, fit, el, key: desk<string>('terminal', folder, 80, 24, envFor(id)) }
  let sync: ReturnType<typeof setTimeout>
  let tail = ''
  void s.key.then(
    (key) => {
      const off = window.asafDesktop!.onWs((e) => {
        if (e.key !== key) return
        if (e.type === 'exit') {
          s.ended = true
          term.write('\r\n\x1b[2mThe terminal has closed.\x1b[0m\r\n')
          return off()
        }
        term.write(e.data!)
        tail = (tail + e.data!.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')).slice(-600)
        const server = serverIn(tail)
        const st = useProjects.getState()
        if (server && st.live[id]?.server !== server) {
          tail = ''
          st.setLive(id, { server })
        }
        // When the terminal goes quiet, pick up files that commands changed.
        clearTimeout(sync)
        sync = setTimeout(() => void st.sync(id), 1000)
      })
      term.onData((d) => void desk('type', key, d))
      term.onResize(({ cols, rows }) => void desk('resize', key, cols, rows))
    },
    (e) => term.write(errorText(e)),
  )
  sessions.set(id, s)
  return s
}

function Computer({ p }: { p: Project }) {
  const host = useRef<HTMLDivElement>(null)
  const [n, again] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    const s = sessions.get(p.id) ?? startSession(p.id, p.folder!.id)
    host.current!.append(s.el)
    if (!s.term.element) s.term.open(s.el)
    const fit = () => {
      if (!host.current?.clientWidth) return
      s.fit.fit()
      void s.key.then((k) => desk('resize', k, s.term.cols, s.term.rows)).catch(() => {})
    }
    fit()
    s.term.focus()
    const ro = new ResizeObserver(fit)
    ro.observe(host.current!)
    return () => {
      ro.disconnect()
      s.el.remove()
    }
  }, [p.id, p.folder, n])
  const restart = () => {
    const s = sessions.get(p.id)
    sessions.delete(p.id)
    void s?.key.then((k) => desk('endTerminal', k)).catch(() => {})
    s?.term.dispose()
    s?.el.remove()
    again()
  }
  return (
    <div className="term">
      <div className="bar"><span>{p.folder!.path}</span><button className="icon" aria-label="New terminal" title="Close this terminal and start a new one" onClick={restart}><RotateCcw size={16} /></button></div>
      <div className="term-real" ref={host} />
    </div>
  )
}

// ---- Phones, tablets and browsers

interface Line {
  kind: 'in' | 'out' | 'bad'
  text: string
}
interface Log {
  lines: Line[]
  past: string[]
  running?: AbortController
}
const logs = new Map<string, Log>()
const KEYS = ['Tab', '↑', '↓', '/', '-', '|', '>', '~', '"', '$', '*']

function Device({ p }: { p: Project }) {
  const shell = useProjects((s) => s.shell)(p.id)
  const [, draw] = useReducer((x: number) => x + 1, 0)
  const [text, setText] = useState('')
  const at = useRef(-1)
  const box = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLDivElement>(null)
  let log = logs.get(p.id)!
  if (!log) logs.set(p.id, (log = { lines: [], past: [] }))
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])
  useEffect(() => void end.current?.scrollIntoView({ block: 'end' }), [log.lines.length])
  const redraw = () => alive.current && draw()

  const run = async () => {
    const command = text.trim()
    if (!command || log.running) return
    setText('')
    at.current = -1
    if (log.past[0] !== command) log.past.unshift(command)
    if (command === 'clear') {
      log.lines = []
      return redraw()
    }
    log.lines.push({ kind: 'in', text: `${promptFor(shell)} $ ${command}` })
    const abort = (log.running = new AbortController())
    redraw()
    try {
      const r = await runShell(shell, command, abort.signal)
      const out = r.output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\n$/, '')
      if (out) log.lines.push({ kind: r.code ? 'bad' : 'out', text: out.slice(-100_000) })
    } catch (e) {
      log.lines.push({ kind: 'bad', text: abort.signal.aborted ? 'Stopped.' : errorText(e) })
    }
    log.running = undefined
    log.lines = log.lines.slice(-400)
    redraw()
  }
  const complete = () => {
    const [, head, word] = /^(.*?)([^\s"']*)$/s.exec(text)!
    const dir = promptFor(shell).replace(/^~\/?/, '')
    const base = dir ? dir + '/' : ''
    const hits = new Set<string>()
    for (const f of Object.keys(p.files)) if (f.startsWith(base + word)) {
      const rest = f.slice(base.length)
      const cut = rest.indexOf('/', word.length)
      hits.add(cut < 0 ? rest : rest.slice(0, cut + 1))
    }
    const all = [...hits].sort()
    if (!all.length) return
    let same = all[0]
    for (const h of all) while (!h.startsWith(same)) same = same.slice(0, -1)
    if (same.length > word.length) setText(head + same)
    else {
      log.lines.push({ kind: 'out', text: all.slice(0, 60).join('  ') })
      redraw()
    }
  }
  const past = (step: number) => {
    at.current = Math.max(-1, Math.min(log.past.length - 1, at.current + step))
    setText(log.past[at.current] ?? '')
  }
  const press = (k: string) => {
    const el = box.current!
    if (k === 'Tab') complete()
    else if (k === '↑') past(1)
    else if (k === '↓') past(-1)
    else {
      const [a, b] = [el.selectionStart ?? text.length, el.selectionEnd ?? text.length]
      setText(text.slice(0, a) + k + text.slice(b))
      requestAnimationFrame(() => el.setSelectionRange(a + 1, a + 1))
    }
    el.focus()
  }
  return (
    <div className="term">
      <div className="term-out" onClick={() => !getSelection()?.toString() && box.current?.focus()}>
        {!log.lines.length && <p className="term-hint">Type a command, such as ls, git status, node app.js or python main.py. This terminal runs inside Asaf, so it cannot start servers or install system programs.</p>}
        {log.lines.map((l, i) => <pre key={i} data-kind={l.kind}>{l.text}</pre>)}
        {log.running && <pre className="term-wait">Running…</pre>}
        <div ref={end} />
      </div>
      <form className="term-in" onSubmit={(e) => (e.preventDefault(), void run())}>
        <span>{promptFor(shell)} $</span>
        <input ref={box} aria-label="Command" value={text} onChange={(e) => setText(e.target.value)} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="go" onKeyDown={(e) => {
          const k = { Tab: 'Tab', ArrowUp: '↑', ArrowDown: '↓' }[e.key]
          if (k && !e.shiftKey) (e.preventDefault(), press(k))
          else if (e.key === 'c' && e.ctrlKey && log.running) log.running.abort()
        }} />
        {log.running ? <button type="button" className="icon" aria-label="Stop" title="Stop" onClick={() => log.running?.abort()}><Square size={15} fill="currentColor" /></button> : <button className="icon" aria-label="Run" title="Run" disabled={!text.trim()}><CornerDownLeft size={18} /></button>}
      </form>
      <div className="term-keys">{KEYS.map((k) => <button key={k} type="button" aria-label={{ '↑': 'Previous command', '↓': 'Next command' }[k] ?? k} onPointerDown={(e) => e.preventDefault()} onClick={() => press(k)}>{k}</button>)}</div>
    </div>
  )
}
