import { readStream, toOpenAI } from '../providers/chat/openai'
import type { ChatMessage, ChatRequest, ChatResult } from '../providers/types'
import { useSettings } from '../store/settings'
import { inLine, load, reset } from './engine'
import { trim, withoutSkills } from './trim'

/** Smaller models get lost in long instructions, so they work without skills. */
const SMALL = 2e9

export async function localChat(req: ChatRequest): Promise<ChatResult> {
  const m = useSettings.getState().local.find((x) => x.id === req.model.id)
  if (!m) throw new Error('This model is no longer on this device.')
  return inLine(async () => {
    req.signal.throwIfAborted()
    req.onStatus?.('Starting the offline model')
    const { w, room } = await load(m)
    req.signal.throwIfAborted()
    const small = m.size < SMALL
    const system = small ? withoutSkills(req.system) : req.system
    const tools = small ? req.tools?.filter((t) => !/^(use_skill|read_skill_file)$/.test(t.name)) : req.tools
    if (!w.getLoadedContextInfo().has_image_input && req.messages.some((x) => x.attachments?.some((a) => a.type.startsWith('image/')))) {
      const last = req.messages.findLast((x) => x.role === 'user')
      if (last?.attachments?.some((a) => a.type.startsWith('image/'))) throw new Error(`${m.name} cannot look at pictures. Download a model with picture support, or choose another model for this.`)
    }
    const see = w.getLoadedContextInfo().has_image_input
    const plain = (x: ChatMessage): ChatMessage => (see || !x.attachments ? x : { ...x, attachments: x.attachments.filter((a) => !a.type.startsWith('image/')) })
    const fitted = trim(system, tools ?? [], req.messages.map(plain), room)
    req.onStatus?.('Thinking on this device')
    try {
      const stream = await w.createChatCompletion({
        messages: toOpenAI(system, fitted.messages, 'local') as never,
        stream: true,
        max_tokens: fitted.left,
        abortSignal: req.signal,
        // Long hidden reasoning is too slow on most devices.
        chat_template_kwargs: { enable_thinking: false },
        ...(tools?.length ? { tools: tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } })) as never } : {}),
      })
      const r = await readStream(stream, req, m.name)
      req.signal.throwIfAborted()
      return r
    } catch (e) {
      if (!req.signal.aborted) await reset()
      throw e
    }
  })
}
