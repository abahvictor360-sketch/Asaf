import type { ChatFormat } from './types'

export interface ProviderDef {
  id: string
  name: string
  blurb: string
  baseUrl: string
  keyUrl: string
  chat?: ChatFormat
  /** Offers image, video or audio tools in Studio. */
  media?: boolean
  /** Accepts calls straight from a web page (CORS). Others go through the relay or native networking. */
  browserOk?: boolean
  /** Cheap authenticated GET used by "Check key": a path, or a whole address. Defaults to the model list. */
  verify?: string
  /** For providers without a model list. */
  staticModels?: string[]
  custom?: boolean
}

export const PROVIDERS: ProviderDef[] = [
  { id: 'openai', name: 'OpenAI', blurb: 'GPT models, images, speech, transcription', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', chat: 'responses', media: true, browserOk: true },
  { id: 'anthropic', name: 'Anthropic', blurb: 'Claude models', baseUrl: 'https://api.anthropic.com', keyUrl: 'https://platform.claude.com/settings/keys', chat: 'anthropic', browserOk: true },
  { id: 'google', name: 'Google Gemini', blurb: 'Gemini, Nano Banana images, Veo video, speech', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', keyUrl: 'https://aistudio.google.com/apikey', chat: 'gemini', media: true, browserOk: true },
  { id: 'openrouter', name: 'OpenRouter', blurb: 'Hundreds of models from many companies with one key', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/settings/keys', chat: 'openai', media: true, browserOk: true, verify: '/key' },
  { id: 'deepseek', name: 'DeepSeek', blurb: 'DeepSeek chat and reasoning models', baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys', chat: 'openai' },
  { id: 'xai', name: 'xAI', blurb: 'Grok, Imagine images and video, speech', baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai', chat: 'openai', media: true },
  { id: 'mistral', name: 'Mistral', blurb: 'Mistral and Codestral', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys', chat: 'openai' },
  { id: 'groq', name: 'Groq', blurb: 'Very fast open models', baseUrl: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys', chat: 'openai', browserOk: true },
  { id: 'perplexity', name: 'Perplexity', blurb: 'Answers with live web search', baseUrl: 'https://api.perplexity.ai', keyUrl: 'https://www.perplexity.ai/settings/api', chat: 'openai', staticModels: ['sonar', 'sonar-pro', 'sonar-reasoning-pro', 'sonar-deep-research'] },
  { id: 'together', name: 'Together AI', blurb: 'Open models', baseUrl: 'https://api.together.xyz/v1', keyUrl: 'https://api.together.ai/settings/api-keys', chat: 'openai' },
  { id: 'fireworks', name: 'Fireworks', blurb: 'Open models', baseUrl: 'https://api.fireworks.ai/inference/v1', keyUrl: 'https://app.fireworks.ai/settings/users/api-keys', chat: 'openai' },
  { id: 'moonshot', name: 'Moonshot (Kimi)', blurb: 'Kimi models', baseUrl: 'https://api.moonshot.ai/v1', keyUrl: 'https://platform.moonshot.ai/console/api-keys', chat: 'openai' },
  { id: 'zai', name: 'Z.ai (GLM)', blurb: 'GLM models', baseUrl: 'https://api.z.ai/api/paas/v4', keyUrl: 'https://z.ai/manage-apikey/apikey-list', chat: 'openai' },
  { id: 'qwen', name: 'Alibaba Qwen', blurb: 'Qwen models', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://modelstudio.console.alibabacloud.com', chat: 'openai' },
  { id: 'huggingface', name: 'Hugging Face', blurb: 'Open models run by many companies with one token', baseUrl: 'https://router.huggingface.co/v1', keyUrl: 'https://huggingface.co/settings/tokens', chat: 'openai', browserOk: true, verify: 'https://huggingface.co/api/whoami-v2' },
  { id: 'cerebras', name: 'Cerebras', blurb: 'Very fast open models', baseUrl: 'https://api.cerebras.ai/v1', keyUrl: 'https://cloud.cerebras.ai', chat: 'openai' },
  { id: 'cohere', name: 'Cohere', blurb: 'Command models', baseUrl: 'https://api.cohere.ai/compatibility/v1', keyUrl: 'https://dashboard.cohere.com/api-keys', chat: 'openai' },
  { id: 'elevenlabs', name: 'ElevenLabs', blurb: 'Voices, music, sound effects, audio clean-up', baseUrl: 'https://api.elevenlabs.io', keyUrl: 'https://elevenlabs.io/app/settings/api-keys', media: true, browserOk: true, verify: '/v1/models' },
  { id: 'runway', name: 'Runway', blurb: 'Video creation and editing, images', baseUrl: 'https://api.dev.runwayml.com', keyUrl: 'https://dev.runwayml.com', media: true, verify: '/v1/organization' },
  { id: 'fal', name: 'fal', blurb: 'Hundreds of image, video and audio models', baseUrl: 'https://queue.fal.run', keyUrl: 'https://fal.ai/dashboard/keys', media: true, browserOk: true },
  { id: 'replicate', name: 'Replicate', blurb: 'Thousands of community models', baseUrl: 'https://api.replicate.com/v1', keyUrl: 'https://replicate.com/account/api-tokens', media: true, verify: '/account' },
]

/** Models downloaded to this device. See src/local. */
export const LOCAL: ProviderDef = { id: 'local', name: 'On this device', blurb: 'Works without the internet', baseUrl: '', keyUrl: '', chat: 'local' }

export interface CustomProvider {
  id: string
  name: string
  baseUrl: string
}

export const customDef = (c: CustomProvider): ProviderDef => ({ id: c.id, name: c.name, blurb: c.baseUrl, baseUrl: c.baseUrl.replace(/\/+$/, ''), keyUrl: '', chat: 'openai', browserOk: true, custom: true })
