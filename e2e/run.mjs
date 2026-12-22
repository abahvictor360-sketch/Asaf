// Drives the built app in Chromium with pretend AI services. Run `npm run build` first.
// Playwright is not a dependency of the app: `npm i -D playwright` if you do not have it.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { preview } from 'vite'
import { gitHost } from './githost.mjs'
import { answer } from './mcp.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const SHOTS = process.env.SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

const server = await preview({ preview: { port: 0, strictPort: false } })
const url = server.resolvedUrls.local[0]
const host = await gitHost({ 'me/site': { 'index.html': '<h1>Cloned page</h1>', 'src/util.py': 'print(1)\n' }, 'me/fresh': {} })
const browser = await chromium.launch()
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const json = (route, body, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const events = (route, list) => route.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body: list.map((e) => `event: ${e.type ?? 'message'}\ndata: ${JSON.stringify(e)}\n\n`).join('') })
// GGUF=<a small real model> also chats with it, using the real engine.
const MODEL = Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(2_000_000, 7)])
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC'

/** Stand-ins for the services, checking what the app sends. */
async function mock(page, state) {
  await page.context().route(/^https:\/\//, async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (u.host === 'api.github.com') {
      const linked = req.headers().authorization === 'Bearer ghp_good'
      if (u.pathname.endsWith('/git/trees/main')) return json(route, { tree: Object.keys(SKILLS).map((path) => ({ path, type: 'blob', size: 100 })) })
      if (u.pathname === '/repos/me/skills') return json(route, { default_branch: 'main' })
      if (!linked) return json(route, { message: 'Bad credentials' }, 401)
      if (u.pathname === '/user') return json(route, { login: 'me', id: 7, name: 'Me' })
      if (u.pathname === '/user/repos' && req.method() === 'POST') return json(route, { clone_url: 'https://github.com/me/fresh.git', asked: state.created.push(req.postDataJSON()) }, 201)
      if (u.pathname === '/user/repos') return json(route, [{ full_name: 'me/site', private: true, description: 'My site' }])
      return json(route, { message: 'Not Found' }, 404)
    }
    if (u.host === 'nests.example') {
      const at = 'https://nests.example'
      if (u.pathname === '/.well-known/oauth-protected-resource/mcp' || u.pathname === '/.well-known/oauth-protected-resource') return json(route, { resource: `${at}/mcp`, authorization_servers: [at] })
      if (u.pathname === '/.well-known/oauth-authorization-server') return json(route, { issuer: at, authorization_endpoint: `${at}/authorize`, token_endpoint: `${at}/token`, registration_endpoint: `${at}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
      if (u.pathname === '/register') return json(route, { ...req.postDataJSON(), client_id: 'asaf-1' }, 201)
      if (u.pathname === '/authorize') return route.fulfill({ contentType: 'text/html', body: `<script>location.href=${JSON.stringify(`${u.searchParams.get('redirect_uri')}?code=abc&state=${encodeURIComponent(u.searchParams.get('state'))}`)}</script>` })
      if (u.pathname === '/token') {
        state.signedIn = Object.fromEntries(new URLSearchParams(req.postData()))
        return json(route, { access_token: state.nestToken ?? 'first', token_type: 'Bearer', refresh_token: 'again', expires_in: 3600 })
      }
      if (u.pathname !== '/mcp') return json(route, {}, 404)
      if (req.headers().authorization !== `Bearer ${state.nestToken ?? 'first'}`) return route.fulfill({ status: 401, headers: { ...cors, 'access-control-expose-headers': 'www-authenticate', 'www-authenticate': `Bearer resource_metadata="${at}/.well-known/oauth-protected-resource/mcp"` } })
      if (req.method() !== 'POST') return route.fulfill({ status: 405, headers: cors })
      const a = answer(req.postDataJSON())
      return a ? json(route, a) : route.fulfill({ status: 202, headers: cors })
    }
    if (u.host === 'birds.example') {
      if (req.headers()['x-bird'] !== 'seed') return json(route, { error: 'no' }, 401)
      if (req.method() !== 'POST') return route.fulfill({ status: 405, headers: cors })
      const a = answer(req.postDataJSON())
      return a ? json(route, a) : route.fulfill({ status: 202, headers: cors })
    }
    if (u.host === 'raw.githubusercontent.com') return route.fulfill({ headers: cors, body: SKILLS[decodeURIComponent(u.pathname.split('/').slice(4).join('/'))] })
    // PYTHON=<folder of the pyodide package> also tests scripts with the real engine.
    if (u.host === 'cdn.jsdelivr.net' && process.env.PYTHON) {
      const file = u.pathname.split('/').at(-1)
      return route.fulfill({ headers: { ...cors, 'content-type': file.endsWith('js') ? 'text/javascript' : file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' }, body: readFileSync(`${process.env.PYTHON}/${file}`) })
    }
    if (u.host === 'live.example') return route.fulfill({ contentType: 'text/html', body: '<title>Live</title><h1>A live site</h1>' })
    if (u.host === 'huggingface.co') {
      if (u.pathname === '/api/models') return json(route, [{ id: 'maker/tiny-GGUF', downloads: 1234 }])
      if (u.pathname === '/api/models/maker/tiny-GGUF/tree/main') return json(route, [{ type: 'file', path: 'tiny-Q8_0.gguf', size: MODEL.length * 2 }, { type: 'file', path: 'tiny-Q4_K_M.gguf', size: MODEL.length }, { type: 'file', path: 'README.md', size: 9 }])
      if (u.pathname.startsWith('/api/models/locked/')) return json(route, { error: 'gated' }, state.hf.push(req.headers().authorization) && 401)
      if (u.pathname !== '/maker/tiny-GGUF/resolve/main/tiny-Q4_K_M.gguf') return json(route, {}, 404)
      const exposed = { ...cors, 'access-control-expose-headers': '*', etag: '"tiny"' }
      const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers().range ?? '')
      if (!m) return route.fulfill({ headers: { ...exposed, 'content-length': String(MODEL.length) }, body: req.method() === 'HEAD' ? '' : MODEL })
      const end = Math.min(m[2] ? +m[2] + 1 : MODEL.length, MODEL.length)
      return route.fulfill({ status: 206, headers: { ...exposed, 'content-range': `bytes ${m[1]}-${end - 1}/${MODEL.length}` }, body: MODEL.subarray(+m[1], end) })
    }
    if (u.host === 'esm.sh') {
      const js = u.pathname.includes('jsx-runtime') ? 'export const jsx=(t,p)=>({t,p}),jsxs=jsx,Fragment=0' : u.pathname.includes('react-dom') ? `const mk=(v)=>v==null||v===false?document.createTextNode(''):typeof v!=='object'?document.createTextNode(v):Array.isArray(v)?(()=>{const f=document.createDocumentFragment();v.forEach(x=>f.append(mk(x)));return f})():typeof v.t==='function'?mk(v.t(v.p)):(()=>{const e=document.createElement(v.t);for(const[k,x]of Object.entries(v.p))if(k==='onClick')e.onclick=x;else if(k==='className')e.className=x;else if(k!=='children')e.setAttribute(k,x);e.append(mk(v.p.children));return e})();export const createRoot=(r)=>({render:(v)=>r.replaceChildren(mk(v))})` : 'export const useState=(x)=>[x,()=>{}];export default {}'
      return route.fulfill({ headers: { ...cors, 'content-type': 'text/javascript' }, body: js })
    }
    if (u.host === 'api.anthropic.com') {
      if (req.headers().authorization !== 'Bearer good') return json(route, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401)
      if (u.pathname === '/v1/models') return json(route, { data: [{ type: 'model', id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', created_at: '2026-01-01T00:00:00Z', max_tokens: 128000 }, { type: 'model', id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', created_at: '2025-01-01T00:00:00Z', max_tokens: 64000 }], has_more: false })
      const body = req.postDataJSON()
      state.anthropic.push(body)
      let blocks = state.script.shift()
      if (typeof blocks === 'function') blocks = await blocks()
      if (blocks === 'drop') return route.abort()
      if (!blocks) return json(route, { type: 'error', error: { type: 'api_error', message: 'nothing scripted' } }, 400)
      const tool = blocks.some((b) => b.type === 'tool_use')
      return events(route, [
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        ...blocks.flatMap((b, index) => [
          { type: 'content_block_start', index, content_block: b.type === 'text' ? { type: 'text', text: '' } : b.type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' } : { ...b, input: {} } },
          ...(b.type === 'text' ? b.text.match(/.{1,12}/gs).map((text) => ({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })) : b.type === 'thinking' ? [{ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } }, { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'SIG' } }] : [{ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }]),
          { type: 'content_block_stop', index },
        ]),
        { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 9 } },
        { type: 'message_stop' },
      ])
    }
    if (u.host === 'generativelanguage.googleapis.com') {
      const model = (name, ...m) => ({ name: `models/${name}`, displayName: name, supportedGenerationMethods: m })
      if (u.pathname.endsWith('/models')) return json(route, { models: [model('gemini-3.8-flash', 'generateContent'), model('gemini-nano-banana-3', 'generateContent'), model('veo-3.1-generate', 'predictLongRunning')] })
      if (u.pathname.includes('predictLongRunning')) return json(route, { name: 'operations/v1' })
      if (u.pathname.includes('operations/')) return json(route, ++state.polls < 2 ? {} : { done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: 'https://generativelanguage.googleapis.com/v1beta/files/v:download?alt=media' } }] } } })
      if (u.pathname.includes('files/')) return route.fulfill({ headers: { ...cors, 'content-type': 'video/mp4' }, body: Buffer.from('fake') })
      state.google.push(req.postDataJSON())
      return json(route, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG } }] } }] })
    }
    return route.abort()
  })
  await page.route('**/api/proxy?*', async (route) => {
    const target = new URL(new URL(route.request().url()).searchParams.get('url'))
    assert.equal(route.request().headers()['x-asaf-relay'], '1')
    state.relayed.push(target.href)
    const h = { 'x-asaf-relay': '1' }
    if (target.host === 'github.com') {
      const req = route.request()
      const { authorization, 'content-type': type, 'git-protocol': proto } = req.headers()
      const res = await fetch(host.url + target.pathname + target.search, { method: req.method(), body: req.postDataBuffer() ?? undefined, headers: { ...(authorization && { authorization }), ...(type && { 'content-type': type }), ...(proto && { 'git-protocol': proto }) } })
      return route.fulfill({ status: res.status, headers: { ...h, 'content-type': res.headers.get('content-type') ?? '' }, body: Buffer.from(await res.arrayBuffer()) })
    }
    if (target.pathname === '/models') return route.fulfill({ headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ data: [{ id: 'deepseek-v4-pro' }] }) })
    return route.fulfill({ headers: { ...h, 'content-type': 'text/event-stream' }, body: 'data: {"choices":[{"delta":{"content":"From DeepSeek"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' })
  })
}

async function session(name, options, run) {
  if (process.env.ONLY && !process.env.ONLY.split(',').includes(name)) return
  const context = await browser.newContext({ serviceWorkers: 'block', ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const problems = []
  // Playwright's own service worker blocker trips over the sandboxed preview; the app never touches it there.
  page.on('pageerror', (e) => !/'serviceWorker' property.*sandboxed/.test(e.message) && problems.push(e.message))
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|boom/.test(m.text()) && problems.push(m.text()))
  page.on('dialog', (d) => d.accept())
  const state = { anthropic: [], google: [], relayed: [], created: [], hf: [], script: [], polls: 0 }
  await mock(page, state)
  await page.goto(url)
  const shot = async (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}-${n}.png` })
  /** On tablets and computers Settings hides the main menu, and Home brings it back. */
  const go = async (label) => {
    const home = page.locator('.set-menu .home')
    if (await home.isVisible()) {
      if (label === 'Settings') return
      await home.click()
    }
    await page.locator('nav[aria-label="Main"]:visible').getByRole('button', { name: label, exact: true }).click()
  }
  /** Tablets and computers show one part of Settings at a time. */
  const settings = async (part) => {
    await go('Settings')
    await page.locator('.settings').waitFor()
    const menu = page.locator('nav[aria-label="Settings"]').getByRole('button', { name: part, exact: true })
    if (await menu.isVisible()) await menu.click()
  }
  const connect = async (provider, key) => {
    await settings('API keys')
    await page.getByRole('button', { name: new RegExp(`^${provider}`) }).click()
    await page.getByLabel(/API key|Replace key/).fill(key)
    await page.getByRole('button', { name: 'Check and save' }).click()
  }
  const close = () => page.getByRole('button', { name: 'Close', exact: true }).click()
  try {
    await run({ page, state, shot, go, connect, settings, close })
    assert.deepEqual(problems, [], `${name}: page errors`)
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.ok(wide <= 0, `${name}: page scrolls sideways by ${wide}px`)
    console.log(`ok  ${name}`)
  } catch (e) {
    await page.screenshot({ path: `${SHOTS ?? '.'}/FAILED-${name}.png` })
    throw new Error(`${name}: ${e.stack}`)
  } finally {
    await context.close()
  }
}

const SKILLS = { 'README.md': '# Skills', 'skills/haiku/SKILL.md': '---\nname: haiku\ndescription: Write a haiku when asked for a poem.\n---\nUse 5-7-5. See rules.md.', 'skills/haiku/rules.md': 'No rhymes.', 'skills/other/SKILL.md': '---\nname: other\ndescription: Another.\n---\nx' }
const use = (id, name, input) => ({ type: 'tool_use', id, name, input })
const said = (text) => [{ type: 'text', text }]
const results = (body) => body.messages.findLast((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_result')).content.filter((c) => c.type === 'tool_result').map((c) => (typeof c.content === 'string' ? c.content : c.content.map((x) => x.text ?? '').join('')))

const APP = [
  [{ type: 'thinking', thinking: 'Plan it.' }, { type: 'text', text: 'Writing the counter.' }, { type: 'tool_use', id: 't1', name: 'write_file', input: { path: 'index.html', content: '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><div id="root"></div><script type="module" src="./src/main.jsx"></script></body></html>' } }, { type: 'tool_use', id: 't2', name: 'write_file', input: { path: 'src/main.jsx', content: "import { createRoot } from 'react-dom/client'\nimport App from './App'\nlocalStorage.setItem('a','1')\ncreateRoot(document.getElementById('root')).render(<App start={3} />)" } }, { type: 'tool_use', id: 't3', name: 'write_file', input: { path: 'src/App.tsx', content: 'export default function App({ start }: { start: number }) { let leak = "none"; try { leak = String(parent.document.title) } catch { leak = "blocked" } return <main><h1>Count {start}</h1><p id="leak">{leak}</p></main> }' } }, { type: 'tool_use', id: 't4', name: 'write_file', input: { path: 'style.css', content: 'body{font:20px system-ui;background:#fde8e2;padding:2rem}' } }],
  [{ type: 'tool_use', id: 't5', name: 'check_preview', input: {} }],
  [{ type: 'text', text: 'I built a counter that starts at 3.' }],
]

const flows = [
  session('desktop-chat', { viewport: { width: 1280, height: 800 } }, async ({ page, state, shot, go, connect, settings, close }) => {
    await page.getByText('Add an API key to start').waitFor()
    await connect('Anthropic', 'bad')
    await page.getByText(/invalid x-api-key/).waitFor()
    await page.getByLabel('API key').fill('good')
    await page.getByRole('button', { name: 'Check and save' }).click()
    await page.getByText('Connected with the key').waitFor()
    await shot('key')
    await close()
    await shot('settings')
    await go('Chat')
    state.script.push([{ type: 'thinking', thinking: 'Simple.' }, { type: 'text', text: 'Use `reverse()`:\n\n```js\nconst r = [...s].reverse().join("")\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<img src=x onerror="window.pwned=1">' }])
    await page.getByLabel('Ask anything').fill('How do I reverse a string?')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Try again' }).waitFor()
    await page.locator('.code code').waitFor()
    assert.equal(await page.evaluate(() => window.pwned), undefined)
    assert.equal(await page.locator('.md img').count(), 0, 'replies do not load pictures from the web')
    await shot('chat')
    state.script.push([{ type: 'text', text: 'Yes.' }])
    await page.getByLabel('Ask anything').fill('Sure?')
    await page.keyboard.press('Enter')
    await page.getByText('Yes.', { exact: true }).waitFor()
    const [first, second] = state.anthropic
    assert.equal(first.thinking.type, 'adaptive')
    assert.equal(second.messages.length, 3)
    assert.equal(second.messages[1].content[0].signature, 'SIG', 'thinking is replayed unchanged')
    // Switch to a service that needs the relay, in the same chat.
    await connect('DeepSeek', 'dk')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Chat')
    await page.getByTitle('Choose a model').click()
    await page.getByRole('button', { name: 'deepseek-v4-pro' }).click()
    await page.getByLabel('Ask anything').fill('And you?')
    await page.keyboard.press('Enter')
    await page.getByText('From DeepSeek').waitFor()
    assert.ok(state.relayed.includes('https://api.deepseek.com/chat/completions'))
    await page.reload()
    await page.locator('.history').getByText('How do I reverse a string?').click()
    await page.getByText('From DeepSeek').waitFor()
  }),
  session('desktop-build', { viewport: { width: 1280, height: 800 } }, async ({ page, state, shot, go, connect, settings, close }) => {
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Build')
    await page.getByLabel('I want an app that…').waitFor()
    await shot('start')
    state.script.push(...structuredClone(APP))
    await page.getByLabel('I want an app that…').fill('A counter')
    await page.keyboard.press('Enter')
    await page.getByText('I built a counter that starts at 3.').waitFor()
    const report = state.anthropic.at(-1).messages.at(-1).content[0].content
    assert.match(report, /No errors[\s\S]*Count 3/, report)
    const app = page.frameLocator('iframe[title="App preview"]')
    await app.getByText('Count 3').waitFor()
    assert.equal(await app.locator('#leak').textContent(), 'blocked', 'generated code cannot reach the app that holds the keys')
    await page.waitForTimeout(600) // the preview reloads once when the builder finishes
    await app.getByText('Count 3').waitFor()
    await shot('done')
    // Editing by hand re-runs the app, and a mistake offers a fix.
    await page.getByRole('button', { name: 'Code', exact: true }).click()
    await page.locator('.tree').getByRole('button', { name: 'App.tsx' }).click()
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.type('console.error("boom");')
    await shot('code')
    await page.getByRole('button', { name: 'Fix it' }).waitFor()
    await page.getByRole('button', { name: 'Export' }).click()
    const [zip] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Save as a zip/ }).click()])
    assert.equal(zip.suggestedFilename(), 'a-counter.zip')
    await page.getByRole('button', { name: /Undo the last/ }).click()
    await page.getByText(/I undid your last set/).waitFor()
    await page.getByText('No files yet.').waitFor()
    assert.equal(await page.locator('.cm-editor').count(), 0)
  }),
  session('phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async ({ page, state, shot, go, connect, settings, close }) => {
    await shot('welcome')
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await shot('key')
    await close()
    await connect('Google Gemini', 'g')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Create')
    const box = page.locator('.composer textarea')
    const sendIt = () => page.getByRole('button', { name: 'Send' }).click()
    await shot('create-start')
    await page.getByLabel('Describe the picture').fill('A red kite over the sea')
    await sendIt()
    await page.locator('.asset img').waitFor()
    assert.deepEqual(state.google[0].generationConfig.responseModalities, ['TEXT', 'IMAGE'])
    await page.getByRole('heading', { name: 'A red kite over the sea', level: 1 }).waitFor()
    // Something made earlier can be changed, in the same conversation.
    await page.locator('.asset').getByRole('button', { name: 'Edit' }).click()
    await page.locator('.composer .chip img').waitFor()
    await box.fill('Make it blue')
    await sendIt()
    await page.locator('.asset').nth(1).waitFor()
    assert.equal(state.google[1].contents[0].parts[0].inlineData.data, PNG)
    await page.locator('.refs img').waitFor()
    // Pictures added with the paperclip are used as references, without choosing anything else.
    await page.locator('.composer input[type=file]').setInputFiles(['one', 'two'].map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })))
    await page.locator('.composer .chip img').nth(1).waitFor()
    await box.fill('Put these two together')
    await shot('create-refs')
    await sendIt()
    await page.locator('.asset').nth(2).waitFor()
    assert.equal(state.google[2].contents[0].parts.filter((p) => p.inlineData).length, 2)
    await page.waitForTimeout(400)
    await shot('create')
    // Animating needs no words. A video keeps going when the app is closed and reopened.
    await page.locator('.asset').last().getByRole('button', { name: 'Animate' }).click()
    await page.locator('.composer .chip img').waitFor()
    await page.getByLabel('Say how it should move').waitFor()
    await sendIt()
    await page.getByText('Making your video.').waitFor()
    await shot('create-animating')
    await page.waitForFunction(() => new Promise((ok) => { const r = indexedDB.open('asaf'); r.onsuccess = () => { const q = r.result.transaction('jobs').objectStore('jobs').getAll(); q.onsuccess = () => ok(q.result.some((j) => j.ref)) } }))
    await page.reload()
    await go('Create')
    await page.getByRole('button', { name: 'Open history' }).click()
    await page.locator('.history').getByText('A red kite over the sea').click()
    await page.locator('.made video').waitFor({ timeout: 20000 })
    await page.waitForTimeout(400)
    await shot('create-done')
    assert.ok(await page.locator('.scroller').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 80), 'opens at the newest one')
    await go('Library')
    await page.locator('.asset video').waitFor({ timeout: 20000 })
    await shot('library')
    await go('Build')
    state.script.push(...structuredClone(APP))
    await page.getByLabel('I want an app that…').fill('A counter')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByText('I built a counter that starts at 3.').waitFor()
    await shot('build')
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.frameLocator('iframe[title="App preview"]').getByText('Count 3').waitFor()
    await shot('preview')
  }),
  session('tablet-dark', { viewport: { width: 820, height: 1180 }, hasTouch: true, colorScheme: 'dark' }, async ({ page, state, shot, go, connect, settings, close }) => {
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Build')
    state.script.push(...structuredClone(APP))
    await page.getByLabel('I want an app that…').fill('A counter')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByText('I built a counter that starts at 3.').waitFor()
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Preview' }).tap()
    await page.frameLocator('iframe[title="App preview"]').getByText('Count 3').waitFor()
    await shot('build')
    await connect('Google Gemini', 'g')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Create')
    await page.getByLabel('Describe the picture').waitFor()
    await shot('create')
  }),
  session('folder', { viewport: { width: 1280, height: 800 } }, async ({ page, state, shot, go, connect, settings, close }) => {
    // A browser-private folder has the same interface as one picked from the disk.
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const put = async (dir, name, text) => { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(text); await w.close() }
      const proj = await root.getDirectoryHandle('shop', { create: true })
      await put(proj, 'index.html', '<h1>Old shop</h1>')
      await put(proj, '.env', 'TOKEN=hush')
      const lib = await proj.getDirectoryHandle('node_modules', { create: true })
      await put(lib, 'junk.js', 'junk')
      window.showDirectoryPicker = async () => proj
    })
    const disk = (path) => page.evaluate(async (path) => {
      let d = await (await navigator.storage.getDirectory()).getDirectoryHandle('shop')
      const parts = path.split('/')
      for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p)
      return (await (await d.getFileHandle(parts.at(-1))).getFile()).text()
    }, path)
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Build')
    await page.getByRole('button', { name: /Open a folder/ }).click()
    await page.getByText('Ready to work on this project').waitFor()
    await page.frameLocator('iframe[title="App preview"]').getByText('Old shop').waitFor()
    await shot('open')
    state.script.push(
      [use('a', 'list_files', {}), use('b', 'read_file', { path: '.env' }), use('c', 'edit_file', { path: 'index.html', old_text: 'Old', new_text: 'New' }), use('d', 'write_file', { path: 'pages/about/index.html', content: '<p>About</p>' })],
      [use('e', 'run_command', { command: 'grep -c New index.html && mkdir -p data && echo hi > data/x.txt' })],
      said('Renamed the shop and added an About page.'),
    )
    await page.getByLabel('Ask for a change').fill('Rename it')
    await page.keyboard.press('Enter')
    await page.getByText('Renamed the shop').waitFor()
    const [list, env] = results(state.anthropic[1])
    assert.match(list, /index\.html/)
    assert.doesNotMatch(list, /junk/)
    assert.doesNotMatch(env, /hush/)
    assert.match(results(state.anthropic[2])[0], /^1\n/)
    assert.equal(await disk('index.html'), '<h1>New shop</h1>')
    assert.equal(await disk('pages/about/index.html'), '<p>About</p>')
    assert.equal(await disk('data/x.txt'), 'hi\n')
    // Changes made outside Asaf show up when the person comes back to it.
    await page.evaluate(async () => { const w = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('shop')).getFileHandle('notes.md', { create: true })).createWritable(); await w.write('# From elsewhere'); await w.close(); dispatchEvent(new Event('focus')) })
    await page.getByRole('button', { name: 'Code', exact: true }).click()
    await page.locator('.tree').getByText('notes.md').click()
    await page.getByText('From elsewhere').waitFor()
    await shot('code')
    await page.getByRole('button', { name: /Undo the last/ }).click()
    await page.getByText(/I undid your last set/).waitFor()
    await page.waitForFunction(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('shop'); return (await (await (await d.getFileHandle('index.html')).getFile()).text()) === '<h1>Old shop</h1>' })
    assert.equal(await disk('.env'), 'TOKEN=hush')
    // Removing it from Asaf leaves the folder alone.
    await page.locator('.history').getByRole('button', { name: 'Delete shop' }).click()
    await page.getByText('What should we build?').waitFor()
    assert.equal(await disk('notes.md'), '# From elsewhere')
  }),
  session('github-tablet', { viewport: { width: 1180, height: 820 }, hasTouch: true }, async ({ page, state, shot, go, connect, settings, close }) => {
    await settings('GitHub')
    await page.getByRole('button', { name: /GitHub account/ }).click()
    await page.getByRole('textbox', { name: 'Token' }).fill('nope')
    await page.getByRole('button', { name: 'Link GitHub' }).click()
    await page.getByText(/did not accept the token/).waitFor()
    await page.getByRole('textbox', { name: 'Token' }).fill('ghp_good')
    await page.getByRole('button', { name: 'Link GitHub' }).click()
    await page.getByText('Linked as me').waitFor()
    await shot('linked')
    await close()
    await go('Build')
    await page.getByRole('button', { name: /Clone from GitHub/ }).click()
    await page.getByRole('button', { name: /me\/site/ }).click()
    await shot('clone')
    await page.getByRole('button', { name: 'Clone', exact: true }).click()
    await page.frameLocator('iframe[title="App preview"]').getByText('Cloned page').waitFor()
    // The terminal works by touch, with no real programs behind it.
    await page.getByRole('button', { name: 'Terminal', exact: true }).tap()
    const run = async (c, expected) => { await page.getByLabel('Command', { exact: true }).fill(c); await page.getByRole('button', { name: 'Run', exact: true }).tap(); await page.locator('.term-out').getByText(expected).last().waitFor() }
    await run('ls', /index\.html/)
    await run("echo 'console.log(6 * 7)' > calc.js && node calc.js", '42')
    await run('git status', /new: calc\.js/)
    await page.getByLabel('Command', { exact: true }).fill('cat ind')
    await page.getByRole('button', { name: 'Tab', exact: true }).tap()
    assert.equal(await page.getByLabel('Command', { exact: true }).inputValue(), 'cat index.html')
    await page.getByLabel('Command', { exact: true }).fill('')
    await page.getByRole('button', { name: 'Previous command' }).tap()
    assert.equal(await page.getByLabel('Command', { exact: true }).inputValue(), 'git status')
    await shot('terminal')
    await page.getByRole('button', { name: 'GitHub', exact: true }).tap()
    await page.getByRole('button', { name: /calc\.js/ }).tap()
    await page.locator('.diff').getByText('+console.log(6 * 7)').waitFor()
    await page.getByLabel('What changed').fill('Add a calculator')
    await shot('changes')
    await page.getByRole('button', { name: 'Commit and push' }).tap()
    await page.getByText('Committed and pushed to GitHub.').waitFor()
    assert.equal(host.log('me/site').split('\n')[0], 'Add a calculator|7+me@users.noreply.github.com')
    assert.equal(host.auth.filter(Boolean).at(-1), 'Basic ' + Buffer.from('x-access-token:ghp_good').toString('base64'))
    // It is all still there after a restart, and a new project can be published.
    await page.reload()
    await go('Build')
    await page.locator('.history').getByRole('button', { name: 'site', exact: true }).click()
    await page.getByRole('button', { name: 'GitHub', exact: true }).click()
    await page.getByText('No changes since the last commit').waitFor()
    await page.getByRole('button', { name: 'All apps' }).click()
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Build')
    state.script.push([use('w1', 'write_file', { path: 'index.html', content: '<h1>Brand new</h1>' })], said('Made it.'))
    await page.getByPlaceholder('I want an app that…').fill('Say hello')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByText('Made it.').waitFor()
    await page.getByRole('button', { name: 'GitHub', exact: true }).click()
    await page.getByLabel('Repository name').fill('fresh')
    await page.getByRole('button', { name: 'Save to GitHub' }).click()
    await page.getByRole('link', { name: 'me/fresh' }).waitFor()
    assert.deepEqual([state.created[0].name, state.created[0].private], ['fresh', true])
    assert.match(host.log('me/fresh'), /\|7\+me@users/)
  }),
  session('skills', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async ({ page, state, shot, go, connect, settings, close }) => {
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await page.getByRole('button', { name: 'Add skills' }).click()
    await page.getByLabel('From a GitHub repository').fill('https://github.com/me/skills')
    await page.getByRole('button', { name: 'Find skills' }).click()
    await page.locator('.sheet').getByText('haiku', { exact: true }).click()
    await shot('found')
    await page.getByRole('button', { name: 'Install 1' }).click()
    await page.locator('.packs details[open] .skills').getByText('haiku', { exact: true }).waitFor()
    await shot('installed')
    await go('Chat')
    state.script.push([use('s1', 'use_skill', { name: 'haiku' })], [use('s2', 'read_skill_file', { name: 'haiku', path: 'rules.md' })], said('Waves fold into foam'))
    await page.getByLabel('Ask anything').fill('A poem please')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByText('Waves fold').waitFor()
    assert.match(state.anthropic[0].system.map?.((b) => b.text).join('') ?? state.anthropic[0].system, /- haiku: Write a haiku/)
    assert.match(results(state.anthropic[1])[0], /Use 5-7-5[\s\S]*rules\.md/)
    assert.equal(results(state.anthropic[2])[0], 'No rhymes.')
    // Skills that come with the app: found, turned on, and read when used.
    await settings('Skills')
    await page.getByText('ui-ux-pro-max', { exact: true }).first().waitFor()
    await page.getByLabel('Find a skill').fill('scroll-world')
    await page.locator('.skills').getByRole('checkbox').check()
    await page.getByLabel('Find a skill').fill('')
    await page.locator('.packs').scrollIntoViewIfNeeded()
    await shot('packed')
    await go('Chat')
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    state.script.push([use('s3', 'read_skill_file', { name: 'scroll-world', path: 'references/prompts.md' })], said('Read it.'))
    await page.getByLabel('Ask anything').fill('Make a world')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByText('Read it.').waitFor()
    assert.ok(results(state.anthropic.at(-1))[0].length > 500)
    // A skill's Python runs in the built-in terminal without being added to the project.
    if (process.env.PYTHON) {
      await go('Build')
      state.script.push([use('p1', 'run_command', { command: 'python .asaf-skills/ui-ux-pro-max/scripts/search.py "phone app" --domain color' })], said('Searched.'))
      await page.getByLabel('I want an app that…').fill('Pick colours')
      await page.getByRole('button', { name: 'Send' }).click()
      await page.getByText('Searched.').waitFor({ timeout: 60_000 })
      assert.match(results(state.anthropic.at(-1))[0], /UI Pro Max Search Results[\s\S]*Primary/)
      await page.getByRole('button', { name: 'Code', exact: true }).click()
      assert.equal(await page.getByText('.asaf-skills', { exact: true }).count(), 0)
    }
  }),
  session('tasks', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async ({ page, state, shot, go, connect, settings, close }) => {
    await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('papers', { create: true })
      for (const [n, t] of [['bill.txt', 'Pay 40'], ['old.txt', 'x'], ['.env', 'K=1']]) {
        const w = await (await dir.getFileHandle(n, { create: true })).createWritable()
        await w.write(t)
        await w.close()
      }
      window.showDirectoryPicker = async () => dir
      window.opened = []
      window.open = (u) => (window.opened.push(u), {})
    })
    const names = () => page.evaluate(async () => {
      const out = []
      for await (const n of (await (await navigator.storage.getDirectory()).getDirectoryHandle('papers')).keys()) out.push(n)
      return out.sort().join()
    })
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    // An MCP server that needs a sign-in, then one that needs a key.
    await settings('MCP servers')
    await page.getByRole('button', { name: 'Add MCP server', exact: true }).click()
    await shot('mcp')
    await close()
    await page.getByRole('button', { name: 'Add custom MCP server' }).click()
    await page.getByRole('button', { name: 'Setup text' }).click()
    await page.getByLabel(/^Setup text/).fill('{"mcpServers":{"Nests":{"command":"npx","args":["-y","mcp-remote","https://nests.example/mcp"]}}}')
    await page.getByRole('button', { name: 'Next' }).click()
    await page.getByRole('button', { name: 'Connect' }).click()
    const popup = page.context().waitForEvent('page')
    await page.getByRole('link', { name: 'Sign in to Nests' }).click()
    await popup
    await page.getByText('2 tools: look_up, change.it').waitFor()
    assert.equal(state.signedIn.code_verifier.length > 40 && state.signedIn.redirect_uri.endsWith('/signed-in.html'), true)
    // It stays signed in, and can be renewed.
    state.nestToken = 'second'
    await page.getByRole('button', { name: 'Reconnect Nests' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    assert.equal(state.signedIn.grant_type, 'refresh_token')
    await page.getByRole('button', { name: 'Remove Nests' }).click()
    await page.getByText('2 tools: look_up, change.it').waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Add custom MCP server' }).click()
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Birds')
    await page.getByRole('textbox', { name: 'Address' }).fill('https://birds.example/mcp')
    await page.getByLabel(/^Key/).fill('wrong')
    await page.getByLabel('Header the key goes in').fill('x-bird')
    await page.getByRole('button', { name: 'Connect' }).click()
    await page.getByText('This server needs a valid key.').waitFor()
    await shot('extension')
    await page.getByLabel(/^Key/).fill('seed')
    await page.getByRole('button', { name: 'Connect' }).click()
    await page.getByText('2 tools: look_up, change.it').waitFor()
    await go('Chat')
    await page.getByRole('button', { name: 'Task', exact: true }).click()
    await page.getByRole('button', { name: 'Choose a folder' }).click()
    await page.getByText('papers').waitFor()
    await shot('start')
    state.script.push(
      [use('a', 'list_folder', {}), use('b', 'read_file', { path: 'bill.txt' }), use('c', 'read_file', { path: '.env' }), use('d', 'x_Birds_look_up', { q: 'owl' })],
      [{ type: 'text', text: 'Tidying up.' }, use('e', 'move_file', { from: 'bill.txt', to: 'bills/may.txt' }), use('f', 'delete_file', { path: 'old.txt' }), use('g', 'x_Birds_change_it', { to: 'red' })],
      [use('h', 'compose_message', { app: 'whatsapp', to: '+1 555 0100', text: 'Hi & bye' })],
      said('All sorted.'),
    )
    await page.getByLabel('Say what to do').fill('Sort my papers')
    await page.getByRole('button', { name: 'Send' }).click()
    const asked = page.getByRole('alertdialog')
    await asked.getByText('Move this file?').waitFor()
    await shot('ask')
    await asked.getByRole('button', { name: 'Allow everything in this task' }).click()
    // Deleting asks even so.
    await asked.getByText('Delete this file?').waitFor()
    assert.equal(await asked.getByRole('button', { name: 'Allow everything' }).count(), 0)
    await asked.getByRole('button', { name: 'Don’t allow' }).click()
    await asked.getByText('Let Birds do this?').waitFor()
    await asked.getByRole('button', { name: 'Allow once' }).click()
    await page.getByText('All sorted.').waitFor()
    await shot('done')
    assert.equal(await names(), '.env,bills,old.txt')
    assert.deepEqual(await page.evaluate(() => window.opened), ['https://wa.me/15550100?text=Hi%20%26%20bye'])
    const sent = state.anthropic[0]
    assert.ok(sent.tools.every((t) => !/set_alarm|run_command/.test(t.name)), 'only what this device can do')
    assert.match(JSON.stringify(sent.system), /Ask me about birds/)
    const first = results(state.anthropic[1])
    assert.match(first[0], /bill\.txt \(1 kB/)
    assert.equal(first[1], 'Pay 40')
    assert.match(first[2], /may hold passwords/)
    assert.equal(first[3], 'look_up got {"q":"owl"}')
    const second = results(state.anthropic[2])
    assert.match(second[1], /said no/)
    assert.equal(second[2], 'change.it got {"to":"red"}')
    // The connection drops while the app is hidden: it waits, then carries on by itself.
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    const hide = (v) => page.evaluate((v) => (Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }), document.dispatchEvent(new Event('visibilitychange'))), v)
    state.script.push(async () => (await hide('hidden'), 'drop'), 'drop', 'drop', said('Back again.'))
    const before = state.anthropic.length
    await page.getByLabel('Say what to do').fill('Say hi')
    await page.getByRole('button', { name: 'Send' }).click()
    // The service's own library tries three times before it gives up.
    await page.waitForTimeout(5000)
    assert.equal(state.anthropic.length, before + 3)
    assert.equal(await page.getByText(/Could not reach|Connection error/).count(), 0)
    await hide('visible')
    await page.getByText('Back again.').waitFor()
  }),
  session('video', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async ({ page, state, shot, go, connect, settings, close }) => {
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    // Film a clip: red, then blue, with a tone that stops half way.
    const clip = await page.evaluate(async () => {
      const c = Object.assign(document.createElement('canvas'), { width: 640, height: 360 })
      const g = c.getContext('2d')
      const t0 = performance.now()
      const timer = setInterval(() => { const t = (performance.now() - t0) / 1000; g.fillStyle = t < 2 ? '#e00000' : '#0000e0'; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fff'; g.fillRect(t * 100, 100, 40, 40) }, 30)
      const ac = new AudioContext()
      const osc = ac.createOscillator()
      const vol = ac.createGain()
      const out = ac.createMediaStreamDestination()
      osc.connect(vol).connect(out)
      osc.start()
      vol.gain.setValueAtTime(0.4, 0)
      vol.gain.setValueAtTime(0, ac.currentTime + 2)
      const rec = new MediaRecorder(new MediaStream([...c.captureStream(30).getTracks(), ...out.stream.getTracks()]), { mimeType: 'video/webm;codecs=vp8,opus' })
      const parts = []
      rec.ondataavailable = (e) => parts.push(e.data)
      rec.start()
      await new Promise((r) => setTimeout(r, 4200))
      await new Promise((r) => ((rec.onstop = r), rec.stop()))
      clearInterval(timer)
      await ac.close()
      return [...new Uint8Array(await new Blob(parts).arrayBuffer())]
    })
    await go('Create')
    await page.getByRole('button', { name: /^Edit video/ }).click()
    await shot('start')
    await page.locator('.studio input[type=file]').setInputFiles({ name: 'beach.webm', mimeType: 'video/webm', buffer: Buffer.from(clip) })
    await page.locator('.studio .chip').getByText('beach.webm').waitFor()
    state.script.push(
      [use('v1', 'look_at_video', { source: 1, count: 4 }), use('v2', 'find_quiet_parts', { source: 1 })],
      [use('v3', 'make_video', { clips: [{ source: 1, start: 2.4, end: 3.4, speed: 2, volume: 0 }, { source: 1, start: 0.3, end: 1.3, look: { brightness: 1.1 }, fade_out: 0.2 }], shape: '9:16', captions: [{ text: 'Hello from the beach', start: 0.5, end: 1.4 }] })],
      said('I made a short vertical video.'),
    )
    await page.locator('.studio textarea').fill('Make it vertical')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByText('I made a short vertical video.').waitFor({ timeout: 40000 })
    const [, quiet] = results(state.anthropic[1])
    assert.match(quiet, /Quiet parts[\s\S]*(1\.9|2\.\d) to/, quiet)
    const pictures = state.anthropic[1].messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'image')
    assert.equal(pictures.length, 1, `the model gets the frames: ${results(state.anthropic[1])}`)
    assert.match(results(state.anthropic[2])[0], /It is 1\.[45]\d* seconds, 360x640/)
    const made = page.locator('.made video')
    await made.waitFor()
    const seen = await made.evaluate(async (v) => {
      const at = async (t) => { v.currentTime = t; await new Promise((r) => (v.onseeked = r)); const c = new OffscreenCanvas(v.videoWidth, v.videoHeight).getContext('2d'); c.drawImage(v, 0, 0); return [...c.getImageData(20, 60, 1, 1).data.slice(0, 3)] }
      if (v.readyState < 2) await new Promise((r) => (v.onloadeddata = r))
      return { size: [v.videoWidth, v.videoHeight], a: await at(0.25), b: await at(0.9) }
    })
    assert.deepEqual(seen.size, [360, 640])
    assert.ok(seen.a[2] > 150 && seen.a[0] < 80, `starts blue: ${seen.a}`)
    assert.ok(seen.b[0] > 150 && seen.b[2] < 80, `then red: ${seen.b}`)
    await shot('done')
    if (SHOTS) for (const [i, p] of [pictures[0], state.anthropic[2].messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'image').at(-1)].entries()) writeFileSync(`${SHOTS}/video-sheet${i}.jpg`, Buffer.from(p.source.data, 'base64'))
    await go('Library')
    await page.locator('.asset video').waitFor()
  }),
]
flows.push(
  session('offline-model', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async ({ page, state, shot, go, settings }) => {
    await settings('Offline models')
    const mine = page.getByRole('list', { name: 'Your offline models' })
    const link = page.getByLabel(/Model link/)
    await page.getByRole('heading', { name: 'Offline models' }).scrollIntoViewIfNeeded()
    await shot('settings')
    // Every suggestion shows a link that can be copied.
    const first = page.getByRole('list', { name: 'Models to try' }).getByRole('listitem').first()
    assert.match(await first.locator('code').textContent(), /^https:\/\/huggingface\.co\/.+\.gguf$/)
    await first.getByRole('button', { name: 'Copy' }).waitFor()
    await link.fill('https://huggingface.co/some/page/blob/main/model.safetensors')
    await page.getByRole('button', { name: 'Find model' }).tap()
    await page.getByText(/file ending in \.gguf/).waitFor()
    // A model that needs signing in says so, and the saved token is then used.
    await link.fill('https://huggingface.co/locked/model')
    await page.getByRole('button', { name: 'Find model' }).tap()
    await page.getByText(/add your token under Environment variables/).waitFor()
    await page.getByRole('button', { name: /^For every project/ }).tap()
    await page.getByRole('button', { name: 'Hugging Face token' }).tap()
    await page.getByLabel('Value').fill('hf_mine')
    await page.getByRole('button', { name: 'Add', exact: true }).tap()
    await page.locator('.vars').getByText('HF_TOKEN').waitFor()
    await page.getByRole('button', { name: 'Close', exact: true }).tap()
    await page.getByRole('button', { name: 'Find model' }).tap()
    await page.waitForTimeout(300)
    assert.deepEqual(state.hf.filter(Boolean), ['Bearer hf_mine'])
    // Search, choose, download.
    await link.fill('tiny')
    await page.getByRole('button', { name: 'Find model' }).tap()
    await page.getByRole('list', { name: 'Search results' }).getByRole('button', { name: 'Choose' }).tap()
    await page.getByRole('radio', { name: /Q4_K_M.*recommended/ }).waitFor()
    await shot('choose')
    await page.getByRole('button', { name: /^Download \d/ }).tap()
    await mine.getByText(/Choose it from the model list/).waitFor({ timeout: 60_000 })
    await shot('ready')
    await mine.getByRole('button', { name: /^Delete/ }).tap()
    await mine.waitFor({ state: 'detached' })
    await page.waitForFunction(async () => { const all = []; const walk = async (d) => { for await (const [n, h] of d) h.kind === 'file' ? all.push(n) : await walk(h) }; await walk(await navigator.storage.getDirectory()); return !all.some((n) => /tiny/.test(n)) })
    if (!process.env.GGUF) return
    await page.getByLabel('Model file').setInputFiles(process.env.GGUF)
    await mine.getByText(/Choose it from the model list/).waitFor({ timeout: 60_000 })
    await go('Chat')
    await page.locator('.composer textarea').fill('Write one short sentence about cats.')
    await page.getByRole('button', { name: 'Send' }).tap()
    await page.getByRole('button', { name: 'Stop' }).waitFor()
    await page.getByRole('button', { name: 'Send' }).waitFor({ timeout: 90_000 })
    const said = await page.locator('.md').last().innerText()
    console.log('    offline model said:', said.slice(0, 160).replace(/\n/g, ' '))
    assert.ok(said.length > 5)
    assert.equal(await page.locator('.err').count(), 0)
    await shot('chat')
  }),
  session('browser', { viewport: { width: 820, height: 1180 }, hasTouch: true }, async ({ page, shot, go }) => {
    await go('Build')
    await page.getByRole('button', { name: /^Open a website/ }).tap()
    await page.getByLabel('Web address').fill('live.example')
    await shot('ask')
    await page.getByRole('button', { name: 'Open', exact: true }).tap()
    const site = page.frameLocator('iframe[title="Website"]')
    await site.getByText('A live site').waitFor()
    await page.getByText(/Many sites refuse/).waitFor()
    await shot('site')
    // Asaf's own pages are cut off from Asaf when shown here.
    const address = page.getByLabel('Address')
    await address.fill(new URL('preview.html', page.url()).href)
    await address.press('Enter')
    await page.waitForFunction(() => !document.querySelector('iframe').sandbox.contains('allow-same-origin'))
    await address.fill('http://plain.example')
    await address.press('Enter')
    await page.getByText(/only show secure/).waitFor()
    await page.getByRole('button', { name: 'Close', exact: true }).tap()
    await page.getByText('What should we build?').waitFor()
  }),
  session('site-media', { viewport: { width: 1280, height: 800 } }, async ({ page, state, shot, go, connect, settings, close }) => {
    await connect('Anthropic', 'good')
    await page.locator('.good').waitFor()
    await close()
    await go('Build')
    const send = async (t) => { await page.getByPlaceholder(/I want an app|Ask for a change/).fill(t); await page.getByRole('button', { name: 'Send' }).click() }
    const results = () => state.anthropic.at(-1).messages.at(-1).content.map((c) => (Array.isArray(c.content) ? c.content.map((x) => x.text).join('') : c.content))
    const said = (text) => [{ type: 'text', text }]
    // Without a media key the model learns what is missing.
    state.script.push([use('a', 'create_media', { kind: 'picture', prompt: 'A warm bakery', path: 'images/hero.webp' })], said('Needs a key.'))
    await send('A bakery site')
    await page.getByText('Needs a key.').waitFor()
    assert.match(results()[0], /add a key in Settings for OpenAI, Google Gemini/)
    await connect('Google Gemini', 'g')
    await page.locator('.good').waitFor()
    await close()
    await go('Build')
    const html = '<!doctype html><html><head><style>.bg{background:url(images/hero.png)}</style></head><body><div class="bg" style="height:9px"></div><img id="still" src="images/hero.png" alt="Bakery"><video id="film" src="/videos/intro.mp4" muted></video><div id="app"></div><script type="module">const i=new Image();i.id="made";i.src="./images/hero.png";const d=document.getElementById("app");d.append(i);d.insertAdjacentHTML("beforeend","<img id=late src=/images/hero.png>");i.decode().then(()=>console.log("url "+import.meta.env.VITE_API+" secret "+import.meta.env.SHOP_KEY+" pic "+i.naturalWidth))</script></body></html>'
    state.script.push([use('b', 'create_media', { kind: 'picture', prompt: 'A warm bakery', path: 'images/hero.png' })], [use('c', 'create_media', { kind: 'video', prompt: 'Bread rising', path: 'videos/intro.mp4', from: 'images/hero.png' })], [use('d', 'write_file', { path: 'index.html', content: html }), use('e', 'list_variables', {})], [use('f', 'check_preview', {}), use('g', 'run_command', { command: 'echo key=$SHOP_KEY; node -e "console.log(process.env.VITE_API)"' })], said('The site is ready.'))
    // Variables: added by hand and in bulk, hidden from the model.
    await page.getByRole('button', { name: 'Environment variables' }).click()
    await page.getByLabel('Name', { exact: true }).fill('SHOP_KEY')
    await page.getByLabel('Value').fill('sk-very-secret')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByRole('button', { name: 'Paste several' }).click()
    await page.getByLabel(/One NAME=value/).fill('# address\nVITE_API="https://api.example"\n')
    await page.getByRole('button', { name: 'Add all' }).click()
    await page.getByText(/show this one to visitors/).waitFor()
    await shot('variables')
    await close()
    await send('Add real pictures')
    await page.getByText('Make this picture?').waitFor()
    await shot('ask')
    await page.getByRole('button', { name: 'Always make pictures and sound here' }).click()
    await page.getByText('Make this video?').waitFor()
    await page.getByRole('button', { name: 'Make it' }).click()
    await page.getByText('The site is ready.').waitFor({ timeout: 30_000 })
    const [preview, run] = results()
    // The pretend video is not a real one.
    assert.match(preview, /^1 error\(s\):\nCould not load the project’s own video file/)
    assert.match(preview, /url https:\/\/api\.example secret undefined pic 10/)
    assert.match(run, /key=\[SHOP_KEY hidden\]\s+https:\/\/api\.example/)
    const sent = JSON.stringify(state.anthropic)
    assert.ok(!sent.includes('sk-very-secret') && !sent.includes(PNG))
    assert.match(sent, /SHOP_KEY\\nVITE_API/)
    const frame = page.frameLocator('iframe[title="App preview"]')
    for (const id of ['still', 'made', 'late']) assert.equal(await frame.locator(`#${id}`).evaluate((i) => i.decode().then(() => i.naturalWidth)), 10, id)
    assert.match(await frame.locator('#film').getAttribute('src'), /^(data:video|blob:)/)
    assert.match(await frame.locator('.bg').evaluate((e) => getComputedStyle(e).backgroundImage), /^url\("data:image/)
    // From the library into the project.
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Code' }).click()
    await page.getByRole('button', { name: 'Add from your library' }).click()
    await shot('library')
    await page.locator('.picks button').last().click()
    await page.locator('.edit img').waitFor()
    await shot('code')
  }),
  session('offline', { serviceWorkers: 'allow', viewport: { width: 1024, height: 768 } }, async ({ page, go, settings }) => {
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller))
    await page.context().setOffline(true)
    await page.reload()
    await settings('API keys')
    await page.getByRole('heading', { name: 'API keys' }).waitFor()
  }),
)
const done = await Promise.allSettled(flows)
await browser.close()
await server.close()
host.close()
const failed = done.filter((r) => r.status === 'rejected')
failed.forEach((f) => console.error(`\nFAILED ${f.reason.message}`))
process.exit(failed.length ? 1 : 0)
