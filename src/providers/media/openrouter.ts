import { blobToBase64, blobToDataUrl, extForType } from '../../lib/util'
import { JobFailed, type Ctx, type Field, type MediaAdapter, type MediaModel, type MediaTask } from '../types'
import { aspect, imageList, postJson, select } from './common'

const auth = (ctx: Ctx) => ({ Authorization: `Bearer ${ctx.key}` })

export const openrouterMedia: MediaAdapter = {
  async models(ctx) {
    const list = async (path: string): Promise<any[]> => {
      try {
        return (await (await ctx.fetch(`${ctx.baseUrl}/${path}/models`, { headers: auth(ctx) })).json()).data ?? []
      } catch {
        return [] // one missing list should not hide the others
      }
    }
    const [images, videos, speech, stt] = await Promise.all([list('images'), list('videos'), list('audio/speech'), list('audio/transcriptions')])
    const base = (m: any) => ({ id: m.id as string, name: (m.name ?? m.id) as string, provider: ctx.id })
    return [
      ...images.map((m): MediaModel => ({ ...base(m), tasks: takes(m, 'image') === false ? ['image'] : ['image', 'image-edit'], fields: [aspect(['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3'])] })),
      ...videos.map((m): MediaModel => {
        const tasks: MediaTask[] = []
        const required: string[] = m.required_input_modalities ?? []
        if (!required.length || required.every((r) => r === 'text')) tasks.push('video')
        if (m.supported_frame_images?.includes('first_frame') || takes(m, 'image')) tasks.push('image-to-video')
        if (takes(m, 'video') || required.includes('video')) tasks.push('video-edit')
        const fields: Field[] = []
        if (m.supported_aspect_ratios?.length) fields.push(aspect(m.supported_aspect_ratios))
        if (m.supported_durations?.length) fields.push(select('duration', 'Length', m.supported_durations.map((d: number) => [String(d), `${d} seconds`])))
        if (m.supported_resolutions?.length) fields.push(select('resolution', 'Quality', m.supported_resolutions, m.default_resolution))
        return { ...base(m), tasks, fields }
      }),
      ...speech.map((m): MediaModel => ({ ...base(m), tasks: ['speech'], fields: [m.supported_voices?.length ? select('voice', 'Voice', m.supported_voices) : { key: 'voice', label: 'Voice', type: 'text', placeholder: 'Voice name, if the model needs one' }] })),
      ...stt.map((m): MediaModel => ({ ...base(m), tasks: ['transcribe'] })),
    ]
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    const h = auth(ctx)
    if (task === 'speech') {
      const res = await postJson(ctx, `${ctx.baseUrl}/audio/speech`, h, { model: model.id, input: prompt, response_format: 'mp3', ...(options.voice ? { voice: options.voice } : {}) }, signal)
      return { outputs: [{ kind: 'audio', blob: new Blob([await res.arrayBuffer()], { type: 'audio/mpeg' }) }] }
    }
    if (task === 'transcribe') {
      const j = await (await postJson(ctx, `${ctx.baseUrl}/audio/transcriptions`, h, { model: model.id, input_audio: { data: await blobToBase64(inputs[0]), format: extForType(inputs[0].type) } }, signal)).json()
      return { outputs: [{ kind: 'text', text: j.text }] }
    }
    const urls = await Promise.all(inputs.map(blobToDataUrl))
    if (task === 'image' || task === 'image-edit') {
      const body = { model: model.id, prompt, ...(options.aspect && options.aspect !== 'auto' ? { aspect_ratio: options.aspect } : {}), ...(urls.length ? { input_references: urls.map((url) => ({ type: 'image_url', image_url: { url } })) } : {}) }
      const j = await (await postJson(ctx, `${ctx.baseUrl}/images`, h, body, signal)).json()
      return { outputs: imageList(j.data) }
    }
    const body: Record<string, unknown> = { model: model.id, prompt }
    if (options.duration) body.duration = Number(options.duration)
    if (options.aspect) body.aspect_ratio = options.aspect
    if (options.resolution) body.resolution = options.resolution
    if (task === 'image-to-video') body.frame_images = [{ type: 'image_url', image_url: { url: urls[0] }, frame_type: 'first_frame' }]
    if (task === 'video-edit') body.input_references = [{ type: 'video_url', video_url: { url: urls[0] } }]
    const j = await (await postJson(ctx, `${ctx.baseUrl}/videos`, h, body, signal)).json()
    return { ref: { id: j.id } }
  },
  async poll(ref, ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/videos/${ref.id}`, { headers: auth(ctx) })).json()
    if (/failed|cancelled|expired/.test(j.status)) throw new JobFailed(j.error ?? `The video was ${j.status}.`)
    if (j.status !== 'completed') return { progress: j.progress }
    const res = await ctx.fetch(`${ctx.baseUrl}/videos/${ref.id}/content`, { headers: auth(ctx) })
    return { outputs: [{ kind: 'video', blob: new Blob([await res.arrayBuffer()], { type: 'video/mp4' }) }] }
  },
}

/** undefined when the listing does not say */
function takes(m: any, kind: string): boolean | undefined {
  const mods: string[] | undefined = m.input_modalities ?? m.architecture?.input_modalities
  return mods?.includes(kind)
}
