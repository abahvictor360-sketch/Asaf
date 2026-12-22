import type { Ctx, Field, MediaKind, MediaOutput } from '../types'
import { base64ToBlob, base64ToBytes, pcmToWav } from '../../lib/util'

export const select = (key: string, label: string, options: (string | [string, string])[], def?: string): Field => {
  const opts = options.map((o) => (Array.isArray(o) ? { value: o[0], label: o[1] } : { value: o, label: o }))
  return { key, label, type: 'select', options: opts, default: def ?? opts[0]?.value }
}
export const aspect = (values: string[], def?: string) => select('aspect', 'Shape', values.map((v) => [v, SHAPES[v] ?? v]), def)
const SHAPES: Record<string, string> = { '1:1': '1:1 square', '16:9': '16:9 wide', '9:16': '9:16 tall', auto: 'Auto' }

export const postJson = (ctx: Ctx, url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal) =>
  ctx.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal })

export const kindOf = (type: string): MediaKind | null => (type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : type.startsWith('audio/') ? 'audio' : null)

/** OpenAI-style image lists: base64 or a link. */
export const imageList = (data: any[]): MediaOutput[] =>
  data.map((d) => (d.b64_json ? { kind: 'image', blob: base64ToBlob(d.b64_json, d.media_type ?? sniffImage(d.b64_json)) } : { kind: 'image', url: d.url }))

const sniffImage = (b64: string) => (b64.startsWith('/9j') ? 'image/jpeg' : b64.startsWith('UklG') ? 'image/webp' : b64.startsWith('R0lG') ? 'image/gif' : b64.startsWith('PHN2') || b64.startsWith('PD94') ? 'image/svg+xml' : 'image/png')

export function inlineAudio(mime: string, b64: string): MediaOutput {
  if (/l16|pcm/i.test(mime)) return { kind: 'audio', blob: pcmToWav(base64ToBytes(b64), Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000)) }
  return { kind: 'audio', blob: base64ToBlob(b64, mime) }
}

const EXT: [RegExp, MediaKind][] = [
  [/\.(png|jpe?g|webp|gif|svg|avif)$/i, 'image'],
  [/\.(mp4|webm|mov|m4v)$/i, 'video'],
  [/\.(mp3|wav|m4a|ogg|flac|aac)$/i, 'audio'],
]

/** Find media links anywhere in a result, for services where every model answers differently. */
export function findMedia(value: unknown, fallback: MediaKind): MediaOutput[] {
  const out: MediaOutput[] = []
  const seen = new Set<string>()
  const add = (url: string, kind: MediaKind) => {
    if (!seen.has(url)) {
      seen.add(url)
      out.push({ kind, url })
    }
  }
  const walk = (v: any) => {
    if (typeof v === 'string') {
      if (!/^https:\/\//.test(v)) return
      const path = v.split(/[?#]/)[0]
      add(v, EXT.find(([re]) => re.test(path))?.[1] ?? fallback)
    } else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') {
      if (typeof v.url === 'string' && /^https:/.test(v.url)) add(v.url, EXT.find(([re]) => re.test(v.url.split(/[?#]/)[0]))?.[1] ?? kindOf(v.content_type ?? '') ?? fallback)
      else Object.values(v).forEach(walk)
    }
  }
  walk(value)
  return out
}

export const outputKind = (task: string): MediaKind => (task === 'transcribe' ? 'text' : /video/.test(task) ? 'video' : /image/.test(task) ? 'image' : 'audio')

export function parseExtra(json?: string): Record<string, unknown> {
  if (!json?.trim()) return {}
  try {
    const v = JSON.parse(json)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch {
    /* fall through */
  }
  throw new Error('Extra settings must be valid JSON, for example {"seed": 42}.')
}
