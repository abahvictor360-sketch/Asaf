// Copies the skills that come with Asaf into public/skills. Run after updating the source repositories:
//   node scripts/pack-skills.mjs <folder holding owner/repo clones>
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'

const from = process.argv[2]
const out = 'public/skills'
// Skills whose licence allows copies are packed. The rest are listed and download when turned on.
const SOURCES = [
  { repo: 'nextlevelbuilder/ui-ux-pro-max-skill', dir: '.claude/skills', branch: 'main' },
  { repo: 'emilkowalski/skills', dir: 'skills', branch: 'main' },
  { repo: 'dickwu/apple-design-skill', dir: 'plugin/skills', branch: 'main', rename: { 'apple-design': 'apple-design-dickwu' } },
  { repo: 'haider-nawaz/liquid-glass-skill', dir: 'plugins', branch: 'main' },
  { repo: 'bencium/bencium-marketplace', dir: '', branch: 'main' },
  { repo: 'vercel-labs/agent-skills', dir: 'skills', branch: 'main', download: ['web-design-guidelines', 'vercel-cli-with-tokens', 'deploy-to-vercel', 'writing-guidelines'] },
  { repo: 'AccessLint/skills', clone: 'accesslint/skills', dir: 'plugins/accesslint/skills', branch: 'main' },
  { repo: 'oso95/scroll-world', dir: 'skills', branch: 'main' },
  { repo: 'jeffallan/claude-skills', dir: 'plugin/skills', branch: 'main' },
]
const ON = ['ui-ux-pro-max', 'apple-design', 'emil-design-eng', 'liquid-glass', 'design-audit', 'react-best-practices', 'code-reviewer', 'debugging-wizard']
const SKIP = /(^|\/)(tests?|node_modules|canvas-fonts|__pycache__)(\/|$)|\.(ttf|coverage|png|jpe?g|webp)$/

const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === '.git' || e.name === 'node_modules' ? [] : e.isDirectory() ? walk(join(d, e.name)) : e.isFile() ? [join(d, e.name)] : []))
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const index = []
const notes = ['Skills that come with Asaf, their sources and their licences.', '']
for (const s of SOURCES) {
  const root = join(from, s.clone ?? s.repo)
  const all = walk(join(root, s.dir))
  const branch = readFileSync(join(root, '.git/HEAD'), 'utf8').trim().split('refs/heads/')[1] ?? s.branch
  const lic = readdirSync(root).find((f) => /^licen[sc]e/i.test(f))
  notes.push('='.repeat(70), `https://github.com/${s.repo}`, '', lic ? readFileSync(join(root, lic), 'utf8').trim() : 'MIT, as stated by the authors in the repository.', '')
  for (const main of all.filter((f) => basename(f) === 'SKILL.md').sort()) {
    const dir = main.slice(0, -'/SKILL.md'.length)
    const name = basename(dir)
    const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(main, 'utf8'))?.[1] ?? ''
    const at = head.split(/\r?\n/)
    const i = at.findIndex((l) => l.startsWith('description:'))
    const text = [at[i]?.slice(12).trim() ?? '']
    for (let j = i + 1; j < at.length && /^\s+\S/.test(at[j]); j++) text.push(at[j].trim())
    const description = text.join(' ').replace(/^[|>][+-]?\s*/, '').replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/\\"/g, '"').trim()
    if (!description) throw new Error(`${name} has no description`)
    const entry = { name: s.rename?.[name] ?? name, description, source: s.repo, ...(ON.includes(s.rename?.[name] ?? name) ? { on: true } : {}) }
    if (index.some((x) => x.name === entry.name)) throw new Error(`Two skills are called ${entry.name}`)
    if (s.download?.includes(name)) entry.repo = `https://github.com/${s.repo}/tree/${branch}/${relative(root, dir)}`
    else {
      const files = {}
      for (const f of all) {
        const p = relative(dir, f)
        if (p.startsWith('..') || SKIP.test(p)) continue
        const text = readFileSync(f, 'utf8')
        if (!text.includes('\0')) files[p] = text
      }
      entry.file = `${entry.name}.json`
      writeFileSync(join(out, entry.file), JSON.stringify(files))
    }
    index.push(entry)
  }
}
writeFileSync(join(out, 'index.json'), JSON.stringify(index))
writeFileSync(join(out, 'LICENSES.txt'), notes.join('\n'))
console.log(`${index.length} skills`)
