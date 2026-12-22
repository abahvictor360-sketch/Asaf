import { bundle } from '../builder/bundle'
import { connectPreview } from '../builder/runner'
import type { Files } from '../store/projects'

/** Runs JavaScript and Python on devices that cannot start real programs. Both run in the
 *  same kind of sandbox as the preview, with no access to Asaf or its keys. */
export interface RunResult {
  output: string
  code: number
  changes?: Record<string, string | null>
}

const LIMIT_MS = 120_000

function hiddenFrame(): HTMLIFrameElement {
  const f = document.createElement('iframe')
  f.setAttribute('sandbox', 'allow-scripts')
  f.setAttribute('aria-hidden', 'true')
  f.tabIndex = -1
  f.style.cssText = 'position:fixed;left:-3000px;top:0;width:800px;height:600px;border:0'
  document.body.append(f)
  return f
}

/** Counts unfinished timers and requests, so a script ends when it has nothing left to do. */
function scriptHost(argv: string[], env: Record<string, string>) {
  let open = 1
  let ended = false
  const end = (code: number) => {
    if (ended) return
    ended = true
    parent.postMessage({ type: 'asaf-done', code }, '*')
  }
  const less = () => --open === 0 && end(0)
  const w = window as any
  const { setTimeout: st, clearTimeout: ct, setInterval: si, clearInterval: ci, fetch: f } = window
  const timers = new Set<unknown>()
  w.setTimeout = (fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
    open++
    const id = st(() => {
      timers.delete(id)
      try {
        fn(...a)
      } finally {
        less()
      }
    }, ms)
    timers.add(id)
    return id
  }
  w.setInterval = (fn: () => void, ms?: number) => {
    open++
    const id = si(fn, ms)
    timers.add(id)
    return id
  }
  const clear = (id: any) => {
    ct(id)
    ci(id)
    if (timers.delete(id)) less()
  }
  w.clearTimeout = w.clearInterval = clear
  w.fetch = (...a: Parameters<typeof f>) => {
    open++
    return f(...a).finally(() => st(less, 0))
  }
  w.process = { argv: ['node', ...argv], env, platform: 'browser', cwd: () => '/project', exit: (c = 0) => end(c), stdout: { write: (s: string) => console.log(String(s).replace(/\n$/, '')) }, on() {} }
  w.require = (n: string) => {
    throw new Error(`require("${n}") is not available on this device. Use import instead.`)
  }
  w.__asafDone = (e?: unknown) => {
    if (!e) return less()
    console.error(e)
    end(1)
  }
}

export async function runScript(files: Files, path: string, args: string[], signal?: AbortSignal, env: Record<string, string> = {}): Promise<RunResult> {
  const page = '__asaf_run.html'
  const { html, errors } = await bundle({ ...files, [page]: `<body><script type="module">import("./${path}").then(() => __asafDone(), __asafDone)</script></body>` }, page, env)
  if (errors.length) return { output: errors.join('\n'), code: 1 }
  const frame = hiddenFrame()
  const out: string[] = []
  return new Promise((resolve) => {
    const stop = (code: number, note?: string) => {
      clearTimeout(timer)
      window.removeEventListener('message', seen)
      signal?.removeEventListener('abort', cancel)
      off()
      frame.remove()
      if (note) out.push(note)
      resolve({ output: out.join('\n'), code })
    }
    const seen = (e: MessageEvent) => e.source === frame.contentWindow && e.data?.type === 'asaf-done' && stop(Number(e.data.code) || 0)
    const cancel = () => stop(130, 'Stopped.')
    const timer = setTimeout(() => stop(124, 'Stopped after 2 minutes.'), LIMIT_MS)
    window.addEventListener('message', seen)
    signal?.addEventListener('abort', cancel)
    const boot = `<script>(${scriptHost})(${[[path, ...args], env].map((x) => JSON.stringify(x).replace(/</g, '\\u003c')).join()})</script>`
    const off = connectPreview(frame, html.replace(/<head>/i, () => `<head>${boot}`), { log: (l) => out.length < 2000 && out.push(l.text) })
  })
}

