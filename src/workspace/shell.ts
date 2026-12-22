import { errorText } from '../lib/util'
import { skillFilesFor } from '../skills/skills'
import type { Files } from '../store/projects'
import { decode, encode } from './files'
import type { Git } from './git'
import { runPython, runScript, type RunResult } from './runtimes'

/**
 * The terminal for phones, tablets and browsers, where an app may not start real programs.
 * Bash and its usual tools run in JavaScript over the project's files, with git, node and
 * python stand-ins that also work on the device.
 */
export interface ShellHost {
  files(): Files
  /** Save changed files (null deletes), and new empty folders. */
  apply(changes: Record<string, string | null>, folders: string[]): Promise<void>
  git(): Promise<Git>
  /** Git changed the project's files itself. */
  reload(): Promise<void>
  /** The person's environment variables. */
  env?(): Record<string, string>
}

const HOME = '/project'
const OLD = new Date(1000)
const state = new WeakMap<ShellHost, { cwd: string; dirs: Set<string> }>()

export const promptFor = (host: ShellHost) => (state.get(host)?.cwd ?? HOME).replace(HOME, '~')

export async function runShell(real: ShellHost, command: string, signal?: AbortSignal): Promise<{ output: string; code: number }> {
  const { Bash, InMemoryFs, defineCommand } = await import('just-bash/browser')
  const me = state.get(real) ?? { cwd: HOME, dirs: new Set<string>() }
  state.set(real, me)
  // Skills a command uses appear in the project while it runs, and are never saved there.
  const skills = await skillFilesFor(command)
  const host: ShellHost = !Object.keys(skills).length
    ? real
    : {
        ...real,
        files: () => ({ ...skills, ...real.files() }),
        apply: (changes, folders) => real.apply(Object.fromEntries(Object.entries(changes).filter(([p]) => !p.startsWith('.asaf-skills/'))), folders.filter((d) => !d.startsWith('.asaf-skills'))),
      }
  const fs = new InMemoryFs()
  await fs.mkdir(HOME, { recursive: true })

  const seed = async () => {
    for (const p of await fs.readdir(HOME)) await fs.rm(`${HOME}/${p}`, { recursive: true, force: true })
    for (const [p, c] of Object.entries(host.files())) {
      if (c.startsWith('data:')) fs.writeFileLazy(`${HOME}/${p}`, () => encode(c), { mtime: OLD })
      else fs.writeFileSync(`${HOME}/${p}`, c, undefined, { mtime: OLD })
    }
    for (const d of me.dirs) await fs.mkdir(`${HOME}/${d}`, { recursive: true })
  }
  /** Copy what commands changed back to the project. */
  const flush = async () => {
    const before = host.files()
    const changes: Record<string, string | null> = {}
    const now = new Set<string>()
    const dirs = new Set<string>()
    for (const full of fs.getAllPaths()) {
      if (!full.startsWith(HOME + '/')) continue
      const path = full.slice(HOME.length + 1)
      const s = await fs.stat(full)
      if (s.isDirectory) {
        dirs.add(path)
        continue
      }
      now.add(path)
      if (s.mtime.getTime() === OLD.getTime() && path in before) continue
      const text = await decode(path, await fs.readFileBuffer(full))
      const content = text ?? `data:application/octet-stream;base64,${btoa(Array.from(await fs.readFileBuffer(full), (b) => String.fromCharCode(b)).join(''))}`
      if (before[path] !== content) changes[path] = content
    }
    for (const p of Object.keys(before)) if (!now.has(p)) changes[p] = null
    const empty = [...dirs].filter((d) => ![...now].some((f) => f.startsWith(d + '/')))
    const fresh = empty.filter((d) => !me.dirs.has(d))
    me.dirs = new Set(empty)
    if (Object.keys(changes).length || fresh.length) await host.apply(changes, fresh)
  }
  await seed()
  if (!(await fs.exists(me.cwd))) me.cwd = HOME

  const reply = (stdout: string, stderr = '', exitCode = stderr ? 1 : 0) => ({ stdout, stderr, exitCode })
  const line = (s: string) => (s && !s.endsWith('\n') ? s + '\n' : s)
  const local = (cwd: string, p: string) => {
    const full = fs.resolvePath(cwd, p)
    if (!full.startsWith(HOME + '/')) throw new Error(`${p}: only files in the project can be run`)
    return full.slice(HOME.length + 1)
  }
  const program = (name: string, run: (args: string[], cwd: string, env: Record<string, string>) => Promise<RunResult>) =>
    defineCommand(name, async (args, ctx) => {
      try {
        await flush()
        const r = await run(args, ctx.cwd, Object.fromEntries(ctx.env))
        if (r.changes && Object.keys(r.changes).length) {
          await host.apply(r.changes, [])
          await seed()
        }
        return reply(line(r.output), '', r.code)
      } catch (e) {
        return reply('', `${name}: ${errorText(e)}\n`)
      }
    })

  const vars = host.env?.() ?? {}
  const python = (args: string[], cwd: string, env: Record<string, string>) => {
    if (args[0] === '--version' || args[0] === '-V') return Promise.resolve({ output: 'Python 3 (runs on this device)', code: 0 })
    if (args[0] === '-m' && args[1] === 'pip') return pip(args.slice(2))
    const at = cwd.slice(HOME.length + 1)
    if (args[0] === '-c') return runPython({ env, files: host.files(), cwd: at, code: args[1] ?? '', argv: ['-c', ...args.slice(2)] }, signal)
    if (args[0] === '-m') return runPython({ env, files: host.files(), cwd: at, module: args[1], argv: args.slice(1) }, signal)
    if (!args[0]) throw new Error('give it a file to run, for example: python main.py')
    const path = local(cwd, args[0])
    if (!(path in host.files())) throw new Error(`can't open file '${args[0]}'`)
    return runPython({ env, files: host.files(), cwd: at, file: path, argv: args }, signal)
  }
  const pip = (args: string[]) => {
    if (args[0] !== 'install') throw new Error('only "pip install <name>" is available here')
    const files = host.files()
    const from = args.indexOf('-r')
    const names = from >= 0 ? (files[args[from + 1]] ?? '').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean) : args.slice(1).filter((a) => !a.startsWith('-'))
    if (!names.length) throw new Error('name a package to install')
    return runPython({ files, cwd: '', install: names, argv: [] }, signal)
  }
  const node = async (args: string[], cwd: string, env: Record<string, string>): Promise<RunResult> => {
    if (args[0] === '--version' || args[0] === '-v') return { output: 'JavaScript in the browser engine (not Node.js)', code: 0 }
    if (args[0] === '-e' || args[0] === '-p') return runScript({ ...host.files(), '__asaf_eval.js': args[0] === '-p' ? `console.log(${args[1]})` : (args[1] ?? '') }, '__asaf_eval.js', args.slice(2), signal, env)
    if (!args[0]) throw new Error('give it a file to run, for example: node index.js')
    const path = local(cwd, args[0])
    if (!(path in host.files())) throw new Error(`cannot find ${args[0]}`)
    return runScript(host.files(), path, args.slice(1), signal, env)
  }
  const npm = async (args: string[], cwd: string, env: Record<string, string>): Promise<RunResult> => {
    const files = host.files()
    const pkg = JSON.parse(files['package.json'] ?? '{"name":"app","version":"1.0.0","dependencies":{}}')
    const [cmd, ...rest] = args
    const names = rest.filter((a) => !a.startsWith('-'))
    if (cmd === 'init') return { output: 'Saved package.json', code: 0, changes: { 'package.json': JSON.stringify(pkg, null, 2) + '\n' } }
    if (['install', 'i', 'add', 'ci'].includes(cmd)) {
      if (!names.length) return { output: 'Nothing to download. Packages load from the internet when the preview runs.', code: 0 }
      pkg.dependencies ??= {}
      for (const n of names) {
        const [, name, version] = /^(@?[^@]+)(?:@(.+))?$/.exec(n) ?? []
        if (name) pkg.dependencies[name] = version ?? 'latest'
      }
      return { output: `Added ${names.join(', ')} to package.json. The preview loads it from the internet.`, code: 0, changes: { 'package.json': JSON.stringify(pkg, null, 2) + '\n' } }
    }
    if (['uninstall', 'remove', 'rm'].includes(cmd)) {
      for (const n of names) delete pkg.dependencies?.[n]
      return { output: `Removed ${names.join(', ')}.`, code: 0, changes: { 'package.json': JSON.stringify(pkg, null, 2) + '\n' } }
    }
    const script = cmd === 'run' ? rest[0] : cmd === 'test' || cmd === 'start' ? cmd : ''
    const body = script && pkg.scripts?.[script]
    if (cmd === 'run' && !rest[0]) return { output: Object.entries(pkg.scripts ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n') || 'No scripts in package.json.', code: 0 }
    const direct = /^node\s+(\S+)(.*)$/.exec(body || '')
    if (direct) return node([direct[1], ...direct[2].split(/\s+/).filter(Boolean)], cwd, env)
    throw new Error(body ? `"${body}" needs the desktop app. Here, use the Preview tab to run web apps, or node <file> and python <file>.` : `there is no "${args.join(' ')}" here`)
  }

  const bash = new Bash({
    fs,
    cwd: me.cwd,
    env: { ...vars, HOME, USER: 'you', TERM: 'dumb' },
    customCommands: [
      defineCommand('git', async (args) => {
        try {
          await flush()
          const out = await gitCommand(host, args)
          await seed()
          return reply(line(out))
        } catch (e) {
          return reply('', `git: ${errorText(e)}\n`)
        }
      }),
      program('node', node),
      program('npm', npm),
      program('python', python),
      program('python3', python),
      program('pip', (a) => pip(a)),
      program('pip3', (a) => pip(a)),
    ],
  })
  const r = await bash.exec(command, { signal })
  me.cwd = r.env.PWD?.startsWith(HOME) ? r.env.PWD : HOME
  await flush()
  return { output: r.stdout + r.stderr, code: r.exitCode }
}

async function gitCommand(host: ShellHost, args: string[]): Promise<string> {
  const git = await host.git()
  const [cmd = 'help', ...rest] = args
  const flag = (...names: string[]) => rest.some((a) => names.includes(a))
  const plain = rest.filter((a) => !a.startsWith('-'))
  const need = async () => {
    const i = await git.info()
    if (!i.repo) throw new Error('this project is not a repository yet. Run: git init')
    return i
  }
  switch (cmd) {
    case 'init':
      await git.init()
      return 'Started a repository on branch main.'
    case 'status': {
      const i = await need()
      return [`On branch ${i.branch}`, ...(i.changes.length ? i.changes.map((c) => `  ${c.kind}: ${c.path}`) : ['Nothing to commit.'])].join('\n')
    }
    case 'add':
      await need()
      return ''
    case 'commit': {
      await need()
      const m = rest.findIndex((a) => /^-[a-z]*m$/.test(a) || a === '--message')
      if (m < 0 || !rest[m + 1]) throw new Error('add a message: git commit -m "What changed"')
      return (await git.commit(rest[m + 1])) ? 'Committed every change.' : 'Nothing to commit.'
    }
    case 'push':
      await need()
      await git.push()
      return 'Pushed.'
    case 'pull':
      await need()
      await git.pull()
      await host.reload()
      return 'Up to date.'
    case 'branch': {
      const i = await need()
      if (plain[0]) {
        await git.checkout(plain[0], true)
        return `Made and switched to ${plain[0]}.`
      }
      return i.branches.map((b) => `${b === i.branch ? '*' : ' '} ${b}`).join('\n')
    }
    case 'switch':
    case 'checkout':
      await need()
      if (!plain[0]) throw new Error('name a branch')
      await git.checkout(plain[0], flag('-b', '-c'))
      await host.reload()
      return `On branch ${plain[0]}.`
    case 'log':
      return (await git.log()).map((c) => `${c.id} ${c.message} (${c.author})`).join('\n') || 'No commits yet.'
    case 'remote': {
      if (plain[0] === 'add' || plain[0] === 'set-url') {
        if (!plain[2]) throw new Error('usage: git remote add origin <address>')
        await git.setRemote(plain[2])
        return ''
      }
      const i = await need()
      return i.remote ? `origin ${i.remote}` : ''
    }
    case 'diff': {
      const i = await need()
      const { createTwoFilesPatch } = await import('diff')
      const parts = await Promise.all(
        i.changes.filter((c) => !plain.length || plain.includes(c.path)).map(async (c) => {
          const now = host.files()[c.path] ?? ''
          if (now.startsWith('data:')) return `Binary file ${c.path} changed`
          const old = await git.committed(c.path)
          return createTwoFilesPatch(`a/${c.path}`, `b/${c.path}`, old ? new TextDecoder().decode(old) : '', now)
        }),
      )
      return parts.join('\n')
    }
    default:
      throw new Error(`"${cmd}" is not available here. You can use init, status, commit, push, pull, branch, checkout, log, diff and remote.`)
  }
}

