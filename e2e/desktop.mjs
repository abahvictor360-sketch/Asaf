// Runs the real desktop app against a pretend AI service on this computer.
// Usage: node e2e/desktop.mjs [path to a packaged app]. On a Linux server, prefix with xvfb-run -a.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')
const packaged = process.argv[2]
const seen = []
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const PAGE = '<!doctype html><html><head></head><body><h1>Hello desktop</h1><p id="r"></p><script>const out=[];try{out.push(String(!!parent.asafDesktop))}catch{out.push("parent blocked")}out.push(String(!!window.asafDesktop));fetch("asaf://app/__relay?url=https://example.com",{headers:{"x-asaf-relay":"1"}}).then(()=>out.push("relay open"),()=>out.push("relay blocked")).then(()=>{document.getElementById("r").textContent=out.join(",")})</script></body></html>'

const api = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  seen.push({ url: req.url, auth: req.headers.authorization, origin: req.headers.origin, body: body && JSON.parse(body) })
  if (req.url === '/v1/models') return res.setHeader('content-type', 'application/json').end(JSON.stringify({ data: [{ id: 'local-model' }] }))
  res.setHeader('content-type', 'text/event-stream')
  const say = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  const { messages, tools } = JSON.parse(body)
  if (tools && messages.at(-1).role === 'user') say({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'index.html', content: PAGE }) } }] }, 'tool_calls')
  else {
    say({ content: 'First part. ' })
    await wait(1500)
    say({ content: 'Second part.' }, 'stop')
  }
  res.end('data: [DONE]\n\n')
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))

const data = mkdtempSync(join(tmpdir(), 'asaf-'))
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
  await page.getByLabel('Name').fill('Local')
  await page.getByLabel('Address').fill(`http://127.0.0.1:${api.address().port}/v1`)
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
  await app.close()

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
rmSync(data, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