const PYODIDE = '314.0.8'
const PY_BASE = `https://cdn.jsdelivr.net/npm/pyodide@${PYODIDE}/`

interface PyJob {
  files: Files
  /** Folder to run in, relative to the project. */
  cwd: string
  file?: string
  code?: string
  module?: string
  install?: string[]
  env?: Record<string, string>
  argv: string[]
}

let python: { frame: HTMLIFrameElement; ready: Promise<void> } | undefined
const closePython = () => {
  python?.frame.remove()
  python = undefined
}

export async function runPython(job: PyJob, signal?: AbortSignal): Promise<RunResult> {
  python ??= startPython()
  const { frame, ready } = python
  try {
    await ready
  } catch (e) {
    closePython()
    throw e
  }
  const id = crypto.randomUUID()
  return new Promise((resolve) => {
    const finish = (r: RunResult) => {
      clearTimeout(timer)
      window.removeEventListener('message', seen)
      signal?.removeEventListener('abort', cancel)
      resolve(r)
    }
    const seen = (e: MessageEvent) => {
      if (e.source === frame.contentWindow && e.data?.type === 'asaf-python' && e.data.id === id) finish({ output: String(e.data.output), code: Number(e.data.code) || 0, changes: e.data.changes })
    }
    // Python cannot be interrupted from outside, so stopping it means starting afresh next time.
    const cancel = () => (closePython(), finish({ output: 'Stopped.', code: 130 }))
    const timer = setTimeout(() => (closePython(), finish({ output: 'Stopped after 2 minutes.', code: 124 })), LIMIT_MS)
    window.addEventListener('message', seen)
    signal?.addEventListener('abort', cancel)
    frame.contentWindow!.postMessage({ type: 'asaf-run', id, job }, '*')
  })
}

function startPython() {
  const frame = hiddenFrame()
  const ready = new Promise<void>((ok, no) => {
    const timer = setTimeout(() => no(new Error('Python could not be downloaded. Check your internet connection.')), 90_000)
    const seen = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.data?.type !== 'asaf-python-ready') return
      clearTimeout(timer)
      window.removeEventListener('message', seen)
      if (e.data.error) no(new Error(`Python could not start: ${e.data.error}`))
      else ok()
    }
    window.addEventListener('message', seen)
  })
  ready.catch(() => {})
  connectPreview(frame, `<!doctype html><body><script type="module">(${pythonHost})((u) => import(u), ${JSON.stringify(PY_BASE)}, ${JSON.stringify(PYODIDE)})</script></body>`, { log() {} })
  return { frame, ready }
}

