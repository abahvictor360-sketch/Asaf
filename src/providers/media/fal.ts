import type { Ctx, Field, MediaAdapter, MediaModel, MediaTask } from '../types'
import { JobFailed } from '../types'
import { HttpError } from '../../lib/transport'
import { findMedia, outputKind, parseExtra, postJson, select } from './common'

const auth = (ctx: Ctx) => ({ Authorization: `Key ${ctx.key}` })
const extra: Field = { key: 'extra', label: 'Extra settings (JSON)', type: 'json', placeholder: '{"aspect_ratio": "16:9"}' }
const inputField: Field = select('field', 'File goes in', [['auto', 'Automatic'], 'image_url', 'image_urls', 'video_url', 'audio_url'])
const m = (id: string, name: string, ...tasks: MediaTask[]): MediaModel => ({ id, name, provider: 'fal', tasks, fields: tasks.some((t) => /edit|image-to|clean|change|transcribe/.test(t)) ? [inputField, extra] : [extra] })

export const falMedia: MediaAdapter = {
  // fal has no simple model list, so these are starting points. Any model ID from fal.ai/models can be typed in.
  async models() {
    return [
      m('fal-ai/flux/dev', 'FLUX.1 dev', 'image'),
      m('fal-ai/flux/schnell', 'FLUX.1 schnell', 'image'),
      m('fal-ai/nano-banana', 'Nano Banana', 'image'),
      m('fal-ai/nano-banana/edit', 'Nano Banana edit', 'image-edit'),
      m('fal-ai/flux-pro/kontext', 'FLUX Kontext', 'image-edit'),
      m('fal-ai/veo3/fast', 'Veo 3 fast', 'video'),
      m('fal-ai/kling-video/v2.1/master/text-to-video', 'Kling 2.1 Master', 'video'),
      m('fal-ai/kling-video/v2.1/standard/image-to-video', 'Kling 2.1 Standard', 'image-to-video'),
      m('fal-ai/whisper', 'Whisper', 'transcribe'),
    ]
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    const input: Record<string, unknown> = {}
    if (prompt) input.prompt = prompt
    if (inputs.length) {
      const urls = await Promise.all(inputs.map((f) => upload(ctx, f, signal)))
      const kind = inputs[0].type.split('/')[0]
      const field = options.field && options.field !== 'auto' ? options.field : kind === 'image' && (/banana|seedream|\/edit$/.test(model.id) || urls.length > 1) ? 'image_urls' : `${kind}_url`
      input[field] = field.endsWith('s') ? urls : urls[0]
    }
    const j = await (await postJson(ctx, `${ctx.baseUrl}/${model.id}`, auth(ctx), { ...input, ...parseExtra(options.extra) }, signal)).json()
    return { ref: { status: falUrl(j.status_url), response: falUrl(j.response_url), task } }
  },
  async poll(ref, ctx) {
    const s = await (await ctx.fetch(ref.status, { headers: auth(ctx) })).json()
    if (s.status !== 'COMPLETED') return { progress: undefined }
    let j: any
    try {
      j = await (await ctx.fetch(ref.response, { headers: auth(ctx) })).json()
    } catch (e) {
      // A finished job that failed answers its result link with the error.
      if (e instanceof HttpError) throw new JobFailed(e.message)
      throw e
    }
    if (ref.task === 'transcribe') return { outputs: [{ kind: 'text', text: j.text ?? JSON.stringify(j, null, 2) }] }
    const outputs = findMedia(j, outputKind(ref.task))
    if (!outputs.length) throw new JobFailed('fal finished but returned no file.')
    return { outputs }
  },
}

/** The key is sent to these links, so make sure they really are fal's. */
function falUrl(u: string) {
  if (new URL(u).hostname !== 'queue.fal.run') throw new Error('fal returned an unexpected address.')
  return u
}

async function upload(ctx: Ctx, file: File, signal: AbortSignal): Promise<string> {
  const j = await (await postJson(ctx, 'https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3', auth(ctx), { content_type: file.type, file_name: file.name }, signal)).json()
  await ctx.fetch(j.upload_url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file, signal })
  return j.file_url
}
