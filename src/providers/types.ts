export interface Attachment {
  id: string
  name: string
  type: string
  /** base64 data, or plain text when type is text/* */
  data: string
}

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface ToolResult {
  callId: string
  name: string
  output: string
  isError?: boolean
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  reasoning?: string
  attachments?: Attachment[]
  toolCalls?: ToolCall[]
  toolResults?: ToolResult[]
  /** The provider's own version of an assistant turn, replayed unchanged to that provider. */
  raw?: { format: ChatFormat; provider: string; data: unknown }
  provider?: string
  model?: string
  error?: string
  /** Files or results produced during this turn, shown under it. */
  changed?: string[]
  /** Sent to the model by Asaf, not typed by the person (for example video frames it asked to see). */
  auto?: boolean
}

export interface ToolDef {
  name: string
  description: string
  parameters: { type: 'object'; properties: Record<string, { type: string; description: string; [more: string]: unknown }>; required: string[]; additionalProperties: false }
}

export type ChatFormat = 'anthropic' | 'responses' | 'openai' | 'gemini' | 'local'

export interface ChatRequest {
  model: ModelInfo
  system: string
  messages: ChatMessage[]
  tools?: ToolDef[]
  signal: AbortSignal
  onText(delta: string): void
  onReasoning(delta: string): void
  /** Called as a tool call is being written, so long file writes show progress. */
  onTool(name: string, chars: number): void
  /** What is happening before the reply starts, for models that need time to get ready. */
  onStatus?(text: string): void
}

export interface ChatResult {
  text: string
  reasoning: string
  toolCalls: ToolCall[]
  raw: unknown
  stop: 'done' | 'tools' | 'length' | 'refusal'
}

export interface ModelInfo {
  id: string
  name: string
  provider: string
  created?: number
  maxOutput?: number
}

export interface Ctx {
  id: string
  name: string
  key: string
  baseUrl: string
  /** Throws a readable error when the provider answers with a failure. */
  fetch(url: string, init?: RequestInit): Promise<Response>
  /** Hands back every answer, for SDKs that read failures themselves. */
  rawFetch(url: string, init?: RequestInit): Promise<Response>
}

export type MediaTask = 'image' | 'image-edit' | 'video' | 'image-to-video' | 'video-edit' | 'speech' | 'sound' | 'music' | 'voice-change' | 'clean-audio' | 'transcribe'
export type MediaKind = 'image' | 'video' | 'audio' | 'text'

export interface Field {
  key: string
  label: string
  type: 'select' | 'text' | 'json'
  options?: { value: string; label: string }[]
  default?: string
  placeholder?: string
}

export interface MediaModel {
  id: string
  name: string
  provider: string
  tasks: MediaTask[]
  fields?: Field[] | Partial<Record<MediaTask, Field[]>>
}

export interface MediaRequest {
  task: MediaTask
  model: MediaModel
  prompt: string
  inputs: File[]
  options: Record<string, string>
  signal: AbortSignal
}

export interface MediaOutput {
  kind: MediaKind
  blob?: Blob
  url?: string
  text?: string
}

/** `ref` is plain data saved with the job so a long render survives closing the app. */
export type StartResult = { outputs: MediaOutput[] } | { ref: Record<string, string> }
export type PollResult = { outputs: MediaOutput[] } | { progress?: number }

export interface MediaAdapter {
  models(ctx: Ctx): Promise<MediaModel[]>
  start(req: MediaRequest, ctx: Ctx): Promise<StartResult>
  poll?(ref: Record<string, string>, ctx: Ctx): Promise<PollResult>
}

/** The provider said the job failed; asking again will not help. */
export class JobFailed extends Error {}
