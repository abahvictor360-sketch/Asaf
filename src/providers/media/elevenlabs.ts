import type { Ctx, Field, MediaAdapter, MediaModel, MediaOutput } from '../types'
import { postJson, select } from './common'

const auth = (ctx: Ctx) => ({ 'xi-api-key': ctx.key })
const audio = async (res: Response): Promise<{ outputs: MediaOutput[] }> => ({ outputs: [{ kind: 'audio', blob: new Blob([await res.arrayBuffer()], { type: 'audio/mpeg' }) }] })

export const elevenlabsMedia: MediaAdapter = {
  async models(ctx) {
    const get = async (path: string) => (await ctx.fetch(ctx.baseUrl + path, { headers: auth(ctx) })).json()
    const [models, voices] = await Promise.all([get('/v1/models'), get('/v2/voices?page_size=100').catch(() => ({ voices: [] }))])
    const voice: Field = voices.voices.length ? select('voice', 'Voice', voices.voices.map((v: any) => [v.voice_id, v.name])) : { key: 'voice', label: 'Voice ID', type: 'text', placeholder: 'Copy one from your ElevenLabs voice list' }
    const p = { provider: ctx.id }
    const out: MediaModel[] = []
    for (const m of models as any[]) {
      if (m.can_do_text_to_speech) out.push({ ...p, id: m.model_id, name: m.name, tasks: ['speech'], fields: [voice] })
      if (m.can_do_voice_conversion) out.push({ ...p, id: m.model_id, name: m.name, tasks: ['voice-change'], fields: [voice] })
    }
    out.push(
      { ...p, id: 'music_v2', name: 'Eleven Music', tasks: ['music'], fields: [select('length', 'Length', [['30', '30 seconds'], ['10', '10 seconds'], ['60', '1 minute'], ['120', '2 minutes'], ['180', '3 minutes']])] },
      { ...p, id: 'eleven_text_to_sound_v2', name: 'Sound effects', tasks: ['sound'], fields: [select('length', 'Length', [['', 'Auto'], ['2', '2 seconds'], ['5', '5 seconds'], ['10', '10 seconds'], ['20', '20 seconds']])] },
      { ...p, id: 'audio-isolation', name: 'Voice isolator', tasks: ['clean-audio'] },
      { ...p, id: 'scribe_v2', name: 'Scribe v2', tasks: ['transcribe'] },
    )
    return out
  },
  async start({ task, model, prompt, inputs, options, signal }, ctx) {
    const v1 = `${ctx.baseUrl}/v1`
    const upload = (path: string, field: string, extra: Record<string, string> = {}) => {
      const form = new FormData()
      form.set(field, inputs[0], inputs[0].name)
      for (const [k, v] of Object.entries(extra)) form.set(k, v)
      return ctx.fetch(`${v1}/${path}`, { method: 'POST', headers: auth(ctx), body: form, signal })
    }
    if ((task === 'speech' || task === 'voice-change') && !options.voice) throw new Error('Choose a voice first.')
    switch (task) {
      case 'speech':
        return audio(await postJson(ctx, `${v1}/text-to-speech/${encodeURIComponent(options.voice)}`, auth(ctx), { text: prompt, model_id: model.id }, signal))
      case 'music':
        return audio(await postJson(ctx, `${v1}/music`, auth(ctx), { prompt, music_length_ms: Number(options.length) * 1000, model_id: model.id }, signal))
      case 'sound':
        return audio(await postJson(ctx, `${v1}/sound-generation`, auth(ctx), { text: prompt, model_id: model.id, ...(options.length ? { duration_seconds: Number(options.length) } : {}) }, signal))
      case 'voice-change':
        return audio(await upload(`voice-changer/${encodeURIComponent(options.voice)}`, 'audio', { model_id: model.id }))
      case 'clean-audio':
        return audio(await upload('audio-isolation', 'audio'))
      default:
        return { outputs: [{ kind: 'text', text: (await (await upload('speech-to-text', 'file', { model_id: model.id })).json()).text }] }
    }
  },
}
