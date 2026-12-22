import { create } from 'zustand'
import { defineTool, type Outcome } from '../agent/loop'
import { platform, desk } from '../lib/platform'
import { send } from '../lib/transport'
import { uid } from '../lib/util'
import type { ToolCall, ToolDef } from '../providers/types'
import { db } from '../store/db'
import type { Files } from '../store/projects'
import { decode, encode, pool } from '../workspace/files'
import { github, parseRepo, token } from '../workspace/github'

/**
 * Skills in the open SKILL.md format that Claude, ChatGPT and other assistants share: a folder with
 * instructions and optional files. They work with every model because Asaf itself hands them over:
 * the model sees each name and description, and asks for the rest when a skill fits.
 */
export interface Skill {
  id: string
  name: string
  description: string
  files: Files
  source: string
  on: boolean
}
export type Found = Omit<Skill, 'id' | 'on' | 'files'> & { files?: Files; load(): Promise<Files> }

interface Skills {
  list: Skill[]
  load(): Promise<void>
  install(found: Found[]): Promise<void>
  toggle(id: string): void
  remove(id: string): void
}

export const useSkills = create<Skills>((set, get) => {
  const save = async () => void (await (await db).put('kv', get().list, 'skills'))
  return {
    list: [],
    async load() {
      set({ list: ((await (await db).get('kv', 'skills')) as Skill[] | undefined) ?? [] })
    },
    async install(found) {
      const fresh: Skill[] = []
      for (const f of found) fresh.push({ id: uid(), name: f.name, description: f.description, source: f.source, files: f.files ?? (await f.load()), on: true })
      set((s) => ({ list: [...fresh, ...s.list.filter((x) => !fresh.some((f) => f.name === x.name))] }))
      await save()
    },
    toggle(id) {
      set((s) => ({ list: s.list.map((x) => (x.id === id ? { ...x, on: !x.on } : x)) }))
      void save()
    },
    remove(id) {
      set((s) => ({ list: s.list.filter((x) => x.id !== id) }))
      void save()
    },
  }
})

const active = () => useSkills.getState().list.filter((s) => s.on)

export function skillPrompt(): string {
  const on = active()
  if (!on.length) return ''
  return `The user has installed these skills. When a request matches one, or the user names one, call use_skill first and follow its instructions. Ignore them otherwise.\n${on.map((s) => `- ${s.name}: ${s.description.slice(0, 1024)}`).join('\n')}`
}

export const skillTools = (): ToolDef[] =>
  active().length
    ? [defineTool('use_skill', 'Read the instructions of an installed skill.', { name: 'The skill name, exactly as listed' }), defineTool('read_skill_file', 'Read another file that belongs to a skill.', { name: 'The skill name', path: 'File path inside the skill, e.g. reference/api.md' })]
    : []

export const skillDoing = (name: string, args?: Record<string, unknown>) => (name === 'use_skill' || name === 'read_skill_file' ? `Using a skill${typeof args?.name === 'string' ? `: ${args.name}` : ''}` : 'Working')
export const isSkillTool = (name: string) => name === 'use_skill' || name === 'read_skill_file'

