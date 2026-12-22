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

const api = createServer(async (req, res) => {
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
const go = (page, label) => page.locator('nav[aria-label="Main"]:visible').getByRole('button', { name: label, exact: true }).click()

let failed
let { app, page } = await launch()
try {
  await go(page, 'Settings')
  await page.getByRole('button', { name: /another service/i }).click()
  await page.getByRole('textbox', { name: 'Name' }).fill('Local')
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
  await page.frameLocator('iframe[title="App preview"]').getByText('Shop page, served').waitFor()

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
  await go(page, 'Settings')
  await page.getByRole('button', { name: 'Add extension' }).click()
  await page.getByRole('button', { name: 'On this computer', exact: true }).click()
  await page.getByRole('textbox', { name: 'Name' }).fill('Local birds')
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
  assert.deepEqual(await app.evaluate(() => globalThis.boxes), ['Let this extension run on this computer?', 'Let Asaf do tasks in your home folder?'])
  await wait(1800)
  await app.close()
  await wait(300)

  const stored = JSON.parse(readFileSync(join(data, 'keys.bin'), 'utf8'))
  if (stored.sealed) assert.ok(!stored.data.includes('SECRET-KEY'))
  console.log(`keys on disk: ${stored.sealed ? 'encrypted' : 'not encrypted (this computer has no keyring)'}`)
  ;({ app, page } = await launch())
  await go(page, 'Settings')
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
