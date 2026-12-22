// Folders, terminal and commands for the coding workspace. The page never sends absolute paths:
// it names a folder the person picked, plus a path inside it, and both are checked here.
const { app, BrowserWindow, dialog, Notification, powerSaveBlocker, shell } = require('electron')
const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const { readFileSync, writeFileSync, renameSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const http = require('node:http')

const WIN = process.platform === 'win32'
const registry = () => path.join(app.getPath('userData'), 'folders.json')
let folders
const known = () => {
  if (folders) return folders
  try {
    folders = JSON.parse(readFileSync(registry(), 'utf8'))
  } catch {
    folders = {}
  }
  return folders
}
function register(dir) {
  const all = known()
  const id = Object.keys(all).find((k) => all[k] === dir) ?? crypto.randomUUID()
  all[id] = dir
  writeFileSync(registry() + '.tmp', JSON.stringify(all), { mode: 0o600 })
  renameSync(registry() + '.tmp', registry())
  return { id, name: path.basename(dir), path: dir }
}
const root = (id) => {
  const dir = Object.hasOwn(known(), id) && known()[id]
  if (!dir) throw new Error('Choose this folder again.')
  return dir
}

const inside = (base, p) => p === base || p.startsWith(base.endsWith(path.sep) ? base : base + path.sep)

/** The real location of `rel`, refusing anything that leaves the folder, including through links. */
async function locate(id, rel) {
  const base = await fs.realpath(root(id)).catch(() => {
    throw new Error('This folder was moved, deleted or disconnected.')
  })
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error('Bad path.')
  const full = path.resolve(base, rel)
  if (!inside(base, full)) throw new Error('Paths cannot leave the project folder.')
  let probe = full
  for (;;) {
    try {
      if (!inside(base, await fs.realpath(probe))) throw new Error('This path is a link that leaves the project folder.')
      return full
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      // A dangling link would let a write land wherever it points.
      if (await fs.lstat(probe).then(() => true, () => false)) throw new Error('This path is a broken link.')
      probe = path.dirname(probe)
    }
  }
}

const tooBroad = (dir) => dir === path.parse(dir).root || dir === os.homedir()

/** Apps started from an icon miss the PATH set in shell profiles, so ask the login shell once. */
let envReady
const shellEnv = () =>
  (envReady ??= new Promise((done) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    if (WIN) return done(env)
    const mark = '__ASAF_ENV__'
    execFile(env.SHELL || '/bin/sh', ['-ilc', `printf %s ${mark}; env -0; printf %s ${mark}`], { timeout: 6000, maxBuffer: 4e6, env, stdio: 'pipe' }, (_e, out) => {
      for (const line of String(out ?? '').split(mark)[1]?.split('\0') ?? []) {
        const i = line.indexOf('=')
        if (i > 0) env[line.slice(0, i)] = line.slice(i + 1)
      }
      done(env)
    }).stdin?.end()
  }))

/** The person's own variables for a project. */
const own = (vars) => Object.fromEntries(Object.entries(vars ?? {}).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string' && !v.includes('\0')))

const running = new Map()
function killTree(child) {
  if (child.exitCode !== null || child.signalCode) return
  if (WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
  else {
    try {
      process.kill(-child.pid, 'SIGTERM')
      setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {}
      }, 2000).unref()
    } catch {}
  }
}

const LIMIT = 200_000
async function start(cwd, file, args, env, { timeout, background, key, shell, windowsVerbatimArguments }) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, shell, windowsVerbatimArguments, detached: !WIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    running.set(key, child)
    let head = ''
    let tail = ''
    const decoder = new TextDecoder()
    const take = (d) => {
      const s = decoder.decode(d, { stream: true })
      if (head.length < LIMIT / 2) head += s
      else tail = (tail + s).slice(-LIMIT / 2)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const output = () => head + (tail.length >= LIMIT / 2 ? '\n… (output cut) …\n' : '') + tail
    let settled = false
    const finish = (r) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ output: output(), ...r })
    }
    const timer = setTimeout(() => {
      if (background) return finish({ code: null, running: true })
      killTree(child)
      finish({ code: null, timedOut: true })
    }, timeout)
    child.on('error', (e) => {
      running.delete(key)
      clearTimeout(timer)
      settled = true
      reject(e)
    })
    child.on('exit', (code, signal) => {
      running.delete(key)
      // Give buffered output a moment; a grandchild may hold the pipe open for ever.
      setTimeout(() => finish({ code: code ?? (signal ? 1 : 0) }), 60)
    })
  })
}

