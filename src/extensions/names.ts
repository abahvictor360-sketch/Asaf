import type { Extension } from './extensions'

const slug = (s: string) => s.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
/** Names models accept: letters, digits, _ and -, at most 64. */
export function toolNames(list: Pick<Extension, 'id' | 'name' | 'tools'>[]): Map<string, { ext: string; tool: string }> {
  const out = new Map<string, { ext: string; tool: string }>()
  for (const x of list)
    for (const t of x.tools) {
      const base = `x_${slug(x.name).slice(0, 18)}_${slug(t.name)}`.slice(0, 61)
      let n = base
      for (let i = 2; out.has(n); i++) n = `${base}_${i}`
      out.set(n, { ext: x.id, tool: t.name })
    }
  return out
}
