/** Understanding the links people copy for models. */
export interface Choice {
  /** Direct address of the .gguf file. */
  url: string
  file: string
  size?: number
}
export type Link = { repo: string; quant?: string } | { file: Choice; repo?: string }

const HF = 'https://huggingface.co'
export const fileUrl = (repo: string, path: string, rev = 'main') => `${HF}/${repo}/resolve/${rev}/${path.split('/').map(encodeURIComponent).join('/')}`

export function readLink(raw: string): Link {
  let text = raw.trim().replace(/^<|>$/g, '')
  // The forms other apps use: "ollama run hf.co/owner/name:Q4_K_M", "owner/name".
  text = text.replace(/^ollama\s+(run|pull)\s+/i, '')
  if (/^(www\.)?(hf\.co|huggingface\.co)\//i.test(text)) text = `https://${text}`
  if (/^[\w.-]+\/[\w.-]+(:[\w.-]+)?$/.test(text)) text = `${HF}/${text}`
  let u: URL
  try {
    u = new URL(text)
  } catch {
    throw new Error('This is not a link. Copy the address of a model page or a .gguf file.')
  }
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('Use a link that starts with https://.')
  if (/^(www\.)?(hf\.co|huggingface\.co)$/.test(u.hostname)) {
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    if (parts.length < 2 || ['datasets', 'spaces', 'docs', 'collections', 'models'].includes(parts[0])) throw new Error('This is not a model page. Open one model on Hugging Face and copy its address.')
    const [name, quant] = parts[1].split(':')
    const repo = `${parts[0]}/${name}`
    const file = u.searchParams.get('show_file_info') ?? (['blob', 'resolve', 'raw'].includes(parts[2]) ? parts.slice(4).join('/') : '')
    if (file) {
      if (!/\.gguf$/i.test(file)) throw new Error('Asaf runs models in the GGUF format. Choose a file ending in .gguf.')
      return { repo, file: { url: fileUrl(repo, file, parts[2] ? parts[3] : 'main'), file: file.split('/').pop()! } }
    }
    return { repo, ...(quant ? { quant } : {}) }
  }
  const file = decodeURIComponent(u.pathname.split('/').pop() ?? '')
  if (!/\.gguf$/i.test(file)) throw new Error('Asaf runs models in the GGUF format, so the link must be a Hugging Face model page or end in .gguf.')
  return { file: { url: u.href, file } }
}

export interface RepoFile {
  path: string
  size: number
}
/** The model files in a repository, best general choice first, and the part that lets it see pictures. */
export function sortFiles(repo: string, all: RepoFile[], quant?: string): { files: (Choice & { best?: boolean })[]; eyes?: Choice } {
  const gguf = all.filter((f) => /\.gguf$/i.test(f.path))
  const as = (f: RepoFile): Choice => ({ url: fileUrl(repo, f.path), file: f.path.split('/').pop()!, size: f.size })
  const helper = /mmproj/i
  const eyes = gguf.filter((f) => helper.test(f.path)).sort((a, b) => a.size - b.size)[0]
  const models: RepoFile[] = []
  for (const f of gguf) {
    if (helper.test(f.path) || /(^|[\W_])(imatrix|eagle\d*|mtp|draft)([\W_]|$)/i.test(f.path)) continue
    const part = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(f.path)
    if (!part) models.push(f)
    else if (part[1] === '00001') {
      const base = f.path.slice(0, part.index)
      models.push({ path: f.path, size: gguf.filter((x) => x.path.startsWith(base) && x.path.endsWith(`-of-${part[2]}.gguf`)).reduce((n, x) => n + x.size, 0) })
    }
  }
  models.sort((a, b) => a.size - b.size)
  const want = [quant, 'Q4_K_M', 'Q4_0', 'MXFP4', 'Q4_K_S', 'Q5_K_M', 'Q8_0'].filter(Boolean) as string[]
  const best = want.map((q) => models.find((f) => f.path.toUpperCase().includes(q.toUpperCase()))).find(Boolean) ?? models[0]
  return { files: models.map((f) => ({ ...as(f), ...(f === best ? { best: true } : {}) })).sort((a, b) => +!!b.best - +!!a.best), ...(eyes ? { eyes: as(eyes) } : {}) }
}

export const modelName = (file: string) => file.replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '')
export const sizeText = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(n < 1e10 ? 2 : 1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`)