const terminals = new Map()
const extensions = new Map()
let signIn
let blocker
/** Ask once, outside the page, before the app may do something new on this computer. */
async function agree(key, message, detail) {
  const file = path.join(app.getPath('userData'), 'allowed.json')
  let yes = []
  try {
    yes = JSON.parse(readFileSync(file, 'utf8'))
  } catch {}
  if (yes.includes(key)) return
  const win = BrowserWindow.getAllWindows()[0]
  const r = await dialog.showMessageBox(win, { type: 'question', message, detail, buttons: ['Allow', 'Don’t allow'], defaultId: 1, cancelId: 1, noLink: true })
  if (r.response !== 0) throw new Error('This was not allowed on this computer.')
  writeFileSync(file, JSON.stringify([...yes, key]), { mode: 0o600 })
}

module.exports = (send) => ({
  async pick(title) {
    const r = await dialog.showOpenDialog({ title, properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    const dir = await fs.realpath(r.filePaths[0])
    if (tooBroad(dir)) throw new Error('Choose a folder inside this one. A whole drive or home folder is too broad for a project.')
    return register(dir)
  },
  /** The person's own folder, for tasks that are not about one project. */
  async home() {
    await agree('home', 'Let Asaf do tasks in your home folder?', `Asaf can then list and open files in ${os.homedir()}. It still asks before it runs a command, or changes or deletes a file. To limit a task to one folder, choose “Don’t allow” and pick a folder for it.`)
    return { ...register(await fs.realpath(os.homedir())), name: 'Home' }
  },
  async open(url) {
    if (typeof url !== 'string' || !/^(https?|mailto|tel|sms):/i.test(url)) throw new Error('This kind of link cannot be opened on a computer.')
    await shell.openExternal(url)
  },
  /** Work is going on: stay awake, even when minimised. */
  async working(on) {
    if (on) blocker ??= powerSaveBlocker.start('prevent-app-suspension')
    else if (blocker !== undefined) {
      powerSaveBlocker.stop(blocker)
      blocker = undefined
    }
  },
  async notify(title, body) {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win || win.isFocused() || !Notification.isSupported()) return
    const n = new Notification({ title: String(title).slice(0, 100), body: String(body).slice(0, 300) })
    n.on('click', () => {
      if (win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    n.show()
  },
  /** Wait for the browser to come back after signing in to an extension. */
  async signInStart() {
    signIn?.stop()
    let done
    const answer = new Promise((ok) => (done = ok))
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1')
      if (u.pathname !== '/callback') return res.writeHead(404).end()
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'no-referrer' }).end('<!doctype html><title>Asaf</title><body style="font:20px system-ui;text-align:center;padding:20vh 24px">You can close this page and go back to Asaf.')
      done(u.search)
    })
    await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok))
    signIn = { answer, stop: () => (server.close(), done('')) }
    return server.address().port
  },
  async signInWait() {
    return signIn ? signIn.answer : ''
  },
  async signInStop() {
    signIn?.stop()
    signIn = undefined
  },
  /** Start an extension: a program that talks in lines of JSON. */
  async extStart(command, env) {
    if (typeof command !== 'string' || !command.trim() || /[\r\n\0]/.test(command)) throw new Error('This command cannot be used.')
    await agree(`ext:${command}`, 'Let this MCP server run on this computer?', `${command}\n\nIt is a program, and can do anything you can do on this computer. Allow it only if you trust who made it.`)
    const key = crypto.randomUUID()
    const child = spawn(command, { shell: true, cwd: os.homedir(), env: { ...(await shellEnv()), ...env }, detached: !WIN, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    extensions.set(key, child)
    let rest = ''
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (rest + d).split('\n')
      rest = lines.pop()
      for (const l of lines) if (l.trim()) send({ type: 'line', key, data: l })
    })
    child.stderr.setEncoding('utf8').on('data', (data) => send({ type: 'noise', key, data }))
    child.stdin.on('error', () => {})
    child.on('error', (e) => send({ type: 'noise', key, data: e.message }))
    child.on('close', () => (extensions.delete(key), send({ type: 'exit', key })))
    return key
  },
  async extSend(key, line) {
    const c = extensions.get(key)
    if (!c) throw new Error('The extension has stopped.')
    c.stdin.write(line.replace(/\n/g, ' ') + '\n')
  },
  async extStop(key) {
    const c = extensions.get(key)
    if (c) killTree(c)
  },
  /** Make a new, empty folder inside one the person picked. */
  async child(id, name) {
    if (!/^[^\\/:*?"<>|\0]{1,100}$/.test(name) || /^\.+$/.test(name)) throw new Error('This name cannot be used for a folder.')
    const dir = await locate(id, name)
    if ((await fs.readdir(dir).catch(() => [])).length) throw new Error(`There is already a folder called ${name} here with files in it.`)
    await fs.mkdir(dir, { recursive: true })
    return register(dir)
  },
  async info(id) {
    const env = await shellEnv()
    return { path: root(id), platform: process.platform, shell: WIN ? 'cmd.exe' : path.basename(env.SHELL || 'sh') }
  },
  async list(id, rel) {
    const dir = await locate(id, rel)
    const out = await Promise.all(
      (await fs.readdir(dir, { withFileTypes: true })).map(async (d) => {
        if (d.isDirectory()) return { name: d.name, dir: true, size: 0, mtime: 0 }
        if (!d.isFile()) return null
        const s = await fs.stat(path.join(dir, d.name)).catch(() => null)
        return s && { name: d.name, dir: false, size: s.size, mtime: s.mtimeMs }
      }),
    )
    return out.filter(Boolean)
  },
  async stat(id, rel) {
    const s = await fs.stat(await locate(id, rel)).catch((e) => {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null
      throw e
    })
    return s && { dir: s.isDirectory(), size: s.size, mtime: s.mtimeMs }
  },
  read: async (id, rel) => fs.readFile(await locate(id, rel)),
  async write(id, rel, data) {
    const file = await locate(id, rel)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, data)
  },
  async mkdir(id, rel) {
    await fs.mkdir(await locate(id, rel), { recursive: true })
  },
  async remove(id, rel) {
    const file = await locate(id, rel)
    if (file === (await fs.realpath(root(id)))) throw new Error('The project folder itself cannot be deleted.')
    await fs.rm(file, { recursive: true, force: true })
  },
  async exec(id, command, { timeout = 120_000, background = false, key, vars }) {
    const cwd = await locate(id, '.')
    const env = { ...(await shellEnv()), ...own(vars), CI: '1', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', PAGER: 'cat', GIT_PAGER: 'cat' }
    return WIN
      ? start(cwd, 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], env, { timeout, background, key, windowsVerbatimArguments: true })
      : start(cwd, '/bin/bash', ['-c', command], env, { timeout, background, key }).catch((e) => (e.code === 'ENOENT' ? start(cwd, '/bin/sh', ['-c', command], env, { timeout, background, key }) : Promise.reject(e)))
  },
  async kill(key) {
    const c = running.get(key)
    if (c) killTree(c)
  },
  /** The system's own git, so existing settings, line endings and sign-ins keep working. */
  async git(id, args, token) {
    const env = { ...(await shellEnv()), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
    if (token) Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` })
    // A downloaded project could otherwise name a program for git to run here.
    return start(await locate(id, '.'), 'git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', ...args], env, { timeout: 600_000, key: crypto.randomUUID() })
  },
  async hasGit() {
    const env = await shellEnv()
    return new Promise((ok) => execFile('git', ['--version'], { env, timeout: 5000 }, (e) => ok(!e)))
  },
  async terminal(id, cols, rows, vars) {
    const pty = require('node-pty')
    const cwd = await locate(id, '.')
    const env = { ...(await shellEnv()), ...own(vars), TERM_PROGRAM: 'Asaf' }
    const file = WIN ? 'powershell.exe' : env.SHELL || '/bin/sh'
    const t = pty.spawn(file, WIN ? ['-NoLogo', '-ExecutionPolicy', 'RemoteSigned'] : ['-l'], { name: 'xterm-256color', cols, rows, cwd, env })
    const key = crypto.randomUUID()
    terminals.set(key, t)
    t.onData((data) => send({ type: 'data', key, data }))
    t.onExit(() => (terminals.delete(key), send({ type: 'exit', key })))
    return key
  },
  async type(key, data) {
    terminals.get(key)?.write(data)
  },
  async resize(key, cols, rows) {
    if (cols > 1 && rows > 1) terminals.get(key)?.resize(cols, rows)
  },
  async endTerminal(key) {
    terminals.get(key)?.kill()
  },
  /** Put an installed skill on disk so its scripts can run. */
  async saveSkill(name, files) {
    const dir = path.join(app.getPath('userData'), 'skills', name.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_'))
    await fs.rm(dir, { recursive: true, force: true })
    for (const [rel, data] of Object.entries(files)) {
      const file = path.resolve(dir, rel)
      if (!inside(dir, file)) continue
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, data)
    }
    return dir
  },
})
module.exports.busy = () => blocker !== undefined
module.exports.stopAll = () => {
  running.forEach(killTree)
  extensions.forEach(killTree)
  terminals.forEach((t) => {
    try {
      t.kill()
    } catch {}
  })
}
