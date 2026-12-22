import { defineTool, type Ask, type Outcome } from '../agent/loop'
import { base64ToBlob, blobToDataUrl, extForType } from '../lib/util'
import type { Attachment, Field, MediaModel, MediaTask } from '../providers/types'

/** Making pictures, video and sound for a project, with the person's own media services. */
export interface Studio {
  /** The model to use for a task, and the inputs it offers. */
  pick(task: MediaTask): { model: MediaModel; service: string; fields: Field[] } | undefined
  make(task: MediaTask, model: MediaModel, prompt: string, inputs: File[], options: Record<string, string>, signal: AbortSignal): Promise<Blob>
  /** Ask before money is spent. Returns false for no. */
  agree(q: Omit<Ask, 'answer'>, costly: boolean): Promise<boolean>
  /** Pictures the person attached to their messages, oldest first. */
  attached(): Attachment[]
}

export const MEDIA_TOOLS = [
  defineTool('create_media', 'Make a picture, video, voice recording, music or sound effect with the user’s own AI media service and save it in the project. The user pays for each one.', {
    kind: { type: 'string', enum: ['picture', 'video', 'voice', 'music', 'sound'], description: 'What to make' },
    prompt: 'For a picture or video: subject, setting, composition, light, style and colours in detail, and no text in the picture unless it is needed. For voice: exactly the words to say. For music or sound: describe it.',
    path: 'Where to save it, e.g. images/hero.webp, videos/intro.mp4 or audio/welcome.mp3',
    'shape?': { type: 'string', enum: ['wide', 'square', 'tall'], description: 'For pictures and video. Default wide.' },
    'from?': 'A picture in the project to change (for a picture) or bring to life (for a video)',
  }),
  defineTool('save_attachment', 'Save a picture the user attached to the chat as a file in the project.', { path: 'Where to save it, e.g. images/team.jpg', 'name?': 'The attachment’s name. Leave out for the newest one.' }),
]
export const isMediaTool = (n: string) => MEDIA_TOOLS.some((t) => t.name === n)

const TASK: Record<string, [MediaTask, MediaTask?]> = { picture: ['image', 'image-edit'], video: ['video', 'image-to-video'], voice: ['speech'], music: ['music'], sound: ['sound'] }
const WHO: Record<string, string> = { picture: 'OpenAI, Google Gemini, OpenRouter, xAI, fal or Replicate', video: 'Google Gemini, xAI, Runway, OpenRouter, fal or Replicate', voice: 'ElevenLabs, OpenAI, Google Gemini or xAI', music: 'ElevenLabs, fal or Replicate', sound: 'ElevenLabs, fal or Replicate' }
/** Larger files cannot be kept in the project's live copy. See MAX_MEDIA in workspace/files.ts. */
const MAX = 12_000_000

export async function runMedia(name: string, a: Record<string, string>, files: Record<string, string>, s: Studio, signal: AbortSignal, clean: (p: string) => string): Promise<{ outcome: Outcome; save?: Record<string, string> }> {
  const want = clean(a.path)
  if (name === 'save_attachment') {
    const all = s.attached()
    const hit = a.name ? all.findLast((x) => x.name === a.name) : all.at(-1)
    if (!hit) throw new Error(all.length ? `No attachment is called ${a.name}. Attached: ${all.map((x) => x.name).join(', ')}.` : 'The user has not attached a picture.')
    return keep(want, base64ToBlob(hit.data, hit.type), `Saved the attached picture ${hit.name}`)
  }
  const tasks = TASK[a.kind]
  if (!tasks) throw new Error('kind must be picture, video, voice, music or sound.')
  const inputs: File[] = []
  if (a.from) {
    const from = clean(a.from)
    const m = /^data:(image\/[^;,]+);base64,(.*)$/s.exec(files[from] ?? '')
    if (!m) throw new Error(`${from} is not a picture in the project.`)
    inputs.push(new File([base64ToBlob(m[2], m[1])], from.split('/').pop()!, { type: m[1] }))
  }
  const task = inputs.length ? tasks[1] : tasks[0]
  if (!task) throw new Error('"from" only works for pictures and video.')
  const use = s.pick(task)
  if (!use) throw new Error(`None of the user's connected services can make this. Tell them they can add a key in Settings for ${WHO[a.kind]}, and build this part well without it for now (CSS, SVG or canvas), without linking to files on other websites.`)
  if (!(await s.agree({ title: `Make this ${{ voice: 'voice recording', sound: 'sound effect', music: 'music' }[a.kind] ?? a.kind}?`, command: a.prompt, why: `${use.model.name}. ${use.service} charges your account.`, yes: 'Make it' }, a.kind === 'video'))) {
    return { outcome: { output: signal.aborted ? 'The user stopped the work.' : 'The user said no. Finish this part without it.', isError: true } }
  }
  const blob = await s.make(task, use.model, a.prompt, inputs, optionsFor(use.fields, a.shape || 'wide', !!inputs.length && !a.shape), signal)
  return keep(want, blob, 'Made it and saved')
}

