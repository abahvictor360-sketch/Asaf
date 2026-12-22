import { Maximize2, Minimize2, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { bundle, hasPage } from '../builder/bundle'
import { connectPreview, PREVIEW_ALLOW, SANDBOX, type LogLine } from '../builder/runner'
import type { Files } from '../store/projects'
import { Spinner } from './bits'

export function Preview({ files, env, busy, server, onServer, onLogs }: { files: Files; env: string; busy: boolean; server?: string; onServer(url?: string): void; onLogs(fn: (l: LogLine[]) => LogLine[]): void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [page, setPage] = useState<string>()
  const [run, setRun] = useState(0)
  const [full, setFull] = useState(false)
  const empty = !Object.keys(files).length
  const page0 = hasPage(files)

  useEffect(() => {
    if (!page0 || server) return onLogs((x) => (x.length ? [] : x))
    let off = () => {}
    let dead = false
    // While the builder is writing, wait for a pause so half-finished files do not flash errors.
    const t = setTimeout(async () => {
      const { html, errors } = await bundle(files, page, JSON.parse(env))
      if (dead || !frame.current) return
      onLogs(() => errors.map((text) => ({ level: 'error', text })))
      off = connectPreview(frame.current, html, { log: (l) => onLogs((x) => (x.length < 200 ? [...x, l] : x)), navigate: setPage })
    }, busy ? 1500 : 300)
    return () => {
      dead = true
      clearTimeout(t)
      off()
    }
  }, [files, env, page, run, busy, page0, server, onLogs])

  return (
    <div className="preview" data-full={full || undefined}>
      <div className="bar">
        <span>{server ?? page ?? page0 ?? 'Preview'}</span>
        {server && <button className="icon" aria-label="Close this server's page" title="Close this server's page" onClick={() => onServer(undefined)}><X size={17} /></button>}
        <button className="icon" aria-label="Restart the app" title="Restart the app" onClick={() => (setPage(undefined), setRun((x) => x + 1))}><RefreshCw size={17} /></button>
        <button className="icon" aria-label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen' : 'Full screen'} onClick={() => setFull(!full)}>{full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
      </div>
      {server ? <iframe key={`${server}${run}`} title="App preview" src={server} allow={PREVIEW_ALLOW} />
        : empty ? <div className="empty small">{busy ? <><Spinner /><p>Your app will appear here once the first files are written.</p></> : <p>Nothing to show yet. Ask for something in the chat.</p>}</div>
        : !page0 ? <div className="empty small"><p>This project has no web page to show. Run it in the Terminal, or ask in the chat.</p></div>
        : <iframe ref={frame} title="App preview" sandbox={SANDBOX} allow={PREVIEW_ALLOW} />}
    </div>
  )
}
