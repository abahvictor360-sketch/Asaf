import { init, parse } from 'es-module-lexer/js' // the plain-JS build; the WebAssembly one is blocked by our content policy
import { transform, type Transform } from 'sucrase'
import { parseEnv, publicVars } from '../lib/env'
import type { Files } from '../store/projects'

/**
 * Turns a project's files into one self-contained page, entirely on this device.
 * Local modules become data: links joined by an import map; npm packages load from esm.sh.
 */
export async function bundle(files: Files, page?: string, env: Record<string, string> = {}): Promise<{ html: string; errors: string[] }> {
  await init
  const errors: string[] = []
  const entry = page && page in files ? page : PAGES.find((p) => p in files)
  const doc = new DOMParser().parseFromString(entry ? files[entry] : fallbackPage(files), 'text/html')
  const from = entry ?? 'index.html'
  const imports: Record<string, string> = {}
  const deps = readDeps(files)
  const done = new Set<string>()

  const usePackage = (spec: string) => {
    if (imports[spec]) return
    const [, name, sub = ''] = /^((?:@[^/]+\/)?[^/]+)(\/.*)?$/.exec(spec) ?? [, spec]
    const version = deps[name!] ? `@${encodeURIComponent(deps[name!])}` : ''
    // One shared copy of React, or hooks break.
    const isReact = name === 'react' || name === 'react-dom'
    imports[spec] = `https://esm.sh/${name}${version}${sub}?external=react${isReact ? '' : ',react-dom'}`
    if (name !== 'react') {
      for (const r of ['react', 'react/jsx-runtime']) imports[r] ??= `https://esm.sh/react${deps.react ? `@${encodeURIComponent(deps.react)}` : ''}${r.slice(5)}`
      if (!isReact) imports['react-dom'] ??= `https://esm.sh/react-dom${deps['react-dom'] ? `@${encodeURIComponent(deps['react-dom'])}` : ''}?external=react`
    } else {
      imports[spec] = `https://esm.sh/react${version}${sub}`
    }
  }

  const compile = (code: string, path: string): string => {
    const ext = path.split('.').pop()!
    let js = code
    if (/^(jsx|tsx|ts|js|mjs)$/.test(ext)) {
      const transforms: Transform[] = []
      if (ext === 'ts' || ext === 'tsx') transforms.push('typescript')
      if (ext !== 'ts') transforms.push('jsx')
      try {
        js = transform(code, { transforms, jsxRuntime: 'automatic', production: true, filePath: path }).code
      } catch (e) {
        errors.push(`${path}: ${(e as Error).message.replace(`Error transforming ${path}: `, '')}`)
        return ''
      }
    }
    let parsed
    try {
      ;[parsed] = parse(js, path)
    } catch (e) {
      errors.push(`${path}: ${(e as Error).message}`)
      return ''
    }
    let out = ''
    let last = 0
    for (const imp of parsed) {
      if (imp.type === 'import-meta') {
        // Vite's way of reading variables, which browsers do not know.
        if (!/^\s*\.\s*env\b/.test(js.slice(imp.end))) continue
        out += js.slice(last, imp.start) + 'globalThis.__asafEnv'
        last = imp.end + js.slice(imp.end).indexOf('env') + 3
        continue
      }
      if (!imp.specifier || (imp.type === 'dynamic' && imp.glob)) continue
      const spec = rewrite(imp.specifier, path)
      // Dynamic imports include their quotes in the range; static ones do not.
      out += js.slice(last, imp.start) + (imp.type === 'dynamic' ? JSON.stringify(spec) : spec)
      last = imp.end
    }
    return out + js.slice(last)
  }

  const rewrite = (spec: string, importer: string): string => {
    if (/^(https?:|data:|blob:)/.test(spec)) return spec
    if (!/^[./]|^@\//.test(spec)) {
      usePackage(spec)
      return spec
    }
    const target = resolve(files, spec, importer)
    if (!target) {
      errors.push(`${importer}: cannot find "${spec}"`)
      return spec
    }
    addModule(target)
    return `asaf/${target}`
  }

  const addModule = (path: string) => {
    if (done.has(path)) return
    done.add(path)
    const code = files[path]
    let js: string
    if (/\.css$/.test(path)) js = `const s=document.createElement('style');s.textContent=${JSON.stringify(inlineCss(files, code, path))};document.head.append(s);export default {}`
    else if (/\.json$/.test(path)) js = `export default ${code}`
    else if (/\.(m?jsx?|tsx?)$/.test(path)) js = compile(code, path)
    else js = `export default ${JSON.stringify(asUrl(path, code))}`
    imports[`asaf/${path}`] = jsUrl(`${js}\n//# sourceURL=${path}`)
  }

  for (const el of doc.querySelectorAll<HTMLLinkElement>('link[href]')) {
    const target = resolve(files, el.getAttribute('href')!, from)
    if (!target) continue
    if (el.rel === 'stylesheet') {
      const style = doc.createElement('style')
      style.textContent = inlineCss(files, files[target], target)
      el.replaceWith(style)
    } else if (el.rel === 'manifest') el.remove()
    else el.href = asUrl(target, files[target])
  }
  for (const el of doc.querySelectorAll<HTMLScriptElement>('script')) {
    const src = el.getAttribute('src')
    const type = el.type
    if (src) {
      if (/^(https?:)?\/\//.test(src)) continue
      const target = resolve(files, src, from)
      if (!target) {
        errors.push(`${from}: cannot find script "${src}"`)
        el.remove()
        continue
      }
      el.removeAttribute('src')
      if (type === 'module' || /\.(jsx|tsx?)$/.test(target)) {
        addModule(target)
        el.type = 'module'
        el.textContent = `import ${JSON.stringify(`asaf/${target}`)}`
      } else {
        // Classic scripts loaded with defer expect the page to be ready; inline scripts ignore defer.
        el.textContent = safeScript(files[target])
        if (el.hasAttribute('defer') || el.hasAttribute('async')) {
          el.removeAttribute('defer')
          el.removeAttribute('async')
          doc.body.append(el)
        }
      }
    } else if (type === 'module' && el.textContent) {
      el.textContent = safeScript(compile(el.textContent, `${from}.js`))
    }
  }
  for (const el of doc.querySelectorAll('style')) el.textContent = inlineCss(files, el.textContent ?? '', from)
  for (const el of doc.querySelectorAll('[style*="url("]')) el.setAttribute('style', inlineCss(files, el.getAttribute('style')!, from))
  for (const name of ['src', 'poster', 'srcset']) {
    for (const el of doc.querySelectorAll(`img[${name}],source[${name}],video[${name}],audio[${name}]`)) {
      const value = el.getAttribute(name)!
      // Large files, and lists of sizes, are filled in by the page itself.
      const target = name === 'srcset' ? null : resolve(files, value, from)
      if (target && files[target].length < 300_000) el.setAttribute(name, asUrl(target, files[target]))
      else if (target || name === 'srcset') {
        el.removeAttribute(name)
        el.setAttribute(`data-asaf-${name}`, value)
      }
    }
  }

  const map = doc.createElement('script')
  map.type = 'importmap'
  const own = doc.querySelector('script[type=importmap]')
  try {
    if (own?.textContent) Object.assign(imports, JSON.parse(own.textContent).imports)
  } catch {
    errors.push(`${from}: the import map is not valid JSON`)
  }
  own?.remove()
  map.textContent = safeScript(JSON.stringify({ imports }))
  const shim = doc.createElement('script')
  let room = 5_000_000
  const data = Object.fromEntries(Object.entries(files).filter(([p, c]) => /\.(json|csv|txt|md|svg|xml|geojson)$/.test(p) && !/(^|\/)(package-lock\.json|composer\.lock)$/.test(p) && c.length < 500_000 && (room -= c.length) > 0))
  shim.textContent = `(${pageShim})(${safeScript(JSON.stringify({ data, pages: Object.keys(files).filter((p) => p.endsWith('.html')), from, media: Object.fromEntries(Object.entries(files).filter(([, c]) => /^data:(image|video|audio)\//.test(c))), env: { MODE: 'development', DEV: true, PROD: false, SSR: false, BASE_URL: '/', ...publicVars(parseEnv(files['.env'] ?? '')), ...publicVars(env) } }))})`
  doc.head.prepend(shim, map)
  return { html: '<!doctype html>\n' + doc.documentElement.outerHTML, errors }
}

const safeScript = (s: string) => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')
const jsUrl = (js: string) => `data:text/javascript;charset=utf-8,${encodeURIComponent(js)}`

const PAGES = ['index.html', 'public/index.html', 'src/index.html']
const mainOf = (files: Files) => ['src/main.tsx', 'src/main.jsx', 'src/index.tsx', 'src/index.jsx', 'main.jsx'].find((p) => p in files)
/** The file the preview starts from, if the project is a web page at all. */
export const hasPage = (files: Files) => PAGES.find((p) => p in files) ?? mainOf(files)

function fallbackPage(files: Files): string {
  const main = mainOf(files)
  return main ? `<body><div id="root"></div><script type="module" src="/${main}"></script></body>` : '<body style="font:16px system-ui;padding:2rem;color:#777">This project has no index.html yet.</body>'
}

function readDeps(files: Files): Record<string, string> {
  try {
    return JSON.parse(files['package.json'] ?? '{}').dependencies ?? {}
  } catch {
    return {}
  }
}

export function resolve(files: Files, spec: string, importer: string): string | null {
  if (!spec || /^([a-z]+:|\/\/|#)/i.test(spec)) return null
  spec = spec.split(/[?#]/)[0]
  let parts: string[]
  if (spec.startsWith('@/')) parts = ['src', ...spec.slice(2).split('/')]
  else if (spec.startsWith('/')) parts = spec.slice(1).split('/')
  else parts = [...importer.split('/').slice(0, -1), ...spec.split('/')]
  const out: string[] = []
  for (const p of parts) {
    if (p === '..') out.pop()
    else if (p && p !== '.') out.push(p)
  }
  const base = out.join('/')
  const options = [base, `public/${base}`, ...['js', 'jsx', 'ts', 'tsx', 'mjs', 'json'].flatMap((e) => [`${base}.${e}`, `${base}/index.${e}`]), base.replace(/\.js$/, '.ts'), base.replace(/\.jsx?$/, '.tsx')]
  return options.find((o) => Object.hasOwn(files, o)) ?? null
}

const TYPES: Record<string, string> = { svg: 'image/svg+xml', json: 'application/json', css: 'text/css', html: 'text/html', js: 'text/javascript' }
function asUrl(path: string, content: string): string {
  if (content.startsWith('data:')) return content
  return `data:${TYPES[path.split('.').pop()!] ?? 'text/plain'};charset=utf-8,${encodeURIComponent(content)}`
}

function inlineCss(files: Files, css: string, path: string, depth = 0): string {
  return css
    .replace(/@import\s+(?:url\()?["']([^"']+)["']\)?\s*;/g, (all, spec) => {
      const t = resolve(files, spec, path)
      return t && depth < 5 ? inlineCss(files, files[t], t, depth + 1) : all
    })
    .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (all, _q, spec) => {
      const t = resolve(files, spec, path)
      return t ? `url("${asUrl(t, files[t])}")` : all
    })
}

/** Runs first inside the preview. Reports problems and stands in for features a sandbox turns off. */
function pageShim(cfg: { data: Record<string, string>; media: Record<string, string>; env: Record<string, unknown>; pages: string[]; from: string }) {
  const post = (type: string, value: unknown) => window.parent.postMessage({ type, value }, '*')
  const show = (v: unknown) => {
    if (v instanceof Error) return v.stack?.includes(v.message) ? v.stack : `${v.name}: ${v.message}`
    if (typeof v === 'object' && v) {
      try {
        return JSON.stringify(v)
      } catch {
        /* circular */
      }
    }
    return String(v)
  }
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const orig = console[level]
    console[level] = (...a: unknown[]) => {
      orig.apply(console, a)
      post('asaf-console', { level, text: a.map(show).join(' ').slice(0, 2000) })
    }
  }
  addEventListener(
    'error',
    (e) => {
      const el = e.target as (HTMLElement & { src?: string; href?: string }) | null
      if (e.message) post('asaf-console', { level: 'error', text: e.error ? show(e.error) : e.message })
      else if (el && el !== (window as unknown)) post('asaf-console', { level: 'error', text: `Could not load ${/^(data|blob):/.test(el.src ?? '') ? `the project’s own ${el.tagName.toLowerCase()} file. This device may not play this format` : el.src || el.href || el.tagName}` })
    },
    true,
  )
  addEventListener('unhandledrejection', (e) => post('asaf-console', { level: 'error', text: `Unhandled promise error: ${show(e.reason)}` }))

  const memory = () => {
    const m = new Map<string, string>()
    return {
      getItem: (k: string) => m.get(String(k)) ?? null,
      setItem: (k: string, v: string) => void m.set(String(k), String(v)),
      removeItem: (k: string) => void m.delete(String(k)),
      clear: () => m.clear(),
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() {
        return m.size
      },
    }
  }
  for (const k of ['localStorage', 'sessionStorage']) {
    try {
      void (window as any)[k].length
    } catch {
      Object.defineProperty(window, k, { value: memory(), configurable: true })
    }
  }

  ;(window as any).__asafEnv = cfg.env
  ;(window as any).process ??= { env: { NODE_ENV: 'development', ...cfg.env } }

  // The project's own pictures, video and sound, also when scripts add them.
  const ready: Record<string, string> = {}
  const file = (u: string | null): string | undefined => {
    if (!u || /^([a-z][\w+.-]*:|\/\/|#)/i.test(u)) return
    let path = u.split(/[?#]/)[0]
    try {
      path = decodeURIComponent(path)
    } catch {
      /* use it as it is */
    }
    const parts = path.startsWith('/') ? [] : cfg.from.split('/').slice(0, -1)
    for (const p of path.split('/')) {
      if (p === '..') parts.pop()
      else if (p && p !== '.') parts.push(p)
    }
    const at = [parts.join('/'), `public/${parts.join('/')}`].find((p) => p in cfg.media || (p.endsWith('.svg') && p in cfg.data))
    if (!at) return
    if (!ready[at] && !(at in cfg.media)) ready[at] = URL.createObjectURL(new Blob([cfg.data[at]], { type: 'image/svg+xml' }))
    if (!ready[at]) {
      const [head, body] = cfg.media[at].split(',', 2)
      ready[at] = URL.createObjectURL(new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type: head.slice(5).split(';')[0] }))
    }
    return ready[at]
  }
  const swap = (name: string, v: string) => (name === 'srcset' ? v.replace(/(^|,\s*)([^\s,]+)/g, (all, a, u) => (file(u) ? a + file(u) : all)) : name === 'style' ? v.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (all, _q, u) => (file(u) ? `url("${file(u)}")` : all)) : (file(v) ?? v))
  const NAMES = ['src', 'poster', 'srcset', 'style']
  const TAGS = 'img,video,audio,source'
  const setAttribute = Element.prototype.setAttribute
  Element.prototype.setAttribute = function (name, value) {
    const n = String(name).toLowerCase()
    setAttribute.call(this, name, n === 'style' || (NAMES.includes(n) && this.matches(TAGS)) ? swap(n, String(value)) : value)
  }
  for (const [proto, name] of [[HTMLImageElement, 'src'], [HTMLImageElement, 'srcset'], [HTMLMediaElement, 'src'], [HTMLSourceElement, 'src'], [HTMLSourceElement, 'srcset'], [HTMLVideoElement, 'poster']] as [{ prototype: object }, string][]) {
    const d = Object.getOwnPropertyDescriptor(proto.prototype, name)!
    Object.defineProperty(proto.prototype, name, { ...d, set(v) { d.set!.call(this, swap(name, String(v))) } })
  }
  const fix = (el: Element) => {
    for (const n of NAMES) {
      const held = el.getAttribute(`data-asaf-${n}`)
      const now = held ?? el.getAttribute(n)
      if (now === null || (n !== 'style' && !el.matches(TAGS))) continue
      const next = swap(n, now)
      if (held === null && next === now) continue
      el.removeAttribute(`data-asaf-${n}`)
      setAttribute.call(el, n, next)
      if (el.tagName === 'SOURCE') (el.parentElement as HTMLMediaElement | null)?.load?.()
    }
  }
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') fix(m.target as Element)
      for (const n of m.addedNodes) if (n instanceof Element) for (const el of [n, ...n.querySelectorAll(`${TAGS},[style]`)]) fix(el)
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: NAMES })

  const clean = (u: string) => u.split(/[?#]/)[0].replace(/^(\.\/|\/)+/, '')
  const realFetch = window.fetch
  window.fetch = (input, init) => {
    const u = typeof input === 'string' ? input : ''
    if (u && !/^[a-z]+:/i.test(u)) {
      const own = file(u)
      if (own) return realFetch(own, init)
      const p = clean(u)
      const hit = cfg.data[p] ?? cfg.data[`public/${p}`]
      return Promise.resolve(hit === undefined ? new Response('Not found', { status: 404 }) : new Response(hit))
    }
    return realFetch(input, init)
  }
  addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href]')
    const href = a?.getAttribute('href')
    if (!href || e.defaultPrevented) return
    if (href.startsWith('#')) {
      // Without this the sandboxed page would navigate away instead of scrolling.
      e.preventDefault()
      if (href.length > 1) document.getElementById(href.slice(1))?.scrollIntoView({ behavior: 'smooth' })
      if (location.hash !== href) {
        try {
          history.replaceState(null, '', href)
        } catch {
          /* not allowed in a sandbox */
        }
      }
    } else if (!/^[a-z]+:|^\/\//i.test(href)) {
      const p = clean(href) || 'index.html'
      const page = cfg.pages.find((x) => x === p || x === `${p}.html` || x === `${p}/index.html`)
      e.preventDefault()
      if (page) post('asaf-navigate', page)
    }
  })
}
