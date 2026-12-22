import { ensureOk, send } from '../lib/transport'
import { anthropicChat, anthropicModels } from './chat/anthropic'
import { geminiChat } from './chat/gemini'
import { openaiChat } from './chat/openai'
import { responsesChat } from './chat/responses'
import { MEDIA } from './media'
import type { ProviderDef } from './registry'
import type { ChatRequest, ChatResult, Ctx, MediaModel, ModelInfo } from './types'

export function makeCtx(def: ProviderDef, key: string): Ctx {
  const rawFetch: Ctx['rawFetch'] = (url, init = {}) => send(url, init, { browserOk: !!def.browserOk })
  return {
    id: def.id,
    name: def.name,
    key,
    baseUrl: def.baseUrl,
    rawFetch,
    fetch: async (url, init) => ensureOk(await rawFetch(url, init), def.name),
  }
}

export function authHeaders(def: ProviderDef, key: string): Record<string, string> {
  if (!key) return {}
  if (def.id === 'google') return { 'x-goog-api-key': key }
  if (def.id === 'elevenlabs') return { 'xi-api-key': key }
  if (def.id === 'fal') return { Authorization: `Key ${key}` }
  if (def.id === 'runway') return { Authorization: `Bearer ${key}`, 'X-Runway-Version': '2024-11-06' }
  return { Authorization: `Bearer ${key}` }
}

export async function runChat(def: ProviderDef, key: string, req: ChatRequest): Promise<ChatResult> {
  const ctx = makeCtx(def, key)
  switch (def.chat) {
    case 'anthropic':
      return anthropicChat(req, ctx)
    case 'responses':
      return responsesChat(req, ctx)
    case 'gemini':
      return geminiChat(req, ctx)
    case 'openai':
      return openaiChat(req, ctx)
    case 'local':
      return (await import('../local/chat')).localChat(req)
    default:
      throw new Error(`${def.name} does not offer chat.`)
  }
}

const NOT_CHAT = /embed|tts|whisper|transcri|image|dall-e|moderation|realtime|audio|sora|live|davinci|babbage|instruct|veo|imagen|banana|lyria|aqa|robotics|computer-use|decision|speech|rerank|ocr|guard|voice|video|flux|translate/i

export interface Catalog {
  chat: ModelInfo[]
  media: MediaModel[]
}

/** Ask the provider what this key can use. This doubles as the key check. */
export async function loadCatalog(def: ProviderDef, key: string): Promise<Catalog> {
  const ctx = makeCtx(def, key)
  if (def.verify) await ctx.fetch(def.verify.startsWith('https:') ? def.verify : def.baseUrl + def.verify, { headers: authHeaders(def, key) })
  const [chat, media] = await Promise.all([def.chat ? listChat(def, key, ctx) : [], def.media ? MEDIA[def.id].models(ctx) : []])
  return { chat, media }
}

async function listChat(def: ProviderDef, key: string, ctx: Ctx): Promise<ModelInfo[]> {
  if (def.staticModels) return def.staticModels.map((id) => ({ id, name: id, provider: def.id }))
  if (def.chat === 'anthropic') return anthropicModels(ctx)
  if (def.chat === 'gemini') {
    const j = await (await ctx.fetch(`${def.baseUrl}/models?pageSize=1000`, { headers: authHeaders(def, key) })).json()
    return (j.models as any[])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && !NOT_CHAT.test(m.name))
      .map((m) => ({ id: m.name.replace('models/', ''), name: m.displayName ?? m.name, provider: def.id }))
      .reverse()
  }
  const j = await (await ctx.fetch(`${def.baseUrl}/models`, { headers: authHeaders(def, key) })).json()
  const list: any[] = Array.isArray(j) ? j : (j.data ?? j.models ?? [])
  const seen = new Set<string>()
  return list
    .filter((m) => {
      const id = m.id ?? m.name
      if (!id || seen.has(id)) return false
      seen.add(id)
      const outputs = m.architecture?.output_modalities
      if (outputs) return outputs.includes('text')
      if (m.type) return ['chat', 'model', 'base', 'language'].includes(m.type)
      return !NOT_CHAT.test(id)
    })
    .map((m) => ({ id: m.id ?? m.name, name: m.name ?? m.display_name ?? m.id, provider: def.id, created: m.created }))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
}
