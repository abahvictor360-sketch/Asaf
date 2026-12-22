const { app, BrowserWindow, dialog, Menu, ipcMain, net, protocol, safeStorage, session, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const workspace = require('./workspace.cjs')

const DIST = path.join(__dirname, '..', 'dist')
const ORIGIN = 'asaf://app'

protocol.registerSchemesAsPrivileged([{ scheme: 'asaf', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])
if (!app.requestSingleInstanceLock()) app.quit()

// Lets offline models use several processor cores.
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer')

const isLocal = (host) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host)

async function handle(request) {
  const url = new URL(request.url)
  if (url.pathname === '/__relay') {
    // Generated apps run in a sandbox with no origin and cannot send this header across origins.
    if (request.headers.get('x-asaf-relay') !== '1') return new Response('Forbidden', { status: 403 })
    let target
    try {
      target = new URL(url.searchParams.get('url'))
    } catch {
      return new Response('Bad address', { status: 400 })
    }
    if (target.protocol !== 'https:' && !(target.protocol === 'http:' && isLocal(target.hostname))) return new Response('Only secure addresses are allowed', { status: 400 })
    const { relay } = await import('../shared/relay-hosts.js')
    return relay(request, target.href, (u, init) => net.fetch(u, { ...init, credentials: 'omit', bypassCustomProtocolHandlers: true }))
  }
  const file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)))
  if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file)) return new Response('Not found', { status: 404 })
  return net.fetch(pathToFileURL(file).href)
}

const secretsFile = () => path.join(app.getPath('userData'), 'keys.bin')
// On Linux without a keyring, Electron falls back to a fixed password, which protects nothing.
const canEncrypt = () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')

const fromApp = (e) => e.senderFrame === e.sender.mainFrame && e.senderFrame.url.startsWith(ORIGIN + '/')

ipcMain.handle('secrets:load', (e) => {
  if (!fromApp(e)) throw new Error('Not allowed')
  const encrypted = canEncrypt()
  if (!fs.existsSync(secretsFile())) return { data: null, encrypted }
  const { sealed, data } = JSON.parse(fs.readFileSync(secretsFile(), 'utf8'))
  return { data: sealed ? safeStorage.decryptString(Buffer.from(data, 'base64')) : data, encrypted: sealed }
})
ipcMain.handle('secrets:save', (e, json) => {
  if (!fromApp(e) || typeof json !== 'string') throw new Error('Not allowed')
  const sealed = canEncrypt()
  const body = JSON.stringify({ sealed, data: sealed ? safeStorage.encryptString(json).toString('base64') : json })
  const tmp = secretsFile() + '.tmp'
  fs.writeFileSync(tmp, body, { mode: 0o600 })
  fs.renameSync(tmp, secretsFile())
  return { encrypted: sealed }
})

const BROWSER = 'persist:browser'
let win
const ws = workspace((e) => win && !win.isDestroyed() && win.webContents.send('ws:event', e))
ipcMain.handle('ws', async (e, method, ...args) => {
  if (!fromApp(e) || !Object.hasOwn(ws, method)) throw new Error('Not allowed')
  // Electron buries messages of thrown errors, so send them back as data.
  try {
    return { ok: await ws[method](...args) }
  } catch (err) {
    return { error: String(err?.message ?? err) }
  }
})
app.on('will-quit', workspace.stopAll)

function open() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 380,
    minHeight: 560,
    backgroundColor: '#171615',
    icon: path.join(DIST, 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true, spellcheck: true, backgroundThrottling: false },
  })
  const external = (url) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    external(url)
    return { action: 'deny' }
  })
  // The built-in browser shows any site, so its pages get no access to the app or the computer.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    if (!/^https?:/.test(params.src) || params.partition !== BROWSER) return e.preventDefault()
    delete prefs.preload
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true })
  })
  win.webContents.on('did-attach-webview', (_e, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void guest.loadURL(url).catch(() => {})
      return { action: 'deny' }
    })
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN + '/')) {
      e.preventDefault()
      external(url)
    }
  })
  win.webContents.session.setPermissionRequestHandler((wc, permission, done, details) => done(['clipboard-sanitized-write', 'fullscreen'].includes(permission) || (permission === 'media' && details.requestingUrl?.startsWith(ORIGIN))))
  win.on('close', (e) => {
    if (!workspace.busy()) return
    const choice = dialog.showMessageBoxSync(win, { type: 'question', message: 'Asaf is still working', detail: 'Minimise it and it carries on. You will get a notification when it is done.', buttons: ['Keep working', 'Quit anyway'], defaultId: 0, cancelId: 0, noLink: true })
    if (choice === 0) {
      e.preventDefault()
      win.minimize()
    }
  })
  win.loadURL(ORIGIN + '/')
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
app.whenReady().then(() => {
  protocol.handle('asaf', handle)
  // Sites on this computer may use the camera and microphone while they are being built. Others may not.
  const mayUse = (permission, url) => ['clipboard-sanitized-write', 'fullscreen'].includes(permission) || (permission === 'media' && /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url ?? ''))
  const sites = session.fromPartition(BROWSER)
  sites.setPermissionRequestHandler((_wc, permission, done, details) => done(mayUse(permission, details.requestingUrl)))
  sites.setPermissionCheckHandler((_wc, permission, origin) => mayUse(permission, origin))
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  open()
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && open())
})
