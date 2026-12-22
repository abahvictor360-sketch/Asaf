import { blobToDataUrl } from '../../lib/util'
import { JobFailed, type Ctx, type Field, type MediaAdapter, type MediaModel } from '../types'
import { aspect, imageList, postJson, select } from './common'

const auth = (ctx: Ctx) => ({ Authorization: `Bearer ${ctx.key}` })
const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3']
const videoFields: Field[] = [aspect(RATIOS), select('duration', 'Length', [['5', '5 seconds'], ['8', '8 seconds'], ['10', '10 seconds'], ['15', '15 seconds']]), select('resolution', 'Quality', ['720p', '480p'])]

export const xaiMedia: MediaAdapter = {
  async models(ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/models`, { headers: auth(ctx) })).json()
    const ids = new Set<string>((j.data as any[]).map((m) => m.id).filter((id) => /imagine/.test(id)))
    // The general list does not always include the Imagine models.
    if (![...ids].some((i) => /video/.test(i))) ['grok-imagine-video-1.5', 'grok-imagine-video'].forEach((i) => ids.add(i))
    if (![...ids].some((i) => /image/.test(i))) ['grok-imagine-image-2.0', 'grok-imagine-image'].forEach((i) => ids.add(i))
    const out: MediaModel[] = [...ids].map((id) =>
      /video/.test(id)
        ? { id, name: id, provider: ctx.id, tasks: ['video', 'image-to-video', 'video-edit'], fields: { video: videoFields, 'image-to-video': videoFields, 'video-edit': [] } }
        : { id, name: id, provider: ctx.id, tasks: ['image', 'image-edit'], fields: { image: [aspect(['1:1', ...RATIOS.filter((r) => r !== '1:1')])], 'image-edit': [] } },
    )
    out.push({ id: 'tts', name: 'Grok voice', provider: ctx.id, tasks: ['speech'], fields: [select('voice', 'Voice', ['eve', 'ara', 'rex', 'sal', 'leo'])] }, { id: 'stt', name: 'Grok transcription', provider: ctx.id, tasks: ['transcribe'] })
    return out
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    if (task === 'speech') {
      const res = await postJson(ctx, `${ctx.baseUrl}/tts`, auth(ctx), { text: prompt, voice_id: options.voice, language: 'auto', output_format: { codec: 'mp3' } }, signal)
      return { outputs: [{ kind: 'audio', blob: new Blob([await res.arrayBuffer()], { type: 'audio/mpeg' }) }] }
    }
    if (task === 'transcribe') {
      const form = new FormData()
      form.set('file', inputs[0], inputs[0].name)
      const j = await (await ctx.fetch(`${ctx.baseUrl}/stt`, { method: 'POST', headers: auth(ctx), body: form, signal })).json()
      return { outputs: [{ kind: 'text', text: j.text }] }
    }
    const urls = await Promise.all(inputs.map(blobToDataUrl))
    if (task === 'image' || task === 'image-edit') {
      const refs = urls.map((url) => ({ url, type: 'image_url' }))
      const input = refs.length > 1 ? { images: refs } : refs.length ? { image: refs[0] } : {}
      const body = { model: model.id, prompt, n: 1, response_format: 'b64_json', ...(options.aspect ? { aspect_ratio: options.aspect } : {}), ...input }
      const j = await (await postJson(ctx, `${ctx.baseUrl}/images/${refs.length ? 'edits' : 'generations'}`, auth(ctx), body, signal)).json()
      if (j.data.some((d: any) => d.respect_moderation === false)) throw new Error('xAI blocked this image under its content rules.')
      return { outputs: imageList(j.data) }
    }
    const body =
      task === 'video-edit'
        ? { model: model.id, prompt, video: { url: urls[0] } }
        : { model: model.id, prompt, duration: Number(options.duration), aspect_ratio: options.aspect, resolution: options.resolution, ...(urls[0] ? { image: { url: urls[0] } } : {}) }
    const j = await (await postJson(ctx, `${ctx.baseUrl}/videos/${task === 'video-edit' ? 'edits' : 'generations'}`, auth(ctx), body, signal)).json()
    return { ref: { id: j.request_id } }
  },
  async poll(ref, ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/videos/${ref.id}`, { headers: auth(ctx) })).json()
    if (j.video?.url) return { outputs: [{ kind: 'video', url: j.video.url }] }
    if (j.video?.respect_moderation === false) throw new JobFailed('xAI blocked this video under its content rules.')
    if (/fail|error|expired|cancel/.test(j.status ?? '')) throw new JobFailed(j.error?.message ?? (typeof j.error === 'string' ? j.error : `xAI video ${j.status}.`))
    return { progress: j.progress }
  },
}
