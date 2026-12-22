import { JobFailed, type Ctx, type Field, type MediaAdapter, type MediaModel, type MediaTask } from '../types'
import { findMedia, outputKind, parseExtra, postJson } from './common'

const auth = (ctx: Ctx) => ({ Authorization: `Bearer ${ctx.key}` })
const extra: Field = { key: 'extra', label: 'Extra settings (JSON)', type: 'json', placeholder: '{"aspect_ratio": "16:9"}' }
const COLLECTIONS: [string, MediaTask][] = [
  ['text-to-image', 'image'],
  ['image-editing', 'image-edit'],
  ['text-to-video', 'video'],
  ['image-to-video', 'image-to-video'],
  ['text-to-speech', 'speech'],
  ['ai-music-generation', 'music'],
  ['speech-to-text', 'transcribe'],
]

export const replicateMedia: MediaAdapter = {
  async models(ctx) {
    const lists = await Promise.all(
      COLLECTIONS.map(async ([slug, task]) => {
        try {
          const j = await (await ctx.fetch(`${ctx.baseUrl}/collections/${slug}`, { headers: auth(ctx) })).json()
          return (j.models as any[]).map((m): MediaModel => ({ id: `${m.owner}/${m.name}`, name: m.name, provider: ctx.id, tasks: [task], fields: [extra] }))
        } catch {
          return []
        }
      }),
    )
    return lists.flat()
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    const info = await (await ctx.fetch(`${ctx.baseUrl}/models/${model.id}`, { headers: auth(ctx), signal })).json()
    const props: Record<string, any> = info.latest_version?.openapi_schema?.components?.schemas?.Input?.properties ?? {}
    const input: Record<string, unknown> = {}
    if (prompt) input[pickTextField(props)] = prompt
    if (inputs.length) {
      const urls = await Promise.all(inputs.map((f) => upload(ctx, f, signal)))
      const [name, isList] = pickFileField(props, inputs[0].type.split('/')[0])
      input[name] = isList ? urls : urls[0]
    }
    Object.assign(input, parseExtra(options.extra))
    // Official models run by name; community models need their version.
    const version = info.latest_version?.id
    const official = info.is_official ?? !version
    const j = await (await postJson(ctx, official ? `${ctx.baseUrl}/models/${model.id}/predictions` : `${ctx.baseUrl}/predictions`, auth(ctx), official ? { input } : { version, input }, signal)).json()
    return { ref: { id: j.id, task } }
  },
  async poll(ref, ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/predictions/${ref.id}`, { headers: auth(ctx) })).json()
    if (/failed|canceled|aborted/.test(j.status)) throw new JobFailed(j.error ?? `The job was ${j.status}.`)
    if (j.status !== 'succeeded') return { progress: undefined }
    if (ref.task === 'transcribe') {
      const o = j.output
      return { outputs: [{ kind: 'text', text: typeof o === 'string' ? o : (o?.text ?? o?.transcription ?? JSON.stringify(o, null, 2)) }] }
    }
    const outputs = findMedia(j.output, outputKind(ref.task))
    if (!outputs.length) throw new JobFailed('Replicate finished but returned no file.')
    return { outputs }
  },
}

export function pickTextField(props: Record<string, any>): string {
  return ['prompt', 'text', 'input_text', 'caption'].find((k) => props[k]) ?? 'prompt'
}

/** Every Replicate model names its file input differently, so read it from the model's own schema. */
export function pickFileField(props: Record<string, any>, kind: string): [string, boolean] {
  const files = Object.entries(props).filter(([, p]) => p.format === 'uri' || p.items?.format === 'uri')
  const hit = files.find(([k]) => k.includes(kind)) ?? files.find(([k]) => /^(input|file|media|start|first)/.test(k)) ?? files[0]
  return hit ? [hit[0], hit[1].type === 'array'] : [kind, false]
}

async function upload(ctx: Ctx, file: File, signal: AbortSignal): Promise<string> {
  const form = new FormData()
  form.set('content', file, file.name)
  return (await (await ctx.fetch(`${ctx.baseUrl}/files`, { method: 'POST', headers: auth(ctx), body: form, signal })).json()).urls.get
}
