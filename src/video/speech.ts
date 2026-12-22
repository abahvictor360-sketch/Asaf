import { blobToBase64 } from '../lib/util'
import { authHeaders, makeCtx } from '../providers'
import { findProvider, isConnected, useSettings } from '../store/settings'
import { speechPieces, type Opened } from './engine'

export interface Said {
  start: number
  end: number
  text: string
}

/** Services that can say when each word was spoken, best first. */
const ORDER = ['elevenlabs', 'openai', 'groq', 'google'] as const
export const speechService = () => ORDER.find((id) => isConnected(useSettings.getState().keys, id))

export async function transcribe(m: Opened, signal: AbortSignal): Promise<Said[]> {
  const id = speechService()
  if (!id) throw new Error('Hearing the words needs a key from OpenAI, Groq, Google Gemini or ElevenLabs. Tell the user they can add one in Settings, and continue without a transcript if you can.')
  const def = findProvider(id)!
  const key = useSettings.getState().keys[id]
  const ctx = makeCtx(def, key)
  const headers = authHeaders(def, key)
  const out: Said[] = []
  for await (const { at, wav } of speechPieces(m, id === 'google' ? 300 : 600)) {
    signal.throwIfAborted()
    const file = new File([wav], 'speech.wav', { type: 'audio/wav' })
    let words: Said[]
    if (id === 'google') {
      const flash = useSettings.getState().catalogs.google?.chat.filter((x) => /flash/.test(x.id) && !/lite/.test(x.id)).sort((a, b) => (a.id === 'gemini-flash-latest' ? -1 : b.id === 'gemini-flash-latest' ? 1 : b.id.localeCompare(a.id, undefined, { numeric: true })))[0]
      if (!flash) throw new Error('No Gemini Flash model is available on this key.')
      const item = { type: 'OBJECT', properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, text: { type: 'STRING' } }, required: ['start', 'end', 'text'] }
      const r = await ctx.fetch(`${def.baseUrl}/models/${flash.id}:generateContent`, {
        method: 'POST', signal, headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: await blobToBase64(wav) } }, { text: 'Transcribe this recording word for word in its own language. Split it into short phrases of at most 8 words. Give start and end as seconds from the beginning of the recording.' }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'ARRAY', items: item } } }),
      })
      const j: any = await r.json()
      words = JSON.parse(j.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? '').join('') || '[]')
    } else {
      const form = new FormData()
      form.append('file', file)
      if (id === 'elevenlabs') form.append('model_id', 'scribe_v2')
      else {
        form.append('model', id === 'groq' ? 'whisper-large-v3-turbo' : 'whisper-1')
        form.append('response_format', 'verbose_json')
        form.append('timestamp_granularities[]', 'word')
      }
      const j: any = await (await ctx.fetch(`${def.baseUrl}/${id === 'elevenlabs' ? 'speech-to-text' : 'audio/transcriptions'}`, { method: 'POST', headers, body: form, signal })).json()
      const raw: any[] = id === 'elevenlabs' ? (j.words ?? []).filter((x: any) => x.type === 'word') : (j.words ?? j.segments ?? [])
      words = raw.map((x) => ({ start: x.start, end: x.end, text: String(x.word ?? x.text).trim() }))
    }
    for (const x of words) out.push({ start: x.start + at, end: x.end + at, text: x.text })
  }
  return out
}

/** Join single words into phrases, breaking at pauses and sentence ends. */
export function phrases(words: Said[], max = 7): Said[] {
  const out: (Said & { n: number })[] = []
  for (const w of words) {
    const last = out.at(-1)
    if (last && last.n < max && w.start - last.end < 0.45 && !/[.!?…]$/.test(last.text)) {
      last.text += ` ${w.text}`
      last.end = w.end
      last.n++
    } else out.push({ ...w, n: w.text.split(/\s+/).length })
  }
  return out.map(({ start, end, text }) => ({ start, end, text }))
}
