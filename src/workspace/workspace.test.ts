import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { findSkills, readFront } from '../skills/skills'
import type { Files } from '../store/projects'
import { checkPlan, frameSize, planLength, type SourceInfo } from '../video/plan'
import { quietParts } from '../video/engine'
import { phrases } from '../video/speech'
import { decode, encode, scan } from './files'
import { mapFolder } from './folder'
import { portableGit } from './git'
import { cloneUrl, parseRepo } from './github'
import { runShell, type ShellHost } from './shell'

vi.mock('../store/db', () => ({ db: Promise.resolve({}) }))
vi.stubGlobal('FileReader', class {
  result = ''
  onload = () => {}
  readAsDataURL = async (b: Blob) => ((this.result = `data:${b.type};base64,${Buffer.from(await b.arrayBuffer()).toString('base64')}`), this.onload())
})

function memory(init: Record<string, string | Uint8Array> = {}) {
  const m = new Map<string, { data: Uint8Array; mtime: number }>()
  let t = 1000
  const put = (p: string, d: string | Uint8Array) => m.set(p, { data: typeof d === 'string' ? new TextEncoder().encode(d) : new Uint8Array(d), mtime: (t += 1000) })
  for (const [p, d] of Object.entries(init)) put(p, d)
  return { m, put, folder: mapFolder({ keys: () => m.keys(), get: (p) => m.get(p), set: async (p, d) => void put(p, d), delete: async (p) => void m.delete(p) }) }
}

describe('reading a project folder', () => {
  it('skips junk, ignored, binary and huge files, and reuses unchanged ones', async () => {
    const { folder, put } = memory({ '.gitignore': 'out/\n*.log', 'a.js': 'let a', 'node_modules/x/i.js': 'x', 'out/b.js': 'b', 'n.log': 'l', 'pic.png': new Uint8Array([1, 2]), 'odd.xyz': new Uint8Array([0, 1]), 'big.txt': 'x'.repeat(1_100_000), '.git/HEAD': 'ref' })
    const one = await scan(folder)
    expect(Object.keys(one.files).sort()).toEqual(['.gitignore', 'a.js', 'n.log', 'pic.png'])
    expect(Object.keys(one.skipped).sort()).toEqual(['big.txt', 'odd.xyz'])
    const read = vi.spyOn(folder, 'read')
    put('a.js', 'let b')
    const two = await scan(folder, one)
    expect(two.files['a.js']).toBe('let b')
    expect(read.mock.calls.map((c) => c[0])).not.toContain('pic.png')
  })
  it('keeps every byte on the way through', async () => {
    const png = Uint8Array.from({ length: 256 }, (_, i) => i)
    expect(encode((await decode('a.png', png))!)).toEqual(png)
    const bom = new TextEncoder().encode('\uFEFFhi\r\n')
    expect(encode((await decode('a.txt', bom))!)).toEqual(bom)
    expect(await decode('a.txt', new TextEncoder().encode('data:text/plain;base64,aGk='))).toBe(null)
  })
})

describe('git without git', () => {
  it('commits what real git can read, and reads what real git made', async () => {
    const { folder, m } = memory({ 'a.txt': 'one\n', 'dir/b.txt': 'two\n' })
    const g = await portableGit(folder)
    expect((await g.info()).repo).toBe(false)
    await g.init()
    expect((await g.info()).changes).toHaveLength(2)
    expect(await g.commit('First')).toBe(true)
    expect(await g.commit('Again')).toBe(false)
    await folder.write('a.txt', new TextEncoder().encode('changed!\n'))
    await folder.remove('dir/b.txt')
    expect((await g.info()).changes).toEqual([{ path: 'a.txt', kind: 'changed' }, { path: 'dir/b.txt', kind: 'deleted' }])
    expect(new TextDecoder().decode((await g.committed('a.txt'))!)).toBe('one\n')
    await g.commit('Second')
    await g.checkout('feature', true)
    expect((await g.info()).branch).toBe('feature')

    const dir = mkdtempSync(join(tmpdir(), 'asaf-git-'))
    for (const [p, f] of m) (mkdirSync(join(dir, p, '..'), { recursive: true }), writeFileSync(join(dir, p), f.data))
    const real = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim()
    expect(real('log', '--format=%s', 'main')).toBe('Second\nFirst')
    expect(real('status', '--porcelain')).toBe('')
    real('fsck', '--strict')
  })
})

