// Drives the built app in Chromium with pretend AI services. Run `npm run build` first.
// Playwright is not a dependency of the app: `npm i -D playwright` if you do not have it.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { preview } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
const SHOTS = process.env.SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

const server = await preview({ preview: { port: 0, strictPort: false } })
const url = server.resolvedUrls.local[0]
const browser = await chromium.launch()
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const json = (route, body, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const events = (route, list) => route.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body: list.map((e) => `event: ${e.type ?? 'message'}\ndata: ${JSON.stringify(e)}\n\n`).join('') })
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC'

/** Stand-ins for the services, checking what the app sends. */
async function mock(page, state) {
  await page.route(/^https:\/\//, async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (u.host === 'esm.sh') {
      const js = u.pathname.includes('jsx-runtime') ? 'export const jsx=(t,p)=>({t,p}),jsxs=jsx,Fragment=0' : u.pathname.includes('react-dom') ? `const mk=(v)=>v==null||v===false?document.createTextNode(''):typeof v!=='object'?document.createTextNode(v):Array.isArray(v)?(()=>{const f=document.createDocumentFragment();v.forEach(x=>f.append(mk(x)));return f})():typeof v.t==='function'?mk(v.t(v.p)):(()=>{const e=document.createElement(v.t);for(const[k,x]of Object.entries(v.p))if(k==='onClick')e.onclick=x;else if(k==='className')e.className=x;else if(k!=='children')e.setAttribute(k,x);e.append(mk(v.p.children));return e})();export const createRoot=(r)=>({render:(v)=>r.replaceChildren(mk(v))})` : 'export const useState=(x)=>[x,()=>{}];export default {}'
      return route.fulfill({ headers: { ...cors, 'content-type': 'text/javascript' }, body: js })
    }
    if (u.host === 'api.anthropic.com') {
      if (req.headers().authorization !== 'Bearer good') return json(route, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401)
      if (u.pathname === '/v1/models') return json(route, { data: [{ type: 'model', id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', created_at: '2026-01-01T00:00:00Z', max_tokens: 128000 }, { type: 'model', id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', created_at: '2025-01-01T00:00:00Z', max_tokens: 64000 }], has_more: false })
      const body = req.postDataJSON()
      state.anthropic.push(body)
      const blocks = state.script.shift()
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
  await page.route('**/api/proxy?*', (route) => {
    const target = new URL(new URL(route.request().url()).searchParams.get('url'))
    assert.equal(route.request().headers()['x-asaf-relay'], '1')
    state.relayed.push(target.href)
    const h = { 'x-asaf-relay': '1' }
    if (target.pathname === '/models') return route.fulfill({ headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ data: [{ id: 'deepseek-v4-pro' }] }) })
    return route.fulfill({ headers: { ...h, 'content-type': 'text/event-stream' }, body: 'data: {"choices":[{"delta":{"content":"From DeepSeek"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' })
  })
}

