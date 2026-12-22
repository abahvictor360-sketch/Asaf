// Runs the real desktop app against a pretend AI service on this computer.
// Usage: node e2e/desktop.mjs [path to a packaged app]. On a Linux server, prefix with xvfb-run -a.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from './githost.mjs'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')
const packaged = process.argv[2]
const seen = []
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
/** Replies for the folder test: each is a list of tool calls, or text. */
const script = []
const PAGE = '<!doctype html><html><head></head><body><h1>Hello desktop</h1><p id="r"></p><script>const out=[];try{out.push(String(!!parent.asafDesktop))}catch{out.push("parent blocked")}out.push(String(!!window.asafDesktop));fetch("asaf://app/__relay?url=https://example.com",{headers:{"x-asaf-relay":"1"}}).then(()=>out.push("relay open"),()=>out.push("relay blocked")).then(()=>{document.getElementById("r").textContent=out.join(",")})</script></body></html>'

// GGUF=<a small real model> also downloads and chats with it, using the real engine.
const MODEL = process.env.GGUF ? readFileSync(process.env.GGUF) : Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(3_000_000, 7)])
const ranges = []
const api = createServer(async (req, res) => {
  if (req.url.startsWith('/site')) {
    const two = req.url.endsWith('two')
    res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" })
    return res.end(`<title>${two ? 'Second page' : 'Strict site'}</title><h1>${two ? 'Second page' : 'This site refuses to be framed'}</h1><a href="/site/two" target="_blank">Next</a>`)
  }
  if (req.url === '/files/tiny-model.gguf') {
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    ranges.push(req.headers.range)
    const [from, to] = m ? [+m[1], Math.min(m[2] ? +m[2] : Infinity, MODEL.length - 1)] : [0, MODEL.length - 1]
    res.writeHead(m ? 206 : 200, { etag: '"v1"', 'content-length': to - from + 1, ...(m && { 'content-range': `bytes ${from}-${to}/${MODEL.length}` }) })
    return res.end(req.method === 'HEAD' ? undefined : MODEL.subarray(from, to + 1))
  }
  let body = ''
  for await (const c of req) body += c
  seen.push({ url: req.url, auth: req.headers.authorization, origin: req.headers.origin, body: body && JSON.parse(body) })
  if (req.url === '/v1/models') return res.setHeader('content-type', 'application/json').end(JSON.stringify({ data: [{ id: 'local-model' }] }))
  res.setHeader('content-type', 'text/event-stream')
  const say = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  const { messages, tools } = JSON.parse(body)
  const next = script.shift()
  if (Array.isArray(next)) say({ tool_calls: next.map(([name, args], index) => ({ index, id: `s${script.length}${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }, 'tool_calls')
  else if (next) say({ content: next }, 'stop')
  else if (tools && messages.at(-1).role === 'user') say({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'index.html', content: PAGE }) } }] }, 'tool_calls')
  else {
    say({ content: 'First part. ' })
    await wait(1500)
    say({ content: 'Second part.' }, 'stop')
  }
  res.end('data: [DONE]\n\n')
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))

const data = mkdtempSync(join(tmpdir(), 'asaf-'))
const until = async (ok) => {
  for (let i = 0; !ok(); i++) {
    if (i > 80) throw new Error('Timed out')
    await wait(100)
  }
}
const WIN = process.platform === 'win32'
const area = realpathSync.native(mkdtempSync(join(tmpdir(), 'asaf-work-')))
const shop = join(area, 'shop')
const bare = join(area, 'remote.git')
mkdirSync(shop)
writeFileSync(join(shop, 'index.html'), '<h1>Shop page</h1>')
git(area, 'init', '--bare', '-b', 'main', bare)
git(shop, 'init', '-b', 'main')
git(shop, 'config', 'user.name', 'T')
git(shop, 'config', 'user.email', 't@example.com')
git(shop, 'remote', 'add', 'origin', bare)
git(shop, 'add', '-A')
git(shop, 'commit', '-m', 'Start')
writeFileSync(join(area, 'serve.cjs'), "const s = require('http').createServer((q, r) => r.setHeader('content-type', 'text/html').end('<h1>Shop page, served</h1>')); s.listen(0, 'localhost', () => console.log('ready http://localhost:' + s.address().port + '/'))")
const launch = async () => {
  const args = [...(packaged ? [] : ['.']), `--user-data-dir=${data}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])]
  const app = await _electron.launch({ executablePath: packaged ?? require('electron'), args })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  return { app, page }
}
const go = async (page, label) => {
  const home = page.locator('.set-menu .home')
  if (await home.isVisible()) {
    if (label === 'Settings') return
    await home.click()
  }
  await page.locator('nav[aria-label="Main"]:visible').getByRole('button', { name: label, exact: true }).click()
}

const settings = async (page, part) => {
  await go(page, 'Settings')
  await page.locator('nav[aria-label="Settings"]').getByRole('button', { name: part, exact: true }).click()
}
let failed
let { app, page } = await launch()
try {
  await go(page, 'Settings')
  await page.getByRole('button', { name: /another service/i }).click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Local')
  await page.getByRole('textbox', { name: 'Address' }).fill(`http://127.0.0.1:${api.address().port}/v1`)
  await page.getByLabel(/API key/).last().fill('SECRET-KEY')
  await page.getByRole('button', { name: 'Check and save' }).click()
  await page.getByText('1 model').waitFor()
  await go(page, 'Chat')
  await page.getByLabel('Ask anything').fill('Hi')
  await page.keyboard.press('Enter')
  await page.getByText('First part.').waitFor()
  assert.equal(await page.getByText('Second part.').count(), 0, 'the reply streams in as it is written')
  await page.getByText('Second part.').waitFor()
  assert.equal(seen.at(-1).auth, 'Bearer SECRET-KEY')
  await go(page, 'Build')
  await page.getByLabel('I want an app that…').fill('Say hello')
  await page.keyboard.press('Enter')
  await page.getByText('Second part.').waitFor()
  const inner = page.frameLocator('iframe[title="App preview"]')
  await inner.getByText('Hello desktop').waitFor()
  await inner.getByText('parent blocked,false,relay blocked').waitFor()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-app.png` })
  // A real project folder, with the computer's own terminal and git.
  await app.evaluate(({ dialog }, dir) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })), shop)
  await page.getByRole('button', { name: 'All apps' }).click()
  await page.getByRole('button', { name: /Open a folder/ }).click()
  await page.getByText('Ready to work on this project').waitFor()
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.locator('.xterm-screen').waitFor()
  await page.locator('.xterm-helper-textarea').focus()
  await wait(WIN ? 5000 : 1000)
  await page.keyboard.type(WIN ? '"real-$(6*7)" | Out-File made.txt -Encoding ascii; echo "/dev/$("tty")"' : 'echo real-$((6*7)) > made.txt; tty')
  await page.keyboard.press('Enter')
  await until(() => existsSync(join(shop, 'made.txt')) && readFileSync(join(shop, 'made.txt')).length)
  assert.equal(readFileSync(join(shop, 'made.txt'), 'utf8').trim(), 'real-42')
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.match(/\/dev\/(pts|tty)/))
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-terminal.png` })
  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await page.locator('.tree').getByText('made.txt').waitFor()

  const asked = page.getByRole('alertdialog')
  const ask = async (text, ...replies) => {
    script.push(...replies)
    await page.getByLabel('Ask for a change').fill(text)
    await page.keyboard.press('Enter')
  }
  const lastTool = () => JSON.parse(JSON.stringify(seen.at(-1).body.messages)).findLast((m) => m.role === 'tool').content
  await ask('Delete it', [['run_command', { command: `${WIN ? 'del' : 'rm'} made.txt`, why: 'Removes the file' }]], 'I left it.')
  await asked.getByText(/(rm|del) made\.txt/).waitFor()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-ask.png` })
  await asked.getByRole('button', { name: 'Don’t run' }).click()
  await page.getByText('I left it.').waitFor()
  assert.match(lastTool(), /said no/)
  assert.ok(existsSync(join(shop, 'made.txt')))
  await ask('Check it', [['run_command', { command: WIN ? 'type made.txt& echo built> out.txt& exit 3' : 'cat made.txt; echo built > out.txt; exit 3' }]], [['run_command', { command: WIN ? 'cd' : 'pwd' }]], 'Checked.')
  await asked.getByRole('button', { name: 'Always run here' }).click()
  await page.getByText('Checked.').waitFor()
  assert.equal(lastTool().split(/\r?\n/)[0], shop)
  assert.match(seen.at(-1).body.messages.filter((m) => m.role === 'tool').at(-2).content, /real-42[\s\S]*exit code 3/)
  await page.locator('.tree').getByText('out.txt').waitFor()
  // The project's variables reach commands, but their values never reach the model.
  await page.getByRole('button', { name: 'Environment variables' }).click()
  await page.getByLabel('Name', { exact: true }).fill('SHOP_KEY')
  await page.getByLabel('Value').fill('sk-very-secret')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.locator('.vars').getByText('SHOP_KEY').waitFor()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await ask('Try the key', [['run_command', { command: WIN ? 'echo key=%SHOP_KEY%' : 'echo "key=$SHOP_KEY"' }]], 'Tried.')
  await page.getByText('Tried.').waitFor()
  assert.match(lastTool(), /key=\[SHOP_KEY hidden\]/)
  assert.ok(!JSON.stringify(seen.map((x) => x.body)).includes('sk-very-secret'))
  // A push asks even when commands run freely, and saying no keeps it here.
  await ask('Send it', [['run_command', { command: 'git push origin main' }]], 'Not sent.')
  await asked.getByText('git push').waitFor()
  assert.equal(await asked.getByRole('button', { name: 'Always run here' }).count(), 0)
  await asked.getByRole('button', { name: 'Don’t run' }).click()
  await page.getByText('Not sent.').waitFor()
  // A development server shows up in the preview.
  await ask('Serve it', [['run_command', { command: 'node ../serve.cjs', background: true }]], 'Serving.')
  await page.getByText('Serving.').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  // It opens in the built-in browser, which also shows other sites, even ones that refuse to be inside a page.
  const inside = (js) => page.evaluate((js) => document.querySelector('webview').executeJavaScript(js), js).catch(() => '')
  const shows = async (js, want) => {
    let got
    for (let i = 0; i < 100; i++, await wait(150)) if ((got = await inside(js)) === want) return
    assert.equal(got, want, js)
  }
  await page.locator('webview').waitFor()
  await shows(`document.body.innerText.includes('Shop page, served')`, true)
  const address = page.locator('.preview').getByLabel('Address')
  await address.fill(`${api.address().port}/site`)
  await address.press('Enter')
  await shows('document.title', 'Strict site')
  assert.equal(await inside('typeof require + typeof process + typeof window.asafDesktop'), 'undefinedundefinedundefined')
  assert.equal(await inside(`fetch('asaf://app/index.html').then(() => 'read', () => 'blocked')`), 'blocked')
  assert.equal(await inside(`navigator.geolocation ? new Promise((r) => navigator.geolocation.getCurrentPosition(() => r('found'), (e) => r('refused' + e.code))) : 'none'`), 'refused1')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-browser.png` })
  await inside(`document.querySelector('a').click()`)
  await shows('document.title', 'Second page')
  assert.match(await address.inputValue(), /\/site\/two$/)
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await shows('document.title', 'Strict site')
  await address.fill('localhost:9')
  await address.press('Enter')
  await page.getByText(/could not be opened|Nothing is running/).waitFor()
  await page.getByRole('button', { name: 'Back to app' }).click()
  await page.locator('webview').waitFor({ state: 'detached' })

  await page.getByRole('button', { name: 'GitHub', exact: true }).click()
  await page.getByText('2 changed files').waitFor()
  await page.getByRole('button', { name: 'Commit only' }).waitFor()
  await page.getByLabel('What changed').fill('Add files')
  await page.getByRole('button', { name: 'Commit only' }).click()
  await page.getByText('Committed on this device.').waitFor()
  await page.getByRole('button', { name: 'Push', exact: true }).click()
  await page.getByText('Pushed to GitHub.').waitFor()
  assert.equal(git(bare, 'log', '-1', '--format=%s', 'main'), 'Add files')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-git.png` })
  // A task on the computer itself, using an extension that runs here.
  const mcp = `"${process.execPath}" "${join(import.meta.dirname, 'mcp.mjs')}"`
  await app.evaluate(({ dialog }) => {
    globalThis.boxes = []
    dialog.showMessageBox = async (_w, o) => (globalThis.boxes.push(o.message), { response: 0 })
  })
  await settings(page, 'MCP servers')
  await page.getByRole('button', { name: 'Add custom MCP server' }).click()
  await page.getByRole('button', { name: 'Program', exact: true }).click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Local birds')
  await page.getByRole('textbox', { name: 'Command' }).fill(mcp)
  await page.getByLabel(/^Key/).fill(' tweet')
  await page.getByLabel('Variable the key goes in').fill('BIRD')
  await page.getByRole('button', { name: 'Connect' }).click()
  await page.getByText('2 tools: look_up, change.it').waitFor({ timeout: 20_000 })
  await go(page, 'Chat')
  await page.locator('main').getByRole('button', { name: 'New chat', exact: true }).click()
  await page.getByRole('button', { name: 'Task', exact: true }).click()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-task.png` })
  script.push([['x_Local_birds_look_up', { q: 'owl' }], ['run_command', { command: WIN ? 'cd' : 'pwd', why: 'Shows the folder.' }]], 'Task done.')
  await page.getByLabel('Say what to do').fill('Where am I?')
  await page.keyboard.press('Enter')
  await asked.getByRole('button', { name: 'Allow once' }).click()
  await page.getByText('Task done.').waitFor()
  const did = seen.at(-1).body.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.equal(did[0], 'look_up got {"q":"owl"}tweet')
  assert.equal(did[1].split(/\r?\n/)[0].toLowerCase(), realpathSync.native(homedir()).toLowerCase())
  assert.deepEqual(await app.evaluate(() => globalThis.boxes), ['Let this MCP server run on this computer?', 'Let Asaf do tasks in your home folder?'])
  // A model from a link, running on this computer.
  await settings(page, 'Offline models')
  await page.getByLabel(/Model link/).fill(`http://127.0.0.1:${api.address().port}/files/tiny-model.gguf`)
  await page.getByRole('button', { name: 'Find model' }).click()
  await page.getByRole('button', { name: /^Download/ }).last().click()
  await page.getByRole('list', { name: 'Your offline models' }).getByText(/Choose it from the model list/).waitFor({ timeout: 60_000 })
  if (process.env.GGUF) {
    assert.ok(new Set(ranges).size > 2, 'large files download in parts')
    await go(page, 'Chat')
    await page.locator('main').getByRole('button', { name: 'New chat', exact: true }).click()
    await page.locator('.composer .pick').click()
    await page.locator('.model-list').getByText('tiny-model').click()
    const before = seen.length
    await page.getByLabel(/Ask anything|Say what to do/).fill('What colour is the sky? One sentence.')
    const began = Date.now()
    await page.keyboard.press('Enter')
    await page.getByText(/On this device/).first().waitFor({ timeout: 60_000 })
    await page.getByRole('button', { name: 'Send' }).waitFor({ timeout: 60_000 })
    console.log(`offline model, after ${Math.round((Date.now() - began) / 100) / 10}s: ${(await page.locator('.md').last().innerText()).slice(0, 140)}`)
    assert.equal(seen.length, before, 'nothing was sent anywhere')
    assert.equal(await page.locator('.err').count(), 0)
    console.log('several processor cores:', await page.evaluate(() => typeof SharedArrayBuffer !== 'undefined'))
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desktop-offline.png` })
  }
  await wait(1800)
  await app.close()
  await wait(300)

  const stored = JSON.parse(readFileSync(join(data, 'keys.bin'), 'utf8'))
  if (stored.sealed) assert.ok(!stored.data.includes('SECRET-KEY'))
  console.log(`keys on disk: ${stored.sealed ? 'encrypted' : 'not encrypted (this computer has no keyring)'}`)
  ;({ app, page } = await launch())
  await settings(page, 'API keys')
  await page.getByText('1 model').waitFor()
  await go(page, 'Build')
  await page.getByRole('button', { name: 'Say hello' }).first().waitFor()
  console.log('ok  desktop app')
} catch (e) {
  failed = e
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/FAILED-desktop-app.png` }).catch(() => {})
  console.error(e)
}
await app.close().catch(() => {})
api.close()
for (const dir of [data, area]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
process.exit(failed ? 1 : 0)