function shellHost(files: Files): ShellHost & { now: Files } {
  const { folder } = memory()
  const h = {
    now: files,
    files: () => h.now,
    async apply(c: Record<string, string | null>) {
      h.now = Object.fromEntries(Object.entries({ ...h.now, ...c }).filter((e): e is [string, string] => e[1] !== null))
    },
    git: () => portableGit(folder),
    reload: async () => {},
  }
  return h
}
describe('the on-device terminal', () => {
  it('changes the project’s files and remembers the folder', async () => {
    const h = shellHost({ 'src/a.txt': 'hello\nworld\n', 'pic.png': 'data:image/png;base64,AQID' })
    expect(await runShell(h, 'grep -n world src/*.txt | tr a-z A-Z')).toEqual({ output: 'SRC/A.TXT:2:WORLD\n'.replace('SRC/A.TXT:', ''), code: 0 })
    await runShell(h, 'mkdir -p notes/deep && cd src && sed -i s/hello/bye/ a.txt && mv a.txt b.txt')
    expect(h.now).toEqual({ 'src/b.txt': 'bye\nworld\n', 'pic.png': 'data:image/png;base64,AQID' })
    expect((await runShell(h, 'pwd; ls ../notes')).output).toBe('/project/src\ndeep\n')
    expect((await runShell(h, 'nosuch')).code).toBe(127)
    await runShell(h, 'cd ..; rm -r src; npm install react@19')
    expect(JSON.parse(h.now['package.json']).dependencies).toEqual({ react: '19' })
    expect(h.now['src/b.txt']).toBeUndefined()
  })
})

describe('skills', () => {
  const md = '---\nname: pdf-maker\ndescription: >\n  Makes PDFs:\n  fast\nlicense: MIT\n---\n# Use it\nSteps'
  it('reads the header', () => {
    expect(readFront(md, 'x')).toEqual({ name: 'pdf-maker', description: 'Makes PDFs: fast' })
    expect(readFront('---\nname: "a \\"b\\""\r\n---\nBody here', 'x')).toEqual({ name: 'a "b"', description: 'Body here' })
    expect(readFront('Just text', 'folder')).toEqual({ name: 'folder', description: 'Just text' })
  })
  it('finds several in one place and keeps their files apart', () => {
    const f = findSkills({ 'skills/a/SKILL.md': md, 'skills/a/scripts/x.py': '1', 'skills/b/SKILL.md': 'B does b', 'README.md': '' }, 'src', 'z')
    expect(f.map((s) => [s.name, Object.keys(s.files!)])).toEqual([['pdf-maker', ['SKILL.md', 'scripts/x.py']], ['b', ['SKILL.md']]])
  })
})

it('understands GitHub addresses', () => {
  expect(parseRepo('https://github.com/anthropics/skills/tree/main/skills/pdf')).toEqual({ owner: 'anthropics', repo: 'skills', ref: 'main', path: 'skills/pdf' })
  expect(cloneUrl('git@github.com:a/b.c.git')).toEqual({ url: 'https://github.com/a/b.c.git', name: 'b.c' })
  expect(() => cloneUrl('http://x.com/a')).toThrow()
  expect(() => cloneUrl('https://u:p@x.com/a')).toThrow()
})

describe('video plans', () => {
  const src: SourceInfo[] = [{ name: 'v.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, sound: true }, { name: 'm.mp3', kind: 'audio', duration: 60, width: 0, height: 0, sound: true }]
  it('pulls values into range and works out length and size', () => {
    const p = checkPlan({ clips: [{ source: 1, start: 2, end: 99, speed: 2 }, { source: 1, start: 0, end: 1 }], shape: '9:16', captions: [{ text: 'Hi', start: 0, end: 50, color: 'url(x)' }], music: { source: 2 } }, src)
    expect(planLength(p)).toBe(5)
    expect(frameSize(p, src)).toEqual({ w: 1080, h: 1920 })
    expect(p.captions![0]).toMatchObject({ end: 5, color: '#ffffff' })
    expect(frameSize(checkPlan({ clips: [{ source: 1, start: 0, end: 1, rotate: 90 }] }, src), src)).toEqual({ w: 1080, h: 1920 })
  })
  it('explains impossible plans', () => {
    expect(() => checkPlan({ clips: [] }, src)).toThrow()
    expect(() => checkPlan({ clips: [{ source: 2, start: 0, end: 1 }] }, src)).toThrow('not one of the videos')
    expect(() => checkPlan({ clips: [{ source: 1, start: 5, end: 5 }] }, src)).toThrow('10.0 seconds')
  })
  it('finds pauses and groups words', () => {
    const db = [...Array(20).fill(-20), ...Array(10).fill(-55), ...Array(20).fill(-22), ...Array(3).fill(-55), ...Array(10).fill(-20)]
    expect(quietParts(db)).toEqual([{ start: 2, end: 3 }])
    expect(phrases([{ start: 0, end: 0.3, text: 'Hello' }, { start: 0.4, end: 0.6, text: 'there.' }, { start: 0.7, end: 1, text: 'Next' }])).toEqual([{ start: 0, end: 0.6, text: 'Hello there.' }, { start: 0.7, end: 1, text: 'Next' }])
  })
})