// The import is passed in as text so the bundler leaves it alone.
async function pythonHost(load: (url: string) => Promise<any>, base: string, version: string) {
  const say = (m: unknown) => parent.postMessage(m, '*')
  let py: any
  try {
    const { loadPyodide } = await load(`${base}pyodide.mjs`)
    py = await loadPyodide({ indexURL: base, packageBaseUrl: `https://cdn.jsdelivr.net/pyodide/v${version}/full/` })
  } catch (e) {
    return say({ type: 'asaf-python-ready', error: String((e as Error)?.message ?? e) })
  }
  const FS = py.FS
  const bytes = (c: string) => (/^data:[^,]*;base64,/.test(c) ? Uint8Array.from(atob(c.slice(c.indexOf(',') + 1)), (x) => x.charCodeAt(0)) : c)
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const n of FS.readdir(dir)) {
      if (n === '.' || n === '..' || n === '__pycache__') continue
      const p = `${dir}/${n}`
      if (FS.isDir(FS.stat(p).mode)) walk(p, out)
      else out.push(p)
    }
    return out
  }
  addEventListener('message', async (e) => {
    if (e.source !== parent || e.data?.type !== 'asaf-run') return
    const { id, job } = e.data
    let output = ''
    let code = 0
    const add = (s: string) => {
      if (output.length < 200_000) output += s + '\n'
    }
    py.setStdout({ batched: add })
    py.setStderr({ batched: add })
    const changes: Record<string, string | null> = {}
    try {
      const root = '/project'
      FS.mkdirTree(root)
      for (const p of walk(root)) FS.unlink(p)
      for (const [p, c] of Object.entries<string>(job.files)) {
        const full = `${root}/${p}`
        FS.mkdirTree(full.slice(0, full.lastIndexOf('/')))
        FS.writeFile(full, bytes(c))
      }
      if (job.install) {
        await py.loadPackage('micropip')
        await py.pyimport('micropip').install(job.install)
        add(`Installed ${job.install.join(', ')} for this session.`)
      } else {
        const source = job.code ?? job.files[job.file] ?? ''
        await py.loadPackagesFromImports(source, { messageCallback() {} })
        py.globals.set('__asaf', py.toPy({ argv: job.argv, cwd: `${root}/${job.cwd}`, file: job.file ? `${root}/${job.file}` : '', code: job.code ?? '', module: job.module ?? '', env: job.env ?? {} }))
        code = await py.runPythonAsync(`
import sys, os, runpy, traceback, importlib
def __asaf_run(o):
    os.chdir(o['cwd'])
    for k in globals().get('__asaf_env', []): os.environ.pop(k, None)
    globals()['__asaf_env'] = [k for k in o['env'] if k not in os.environ]
    os.environ.update({k: o['env'][k] for k in __asaf_env})
    sys.argv = list(o['argv'])
    first = os.path.dirname(o['file']) if o['file'] else o['cwd']
    sys.path[:] = [first] + [p for p in sys.path if not p.startswith('/project')]
    for n, m in list(sys.modules.items()):
        if str(getattr(m, '__file__', None) or '').startswith('/project'): del sys.modules[n]
    importlib.invalidate_caches()
    try:
        if o['code']: exec(compile(o['code'], '<string>', 'exec'), {'__name__': '__main__'})
        elif o['module']: runpy.run_module(o['module'], run_name='__main__', alter_sys=True)
        elif o['file']: runpy.run_path(o['file'], run_name='__main__')
        return 0
    except SystemExit as e:
        if isinstance(e.code, str): print(e.code, file=sys.stderr)
        return e.code if isinstance(e.code, int) else (1 if e.code else 0)
    except BaseException:
        traceback.print_exc()
        return 1
    finally:
        sys.stdout.flush(); sys.stderr.flush()
__asaf_run(__asaf)
`)
        const now = new Set<string>()
        for (const full of walk(root)) {
          const p = full.slice(root.length + 1)
          now.add(p)
          const data: Uint8Array = FS.readFile(full)
          const before = job.files[p]
          const old = before === undefined ? null : bytes(before)
          if (typeof old === 'string' ? old === new TextDecoder().decode(data) : old && old.length === data.length && old.every((b, i) => b === data[i])) continue
          let text: string | null = null
          try {
            if (!data.includes(0)) text = new TextDecoder('utf-8', { fatal: true }).decode(data)
          } catch {}
          const kind = ({ png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif' } as Record<string, string>)[p.split('.').pop()!] ?? 'application/octet-stream'
          changes[p] = text ?? `data:${kind};base64,${btoa(Array.from(data, (b) => String.fromCharCode(b)).join(''))}`
        }
        for (const p of Object.keys(job.files)) if (!now.has(p)) changes[p] = null
      }
    } catch (err) {
      add(String((err as Error)?.message ?? err))
      code = 1
    }
    say({ type: 'asaf-python', id, output, code, changes })
  })
  say({ type: 'asaf-python-ready' })
}