async function keep(path: string, blob: Blob, did: string) {
  let note = ''
  if (blob.type.startsWith('image/') && !/svg|gif/.test(blob.type)) {
    const p = await fit(blob, path)
    blob = p.blob
    note = `, ${p.w}×${p.h} pixels`
  }
  // The file name must say what the file really is.
  const ext = blob.type === 'image/jpeg' && /\.jpe?g$/i.test(path) ? path.split('.').pop()! : extForType(blob.type)
  const at = path.replace(/(\.[a-z0-9]{2,5})?$/i, `.${ext}`)
  const big = blob.size > MAX ? ` It is ${Math.round(blob.size / 1e6)} MB, too large for Asaf’s preview to show, but it is saved.` : ''
  return { outcome: { output: `${did} as ${at}${note}, ${Math.round(blob.size / 1000)} kB.${big} Use it by this path in the page.`, changed: [at] }, save: { [at]: await blobToDataUrl(blob) } }
}

/** Services return pictures of several megabytes, which make slow websites. */
async function fit(blob: Blob, path: string): Promise<{ blob: Blob; w: number; h: number }> {
  const bmp = await createImageBitmap(blob)
  const scale = Math.min(1, 1920 / Math.max(bmp.width, bmp.height))
  const [w, h] = [Math.round(bmp.width * scale), Math.round(bmp.height * scale)]
  if (scale === 1 && blob.size < 400_000) return { blob, w, h }
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
  const to = (type: string) => new Promise<Blob | null>((ok) => c.toBlob(ok, type, 0.84))
  // Safari cannot write WebP and hands back PNG instead.
  const webp = /\.jpe?g$/i.test(path) ? null : await to('image/webp')
  const out = webp?.type === 'image/webp' ? webp : /\.png$/i.test(path) ? await to('image/png') : await to('image/jpeg')
  return out && (scale < 1 || out.size < blob.size) ? { blob: out, w, h } : { blob, w, h }
}

const RATIO: Record<string, number> = { wide: 16 / 9, square: 1, tall: 9 / 16 }
/** Each service names its sizes differently, so choose the one closest to the wanted shape. */
export function optionsFor(fields: Field[], shape: string, keepShape = false): Record<string, string> {
  const out: Record<string, string> = Object.fromEntries(fields.map((f) => [f.key, f.default ?? '']))
  if (keepShape) return out
  const want = Math.log(RATIO[shape] ?? RATIO.wide)
  for (const f of fields) {
    const sized = (f.options ?? []).flatMap((o) => {
      const m = /^(\d+(?:\.\d+)?)[:x×](\d+(?:\.\d+)?)$/.exec(o.value)
      return m ? [{ v: o.value, d: Math.abs(Math.log(+m[1] / +m[2]) - want) }] : []
    })
    if (sized.length) out[f.key] = sized.reduce((a, b) => (b.d < a.d - 1e-9 ? b : a)).v
  }
  return out
}
