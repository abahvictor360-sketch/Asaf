import type { Ctx, Field, MediaAdapter, MediaModel } from '../types'
import { imageList, postJson, select } from './common'

const auth = (ctx: Ctx) => ({ Authorization: `Bearer ${ctx.key}` })
const imageFields: Field[] = [
  select('size', 'Shape', [['auto', 'Auto'], ['1024x1024', 'Square'], ['1536x1024', 'Wide'], ['1024x1536', 'Tall']]),
  select('quality', 'Quality', ['auto', 'low', 'medium', 'high']),
]
const speechFields: Field[] = [select('voice', 'Voice', ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'], 'coral')]

export const openaiMedia: MediaAdapter = {
  async models(ctx) {
    const j = await (await ctx.fetch(`${ctx.baseUrl}/models`, { headers: auth(ctx) })).json()
    const out: MediaModel[] = []
    for (const m of (j.data as any[]).sort((a, b) => b.created - a.created)) {
      const base = { id: m.id, name: m.id, provider: ctx.id }
      if (/^(gpt-image|chatgpt-image)/.test(m.id)) out.push({ ...base, tasks: ['image', 'image-edit'], fields: imageFields })
      else if (/(^|-)tts/.test(m.id)) out.push({ ...base, tasks: ['speech'], fields: speechFields })
      else if (/transcribe|^whisper/.test(m.id) && !/live|realtime/.test(m.id)) out.push({ ...base, tasks: ['transcribe'] })
    }
    return out
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    if (task === 'image') {
      const j = await (await postJson(ctx, `${ctx.baseUrl}/images/generations`, auth(ctx), { model: model.id, prompt, size: options.size, quality: options.quality }, signal)).json()
      return { outputs: imageList(j.data) }
    }
    if (task === 'speech') {
      const res = await postJson(ctx, `${ctx.baseUrl}/audio/speech`, auth(ctx), { model: model.id, input: prompt, voice: options.voice, response_format: 'mp3' }, signal)
      return { outputs: [{ kind: 'audio', blob: new Blob([await res.arrayBuffer()], { type: 'audio/mpeg' }) }] }
    }
    const form = new FormData()
    form.set('model', model.id)
    if (task === 'image-edit') {
      form.set('prompt', prompt)
      form.set('size', options.size)
      form.set('quality', options.quality)
      for (const f of inputs) form.append('image[]', f, f.name)
      const j = await (await ctx.fetch(`${ctx.baseUrl}/images/edits`, { method: 'POST', headers: auth(ctx), body: form, signal })).json()
      return { outputs: imageList(j.data) }
    }
    form.set('file', inputs[0], inputs[0].name)
    if (prompt) form.set('prompt', prompt)
    const j = await (await ctx.fetch(`${ctx.baseUrl}/audio/transcriptions`, { method: 'POST', headers: auth(ctx), body: form, signal })).json()
    return { outputs: [{ kind: 'text', text: j.text }] }
  },
}