async function session(name, options, run) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const problems = []
  // Playwright's own service worker blocker trips over the sandboxed preview; the app never touches it there.
  page.on('pageerror', (e) => !/'serviceWorker' property.*sandboxed/.test(e.message) && problems.push(e.message))
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|boom/.test(m.text()) && problems.push(m.text()))
  page.on('dialog', (d) => d.accept())
  const state = { anthropic: [], google: [], relayed: [], script: [], polls: 0 }
  await mock(page, state)
  await page.goto(url)
  const shot = async (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}-${n}.png` })
  const go = (label) => page.locator('nav[aria-label="Main"]:visible').getByRole('button', { name: label, exact: true }).click()
  const connect = async (provider, key) => {
    await go('Settings')
    await page.getByRole('button', { name: new RegExp(`^${provider}`) }).click()
    await page.getByLabel(/API key|Replace key/).fill(key)
    await page.getByRole('button', { name: 'Check and save' }).click()
  }
  const close = () => page.getByRole('button', { name: 'Close', exact: true }).click()
  try {
    await run({ page, state, shot, go, connect, close })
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

const APP = [
  [{ type: 'thinking', thinking: 'Plan it.' }, { type: 'text', text: 'Writing the counter.' }, { type: 'tool_use', id: 't1', name: 'write_file', input: { path: 'index.html', content: '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><div id="root"></div><script type="module" src="./src/main.jsx"></script></body></html>' } }, { type: 'tool_use', id: 't2', name: 'write_file', input: { path: 'src/main.jsx', content: "import { createRoot } from 'react-dom/client'\nimport App from './App'\nlocalStorage.setItem('a','1')\ncreateRoot(document.getElementById('root')).render(<App start={3} />)" } }, { type: 'tool_use', id: 't3', name: 'write_file', input: { path: 'src/App.tsx', content: 'export default function App({ start }: { start: number }) { let leak = "none"; try { leak = String(parent.document.title) } catch { leak = "blocked" } return <main><h1>Count {start}</h1><p id="leak">{leak}</p></main> }' } }, { type: 'tool_use', id: 't4', name: 'write_file', input: { path: 'style.css', content: 'body{font:20px system-ui;background:#fde8e2;padding:2rem}' } }],
  [{ type: 'tool_use', id: 't5', name: 'check_preview', input: {} }],
  [{ type: 'text', text: 'I built a counter that starts at 3.' }],
]

const flows = [
  session('desktop-chat', { viewport: { width: 1280, height: 800 } }, async ({ page, state, shot, go, connect, close }) => {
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
  session('desktop-build', { viewport: { width: 1280, height: 800 } }, async ({ page, state, shot, go, connect, close }) => {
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
    await page.getByLabel('File', { exact: true }).selectOption('src/App.tsx')
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.type('console.error("boom");')
    await shot('code')
    await page.getByRole('button', { name: 'Fix it' }).waitFor()
    const [zip] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export as zip' }).click()])
    assert.equal(zip.suggestedFilename(), 'a-counter.zip')
    await page.getByRole('button', { name: /Undo the last/ }).click()
    await page.getByText(/I undid your last set/).waitFor()
    assert.equal(await page.locator('.cm-editor').count(), 0)
  }),
  session('phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async ({ page, state, shot, go, connect, close }) => {
    await shot('welcome')
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await shot('key')
    await close()
    await connect('Google Gemini', 'g')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Create')
    await page.getByLabel('Describe the picture').fill('A red kite over the sea')
    await shot('create')
    await page.getByRole('button', { name: 'Create picture' }).last().click()
    await page.locator('.asset img').waitFor()
    assert.deepEqual(state.google[0].generationConfig.responseModalities, ['TEXT', 'IMAGE'])
    await page.locator('.asset').getByRole('button', { name: 'Edit' }).click()
    await page.locator('.thumb img').waitFor()
    await page.getByLabel('What should change?').fill('Make it blue')
    await page.getByRole('button', { name: 'Edit picture' }).last().click()
    await page.locator('.asset').nth(1).waitFor()
    assert.equal(state.google[1].contents[0].parts[0].inlineData.data, PNG)
    // A video keeps going when the app is closed and reopened.
    await page.getByRole('button', { name: 'Create video' }).first().click()
    await page.getByLabel(/Describe the scene/).fill('Waves')
    await page.getByRole('button', { name: 'Create video' }).last().click()
    await page.waitForFunction(() => new Promise((ok) => { const r = indexedDB.open('asaf'); r.onsuccess = () => { const q = r.result.transaction('jobs').objectStore('jobs').getAll(); q.onsuccess = () => ok(q.result.some((j) => j.ref)) } }))
    await page.reload()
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
  session('tablet-dark', { viewport: { width: 820, height: 1180 }, hasTouch: true, colorScheme: 'dark' }, async ({ page, state, shot, go, connect, close }) => {
    await connect('Anthropic', 'good')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Build')
    state.script.push(...structuredClone(APP))
    await page.getByLabel('I want an app that…').fill('A counter')
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByText('I built a counter that starts at 3.').waitFor()
    await page.frameLocator('iframe[title="App preview"]').getByText('Count 3').waitFor()
    await shot('build')
    await connect('Google Gemini', 'g')
    await page.getByText('Connected with the key').waitFor()
    await close()
    await go('Create')
    await page.getByLabel('Describe the picture').waitFor()
    await shot('create')
  }),
]
flows.push(
  session('offline', { serviceWorkers: 'allow', viewport: { width: 1024, height: 768 } }, async ({ page, go }) => {
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller))
    await page.context().setOffline(true)
    await page.reload()
    await go('Settings')
    await page.getByRole('heading', { name: 'API keys' }).waitFor()
  }),
)
const results = await Promise.allSettled(flows)
await browser.close()
await server.close()
const failed = results.filter((r) => r.status === 'rejected')
failed.forEach((f) => console.error(`\nFAILED ${f.reason.message}`))
process.exit(failed.length ? 1 : 0)
