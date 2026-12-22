import { ArrowLeft, ArrowRight, ExternalLink, Maximize2, Minimize2, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PREVIEW_ALLOW } from '../builder/runner'
import { isNear, toAddress } from '../lib/address'
import { isNative, platform } from '../lib/platform'
import { errorText } from '../lib/util'
import { Sheet } from './bits'

/** The parts of Electron's webview used here. */
interface WebView extends HTMLElement {
  loadURL(url: string): Promise<void>
  reload(): void
  stop(): void
  goBack(): void
  goForward(): void
  canGoBack(): boolean
  canGoForward(): boolean
  getURL(): string
}

/** Phones and tablets show sites in a browser of their own, over the app. */
export async function openOnPhone(url: string) {
  const { InAppBrowser, DefaultWebViewOptions: d, iOSViewStyle } = await import('@capacitor/inappbrowser')
  await InAppBrowser.openInWebView({ url, options: { ...d, closeButtonText: 'Close', showURL: true, showToolbar: true, showNavigationButtons: true, android: { ...d.android, allowZoom: true, hardwareBack: true }, iOS: { ...d.iOS, allowInLineMediaPlayback: true, allowsBackForwardNavigationGestures: true, viewStyle: iOSViewStyle.FULL_SCREEN } } })
}

export function AddressForm({ at, onGo }: { at: string; onGo(url: string): void }) {
  const [text, setText] = useState(at)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (document.activeElement !== input.current) setText(at)
  }, [at])
  return (
    <form className="address" onSubmit={(e) => { e.preventDefault(); if (!text.trim()) return; const url = toAddress(text); setText(url); input.current?.blur(); onGo(url) }}>
      <input ref={input} aria-label="Address" value={text} placeholder="Type a web address" inputMode="url" enterKeyHint="go" autoCapitalize="off" autoCorrect="off" spellCheck={false}
        onFocus={(e) => e.target.select()} onBlur={() => setTimeout(() => document.activeElement !== input.current && setText((t) => t || at))} onChange={(e) => setText(e.target.value)} />
    </form>
  )
}

/** Shows a live site, or one served on this device. */
export function Browser({ start, lead, onClose, closeLabel = 'Close this page' }: { start: string; lead?: ReactNode; onClose?(): void; closeLabel?: string }) {
  const [src, setSrc] = useState(start)
  const [run, setRun] = useState(0)
  const [at, setAt] = useState(start)
  const [full, setFull] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [can, setCan] = useState({ back: false, on: false })
  const view = useRef<WebView>(null)
  const real = platform === 'desktop'

  useEffect(() => {
    const v = view.current
    if (!v) return
    const where = () => (setAt(v.getURL()), setCan({ back: v.canGoBack(), on: v.canGoForward() }))
    const on: Record<string, (e: any) => void> = {
      'did-start-loading': () => (setLoading(true), setError('')),
      'did-stop-loading': () => setLoading(false),
      'did-navigate': where,
      'did-navigate-in-page': (e) => e.isMainFrame && where(),
      // -3 is a page the person left before it finished.
      'did-fail-load': (e) => e.isMainFrame && e.errorCode !== -3 && (setAt(e.validatedURL), setError(e.errorCode === -102 ? 'Nothing is running at this address. Start the site, then reload.' : `This page could not be opened (${e.errorDescription}).`)),
    }
    for (const [k, f] of Object.entries(on)) v.addEventListener(k, f)
    return () => {
      for (const [k, f] of Object.entries(on)) v.removeEventListener(k, f)
    }
  }, [])

  const go = (url: string) => {
    setAt(url)
    // Failures arrive through did-fail-load.
    if (view.current) return void view.current.loadURL(url).catch(() => {})
    setSrc(url)
    setRun((x) => x + 1)
  }
  const u = new URL(src)
  const blocked = !real && u.protocol === 'http:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1'
  return (
    <div className="preview" data-full={full || undefined}>
      <div className="bar">
        {lead}
        {real && (
          <>
            <button className="icon" aria-label="Back" title="Back" disabled={!can.back} onClick={() => view.current?.goBack()}><ArrowLeft size={17} /></button>
            <button className="icon" aria-label="Forward" title="Forward" disabled={!can.on} onClick={() => view.current?.goForward()}><ArrowRight size={17} /></button>
          </>
        )}
        <AddressForm at={at} onGo={go} />
        {loading ? <button className="icon" aria-label="Stop loading" title="Stop loading" onClick={() => view.current?.stop()}><X size={17} /></button>
          : <button className="icon" aria-label="Reload" title="Reload" onClick={() => (view.current ? (error ? go(at) : view.current.reload()) : setRun((x) => x + 1))}><RefreshCw size={17} /></button>}
        <a className="icon" href={at} target="_blank" rel="noopener noreferrer" aria-label="Open in your own browser" title="Open in your own browser"><ExternalLink size={17} /></a>
        <button className="icon" aria-label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen' : 'Full screen'} onClick={() => setFull(!full)}>{full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
        {onClose && <button className="text" onClick={onClose}>{closeLabel}</button>}
      </div>
      {error && <div className="empty small" role="alert"><p>{error}</p></div>}
      {real ? <webview ref={view as never} src={start} partition="persist:browser" className={error ? 'gone' : undefined} title="Website" {...({ allowpopups: 'true' } as object)} />
        : blocked ? <div className="empty small"><p>Browsers only show secure (https) pages here. Open this one in a new tab, or use the Asaf app.</p></div>
        : (
          <>
            {/* A page from Asaf's own address must not be able to reach Asaf. */}
            <iframe key={run} title="Website" src={src} allow={PREVIEW_ALLOW} referrerPolicy="no-referrer" sandbox={`allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads${u.origin === location.origin ? '' : ' allow-same-origin'}`} />
            {!isNear(u.hostname) && <p className="hint">Empty page? Many sites refuse to open inside another page. <a href={src} target="_blank" rel="noopener noreferrer">Open it in a new tab</a>, or use the Asaf app, which can show them.</p>}
          </>
        )}
    </div>
  )
}

export function AddressSheet({ onGo, onClose }: { onGo(url: string): void; onClose(): void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  return (
    <Sheet title="Open a website" onClose={onClose}>
      <form className="keyform" onSubmit={async (e) => {
        e.preventDefault()
        setError('')
        const url = toAddress(text)
        if (!isNative) return onGo(url)
        try {
          await openOnPhone(url)
        } catch (x) {
          setError(errorText(x))
        }
      }}>
        <label className="field"><span>Web address</span><input autoFocus required value={text} placeholder="example.com" inputMode="url" enterKeyHint="go" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => setText(e.target.value)} /></label>
        <p className="quiet">{isNative ? 'To see a site running on your computer, connect both to the same Wi-Fi and use the computer’s network address, such as 192.168.1.20:5173.' : 'For a site running on this computer, its port number is enough, such as 3000.'}</p>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="row"><button className="primary" disabled={!text.trim()}>Open</button></div>
      </form>
    </Sheet>
  )
}
