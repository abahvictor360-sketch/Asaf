import type { Files } from '../store/projects'
import { bundle } from './bundle'

export interface LogLine {
  level: 'log' | 'info' | 'warn' | 'error'
  text: string
}

// No allow-same-origin: generated code gets its own empty origin and cannot reach the API keys.
export const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-pointer-lock allow-downloads'
export const PREVIEW_ALLOW = 'fullscreen; autoplay; clipboard-write; gyroscope; accelerometer'

/** Hand a page to a preview iframe once it says it is ready. Returns a clean-up function. */
export function connectPreview(frame: HTMLIFrameElement, html: string, on: { log(l: LogLine): void; navigate?(page: string): void }): () => void {
  const listen = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || !e.data) return
    if (e.data.type === 'asaf-ready') frame.contentWindow!.postMessage({ type: 'asaf-render', html }, '*')
    else if (e.data.type === 'asaf-console') on.log({ level: e.data.value?.level, text: String(e.data.value?.text) })
    else if (e.data.type === 'asaf-navigate') on.navigate?.(String(e.data.value))
  }
  window.addEventListener('message', listen)
  frame.src = `${import.meta.env.BASE_URL}preview.html`
  return () => window.removeEventListener('message', listen)
}

/** Load the app off screen and tell the model what happened. */
export async function checkPreview(files: Files, env?: Record<string, string>): Promise<string> {
  if (!Object.keys(files).length) return 'The project is empty.'
  const { html, errors } = await bundle(files, undefined, env)
  const logs: LogLine[] = []
  let text: string | null = null
  if (!errors.length) {
    const probe = `<script>addEventListener('load',()=>setTimeout(()=>parent.postMessage({type:'asaf-probe',value:(document.body?.innerText||'').slice(0,1500)},'*'),1500))</script>`
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts allow-forms')
    frame.style.cssText = 'position:fixed;left:-3000px;top:0;width:1024px;height:768px;border:0'
    frame.setAttribute('aria-hidden', 'true')
    frame.tabIndex = -1
    document.body.append(frame)
    text = await new Promise((resolve) => {
      const seen = (e: MessageEvent) => e.source === frame.contentWindow && e.data?.type === 'asaf-probe' && finish(String(e.data.value))
      const off = connectPreview(frame, html.replace(/<\/head>/i, () => `${probe}</head>`), { log: (l) => logs.length < 60 && logs.push(l) })
      const timer = setTimeout(() => finish(null), 15_000)
      const finish = (v: string | null) => {
        clearTimeout(timer)
        window.removeEventListener('message', seen)
        off()
        frame.remove()
        resolve(v)
      }
      window.addEventListener('message', seen)
    })
  }
  const problems = [...errors, ...logs.filter((l) => l.level === 'error').map((l) => l.text)]
  const other = logs.filter((l) => l.level !== 'error').map((l) => `[${l.level}] ${l.text}`)
  return [
    problems.length ? `${problems.length} error(s):\n${problems.join('\n')}` : 'No errors.',
    other.length ? `Console:\n${other.join('\n')}` : '',
    errors.length ? '' : text === null ? 'The page did not finish loading within 15 seconds.' : `Visible text:\n${text.trim() || '(nothing visible)'}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}
