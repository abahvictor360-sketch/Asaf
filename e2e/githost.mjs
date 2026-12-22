// A real git server over http, standing in for github.com.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** Repositories: { 'me/site': { 'index.html': '…' } }. An empty object makes an empty repository. */
export async function gitHost(repos) {
  const root = mkdtempSync(join(tmpdir(), 'asaf-host-'))
  for (const [name, files] of Object.entries(repos)) {
    const bare = join(root, `${name}.git`)
    mkdirSync(bare, { recursive: true })
    git(bare, 'init', '--bare', '-b', 'main')
    git(bare, 'config', 'http.receivepack', 'true')
    if (!Object.keys(files).length) continue
    const work = join(root, 'work', name)
    for (const [p, c] of Object.entries(files)) (mkdirSync(join(work, p, '..'), { recursive: true }), writeFileSync(join(work, p), c))
    git(work, 'init', '-b', 'main')
    git(work, 'add', '-A')
    git(work, 'commit', '-m', 'Start')
    git(work, 'push', bare, 'main')
  }
  const auth = []
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    auth.push(req.headers.authorization)
    if (u.searchParams.get('service') === 'git-receive-pack' && !req.headers.authorization) return res.writeHead(401, { 'www-authenticate': 'Basic' }).end()
    const cgi = spawn('git', ['http-backend'], { env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: u.pathname, QUERY_STRING: u.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] ?? '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '', GIT_PROTOCOL: req.headers['git-protocol'] ?? '', REMOTE_USER: 'me' } })
    req.pipe(cgi.stdin)
    const out = []
    cgi.stdout.on('data', (d) => out.push(d))
    cgi.on('close', () => {
      const all = Buffer.concat(out)
      const at = all.indexOf('\r\n\r\n')
      let status = 200
      for (const l of all.subarray(0, at).toString().split('\r\n')) {
        const [k, v] = l.split(/: (.*)/s)
        if (k === 'Status') status = parseInt(v)
        else if (k) res.setHeader(k, v)
      }
      res.writeHead(status).end(all.subarray(at + 4))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, root, auth, log: (name) => git(join(root, `${name}.git`), 'log', '--format=%s|%ae', 'main'), show: (name, path) => git(join(root, `${name}.git`), 'show', `main:${path}`), close: () => (server.close(), rmSync(root, { recursive: true, force: true })) }
}
