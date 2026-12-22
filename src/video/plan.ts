/** The edit the AI describes and this device carries out. Times are seconds. */
export interface Look {
  brightness?: number
  contrast?: number
  saturation?: number
  warmth?: number
}
export interface Clip {
  source: number
  start: number
  end: number
  speed?: number
  volume?: number
  rotate?: number
  zoom?: number
  focus_x?: number
  focus_y?: number
  fit?: 'fill' | 'whole' | 'blur'
  look?: Look
  fade_in?: number
  fade_out?: number
}
export interface Caption {
  text: string
  start: number
  end: number
  position?: 'top' | 'middle' | 'bottom'
  size?: 'small' | 'medium' | 'large'
  color?: string
  box?: string
}
export interface Plan {
  clips: Clip[]
  shape?: string
  captions?: Caption[]
  music?: { source: number; volume?: number; start?: number }
  size?: number
}
export interface SourceInfo {
  name: string
  kind: 'video' | 'audio'
  duration: number
  width: number
  height: number
  sound: boolean
}

export const SHAPES: Record<string, number> = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5, '4:3': 4 / 3 }
const clamp = (v: unknown, lo: number, hi: number, or: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or)
const colour = (v: unknown, or: string) => (typeof v === 'string' && /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(v) ? v : or)
export const clipLength = (c: Clip) => (c.end - c.start) / (c.speed ?? 1)
export const planLength = (p: Plan) => p.clips.reduce((n, c) => n + clipLength(c), 0)

/** Check a plan against the real files and pull small mistakes into range. */
export function checkPlan(raw: any, sources: SourceInfo[]): Plan {
  if (!Array.isArray(raw?.clips) || !raw.clips.length) throw new Error('"clips" must list at least one clip.')
  if (raw.clips.length > 400) throw new Error('Use 400 clips or fewer.')
  const clips = raw.clips.map((c: any, i: number): Clip => {
    const src = sources[(c.source ?? 1) - 1]
    if (!src || src.kind !== 'video') throw new Error(`Clip ${i + 1}: source ${c.source} is not one of the videos.`)
    const start = clamp(c.start, 0, src.duration, 0)
    const end = clamp(c.end, 0, src.duration, src.duration)
    if (end - start < 0.03) throw new Error(`Clip ${i + 1}: end must be after start, and ${src.name} is ${src.duration.toFixed(1)} seconds long.`)
    const len = (end - start) / clamp(c.speed, 0.1, 16, 1)
    return {
      source: c.source ?? 1, start, end,
      speed: clamp(c.speed, 0.1, 16, 1), volume: clamp(c.volume, 0, 3, 1),
      rotate: ((Math.round(clamp(c.rotate, -360, 360, 0) / 90) * 90) % 360 + 360) % 360,
      zoom: clamp(c.zoom, 1, 8, 1), focus_x: clamp(c.focus_x, 0, 1, 0.5), focus_y: clamp(c.focus_y, 0, 1, 0.5),
      fit: ['fill', 'whole', 'blur'].includes(c.fit) ? c.fit : 'fill',
      look: { brightness: clamp(c.look?.brightness, 0.2, 3, 1), contrast: clamp(c.look?.contrast, 0.2, 3, 1), saturation: clamp(c.look?.saturation, 0, 3, 1), warmth: clamp(c.look?.warmth, -1, 1, 0) },
      fade_in: clamp(c.fade_in, 0, len, 0), fade_out: clamp(c.fade_out, 0, len, 0),
    }
  })
  const plan: Plan = { clips, shape: raw.shape in SHAPES ? raw.shape : 'original', size: [720, 1080, 1440, 2160].includes(+raw.size) ? +raw.size : 1080 }
  const total = planLength(plan)
  if (total > 3600) throw new Error('The result would be over an hour long. Make it shorter.')
  plan.captions = (Array.isArray(raw.captions) ? raw.captions : [])
    .filter((c: any) => typeof c?.text === 'string' && c.text.trim())
    .map((c: any): Caption => ({ text: c.text.trim().slice(0, 300), start: clamp(c.start, 0, total, 0), end: clamp(c.end, 0, total, total), position: ['top', 'middle', 'bottom'].includes(c.position) ? c.position : 'bottom', size: ['small', 'medium', 'large'].includes(c.size) ? c.size : 'medium', color: colour(c.color, '#ffffff'), box: colour(c.box, 'none') }))
    .filter((c: Caption) => c.end > c.start)
  if (raw.music?.source) {
    if (!sources[raw.music.source - 1]?.sound) throw new Error(`Music source ${raw.music.source} has no sound.`)
    plan.music = { source: raw.music.source, volume: clamp(raw.music.volume, 0, 3, 0.25), start: clamp(raw.music.start, 0, sources[raw.music.source - 1].duration, 0) }
  }
  return plan
}

/** Output size in pixels. `size` is the short side, and footage is never enlarged past its own. */
export function frameSize(p: Plan, sources: SourceInfo[]): { w: number; h: number } {
  const first = p.clips[0]
  const src = sources[first.source - 1]
  const [sw, sh] = first.rotate! % 180 ? [src.height, src.width] : [src.width, src.height]
  const ratio = SHAPES[p.shape!] ?? sw / sh
  const short = Math.min(p.size!, Math.max(240, ...p.clips.map((c) => Math.min(sources[c.source - 1].width, sources[c.source - 1].height))))
  const even = (n: number) => Math.round(n / 2) * 2
  return ratio >= 1 ? { w: even(short * ratio), h: even(short) } : { w: even(short), h: even(short / ratio) }
}
