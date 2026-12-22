import { describe, expect, it } from 'vitest'
import { MEDIA } from './media'
import { findMedia } from './media/common'
import { pickFileField } from './media/replicate'
import { JobFailed, type Ctx, type MediaRequest, type MediaTask } from './types'

type Reply = unknown | ((url: string, init: RequestInit) => unknown)
function setup(id: string, baseUrl: string, routes: Record<string, Reply>) {
  const sent: { url: string; init: RequestInit; body?: any }[] = []
  const ctx: Ctx = {
    id,
    name: id,
    key: 'SECRET',
    baseUrl,
    fetch: async (url, init = {}) => {
      sent.push({ url, init, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body })
      const hit = Object.keys(routes).find((r) => url.includes(r))
      if (!hit) throw new Error(`unexpected ${url}`)
      const v = routes[hit]
      return v instanceof Uint8Array ? new Response(v as Uint8Array<ArrayBuffer>) : Response.json(v)
    },
    rawFetch: () => Promise.reject(new Error('unused')),
  }
  const req = (task: MediaTask, model: string, options: Record<string, string> = {}, inputs: File[] = []): MediaRequest => ({ task, model: { id: model, name: model, provider: id, tasks: [task] }, prompt: 'a cat', inputs, options, signal: new AbortController().signal })
  return { a: MEDIA[id], ctx, sent, req }
}
const png = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' })

describe('video jobs', () => {
  it('Veo: starts, polls, and only sends the key to Google', async () => {
    const t = setup('google', 'https://generativelanguage.googleapis.com/v1beta', {
      predictLongRunning: { name: 'operations/1' },
      'operations/1': { done: true, response: { generateVideoResponse: { generatedSamples: [{ video: { uri: 'https://elsewhere.example/v.mp4' } }] } } },
      elsewhere: new Uint8Array([1]),
    })
    const r = await t.a.start(t.req('video', 'veo-3', { aspect: '16:9', duration: '8', resolution: '720p' }), t.ctx)
    expect(r).toEqual({ ref: { name: 'operations/1' } })
    expect(t.sent[0].body).toEqual({ instances: [{ prompt: 'a cat' }], parameters: { aspectRatio: '16:9', durationSeconds: 8, resolution: '720p' } })
    expect(await t.a.poll!((r as any).ref, t.ctx)).toMatchObject({ outputs: [{ kind: 'video' }] })
    expect(JSON.stringify(t.sent.at(-1)!.init)).not.toContain('SECRET')
  })
  it('xAI: edits a video', async () => {
    const t = setup('xai', 'https://api.x.ai/v1', { 'videos/edits': { request_id: 'q' }, 'videos/q': { status: 'done', video: { url: 'https://vidgen.x.ai/v.mp4' } } })
    // FileReader is a browser API, so drive the no-input path here; the browser test covers uploads.
    const r = await t.a.start(t.req('video-edit', 'grok-imagine-video'), t.ctx)
    expect(await t.a.poll!((r as any).ref, t.ctx)).toEqual({ outputs: [{ kind: 'video', url: 'https://vidgen.x.ai/v.mp4' }] })
  })
  it('OpenRouter: a failed job is final', async () => {
    const t = setup('openrouter', 'https://openrouter.ai/api/v1', { '/videos/j': { status: 'failed', error: 'blocked' } })
    await expect(t.a.poll!({ id: 'j' }, t.ctx)).rejects.toBeInstanceOf(JobFailed)
  })
  it('Runway: builds models and settings from the published catalog', async () => {
    const t = setup('runway', 'https://api.dev.runwayml.com', {
      model_catalog: { models: [{ name: 'Gen-4.5', entries: [{ path: '/v1/text_to_video', requestName: 'gen4.5', state: 'available', inputSchema: { properties: { ratio: { enum: ['1280:720'] }, duration: { minimum: 2, maximum: 10 } } } }, { path: '/v1/image_to_video', requestName: 'gen4.5', state: 'available' }, { path: '/v1/text_to_video', requestName: 'x', state: 'gated' }] }] },
      text_to_video: { id: 't' },
      'tasks/t': { status: 'SUCCEEDED', output: ['https://cdn/x.mp4?sig=1'] },
    })
    const models = await t.a.models(t.ctx)
    expect(models).toHaveLength(1)
    expect(models[0].tasks).toEqual(['video', 'image-to-video'])
    expect((models[0].fields as any).video.map((f: any) => f.key)).toEqual(['ratio', 'duration'])
    const r = await t.a.start(t.req('video', 'gen4.5', { ratio: '1280:720', duration: '5' }), t.ctx)
    expect(t.sent.at(-1)!.body).toEqual({ model: 'gen4.5', promptText: 'a cat', ratio: '1280:720', duration: 5 })
    expect(await t.a.poll!((r as any).ref, t.ctx)).toEqual({ outputs: [{ kind: 'video', url: 'https://cdn/x.mp4?sig=1' }] })
  })
  it('fal: refuses to send the key to an address that is not fal', async () => {
    const t = setup('fal', 'https://queue.fal.run', { 'fal-ai/x': { status_url: 'https://evil.example/s', response_url: 'https://queue.fal.run/r' } })
    await expect(t.a.start(t.req('video', 'fal-ai/x'), t.ctx)).rejects.toThrow('unexpected address')
  })
})

describe('images and audio', () => {
  it('OpenAI: edits send files as multipart', async () => {
    const t = setup('openai', 'https://api.openai.com/v1', { 'images/edits': { data: [{ b64_json: '/9j/AAAA' }] } })
    const r: any = await t.a.start(t.req('image-edit', 'gpt-image-2', { size: 'auto', quality: 'auto' }, [png, png]), t.ctx)
    expect((t.sent[0].body as FormData).getAll('image[]')).toHaveLength(2)
    expect(r.outputs[0].blob.type).toBe('image/jpeg')
  })
  it('Gemini speech: raw PCM becomes a playable WAV', async () => {
    const t = setup('google', 'https://g/v1beta', { generateContent: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: btoa('abcd') } }] } }] } })
    const r: any = await t.a.start(t.req('speech', 'gemini-tts', { voice: 'Kore' }), t.ctx)
    const bytes = new Uint8Array(await r.outputs[0].blob.arrayBuffer())
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('RIFF')
    expect(bytes.length).toBe(48)
  })
  it('Gemini image: explains a refusal', async () => {
    const t = setup('google', 'https://g/v1beta', { generateContent: { candidates: [{ content: { parts: [{ text: 'I cannot draw that.' }] } }] } })
    await expect(t.a.start(t.req('image', 'gemini-image', { aspect: 'auto' }), t.ctx)).rejects.toThrow('I cannot draw that.')
  })
})

it('finds files in any result shape', () => {
  expect(findMedia({ images: [{ url: 'https://f/a.png' }], seed: 1, prompt: 'x' }, 'image')).toEqual([{ kind: 'image', url: 'https://f/a.png' }])
  expect(findMedia(['https://r/out.mp4', 'https://r/out.mp4'], 'image')).toEqual([{ kind: 'video', url: 'https://r/out.mp4' }])
})
it('reads the file field from a Replicate model schema', () => {
  expect(pickFileField({ prompt: { type: 'string' }, image_input: { type: 'array', items: { format: 'uri' } } }, 'image')).toEqual(['image_input', true])
  expect(pickFileField({ audio: { format: 'uri', type: 'string' }, video: { format: 'uri', type: 'string' } }, 'video')).toEqual(['video', false])
})