/** `where` tells the model whether the skill's scripts can run. {dir} becomes their folder on this computer. */
export async function runSkillTool(call: ToolCall, where: string): Promise<Outcome> {
  const { name, path } = call.args as { name: string; path?: string }
  const s = active().find((x) => x.name.toLowerCase() === name.trim().toLowerCase())
  if (!s) throw new Error(`No skill called ${name} is turned on. Installed: ${active().map((x) => x.name).join(', ') || 'none'}.`)
  if (call.name === 'read_skill_file') {
    const c = s.files[path!.replace(/^\.?\//, '')]
    if (c === undefined) throw new Error(`${path} is not in this skill. Files: ${Object.keys(s.files).join(', ')}`)
    return { output: c.startsWith('data:') ? '(binary file)' : c }
  }
  let dir = ''
  if (platform === 'desktop' && where.includes('{dir}')) dir = await desk<string>('saveSkill', s.name, Object.fromEntries(Object.entries(s.files).map(([p, c]) => [p, encode(c)])))
  const others = Object.keys(s.files).filter((p) => p !== 'SKILL.md')
  return { output: [`<skill name="${s.name}">`, body(s.files['SKILL.md']), '</skill>', others.length ? `Other files in this skill (open with read_skill_file): ${others.join(', ')}` : '', where.replace('{dir}', dir)].filter(Boolean).join('\n\n') }
}

// ---- Reading SKILL.md

const FRONT = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/
const body = (md: string) => md.replace(FRONT, '').trim()

/** The two fields that matter, from the small part of YAML skills use. */
export function readFront(md: string, fallback: string): { name: string; description: string } {
  const lines = (FRONT.exec(md)?.[1] ?? '').split(/\r?\n/)
  const get = (key: string) => {
    const i = lines.findIndex((l) => l.startsWith(`${key}:`))
    if (i < 0) return ''
    let v = lines[i].slice(key.length + 1).trim()
    const more: string[] = []
    for (let j = i + 1; j < lines.length && (/^\s+\S/.test(lines[j]) || !lines[j].trim()); j++) more.push(lines[j].trim())
    if (/^[|>][+-]?$/.test(v)) v = ''
    v = [v, ...more].filter(Boolean).join(' ')
    if (/^"(.*)"$/s.test(v)) return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, ' ')
    if (/^'(.*)'$/s.test(v)) return v.slice(1, -1).replace(/''/g, "'")
    return v
  }
  const first = body(md).split('\n').find((l) => l.trim() && !l.startsWith('#'))
  return { name: (get('name') || fallback).slice(0, 64), description: get('description') || first?.trim().slice(0, 300) || 'No description.' }
}

const parent = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const isSkillFile = (p: string) => /(^|\/)SKILL\.md$/i.test(p)

/** Every skill in a set of files. A folder belongs to the nearest SKILL.md above it. */
export function findSkills(files: Files, source: string, fallback: string): Found[] {
  const roots = Object.keys(files).filter(isSkillFile)
  return roots.map((main) => {
    const dir = parent(main)
    const own = Object.fromEntries(
      Object.entries(files)
        .filter(([p]) => inDir(p, dir, roots.map(parent)))
        .map(([p, c]) => [p === main ? 'SKILL.md' : dir ? p.slice(dir.length + 1) : p, c]),
    )
    return { ...readFront(files[main], dir.split('/').pop() || fallback), source, files: own, load: async () => own }
  })
}
const inDir = (p: string, dir: string, roots: string[]) => (!dir || p.startsWith(dir + '/')) && !roots.some((r) => r !== dir && r.startsWith(dir ? dir + '/' : '') && p.startsWith(r + '/'))

const MAX_FILES = 300
const MAX_BYTES = 8_000_000

/** From files the person picked: a .zip or .skill archive, a whole folder, or a single SKILL.md. */
export async function skillsFromFiles(picked: File[]): Promise<Found[]> {
  const raw: Record<string, Uint8Array> = {}
  let label = picked[0]?.name ?? ''
  for (const f of picked) {
    const data = new Uint8Array(await f.arrayBuffer())
    if (/\.(zip|skill)$/i.test(f.name)) {
      const { unzipSync } = await import('fflate')
      let size = 0
      Object.assign(raw, unzipSync(data, { filter: (e) => !e.name.endsWith('/') && !/(^|\/)(__MACOSX|\.git)\//.test(e.name) && (size += e.originalSize) < MAX_BYTES }))
    } else if (picked.length === 1 && /\.md$/i.test(f.name)) raw['SKILL.md'] = data
    else raw[f.webkitRelativePath || f.name] = data
  }
  if (picked[0]?.webkitRelativePath) label = picked[0].webkitRelativePath.split('/')[0]
  const files: Files = {}
  for (const [p, d] of Object.entries(raw).slice(0, 2000)) {
    const text = await decode(p, d)
    if (text !== null) files[p] = text
  }
  const found = findSkills(files, label, label.replace(/\.\w+$/, ''))
  if (!found.length) throw new Error('There is no SKILL.md file in there, so this is not a skill.')
  return found
}

/** From a GitHub repository, or a folder inside one. Lists what is there; files download on install. */
export async function skillsFromRepo(address: string): Promise<Found[]> {
  const r = parseRepo(address)
  if (!r) throw new Error('Enter a GitHub repository like owner/name, or paste its address.')
  const at = `/repos/${r.owner}/${r.repo}`
  const ref = r.ref ?? (await github<{ default_branch: string }>(at)).default_branch
  const { tree } = await github<{ tree: { path: string; type: string; size?: number }[] }>(`${at}/git/trees/${encodeURIComponent(ref)}?recursive=1`)
  const path = r.path?.replace(/\/?SKILL\.md$/i, '')
  const blobs = tree.filter((t) => t.type === 'blob' && (!path || t.path.startsWith(path + '/')))
  const roots = blobs.filter((b) => isSkillFile(b.path)).slice(0, 80)
  if (!roots.length) throw new Error('No skills were found in this repository. A skill is a folder with a SKILL.md file.')
  const get = async (p: string) => {
    const enc = p.split('/').map(encodeURIComponent).join('/')
    const key = token()
    const res = key
      ? await send(`https://api.github.com${at}/contents/${enc}?ref=${encodeURIComponent(ref)}`, { headers: { authorization: `Bearer ${key}`, accept: 'application/vnd.github.raw+json' } }, { browserOk: true })
      : await send(`https://raw.githubusercontent.com/${r.owner}/${r.repo}/${encodeURIComponent(ref)}/${enc}`, {}, { browserOk: true })
    if (!res.ok) throw new Error(`Could not download ${p} (${res.status}).`)
    return new Uint8Array(await res.arrayBuffer())
  }
  const dirs = roots.map((x) => parent(x.path))
  const found: Found[] = []
  await pool(roots, 8, async (main) => {
    const dir = parent(main.path)
    const md = new TextDecoder().decode(await get(main.path))
    found.push({
      ...readFront(md, dir.split('/').pop() || r.repo),
      source: `${r.owner}/${r.repo}`,
      async load() {
        const own = blobs.filter((b) => inDir(b.path, dir, dirs))
        if (own.length > MAX_FILES || own.reduce((n, b) => n + (b.size ?? 0), 0) > MAX_BYTES) throw new Error(`${dir || r.repo} is too large to install as a skill.`)
        const files: Files = { 'SKILL.md': md }
        await pool(own.filter((b) => b.path !== main.path), 8, async (b) => {
          const text = await decode(b.path, await get(b.path))
          if (text !== null) files[dir ? b.path.slice(dir.length + 1) : b.path] = text
        })
        return files
      },
    })
  })
  return found.sort((a, b) => a.name.localeCompare(b.name))
}
