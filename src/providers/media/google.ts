import { base64ToBlob, blobToBase64 } from '../../lib/util'
import { JobFailed, type Ctx, type MediaAdapter, type MediaModel, type MediaOutput } from '../types'
import { aspect, inlineAudio, postJson, select } from './common'

const auth = (ctx: Ctx) => ({ 'x-goog-api-key': ctx.key })
const VOICES = ['Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Sulafat']

export const googleMedia: MediaAdapter = {
  async models(ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/models?pageSize=1000`, { headers: auth(ctx) })).json()
    const out: MediaModel[] = []
    for (const m of (j.models as any[]).reverse()) {
      const id = m.name.replace('models/', '')
      const base = { id, name: m.displayName ?? id, provider: ctx.id }
      const can = (x: string) => m.supportedGenerationMethods?.includes(x)
      if (/tts/.test(id) && can('generateContent')) out.push({ ...base, tasks: ['speech'], fields: [select('voice', 'Voice', VOICES)] })
      else if (/image|banana/.test(id) && can('generateContent')) out.push({ ...base, tasks: ['image', 'image-edit'], fields: [aspect(['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'])] })
      else if (/^imagen/.test(id) && can('predict')) out.push({ ...base, tasks: ['image'], fields: [aspect(['1:1', '16:9', '9:16', '4:3', '3:4'])] })
      else if (/^veo/.test(id) && can('predictLongRunning'))
        out.push({ ...base, tasks: ['video', 'image-to-video'], fields: [aspect(['16:9', '9:16']), select('duration', 'Length', [['8', '8 seconds'], ['6', '6 seconds'], ['4', '4 seconds']]), select('resolution', 'Quality', ['720p', '1080p'])] })
    }
    return out
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    const url = `${ctx.baseUrl}/models/${model.id}`
    if (task === 'video' || task === 'image-to-video') {
      const image = inputs[0] ? { image: { bytesBase64Encoded: await blobToBase64(inputs[0]), mimeType: inputs[0].type } } : {}
      const j = await (
        await postJson(ctx, `${url}:predictLongRunning`, auth(ctx), { instances: [{ prompt, ...image }], parameters: { aspectRatio: options.aspect, durationSeconds: Number(options.duration), resolution: options.resolution } }, signal)
      ).json()
      return { ref: { name: j.name } }
    }
    if (/^imagen/.test(model.id)) {
      const j = await (await postJson(ctx, `${url}:predict`, auth(ctx), { instances: [{ prompt }], parameters: { sampleCount: 1, aspectRatio: options.aspect } }, signal)).json()
      if (!j.predictions?.length) throw new Error('Google returned no image. The request may have been blocked by its safety rules.')
      return { outputs: j.predictions.map((p: any) => ({ kind: 'image', blob: base64ToBlob(p.bytesBase64Encoded, p.mimeType ?? 'image/png') })) }
    }
    const parts: unknown[] = await Promise.all(inputs.map(async (f) => ({ inlineData: { mimeType: f.type, data: await blobToBase64(f) } })))
    parts.push({ text: prompt })
    const generationConfig =
      task === 'speech'
        ? { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voice } } } }
        : { responseModalities: ['TEXT', 'IMAGE'], ...(options.aspect !== 'auto' ? { imageConfig: { aspectRatio: options.aspect } } : {}) }
    const j = await (await postJson(ctx, `${url}:generateContent`, auth(ctx), { contents: [{ role: 'user', parts }], generationConfig }, signal)).json()
    const got: any[] = j.candidates?.[0]?.content?.parts ?? []
    const outputs = got
      .filter((p) => p.inlineData && !p.thought)
      .map((p): MediaOutput => (p.inlineData.mimeType.startsWith('audio') ? inlineAudio(p.inlineData.mimeType, p.inlineData.data) : { kind: 'image', blob: base64ToBlob(p.inlineData.data, p.inlineData.mimeType) }))
    if (!outputs.length) throw new Error(got.find((p) => p.text && !p.thought)?.text ?? `Google returned nothing (${j.promptFeedback?.blockReason ?? j.candidates?.[0]?.finishReason ?? 'no reason given'}).`)
    return { outputs }
  },
  async poll(ref, ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/${ref.name}`, { headers: auth(ctx) })).json()
    if (!j.done) return { progress: undefined }
    if (j.error) throw new JobFailed(j.error.message)
    const r = j.response?.generateVideoResponse
    const uris: string[] = (r?.generatedSamples ?? []).map((s: any) => s.video?.uri).filter(Boolean)
    if (!uris.length) throw new JobFailed(r?.raiMediaFilteredReasons?.join(' ') ?? 'Google finished without returning a video.')
    return {
      outputs: await Promise.all(
        uris.map(async (u): Promise<MediaOutput> => {
          // Only send the key to Google's own API host.
          const own = new URL(u).origin === new URL(ctx.baseUrl).origin
          const res = await ctx.fetch(u, { headers: own ? auth(ctx) : {} })
          return { kind: 'video', blob: new Blob([await res.arrayBuffer()], { type: 'video/mp4' }) }
        }),
      ),
    }
  },
}
